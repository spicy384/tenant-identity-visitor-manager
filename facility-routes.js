/**
 * Facilities routes: floors and their plans, offices, who has each office and when, and
 * rates. Seeing any of it takes a role's facilities access (read); drawing floors and
 * offices, assigning them and setting rates takes edit. Administrator and Manager have edit
 * by default, and Settings > Roles gives it (or read) to any other staff role.
 * Everything follows the caller's sites.
 *
 * Every office assignment belongs to a lease (leases.js): one made here joins a current lease
 * of the company's when the caller says which (leaseId), from its start date, and otherwise
 * gets a lease of its own. New dates for a lease's only office change the lease too; for one
 * office of several they are a change to the lease when they stay within its dates, and otherwise
 * move the office to a lease of its own. One removed here leaves its lease, which notes it.
 */
const express = require("express");
const { STATUSES } = require("./facilities");
const { buildFloorPdf, floorScene, HALO, HALO_WIDTH } = require("./floor-pdf");
const { tenantColors } = require("./tenant-colors");
const { dayWords, shiftDay } = require("./leases");

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function str(value, max = 200) {
  const v = Array.isArray(value) ? value[0] : value;
  return v === undefined || v === null || v === "" ? undefined : String(v).slice(0, max);
}

function positiveInt(value, fallback = null) {
  const n = Number(str(value));
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function createFacilityRoutes({ access, facilities, leases, directory, sites, auditFrom }) {
  const router = express.Router();
  const staffName = (req) => req.user?.displayName || req.user?.username || null;
  const need = (test, message) => (req, res, next) => (test(req.ctx) ? next() : res.status(403).json({ error: message }));
  const readFacilities = need(access.canReadFacilities, "This account can't see facilities.");
  const editFacilities = need(access.canEditFacilities, "This account can't change facilities.");
  const scoped = (req) => ({ scope: req.ctx.sites });
  const money = (n) => (n === null || n === undefined ? "none" : `$${n}`);

  function siteParam(req, value) {
    const siteId = positiveInt(value);
    if (siteId && !access.siteVisible(req.ctx, siteId)) throw fail(403, "This account can't see that site.");
    return siteId;
  }

  const idOf = (req) => {
    const id = positiveInt(req.params.id);
    if (!id) throw fail(404, "Not found.");
    return id;
  };

  // --- overview -------------------------------------------------------------------------------

  /** Offices by status, square feet and monthly rent, at the caller's sites (or one). */
  router.get("/api/facilities/summary", readFacilities, (req, res) => {
    res.json({ summary: facilities.summary({ ...scoped(req), siteId: siteParam(req, req.query.site || req.query.siteId) }) });
  });

  /** Companies an office can be assigned to: the active ones the caller can see. */
  router.get("/api/facilities/companies", readFacilities, (req, res) => {
    const { records } = directory.listCompanies({ sites: req.ctx.sites, limit: 100000 });
    res.json({ companies: records.map((c) => ({ id: c.id, name: c.name })) });
  });

  // --- floors ---------------------------------------------------------------------------------

  router.get("/api/floors", readFacilities, (req, res) => {
    res.json({ floors: facilities.listFloors({ ...scoped(req), siteId: siteParam(req, req.query.site || req.query.siteId) }) });
  });

  /** A floor with its offices, as the plan shows them, and a color for each company with a room on it (the plan colored by tenant). */
  router.get("/api/floors/:id", readFacilities, (req, res) => {
    const floor = facilities.getFloor(idOf(req), scoped(req));
    if (!floor) throw fail(404, "No such floor, or not at your sites.");
    const offices = facilities.listOffices({ ...scoped(req), floorId: floor.id });
    res.json({ floor, offices, tenantColors: tenantColors(offices) });
  });

  router.post("/api/floors", editFacilities, (req, res) => {
    const floor = facilities.createFloor(req.body || {}, scoped(req));
    auditFrom(req, "floor.add", `${floor.siteName}: ${floor.name}`);
    res.json({ ok: true, floor });
  });

  router.put("/api/floors/:id", editFacilities, (req, res) => {
    const floor = facilities.updateFloor(idOf(req), req.body || {}, scoped(req));
    auditFrom(req, "floor.update", `${floor.siteName}: ${floor.name}`);
    res.json({ ok: true, floor });
  });

  router.delete("/api/floors/:id", editFacilities, (req, res) => {
    const floor = facilities.removeFloor(idOf(req), scoped(req));
    auditFrom(req, "floor.remove", `${floor.siteName}: ${floor.name}`, `${floor.offices} offices removed with it`);
    res.json({ ok: true });
  });

  router.put("/api/floors/:id/plan", editFacilities, (req, res) => {
    const floor = facilities.setPlan(idOf(req), req.body?.dataUrl, scoped(req));
    auditFrom(req, "floor.plan", `${floor.siteName}: ${floor.name}`);
    res.json({ ok: true, floor });
  });

  router.delete("/api/floors/:id/plan", editFacilities, (req, res) => {
    const floor = facilities.clearPlan(idOf(req), scoped(req));
    auditFrom(req, "floor.plan_remove", `${floor.siteName}: ${floor.name}`);
    res.json({ ok: true, floor });
  });

  /** The floor's scale, from a line drawn on its plan: { from: [x, y], to: [x, y], feet }; feet null clears it. */
  router.put("/api/floors/:id/scale", editFacilities, (req, res) => {
    const floor = facilities.setScale(idOf(req), req.body || {}, scoped(req));
    auditFrom(req, "floor.scale", `${floor.siteName}: ${floor.name}`, floor.scale ? `${floor.scale.line.feet} ft line; the plan is ${Math.round(floor.scale.feet)} ft across` : "cleared");
    res.json({ ok: true, floor });
  });

  /** What a layout's file is called, without its ending: the site, the floor and the day. */
  const layoutName = (floor, asOf) => `${floor.siteName} ${floor.name} layout ${asOf}`.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();

  /**
   * The floor's layout as a PDF: its plan with each room outlined and named, and who has it
   * today. ?paper=letter|tabloid|large, ?color=status|type|classification|tenant|none (as the plan's
   * Color by), ?names=0 leaves the rooms' own names off.
   */
  router.get("/api/floors/:id/layout.pdf", readFacilities, (req, res) => {
    const { floor, plan, offices, kinds, asOf } = facilities.layout(idOf(req), scoped(req));
    const paper = String(req.query.paper || "letter");
    const colorBy = String(req.query.color || "status");
    const data = buildFloorPdf({ floor, plan, offices, kinds, asOf, paper, colorBy, roomNames: req.query.names !== "0" });
    auditFrom(req, "floor.layout_pdf", `${floor.siteName}: ${floor.name}`, `${paper} paper`);
    const name = `${layoutName(floor, asOf)}.pdf`;
    res.set({
      "Content-Type": "application/pdf",
      "Content-Length": String(data.length),
      "Content-Disposition": `attachment; filename="${name.replace(/[^ -~]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store"
    });
    res.end(data);
  });

  /**
   * The same layout for a PNG, which the browser draws: { scene (what goes where on the page:
   * floor-pdf.js's floorScene, with halo: the white around the rooms' words), plan (the
   * picture's address), name (the file's, without ".png") }. The choices are layout.pdf's.
   */
  router.get("/api/floors/:id/layout.json", readFacilities, (req, res) => {
    const { floor, offices, kinds, asOf } = facilities.layout(idOf(req), { ...scoped(req), picture: false });
    const paper = String(req.query.paper || "letter");
    const colorBy = String(req.query.color || "status");
    const scene = floorScene({ floor, size: floor.planRef ? { width: floor.planWidth, height: floor.planHeight } : null, offices, kinds, asOf, paper, colorBy, roomNames: req.query.names !== "0" });
    auditFrom(req, "floor.layout_png", `${floor.siteName}: ${floor.name}`, `${paper} paper`);
    res.set("Cache-Control", "private, no-store");
    res.json({ scene: { ...scene, halo: { alpha: HALO, width: HALO_WIDTH } }, plan: `/api/floor-plans/${floor.planRef}`, name: layoutName(floor, asOf) });
  });

  router.get("/api/floor-plans/:ref", readFacilities, (req, res) => {
    const image = facilities.planImage(req.params.ref, scoped(req));
    if (!image) throw fail(404, "No such floor plan.");
    res.setHeader("Content-Type", image.type);
    // Kept by the browser but checked with the server each time (the answer is "unchanged" while
    // it is): a plan isn't shown from a shared computer's cache once its viewer has signed out.
    res.setHeader("Cache-Control", "private, no-cache");
    res.send(image.data);
  });

  // --- offices --------------------------------------------------------------------------------

  router.get("/api/offices", readFacilities, (req, res) => {
    const status = str(req.query.status, 20);
    if (status && !STATUSES.includes(status)) throw fail(400, `Status is one of: ${STATUSES.join(", ")}.`);
    res.json({ offices: facilities.listOffices({ ...scoped(req), siteId: siteParam(req, req.query.site || req.query.siteId), floorId: positiveInt(req.query.floorId), status, roomTypeId: positiveInt(req.query.roomTypeId),
      freeFrom: str(req.query.freeFrom, 10) || null, freeTo: str(req.query.freeTo, 10) || null }) });
  });

  router.get("/api/offices/:id", readFacilities, (req, res) => {
    const office = facilities.getOffice(idOf(req), scoped(req));
    if (!office) throw fail(404, "No such office, or not at your sites.");
    res.json({ office });
  });

  router.post("/api/offices", editFacilities, (req, res) => {
    const office = facilities.createOffice(req.body || {}, scoped(req));
    auditFrom(req, "office.add", `${office.floorName}: ${office.name}`, `${office.sqft ?? "?"} sq ft`);
    res.json({ ok: true, office });
  });

  router.put("/api/offices/:id", editFacilities, (req, res) => {
    const office = facilities.updateOffice(idOf(req), req.body || {}, scoped(req));
    // Moving or reshaping it on the plan isn't worth an audit entry; anything else is.
    const changed = Object.keys(req.body || {}).filter((k) => !["x", "y", "w", "h", "points"].includes(k));
    if (changed.length) auditFrom(req, "office.update", `${office.floorName}: ${office.name}`, changed.map((k) => (k === "rate" ? `rate ${money(office.rate)}` : k)).join(", "));
    res.json({ ok: true, office });
  });

  /** Changes several rooms at once: { ids, patch: { roomTypeId, classId, rate, unavailable, notes } }, all or none. */
  router.post("/api/offices/bulk", editFacilities, (req, res) => {
    const rooms = facilities.updateMany(req.body?.ids, req.body?.patch || {}, scoped(req));
    const changed = Object.keys(req.body?.patch || {}).map((k) => (k === "rate" ? `rate ${money(rooms[0].rate)}` : k));
    auditFrom(req, "office.bulk_update", `${rooms.length} rooms`, `${rooms.map((o) => o.name).join(", ").slice(0, 600)}: ${changed.join(", ")}`);
    res.json({ ok: true, updated: rooms.length });
  });

  router.post("/api/offices/bulk-delete", editFacilities, (req, res) => {
    const rooms = facilities.removeMany(req.body?.ids, scoped(req));
    auditFrom(req, "office.remove", `${rooms.length} rooms`, rooms.map((o) => `${o.floorName}: ${o.name}`).join(", ").slice(0, 600));
    res.json({ ok: true, deleted: rooms.length });
  });

  router.delete("/api/offices/:id", editFacilities, (req, res) => {
    const office = facilities.removeOffice(idOf(req), scoped(req));
    auditFrom(req, "office.remove", `${office.floorName}: ${office.name}`);
    res.json({ ok: true });
  });

  // --- assignments ----------------------------------------------------------------------------

  const shareWords = (a) => (a.sharePct < 100 ? ` (${a.sharePct}%)` : "");

  const leaseName = (lease) => `lease ${lease.reference || `#${lease.id}`}`;
  const usd = (n) => (n === null || n === undefined ? "unknown" : n.toLocaleString("en-US", { style: "currency", currency: "USD" }));
  /** A change to a lease, in the audit log: what changed, from when, and the monthly rent before and after. */
  const auditChange = (req, lease, change) => auditFrom(req, "lease.change", lease.reference || `#${lease.id}`,
    `${lease.companyName}, change ${change.number}: ${change.summary}${change.effectiveDate ? `, from ${change.effectiveDate}` : ""}; rent a month ${usd(change.monthlyBefore)} to ${usd(change.monthlyAfter)}${change.note ? `. Note: ${change.note}` : ""}`);

  /**
   * Gives an office (or a share of it) to a company: { companyId, startDate, endDate, sharePct,
   * notes }, which makes a lease of its own for it. With { leaseId } it joins that lease of the
   * company's instead, from startDate (today when none is given) to the lease's end, as a change to
   * the lease with the notes as its note.
   */
  router.post("/api/offices/:id/assignments", editFacilities, (req, res) => {
    const body = req.body || {};
    const leaseId = positiveInt(body.leaseId);
    if (leaseId) {
      const { lease, done, change } = leases.addOffices(leaseId, [{ officeId: idOf(req), sharePct: body.sharePct }], { ...scoped(req), by: staffName(req), companyId: body.companyId, effectiveDate: body.startDate, note: body.notes });
      const { office, assignment } = done[0];
      auditChange(req, lease, change);
      auditFrom(req, "office.assign", `${office.floorName}: ${office.name}`, `${assignment.companyName}${shareWords(assignment)} from ${assignment.startDate}${assignment.endDate ? ` to ${assignment.endDate}` : ""}; added to ${leaseName(lease)}`);
      return res.json({ ok: true, office, assignment, lease: { id: lease.id, reference: lease.reference }, change });
    }
    const { office, assignment } = facilities.assign(idOf(req), body, { ...scoped(req), by: staffName(req) });
    leases.adoptAssignments({ by: staffName(req) });
    auditFrom(req, "office.assign", `${office.floorName}: ${office.name}`, `${assignment.companyName}${shareWords(assignment)} from ${assignment.startDate}${assignment.endDate ? ` to ${assignment.endDate}` : ""}`);
    return res.json({ ok: true, office, assignment });
  });

  /**
   * Changes an assignment's dates, share or notes. In a lease of several rooms, new dates within
   * the lease's are a change to it (a room that leaves early, or joins late); dates outside them
   * move the room to a lease of its own, which the lease it leaves notes as a change too.
   */
  router.put("/api/office-assignments/:id", editFacilities, (req, res) => {
    const by = staffName(req);
    const held = leases.leaseOfAssignment(idOf(req));
    const before = facilities.getAssignment(idOf(req), scoped(req));
    const lease = held?.leaseId ? leases.get(held.leaseId) : null;
    const start = req.body?.startDate !== undefined ? req.body.startDate : before?.startDate;
    const end = req.body?.endDate !== undefined ? req.body.endDate || null : before?.endDate ?? null;
    const changesDates = before && (start !== before.startDate || end !== before.endDate);
    // One of several rooms in the lease (not counting those that have left it).
    const several = lease && changesDates && lease.offices.length > 1 && lease.offices.some((o) => o.assignmentId === before.id);
    const within = several && start >= lease.startDate && (lease.endDate ? Boolean(end) && end <= lease.endDate : true);
    const splitting = several && !within;
    if (splitting) leases.mayLeave(held.leaseId);
    // The first day the lease's rent differs: the day after a new last day, else the new first day.
    const rentDate = within ? (end !== before.endDate && end ? shiftDay(end, 1) : start !== before.startDate ? (start < before.startDate ? start : before.startDate) : null) : null;
    const rentBefore = within && rentDate ? leases.monthlyAt(lease.id, rentDate) : lease?.currentMonthly ?? null;
    const { office, assignment } = facilities.updateAssignment(idOf(req), req.body || {}, { ...scoped(req), by });
    const dates = (a) => `${dayWords(a.startDate)} to ${a.endDate ? dayWords(a.endDate) : "the lease's end"}`;
    if (splitting) {
      leases.leave(assignment.id, { by });
      const change = leases.noteChange(lease.id, { kind: "room_removed", summary: `${office.name} (${office.floorName}) left for a lease of its own, with dates outside this one's (${dayWords(assignment.startDate)} to ${assignment.endDate ? dayWords(assignment.endDate) : "no end date"})`, before: rentBefore, after: leases.get(lease.id)?.currentMonthly ?? null, by });
      auditChange(req, lease, change);
    } else if (within) {
      const left = end !== before.endDate && end && start === before.startDate;
      const change = leases.noteChange(lease.id, left
        ? { kind: "room_removed", effectiveDate: rentDate, summary: `Removed ${office.name} (${office.floorName}); its last day is ${dayWords(end)}`, before: rentBefore, after: leases.monthlyAt(lease.id, rentDate), by }
        : { kind: "room_dates", effectiveDate: rentDate, summary: `${office.name} (${office.floorName}) is in the lease ${dates(assignment)}; it was ${dates(before)}`, before: rentBefore, after: leases.monthlyAt(lease.id, rentDate), by });
      auditChange(req, lease, change);
    } else if (held?.leaseId) {
      leases.syncAfterAssignment(assignment.id, held.leaseId);
    }
    auditFrom(req, "office.assignment_update", `${office.floorName}: ${office.name}`, `${assignment.companyName}${shareWords(assignment)}: ${assignment.startDate} to ${assignment.endDate || "no end date"}`);
    res.json({ ok: true, office, assignment });
  });

  /** Removes an assignment made by mistake. A lease that had other rooms goes on without it, and notes it as a change. */
  router.delete("/api/office-assignments/:id", editFacilities, (req, res) => {
    const held = leases.leaseOfAssignment(idOf(req));
    const lease = held?.leaseId ? leases.get(held.leaseId) : null;
    const { office, assignment } = facilities.removeAssignment(idOf(req), scoped(req));
    if (held?.leaseId) leases.syncAfterAssignment(assignment.id, held.leaseId);
    const still = lease ? leases.get(lease.id) : null;
    if (still && lease.offices.length + lease.formerOffices.length > 1) {
      auditChange(req, lease, leases.noteChange(lease.id, { kind: "room_removed", summary: `${office.name} (${office.floorName}) taken off the lease altogether: its assignment (${dayWords(assignment.startDate)} to ${assignment.endDate ? dayWords(assignment.endDate) : "no end date"}) was removed`, before: lease.currentMonthly, after: still.currentMonthly, by: staffName(req) }));
    }
    auditFrom(req, "office.assignment_remove", `${office.floorName}: ${office.name}`, `${assignment.companyName}: ${assignment.startDate} to ${assignment.endDate || "no end date"}`);
    res.json({ ok: true, office });
  });

  // --- room types and classifications ---------------------------------------------------------

  router.get("/api/facilities/room-kinds", readFacilities, (req, res) => {
    res.json(facilities.roomKinds());
  });

  router.post("/api/facilities/room-types", editFacilities, (req, res) => {
    const type = facilities.createRoomType(req.body || {});
    auditFrom(req, "room_type.add", type.name, `${type.color}${type.assignable ? ", assigned to companies" : ", shared"}`);
    res.json({ ok: true, type });
  });

  router.put("/api/facilities/room-types/:id", editFacilities, (req, res) => {
    const type = facilities.updateRoomType(idOf(req), req.body || {});
    auditFrom(req, "room_type.update", type.name, `${type.color}${type.assignable ? ", assigned to companies" : ", shared"}`);
    res.json({ ok: true, type });
  });

  router.delete("/api/facilities/room-types/:id", editFacilities, (req, res) => {
    const type = facilities.removeRoomType(idOf(req));
    auditFrom(req, "room_type.remove", type.name);
    res.json({ ok: true });
  });

  router.post("/api/facilities/room-classes", editFacilities, (req, res) => {
    const kind = facilities.createRoomClass(req.body || {});
    auditFrom(req, "room_class.add", kind.name, kind.color);
    res.json({ ok: true, classification: kind });
  });

  router.put("/api/facilities/room-classes/:id", editFacilities, (req, res) => {
    const kind = facilities.updateRoomClass(idOf(req), req.body || {});
    auditFrom(req, "room_class.update", kind.name, kind.color);
    res.json({ ok: true, classification: kind });
  });

  router.delete("/api/facilities/room-classes/:id", editFacilities, (req, res) => {
    const kind = facilities.removeRoomClass(idOf(req));
    auditFrom(req, "room_class.remove", kind.name);
    res.json({ ok: true });
  });

  router.put("/api/facilities/unclassified-color", editFacilities, (req, res) => {
    const color = facilities.setUnclassifiedColor(req.body?.color);
    auditFrom(req, "room_class.update", "Unclassified", color);
    res.json({ ok: true, color });
  });

  /** A company's color on the plans colored by tenant: { color: "#RRGGBB" }, or null for the one given out. */
  router.put("/api/facilities/company-colors/:id", editFacilities, (req, res) => {
    const company = directory.getCompany(idOf(req), { sites: req.ctx.sites });
    if (!company) throw fail(404, "No such company, or not at your sites.");
    const color = facilities.setCompanyColor(company.id, req.body?.color);
    auditFrom(req, "facilities.company_color", company.name, color || "automatic");
    res.json({ ok: true, color });
  });

  // --- rates and companies --------------------------------------------------------------------

  router.get("/api/facilities/rates", readFacilities, (req, res) => {
    res.json(facilities.rates(scoped(req)));
  });

  router.put("/api/facilities/site-rates/:id", editFacilities, (req, res) => {
    const siteId = siteParam(req, req.params.id);
    if (!siteId) throw fail(404, "No such site.");
    const rates = facilities.setSiteRates(siteId, req.body);
    auditFrom(req, "facilities.site_rate", sites.get(siteId)?.name || String(siteId), facilities.rateWords(rates));
    res.json({ ok: true, rates });
  });

  router.put("/api/facilities/company-rates/:id", editFacilities, (req, res) => {
    const company = directory.getCompany(idOf(req), { sites: req.ctx.sites });
    if (!company) throw fail(404, "No such company, or not at your sites.");
    const rates = facilities.setCompanyRates(company.id, req.body);
    auditFrom(req, "facilities.company_rate", company.name, facilities.rateWords(rates));
    res.json({ ok: true, rates });
  });

  /**
   * Assigns several offices to a company for the same dates (all or none): { officeIds, startDate,
   * endDate, notes, shares: { officeId: percentage } }, which makes one lease for them. With
   * { leaseId } they join that lease of the company's instead, from startDate to its end, as one change.
   */
  router.post("/api/companies/:id/offices", editFacilities, (req, res) => {
    const company = directory.getCompany(idOf(req), { sites: req.ctx.sites });
    if (!company) throw fail(404, "No such company, or not at your sites.");
    const leaseId = positiveInt(req.body?.leaseId);
    if (leaseId) {
      const ids = [...new Set((Array.isArray(req.body?.officeIds) ? req.body.officeIds : []).map(Number))];
      const { lease, done: added, change } = leases.addOffices(leaseId, ids.map((officeId) => ({ officeId, sharePct: req.body?.shares?.[officeId] })), { ...scoped(req), by: staffName(req), companyId: company.id, effectiveDate: req.body?.startDate, note: req.body?.notes });
      auditChange(req, lease, change);
      auditFrom(req, "office.assign", company.name, `${added.map((d) => `${d.office.floorName}: ${d.office.name}`).join(", ")} from ${change.effectiveDate}${lease.endDate ? ` to ${lease.endDate}` : ""}; added to ${leaseName(lease)}`);
      return res.json({ ok: true, assigned: added.length, lease: { id: lease.id, reference: lease.reference }, change });
    }
    const done = facilities.assignMany(company.id, req.body?.officeIds, req.body || {}, { ...scoped(req), by: staffName(req) });
    leases.adoptAssignments({ by: staffName(req) });
    const first = done[0].assignment;
    auditFrom(req, "office.assign", company.name, `${done.map((d) => `${d.office.floorName}: ${d.office.name}`).join(", ")} from ${first.startDate}${first.endDate ? ` to ${first.endDate}` : ""}`);
    return res.json({ ok: true, assigned: done.length });
  });

  /** A company's offices (now, later and before), its own rate, and what it pays a month now. */
  router.get("/api/companies/:id/facilities", readFacilities, (req, res) => {
    const company = directory.getCompany(idOf(req), { sites: req.ctx.sites });
    if (!company) throw fail(404, "No such company, or not at your sites.");
    res.json(facilities.forCompany(company.id, scoped(req)));
  });

  return router;
}

module.exports = { createFacilityRoutes };

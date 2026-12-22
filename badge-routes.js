/**
 * Staff routes for badges (who holds which, assigning and taking back), the clearance
 * levels (administrators), and visitor events (expected guests).
 * Mounted after the sign-in check, so req.user and req.ctx are set.
 *
 * Badges need the role's badge access (read to look, edit to add, assign and take back);
 * events need visitor access. Assigning checks the holder is someone the caller can see,
 * and badges.js refuses anyone the badge's type or clearance level doesn't allow.
 *
 * Clearance level names (and ids) go only to roles that see clearance levels (Settings >
 * Roles). Everyone gets each badge's template image instead (badge-templates.js), and the
 * others choose a cleared badge's level by its image.
 */
const express = require("express");
const { TYPES, TYPE_LABELS, STATUSES } = require("./badges");
const { kindFor, KINDS, KIND_LABELS } = require("./badge-templates");
const { normalizeValue } = require("./fields");
const { UNCLEARED } = require("./clearance");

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

function createBadgeRoutes({ access, badges, allotments, clearance, templates, events, visitors, directory, fields, admin, auditFrom, transaction = (fn) => fn() }) {
  const router = express.Router();
  const staffName = (req) => req.user?.displayName || req.user?.username || null;

  const need = (test, message) => (req, res, next) => (test(req.ctx) ? next() : res.status(403).json({ error: message }));
  const readBadges = need(access.canReadBadges, "This account can't see badges.");
  const editBadges = need(access.canEditBadges, "This account can't give badges out or take them back.");
  const manageBadges = need(access.canManageBadges, "Only Security adds, changes and removes badges.");
  const readVisitors = need(access.canReadVisitors, "This account can't see visitors.");
  const editVisitors = need(access.canEditVisitors, "This account can't change visitors.");
  const correctVisits = need(access.canCorrectVisits, "This account can't correct visits.");

  function siteParam(req, value) {
    const siteId = positiveInt(value);
    if (siteId && !access.siteVisible(req.ctx, siteId)) throw fail(403, "This account can't see that site.");
    return siteId;
  }

  /** The holder, if the caller can see them (people through the directory's site limits). */
  function visibleHolder(req, kind, id) {
    if (kind === "person") return directory.getPerson(id, { sites: req.ctx.sites });
    if (kind === "visitor") return visitors.get(id, { sites: req.ctx.sites });
    throw fail(400, "A badge goes to a person or a visitor.");
  }

  // --- what the caller may know of clearance levels ------------------------------------------

  const seesLevels = (req) => access.canSeeClearances(req.ctx);

  /**
   * A badge as the caller may see it: with its template image, its level only for those who
   * see levels, and the custom fields its role sees. `values` (Map id -> Map) when the caller
   * already read them for a list.
   */
  function badgeOut(req, b, values = null) {
    if (!b) return b;
    // cleared says only whether it carries a level (else it is Uncleared), which everyone may know.
    const out = { ...b, cleared: Boolean(b.clearanceLevelId), template: templates.refFor(b.type, b.clearanceLevelId) };
    if (!seesLevels(req)) {
      delete out.clearanceLevelId;
      delete out.clearanceLevelName;
    }
    const own = (values || fields.valuesFor("badge", [b.id])).get(b.id) || new Map();
    out.custom = access.project(req.ctx, "badge", { id: b.id, values: own }, access.fieldsFor(req.ctx, "badge", { recordId: b.id })).custom;
    return out;
  }

  /** A list of badges as the caller may see them, their custom values read at once. */
  const badgesOut = (req, list) => {
    const values = fields.valuesFor("badge", list.map((b) => b.id));
    return list.map((b) => badgeOut(req, b, values));
  };

  /**
   * The custom field values in a request body (`custom: { key: value }`), checked against what
   * the caller may change and normalized: Map(fieldId -> text or null). With `creating`,
   * required fields must be given. Throws before anything is saved.
   */
  function customValues(req, body, { recordId = null, creating = false } = {}) {
    const list = access.fieldsFor(req.ctx, "badge", { recordId });
    const out = new Map();
    for (const [def, value] of access.checkWrite(req.ctx, "badge", { custom: body.custom || {} }, list)) out.set(def.id, normalizeValue(def, value));
    if (creating) {
      for (const def of list.filter((f) => !f.builtIn && f.required && f.recordId === null)) {
        if (out.get(def.id) === undefined || out.get(def.id) === null) throw fail(400, `${def.label} is required.`);
      }
    }
    return out;
  }

  /**
   * A badge's level from a request body. Those who don't see level names choose it by its
   * template image (templateRef; empty, or the uncleared image, for Uncleared); a level id
   * from them is refused, other than null (Uncleared).
   */
  function levelInput(req, body, badgeType) {
    const out = { ...body };
    if (out.templateRef !== undefined) {
      const t = out.templateRef ? templates.byRef(out.templateRef) : null;
      if (out.templateRef && !t) throw fail(400, "Choose one of the badges' images.");
      if (t && t.kind !== kindFor(badgeType)) throw fail(400, "That image is for another kind of badge.");
      out.clearanceLevelId = t?.levelId || null;
      delete out.templateRef;
    } else if (out.clearanceLevelId !== undefined && out.clearanceLevelId !== null && !seesLevels(req)) {
      throw fail(403, "Choose a cleared badge's level by its image.");
    }
    return out;
  }

  // --- clearance levels ---------------------------------------------------------------------

  router.get("/api/clearance", (req, res) => {
    res.json({ levels: seesLevels(req) ? clearance.levels() : [], uncleared: UNCLEARED, badgeTypes: TYPES.map((t) => ({ value: t, label: TYPE_LABELS[t] })), badgeStatuses: STATUSES });
  });

  router.post("/api/clearance/levels", admin, (req, res) => {
    const level = clearance.createLevel(req.body || {});
    auditFrom(req, "clearance.level_add", level.name, `order ${level.rank}`);
    res.json({ ok: true, level });
  });

  router.put("/api/clearance/levels/:id", admin, (req, res) => {
    const level = clearance.updateLevel(positiveInt(req.params.id), req.body || {});
    auditFrom(req, "clearance.level_update", level.name, `order ${level.rank}`);
    res.json({ ok: true, level });
  });

  router.delete("/api/clearance/levels/:id", admin, (req, res) => {
    const level = clearance.removeLevel(positiveInt(req.params.id));
    auditFrom(req, "clearance.level_remove", level.name);
    res.json({ ok: true });
  });

  // --- badges ------------------------------------------------------------------------------

  /** Badge history rows as the caller may see them: the event a badge was lent for only to those who see visitor events. */
  const historyOut = (req, list) => (access.canReadVisitors(req.ctx) ? list : list.map(({ eventTitle, ...row }) => row));

  router.get("/api/badges", readBadges, (req, res) => {
    const found = badges.list({
      q: str(req.query.q),
      type: str(req.query.type),
      state: str(req.query.state),
      // "none" (Uncleared) for anyone; a level only for those who see levels.
      levelId: req.query.levelId === "none" ? "none" : seesLevels(req) ? positiveInt(req.query.levelId) : null,
      siteId: siteParam(req, req.query.site),
      sites: req.ctx.sites,
      limit: Math.min(positiveInt(req.query.limit, 200), 5000),
      offset: Math.max(0, Number(str(req.query.offset)) || 0)
    });
    res.json({ ...found, badges: badgesOut(req, found.badges) });
  });

  /**
   * The log of temporary badges: each time one was lent for the day, the latest first.
   * ?q, ?status (out, returned, lost, late), ?from and ?to (days, YYYY-MM-DD, by when it was
   * lent), ?site, ?limit, ?offset. Before /api/badges/:id, which would take "temporary-log" for an id.
   */
  router.get("/api/badges/temporary-log", readBadges, (req, res) => {
    const day = (value, name) => {
      const v = str(value, 20);
      if (!v) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(new Date(`${v}T00:00:00`).getTime())) throw fail(400, `"${name}" must be a date (YYYY-MM-DD).`);
      return new Date(`${v}T00:00:00`).getTime();
    };
    const to = day(req.query.to, "to");
    const status = str(req.query.status);
    const log = badges.temporaryLog({
      q: str(req.query.q),
      status: ["out", "returned", "lost", "late"].includes(status) ? status : null,
      from: day(req.query.from, "from"),
      // "to" is the last day included.
      to: to ? to + 86400000 : null,
      siteId: siteParam(req, req.query.site),
      sites: req.ctx.sites,
      limit: Math.min(positiveInt(req.query.limit, 100), 500),
      offset: Math.max(0, Number(str(req.query.offset)) || 0)
    });
    res.json({ ...log, entries: historyOut(req, log.entries) });
  });

  router.get("/api/badges/:id", readBadges, (req, res) => {
    const badge = badges.get(positiveInt(req.params.id), { sites: req.ctx.sites });
    if (!badge) throw fail(404, "No such badge.");
    res.json({ badge: badgeOut(req, badge), history: historyOut(req, badges.history(badge.id)) });
  });

  router.post("/api/badges", manageBadges, (req, res) => {
    const body = req.body || {};
    const values = customValues(req, body, { creating: true });
    const badge = badges.create(levelInput(req, body, body.type), { sites: req.ctx.sites });
    fields.writeValues(badge.id, values);
    auditFrom(req, "badge.add", badge.label, `${badge.type}; ${badge.clearanceLevelName || UNCLEARED}`);
    res.json({ ok: true, badge: badgeOut(req, badge) });
  });

  router.post("/api/badges/range", manageBadges, (req, res) => {
    const body = req.body || {};
    const values = customValues(req, body, { creating: true });
    const made = badges.createRange(levelInput(req, body, body.type), { sites: req.ctx.sites });
    transaction(() => { for (const b of made) fields.writeValues(b.id, values); });
    auditFrom(req, "badge.add", `${made.length} badges`, `${made[0]?.label} to ${made[made.length - 1]?.label}`);
    res.json({ ok: true, count: made.length, first: badgeOut(req, made[0]), last: badgeOut(req, made[made.length - 1]) });
  });

  router.put("/api/badges/:id", manageBadges, (req, res) => {
    const id = positiveInt(req.params.id);
    const existing = badges.get(id, { sites: req.ctx.sites });
    if (!existing) throw fail(404, "No such badge.");
    const body = req.body || {};
    const values = customValues(req, body, { recordId: id });
    const badge = badges.update(id, levelInput(req, body, body.type || existing.type), { sites: req.ctx.sites, security: access.isSecurity(req.ctx) });
    fields.writeValues(id, values);
    auditFrom(req, "badge.update", badge.label, `${[...Object.keys(body).filter((k) => k !== "custom"), ...Object.keys(body.custom || {}).map((k) => `custom.${k}`)].join(", ")}${heldRelevel(existing, badge)}`);
    res.json({ ok: true, badge: badgeOut(req, badge) });
  });

  router.delete("/api/badges/:id", manageBadges, (req, res) => {
    const badge = badges.remove(positiveInt(req.params.id), { sites: req.ctx.sites });
    fields.forgetRecord("badge", badge.id);
    auditFrom(req, "badge.remove", badge.label);
    res.json({ ok: true });
  });

  /** For the audit log: a clearance level changed while someone held the badge, with both levels and who. */
  function heldRelevel(before, after) {
    if (!before.holder || before.clearanceLevelId === after.clearanceLevelId) return "";
    return `; clearance level ${before.clearanceLevelName || "Uncleared"} to ${after.clearanceLevelName || "Uncleared"} while held by ${before.holder.name}`;
  }

  // --- several badges at once (Security) ---------------------------------------------------------

  function badgeIds(body) {
    const ids = [...new Set((Array.isArray(body?.ids) ? body.ids : []).map(Number))].filter((n) => Number.isInteger(n) && n > 0);
    if (!ids.length) throw fail(400, "Choose at least one badge.");
    if (ids.length > 1000) throw fail(400, "At most 1,000 badges at once.");
    return ids;
  }

  /** Runs `fn` for each badge in one transaction: if any fails, none changes, and each problem is named. */
  function allOrNothing(ids, fn) {
    const errors = [];
    let done = 0;
    try {
      transaction(() => {
        for (const id of ids) {
          try {
            fn(id);
            done += 1;
          } catch (error) {
            const number = badges.get(id)?.label;
            errors.push(`${number ? `Badge ${number}` : `Badge ${id}`}: ${error.message}`);
          }
        }
        if (errors.length) throw fail(400, "rollback");
      });
    } catch (error) {
      if (!errors.length) throw error;
      throw fail(409, `Nothing was changed. ${errors.length} of them ${errors.length === 1 ? "has" : "have"} a problem:\n${errors.slice(0, 10).join("\n")}${errors.length > 10 ? `\n...and ${errors.length - 10} more.` : ""}`);
    }
    return done;
  }

  const BULK_KEYS = ["facilityCode", "type", "clearanceLevelId", "expiresOn", "templateRef", "siteIds", "temporary", "status", "notes"];

  /**
   * Changes the same things on several badges: their facility code, move them to another type
   * (visitor, tenant, personnel), clearance level, the sites they are valid at, temporary, expiry date, status, notes.
   * A badge that is out can't change its type or temporary flag; its level only for the
   * Security role, while a person (not a visitor) holds it.
   */
  router.post("/api/badges/bulk", manageBadges, (req, res) => {
    const ids = badgeIds(req.body);
    const patch = req.body?.patch && typeof req.body.patch === "object" ? req.body.patch : {};
    const input = Object.fromEntries(BULK_KEYS.filter((k) => patch[k] !== undefined).map((k) => [k, patch[k]]));
    const hasCustom = patch.custom && typeof patch.custom === "object" && Object.keys(patch.custom).length > 0;
    if (!Object.keys(input).length && !hasCustom) throw fail(400, "Choose what to change.");
    const values = hasCustom ? customValues(req, { custom: patch.custom }) : new Map();
    const releveled = [];
    const done = allOrNothing(ids, (id) => {
      const badge = badges.get(id, { sites: req.ctx.sites });
      if (!badge) throw fail(404, "no such badge, or not at your sites.");
      if (Object.keys(input).length) {
        const after = badges.update(id, levelInput(req, input, input.type || badge.type), { sites: req.ctx.sites, security: access.isSecurity(req.ctx) });
        const note = heldRelevel(badge, after);
        if (note) releveled.push([after.label, note.slice(2)]);
      }
      if (values.size) fields.writeValues(id, values);
    });
    // One entry for each badge whose level changed while someone held it, beside the one for them all.
    for (const [label, note] of releveled) auditFrom(req, "badge.update", label, note);
    auditFrom(req, "badge.bulk_update", `${done} badges`, [...Object.keys(input), ...Object.keys(hasCustom ? patch.custom : {}).map((k) => `custom.${k}`)].join(", "));
    res.json({ ok: true, updated: done });
  });

  router.post("/api/badges/bulk-delete", manageBadges, (req, res) => {
    const ids = badgeIds(req.body);
    const numbers = [];
    const done = allOrNothing(ids, (id) => { numbers.push(badges.remove(id, { sites: req.ctx.sites }).label); fields.forgetRecord("badge", id); });
    auditFrom(req, "badge.remove", `${done} badges`, numbers.slice(0, 50).join(", "));
    res.json({ ok: true, deleted: done });
  });

  /** "Tom Tech", "Tom Tech and Rhea Regular", "Tom Tech, Rhea Regular and 2 others". */
  const namesText = (list) => {
    const names = list.map((x) => x.name);
    if (names.length <= 2) return names.join(" and ");
    return names.length === 3 ? `${names[0]}, ${names[1]} and ${names[2]}` : `${names[0]}, ${names[1]} and ${names.length - 2} others`;
  };

  /**
   * Whose a badge on offer is, when it is kept for visitors and whoever it is offered to isn't
   * one of them (their names), else null. It can be given all the same: lists say so, and the
   * audit log notes it.
   */
  const keptForOther = (b, kind, id) => (b.reservedFor.length && !(kind === "visitor" && b.reservedFor.some((x) => x.id === id)) ? namesText(b.reservedFor) : null);

  /** For the audit log, when a badge kept for a visitor went to someone else: "; reserved for Tom Tech". */
  const reservedNote = (badge, kind, holderId) => (keptForOther(badge, kind, holderId) ? `; reserved for ${keptForOther(badge, kind, holderId)}` : "");

  router.post("/api/badges/:id/assign", editBadges, (req, res) => {
    const body = req.body || {};
    const holderId = positiveInt(body.holderId);
    if (!visibleHolder(req, body.kind, holderId)) throw fail(404, "No such person or visitor.");
    // A tenant badge past what the company may hold is an extra one, paid for: asked first, then charged.
    const before = badges.get(positiveInt(req.params.id), { sites: req.ctx.sites });
    const extra = before && allotments ? allotments.extraNeeded(before, body.kind, holderId) : null;
    if (extra && body.chargeExtra !== true) {
      return res.status(409).json({
        error: `${extra.companyName} holds all ${extra.allowed} of the tenant badges it may have; another is an extra badge${extra.price ? `, charged $${extra.price.toFixed(2)}` : ""}.`,
        code: "badge_allotment",
        allotment: { companyId: extra.companyId, companyName: extra.companyName, allowed: extra.allowed, held: extra.held, price: extra.price }
      });
    }
    let badge;
    let paid = null;
    transaction(() => {
      badge = badges.assign(positiveInt(req.params.id), { kind: body.kind, holderId, visitId: positiveInt(body.visitId), replacesBadgeId: positiveInt(body.replacesBadgeId) }, { by: staffName(req), sites: req.ctx.sites, levelNames: seesLevels(req) });
      if (extra) paid = allotments.recordPaid(extra.companyId, { badgeLabel: badge.label, holderName: badge.holder.name }, { by: staffName(req) });
    });
    if (paid) auditFrom(req, "badge.extra", extra.companyName, `badge ${badge.label} for ${badge.holder.name}; now ${paid.allotment.allowed} allowed${paid.charge ? `, charged $${paid.charge.amount.toFixed(2)}` : ""}`);
    auditFrom(req, "badge.assign", badge.label, `to ${badge.holder.name}${badge.holder.company ? ` (${badge.holder.company})` : ""}${reservedNote(badge, body.kind, holderId)}${badge.holder.temporary ? `; lent for the day${badge.holder.replacesNumber ? `, in place of ${badge.holder.replacesNumber}` : ""}, due back ${new Date(badge.holder.dueAt).toISOString()}` : ""}`);
    return res.json({ ok: true, badge: badgeOut(req, badge) });
  });

  router.post("/api/badges/:id/return", editBadges, (req, res) => {
    let badge;
    let from;
    transaction(() => {
      // { leftVisitId }: the visit its visitor left, entered after the fact; the badge is back as of then.
      ({ badge, from } = badges.takeBack(positiveInt(req.params.id), { outcome: req.body?.outcome || "returned", note: req.body?.note, leftVisitId: positiveInt(req.body?.leftVisitId) }, { by: staffName(req), sites: req.ctx.sites }));
      // A lost tenant badge still counts against its company's allotment.
      if (req.body?.outcome === "lost" && allotments) allotments.recordLost(badge, from, { by: staffName(req) });
    });
    auditFrom(req, req.body?.outcome === "lost" ? "badge.lost" : "badge.return", badge.label, `from ${from.name}`);
    res.json({ ok: true, badge: badgeOut(req, badge) });
  });

  // --- tenant badge allotments (badge-allotments.js) -------------------------------------------------

  const seesAllotments = need((ctx) => access.canReadBadges(ctx) || access.canReadFacilities(ctx) || access.canReadFinance(ctx), "This account can't see badge allotments.");
  const adjustAllotments = need(access.canEditCharges, "Only those who change facilities or keep the books adjust badge allotments.");

  function allotmentCompany(req) {
    const company = directory.getCompany(positiveInt(req.params.id), { sites: req.ctx.sites });
    if (!company) throw fail(404, "No such company, or not at your sites.");
    return company;
  }

  /** The tenant badges a company may hold, why, how many it holds now, and its ledger. */
  router.get("/api/companies/:id/badge-allotment", seesAllotments, (req, res) => {
    res.json({ allotment: allotments.summary(allotmentCompany(req).id, { entries: true }) });
  });

  /** Adds badges to (or takes them from) what a company may hold: { quantity, note }. */
  router.post("/api/companies/:id/badge-allotment", adjustAllotments, (req, res) => {
    const company = allotmentCompany(req);
    const allotment = allotments.adjust(company.id, req.body || {}, { by: staffName(req) });
    auditFrom(req, "badge.allotment", company.name, `${Number(req.body.quantity) > 0 ? "+" : ""}${Number(req.body.quantity)}: ${String(req.body.note).slice(0, 200)}; now ${allotment.allowed} allowed`);
    res.json({ ok: true, allotment });
  });

  /** A person's or visitor's badges, and (for those who may assign) the ones they could be given. */
  router.get("/api/badge-holders/:kind/:id", readBadges, (req, res) => {
    const kind = req.params.kind;
    const id = positiveInt(req.params.id);
    if (!visibleHolder(req, kind, id)) throw fail(404, "No such person or visitor.");
    const held = historyOut(req, badges.forHolder(kind, id));
    const short = (b) => {
      const out = badgeOut(req, b);
      return { id: out.id, number: out.number, facilityCode: out.facilityCode, label: out.label, type: out.type, cleared: out.cleared, clearanceLevelName: out.clearanceLevelName, template: out.template, sites: out.sites, reservedFor: keptForOther(b, kind, id) };
    };
    const canGive = access.canEditBadges(req.ctx);
    // ?site= offers only badges valid at that site (where they are checking in).
    const atSite = siteParam(req, req.query.site);
    const validThere = (b) => !atSite || !b.sites.length || b.sites.some((s) => s.id === atSite);
    const available = canGive ? badges.availableFor(kind, id, { sites: req.ctx.sites }).filter(validThere) : [];
    const best = suggestedFor(kind, id, available);
    const imageOf = (badgeId) => { const b = badges.get(badgeId); return b ? templates.refFor(b.type, b.clearanceLevelId) : null; };
    // The visitor badges kept for a visitor, in the order reserved: each with its image, who has
    // it now, and the other visitors it is kept for.
    const reserved = kind === "visitor" ? (visitors.get(id)?.reservedBadges || []).map((r) => {
      const b = badges.get(r.id);
      return { ...r, template: b ? templates.refFor(b.type, b.clearanceLevelId) : null, sharedWith: b ? b.reservedFor.filter((x) => x.id !== id).map((x) => x.name) : [] };
    }) : [];
    res.json({
      current: held.filter((a) => !a.returnedAt).map((a) => ({ ...a, template: imageOf(a.badgeId) })),
      reserved,
      past: held.filter((a) => a.returnedAt),
      available: available.map(short),
      // Badges they could borrow for the day (a person): the temporary stock of their kind, then visitor badges.
      temporary: canGive && kind === "person" ? badges.availableFor(kind, id, { sites: req.ctx.sites, temporary: true }).map(short) : [],
      suggested: best.ref,
      uncleared: best.uncleared
    });
  });

  /**
   * The image of the badge to hand over, shown large to whoever gives badges out. A visitor
   * gets the visitor badge of their own kind, whatever is free: the uncleared one while their
   * clearance doesn't count (none on record, not validated by Security, due a re-check, or
   * expired), else the one at the level Security validated (with no image set for that level,
   * the highest one on offer, which is weighted the same). A person gets the highest badge on
   * offer they may hold (uncleared ones rank lowest). A blocked visitor gets none.
   * { ref (null when no image is set for that kind), uncleared, kind (what they get, in words
   * the page captions it with: null for none, else { cleared, level: its name, levelId, rank }) }.
   */
  function suggestedFor(kind, id, available) {
    const h = kind === "visitor" ? badges.holder(kind, id) : null;
    // A blocked visitor gets no badge at all.
    if (h?.blocked) return { ref: null, uncleared: false, kind: null };
    const own = h ? clearance.effectiveLevel(h) : null;
    if (h && !own) return { ref: templates.refFor("visitor", null), uncleared: true, kind: { cleared: false, level: null, levelId: null, rank: null } };
    const rank = new Map(clearance.levels().map((l) => [l.id, l.rank]));
    const best = available.reduce((top, b) => (!top || (rank.get(b.clearanceLevelId) ?? -1) > (rank.get(top.clearanceLevelId) ?? -1) ? b : top), null);
    // A visitor: the badge at their own level, even with none of them free.
    if (h) return { ref: templates.refFor("visitor", own.id) ?? (best ? templates.refFor(best.type, best.clearanceLevelId) : null), uncleared: false, kind: { cleared: true, level: own.name, levelId: own.id, rank: own.rank } };
    return { ref: best ? templates.refFor(best.type, best.clearanceLevelId) : null, uncleared: false, kind: null };
  }

  // --- the badge step of checking a visitor in ---------------------------------------------------

  const giveVisitorBadges = need((ctx) => access.canReadVisitors(ctx) && access.canEditBadges(ctx), "This account can't give badges out.");

  /** An open visit at the badge step (its ID checked, no badge yet), that the caller can see. */
  function visitForBadge(req) {
    const visit = visitors.getVisit(positiveInt(req.params.id), { sites: req.ctx.sites });
    if (!visit || visit.checkedOutAt) throw fail(404, "No such visit in the building.");
    const name = `${visit.visitor.firstName} ${visit.visitor.lastName}`;
    if (visit.checkinStage === "id") throw fail(409, `Check ${name}'s ID first.`);
    if (visit.checkinStage !== "badge") throw fail(409, `${name}'s check-in is finished; give badges from the Badges page.`);
    return visit;
  }

  const validAtSite = (b, siteId) => !b.sites.length || b.sites.some((s) => s.id === siteId);

  /**
   * What to hand a visitor at check-in: the badges kept for them (picked for the event they are
   * expected at, then those reserved on their record), each with why it can't be given, if so,
   * and the one of them to hand over; any badge they hold already; the visitor badges valid
   * at the site they may be given instead (available); and the rest of the visitor badges of
   * their kind there (unavailable), each with why it can't be given: with someone, lost,
   * retired or expired. The desk sees the whole stock, and what became of the one it looks for.
   */
  router.get("/api/visits/:id/badge-plan", giveVisitorBadges, (req, res) => {
    const visit = visitForBadge(req);
    const visitor = visitors.get(visit.visitor.id);
    const short = (b) => {
      const out = badgeOut(req, b);
      return { id: out.id, number: out.number, facilityCode: out.facilityCode, label: out.label, type: out.type, cleared: out.cleared, clearanceLevelName: out.clearanceLevelName, template: out.template, sites: out.sites, reservedFor: keptForOther(b, "visitor", visitor.id) };
    };
    // Kept for them: the badge picked for the event they're expected at, then those reserved on
    // their record, in order. Each says why it can't be handed over, if so.
    const picked = events.badgeForVisit(visit.id);
    const h = badges.holder("visitor", visitor.id);
    const kept = [...(picked ? [{ id: picked.id, source: "event", eventTitle: picked.eventTitle }] : []),
      ...visitor.reservedBadges.filter((r) => r.id !== picked?.id).map((r) => ({ id: r.id, source: "reserved" }))].map((k) => {
      const b = badges.get(k.id);
      if (!b) return null;
      const heldByThem = Boolean(b.holder && b.holder.kind === "visitor" && b.holder.id === visitor.id);
      const why = heldByThem ? null
        : b.holder ? `It's with ${b.holder.name}.`
          : !validAtSite(b, visit.siteId) ? `It isn't valid at ${visit.siteName}.`
            : badges.refusal(b, h, { levelNames: seesLevels(req) });
      return { ...short(b), source: k.source, eventTitle: k.eventTitle || null, heldByThem, problem: why || null };
    }).filter(Boolean);
    // The one to hand over: one they have already, else the first that can be given; with none
    // that can, the first, with why not (the desk then issues another).
    const assigned = kept.find((k) => k.heldByThem) || kept.find((k) => !k.problem) || kept[0] || null;
    const holding = badges.forHolder("visitor", visitor.id).filter((a) => !a.returnedAt).map((a) => ({ id: a.badgeId, number: a.badgeNumber, label: a.badgeLabel }));
    const available = badges.availableFor("visitor", visitor.id, { sites: req.ctx.sites }).filter((x) => validAtSite(x, visit.siteId));
    const best = suggestedFor("visitor", visitor.id, available);
    // The rest of their kind: the visitor badges weighted as their own clearance, whichever level
    // of that weighting each is at (not the temporary stock, which is for people).
    const free = new Set(available.map((b) => b.id));
    const whyNot = (b) => (b.holder ? (b.holder.kind === "visitor" && b.holder.id === visitor.id ? "They have it" : `With ${b.holder.name}`)
      : b.status !== "active" ? b.status.replace(/^./, (c) => c.toUpperCase())
        : b.expired ? `Expired ${b.expiresOn}` : "Not available");
    const unavailable = best.kind
      ? badges.list({ type: "visitor", ...(best.kind.cleared ? { levelRank: best.kind.rank } : { levelId: "none" }), siteId: visit.siteId, sites: req.ctx.sites, temporary: false, limit: 5000 }).badges
        .filter((b) => !free.has(b.id)).map((b) => ({ ...short(b), unavailable: whyNot(b) }))
      : [];
    res.json({
      visit: { id: visit.id, siteId: visit.siteId, siteName: visit.siteName, stage: visit.checkinStage },
      assigned,
      // Every badge kept for them, the one to hand over among them.
      kept,
      holding,
      available: available.map(short),
      unavailable,
      suggested: best.ref,
      // The kind of badge they get, for the image's caption: null (none, they're blocked), else whether
      // it is a cleared one, with the level's name for those who see level names.
      kind: best.kind && { cleared: best.kind.cleared, levelName: seesLevels(req) ? best.kind.level : null },
      // Their clearance doesn't count yet: an uncleared visitor badge is the one to give.
      uncleared: best.uncleared
    });
  });

  /**
   * Gives a visitor past the ID step their badge: { badgeId }, or { number, facilityCode } as
   * typed (the code may be left out when the number is unique, or written in: "101-12345"). It must
   * be an active visitor badge valid at the site that they may hold. A badge they hold already
   * is confirmed rather than given again. Their check-in is then done.
   */
  /** The badge a request names: { badgeId }, or { number, facilityCode } as typed (one badge, or refused). */
  function badgeIdFrom(body) {
    const badgeId = positiveInt(body.badgeId);
    if (badgeId) return badgeId;
    const number = str(body.number, 60);
    if (!number || !number.trim()) throw fail(400, "Enter the badge number.");
    const code = str(body.facilityCode, 10);
    const found = badges.findByNumber(number, { facilityCode: code });
    const typed = code ? `${code.trim()}-${number.trim()}` : number.trim();
    if (!found.length) throw fail(404, `There's no badge ${typed}. Check the number${code ? " and facility code" : ""} on the badge.`);
    if (found.length > 1) throw fail(409, `More than one badge is numbered ${number.trim()}: ${found.map((b) => b.label).join(", ")}. Enter its facility code too.`);
    return found[0].id;
  }

  router.post("/api/visits/:id/badge", giveVisitorBadges, (req, res) => {
    const visit = visitForBadge(req);
    const body = req.body || {};
    const badgeId = badgeIdFrom(body);
    const badge = badges.get(badgeId, { sites: req.ctx.sites });
    if (!badge) throw fail(404, "There's no such badge at your sites.");
    if (badge.type !== "visitor") throw fail(400, `Badge ${badge.label} is a ${TYPE_LABELS[badge.type].toLowerCase()} badge; visitors get visitor badges.`);
    if (!validAtSite(badge, visit.siteId)) throw fail(400, `Badge ${badge.label} isn't valid at ${visit.siteName}.`);
    const name = `${visit.visitor.firstName} ${visit.visitor.lastName}`;
    if (badge.holder && badge.holder.kind === "visitor" && badge.holder.id === visit.visitor.id) {
      // A badge they kept from an earlier visit is checked as a new one would be: their clearance
      // may have lapsed since (visitors are re-validated), and then it no longer covers the badge.
      const lapsed = badges.clearanceRefusal(badge, badges.holder("visitor", visit.visitor.id), { levelNames: seesLevels(req) });
      if (lapsed) throw fail(409, `${lapsed} Take the badge back and give another.`);
      visitors.setStage(visit.id, "done");
      auditFrom(req, "visit.badge_confirmed", name, `badge ${badge.label}, held already`);
      return res.json({ ok: true, badge: badgeOut(req, badge), already: true });
    }
    const given = badges.assign(badge.id, { kind: "visitor", holderId: visit.visitor.id, visitId: visit.id }, { by: staffName(req), sites: req.ctx.sites, levelNames: seesLevels(req) });
    auditFrom(req, "badge.assign", given.label, `to ${given.holder.name}${given.holder.company ? ` (${given.holder.company})` : ""}; at check-in${reservedNote(given, "visitor", visit.visitor.id)}`);
    return res.json({ ok: true, badge: badgeOut(req, given), already: false });
  });

  /**
   * The badge a visitor had on a visit, when it wasn't recorded at the time ({ number,
   * facilityCode } or { badgeId }): for a visit that has ended, recorded for its time; for one
   * still open, given to them now.
   */
  router.post("/api/visits/:id/badge-record", giveVisitorBadges, correctVisits, (req, res) => {
    const visit = visitors.getVisit(positiveInt(req.params.id), { sites: req.ctx.sites });
    if (!visit) throw fail(404, "No such visit.");
    const badge = badges.get(badgeIdFrom(req.body || {}), { sites: req.ctx.sites });
    if (!badge) throw fail(404, "There's no such badge at your sites.");
    if (badge.type !== "visitor") throw fail(400, `Badge ${badge.label} is a ${TYPE_LABELS[badge.type].toLowerCase()} badge; visitors get visitor badges.`);
    if (!validAtSite(badge, visit.siteId)) throw fail(400, `Badge ${badge.label} isn't valid at ${visit.siteName}.`);
    const name = `${visit.visitor.firstName} ${visit.visitor.lastName}`;
    // A badge entered on a visit after the fact, or its number corrected, changes the entry: it says why ({ reason }).
    const reason = String(req.body?.reason ?? "").trim().replace(/\s+/g, " ").slice(0, 500);
    if (reason.length < 5) throw fail(400, "Give the reason for the change.");
    // The badge is on record with an earlier visitor after they left (refused with code "badge_back_later"):
    // { backWhenLeft: true } says it was back when they left, and its return moves to then.
    const backWhenLeft = req.body?.backWhenLeft === true;
    const returnMoved = (moved) => {
      if (moved) auditFrom(req, "badge.return_corrected", badge.label, `back from ${moved.holder}: ${moved.from ? new Date(moved.from).toISOString() : "still out"} -> ${new Date(moved.to).toISOString()}, when they left by the visit log; said while entering it for ${name}'s visit ${visit.id}. Reason: ${reason}`);
    };
    // The wrong number was recorded ({ replace: true }): the visit's badge becomes this one, for the same time.
    if (req.body?.replace === true) {
      let right;
      let from;
      let moved;
      transaction(() => {
        ({ badge: right, from, moved } = badges.correctVisitBadge(visit.id, badge.id, { sites: req.ctx.sites, levelNames: seesLevels(req), by: staffName(req), backWhenLeft }));
        visitors.logVisitChange(visit.id, { field: "badge", from, to: right.label, reason, by: staffName(req) });
      });
      returnMoved(moved);
      auditFrom(req, "visit.badge_corrected", name, `${visit.siteName}, visit ${visit.id}: badge ${from} -> ${right.label}${reason ? `. Reason: ${reason}` : ""}`);
      return res.json({ ok: true, badge: badgeOut(req, right), corrected: true, from });
    }
    if (!visit.checkedOutAt) {
      const given = badges.assign(badge.id, { kind: "visitor", holderId: visit.visitor.id, visitId: visit.id }, { by: staffName(req), sites: req.ctx.sites, levelNames: seesLevels(req) });
      auditFrom(req, "badge.assign", given.label, `to ${given.holder.name}${given.holder.company ? ` (${given.holder.company})` : ""}; entered from the visit log${reservedNote(given, "visitor", visit.visitor.id)}. Reason: ${reason}`);
      visitors.logVisitChange(visit.id, { field: "badge", from: null, to: given.label, reason, by: staffName(req) });
      return res.json({ ok: true, badge: badgeOut(req, given), recorded: false });
    }
    let moved;
    transaction(() => {
      ({ moved } = badges.recordForVisit(badge.id, visit.id, { by: staffName(req), sites: req.ctx.sites, backWhenLeft }));
      visitors.logVisitChange(visit.id, { field: "badge", from: null, to: badge.label, reason, by: staffName(req) });
    });
    returnMoved(moved);
    auditFrom(req, "visit.badge_recorded", name, `badge ${badge.label}, recorded after the visit (${visit.siteName}, arrived ${new Date(visit.checkedInAt).toISOString()}). Reason: ${reason}`);
    return res.json({ ok: true, badge: badgeOut(req, badges.get(badge.id)), recorded: true });
  });

  /** A visitor badge kept for a visitor ahead of time must be one their clearance covers now. */
  function refuseUncovered(req, badgeId, visitorId) {
    const badge = badgeId ? badges.get(badgeId, { sites: req.ctx.sites }) : null;
    const h = badge && badge.type === "visitor" ? badges.holder("visitor", visitorId) : null;
    const why = h ? badges.clearanceRefusal(badge, h, { levelNames: seesLevels(req) }) : null;
    if (why) throw fail(409, why);
  }

  /**
   * Keeps a visitor badge for a visitor: { badgeId }, or { number, facilityCode } as typed. They
   * may have several, and the badge may be kept for other visitors too.
   */
  router.post("/api/visitors/:id/reserved-badges", giveVisitorBadges, editVisitors, (req, res) => {
    const id = positiveInt(req.params.id);
    if (!visitors.get(id, { sites: req.ctx.sites })) throw fail(404, "No such visitor.");
    const badgeId = badgeIdFrom(req.body || {});
    const badge = badges.get(badgeId, { sites: req.ctx.sites });
    if (!badge) throw fail(404, "There's no such badge at your sites.");
    refuseUncovered(req, badgeId, id);
    const after = visitors.reserveBadge(id, badgeId, { sites: req.ctx.sites });
    const others = badge.reservedFor.filter((x) => x.id !== id);
    auditFrom(req, "visitor.reserved_badge", `${after.firstName} ${after.lastName}`, `badge ${badge.label}${others.length ? `; also kept for ${namesText(others)}` : ""}`);
    res.json({ ok: true, reservedBadges: after.reservedBadges, badge: { id: badge.id, label: badge.label } });
  });

  /** Stops keeping a badge for a visitor. */
  router.delete("/api/visitors/:id/reserved-badges/:badgeId", giveVisitorBadges, editVisitors, (req, res) => {
    const { visitor, badge } = visitors.releaseBadge(positiveInt(req.params.id), positiveInt(req.params.badgeId), { sites: req.ctx.sites });
    auditFrom(req, "visitor.reserved_badge", `${visitor.firstName} ${visitor.lastName}`, `released ${badge.label}`);
    res.json({ ok: true, reservedBadges: visitor.reservedBadges });
  });

  // --- badge template images ------------------------------------------------------------------

  /** Every template: with level names for those who see them, else only which kind each is and whether it is a cleared one. */
  router.get("/api/badge-templates", (req, res) => {
    if (!access.canReadBadges(req.ctx) && !req.ctx.isAdmin) throw fail(403, "This account can't see badges.");
    const levels = new Map(clearance.levels().map((l) => [l.id, l]));
    const list = templates.list();
    res.json({
      kinds: KINDS.map((k) => ({ value: k, label: KIND_LABELS[k] })),
      templates: seesLevels(req)
        ? list.map((t) => ({ ...t, levelName: t.levelId ? levels.get(t.levelId)?.name || null : null }))
        : list.map((t) => ({ kind: t.kind, ref: t.ref, cleared: t.levelId > 0 }))
    });
  });

  router.get("/api/badge-templates/:ref/image", (req, res) => {
    if (!access.canReadBadges(req.ctx) && !req.ctx.isAdmin) throw fail(403, "This account can't see badges.");
    const image = templates.image(req.params.ref);
    if (!image) throw fail(404, "No such image.");
    res.setHeader("Content-Type", image.type);
    // The ref changes with every upload, so an image can be kept for as long as it lasts.
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.send(image.data);
  });

  /** :levelId is a clearance level's id, or 0 for uncleared badges; :kind is tenant or visitor. */
  function templateTarget(req) {
    const levelId = req.params.levelId === "0" ? 0 : positiveInt(req.params.levelId);
    if (levelId === null) throw fail(404, "No such clearance level.");
    const level = levelId ? clearance.level(levelId) : null;
    if (levelId && !level) throw fail(404, "No such clearance level.");
    return { levelId, kind: req.params.kind, name: `${level ? level.name : "Uncleared"} ${String(KIND_LABELS[req.params.kind] || "").toLowerCase()}` };
  }

  router.put("/api/badge-templates/:levelId/:kind", admin, (req, res) => {
    const target = templateTarget(req);
    const saved = templates.set(target.levelId, target.kind, req.body?.dataUrl);
    auditFrom(req, "badge_template.set", target.name);
    res.json({ ok: true, template: saved });
  });

  router.delete("/api/badge-templates/:levelId/:kind", admin, (req, res) => {
    const target = templateTarget(req);
    templates.remove(target.levelId, target.kind);
    auditFrom(req, "badge_template.remove", target.name);
    res.json({ ok: true });
  });

  // --- visitor events ----------------------------------------------------------------------------

  /** YYYY-MM-DD from the query, or today on the server. */
  function day(value) {
    const v = str(value, 10);
    if (!v) return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw fail(400, "Dates look like 2026-10-14.");
    return v;
  }

  /** "following": a change reaches the date and its series' later dates; otherwise that date alone. */
  const scopeOf = (value) => (str(value, 20) === "following" ? "following" : "one");
  const datesText = (n) => (n > 1 ? ` (${n} dates)` : "");
  /** An event as the caller may see it: without the badges kept for its guests, for those who don't see badges. */
  const eventFor = (req, event) => {
    const badgesSeen = access.canReadBadges(req.ctx);
    const companySeen = access.fieldsFor(req.ctx, "person").some((f) => f.key === "company");
    return {
      ...event,
      guests: badgesSeen ? event.guests : event.guests.map(({ badge, ...guest }) => guest),
      people: event.people.map(({ badge, companyName, ...person }) => ({ ...person, companyName: companySeen ? companyName : null, ...(badgesSeen ? { badge } : {}) }))
    };
  };

  router.get("/api/events", readVisitors, (req, res) => {
    const from = day(req.query.from || req.query.date);
    const to = day(req.query.to || req.query.date || from);
    res.json({ events: events.list({ from, to, siteId: siteParam(req, req.query.site), sites: req.ctx.sites }).map((e) => eventFor(req, e)) });
  });

  router.get("/api/events/:id", readVisitors, (req, res) => {
    const event = events.get(positiveInt(req.params.id), { sites: req.ctx.sites });
    if (!event) throw fail(404, "No such event.");
    res.json({ event: eventFor(req, event) });
  });

  router.post("/api/events", editVisitors, (req, res) => {
    const event = events.create(req.body || {}, { by: staffName(req), sites: req.ctx.sites });
    auditFrom(req, "event.add", event.title, `${event.siteName} ${event.date}${event.repeatText ? `, ${event.repeatText.toLowerCase()}${datesText(event.count)}` : ""}${event.companyName ? `; ${event.companyName}` : ""}`);
    res.json({ ok: true, event });
  });

  router.put("/api/events/:id", editVisitors, (req, res) => {
    const { scope, ...body } = req.body || {};
    const event = events.update(positiveInt(req.params.id), body, { sites: req.ctx.sites, scope: scopeOf(scope) });
    auditFrom(req, "event.update", event.title, `${Object.keys(body).join(", ")}${datesText(event.count)}`);
    res.json({ ok: true, event: eventFor(req, event) });
  });

  router.delete("/api/events/:id", editVisitors, (req, res) => {
    const event = events.remove(positiveInt(req.params.id), { sites: req.ctx.sites, scope: scopeOf(req.query.scope) });
    auditFrom(req, "event.remove", event.title, `${event.siteName} ${event.date}${event.count > 1 ? ` and later dates${datesText(event.count)}` : ""}`);
    res.json({ ok: true, count: event.count });
  });

  /**
   * Adds an expected guest: { visitorId } for someone on record, or { visitor: { firstName,
   * lastName, organization, email, phone } } for someone new, who is added as a checked
   * visitor (so the kiosk finds them) and linked to the event's company and host. With
   * scope "following", to the event's later dates in its series too.
   */
  router.post("/api/events/:id/guests", editVisitors, (req, res) => {
    const event = events.get(positiveInt(req.params.id), { sites: req.ctx.sites });
    if (!event) throw fail(404, "No such event.");
    let visitorId = positiveInt(req.body?.visitorId);
    if (visitorId && !visitors.get(visitorId, { sites: req.ctx.sites })) throw fail(404, "No such visitor.");
    if (!visitorId) {
      const v = req.body?.visitor || {};
      // Someone of that name may be on record already: say so, unless told to add anyway.
      if (!req.body?.addAnyway && v.firstName && v.lastName) {
        const same = visitors.findByName(`${v.firstName} ${v.lastName}`).map((id) => visitors.get(id, { sites: req.ctx.sites })).filter(Boolean).slice(0, 3);
        if (same.length) {
          const err = fail(409, `Already on record: ${same.map((x) => `${x.firstName} ${x.lastName}${x.organization ? ` (${x.organization})` : ""}`).join("; ")}. Pick them from the list, or add a new visitor anyway.`);
          err.duplicate = true;
          throw err;
        }
      }
      const links = event.companyId ? [{ companyId: event.companyId, hostId: event.hostId }] : [];
      const created = visitors.create({ firstName: v.firstName, lastName: v.lastName, organization: v.organization, visitorType: v.visitorType, citizenship: v.citizenship, email: v.email, phone: v.phone, links }, { sites: req.ctx.sites, source: "staff", verified: true });
      visitorId = created.id;
      auditFrom(req, "visitor.add", `${created.firstName} ${created.lastName}`, `expected at ${event.title}`);
    } else if (event.companyId) {
      // Someone on record: the event's company joins those they visit, if it isn't there yet.
      const known = visitors.get(visitorId);
      if (!known.companies.some((c) => c.companyId === event.companyId)) visitors.setLink(visitorId, { companyId: event.companyId, hostId: event.hostId });
    }
    const scope = scopeOf(req.body?.scope);
    // No badge necessary: said by those who give badges out.
    const noBadge = req.body?.noBadge === true && access.canEditBadges(req.ctx);
    const updated = events.addGuest(event.id, visitorId, { sites: req.ctx.sites, scope, noBadge, by: staffName(req) });
    const guest = updated.guests.find((g) => g.visitorId === visitorId);
    auditFrom(req, "event.guest_add", event.title, `${guest.firstName} ${guest.lastName}${scope === "following" && event.seriesId ? `, ${event.date} and later dates` : ""}${guest.noBadge ? "; no badge necessary" : ""}`);
    res.json({ ok: true, event: eventFor(req, updated) });
  });

  /**
   * The badges that can be picked for an expected guest, as things will stand at the event: valid
   * at its site, not picked for another guest that day, and their clearance covering them. For
   * an event under way or past, those free now. For one still to come, also those out now (outNow), being due back.
   */
  router.get("/api/events/:id/guests/:visitorId/badge-options", editVisitors, editBadges, (req, res) => {
    const visitorId = positiveInt(req.params.visitorId);
    const event = events.get(positiveInt(req.params.id), { sites: req.ctx.sites });
    if (!event) throw fail(404, "No such event.");
    if (!event.guests.some((g) => g.visitorId === visitorId)) throw fail(404, "They aren't a guest at this event.");
    const later = events.isLater(event);
    const found = later ? badges.availableLater(visitorId, event.date, { sites: req.ctx.sites }) : badges.availableFor("visitor", visitorId, { sites: req.ctx.sites });
    res.json({ later, available: eventBadges(req, event, found, { visitorId }) });
  });

  /** The badges among `found` that can be picked or given at an event, for a guest ({ visitorId }) or someone in the directory ({ personId }). */
  function eventBadges(req, event, found, who) {
    const taken = events.pickedForOthers(event, who);
    return found.filter((b) => b.type === "visitor" && validAtSite(b, event.siteId) && !taken.has(b.id)).map((b) => {
      const out = badgeOut(req, b);
      return { id: out.id, number: out.number, facilityCode: out.facilityCode, label: out.label, cleared: out.cleared, clearanceLevelName: out.clearanceLevelName, outNow: Boolean(b.holder), reservedFor: keptForOther(b, "visitor", who.visitorId || 0) };
    });
  }

  /** Picks the visitor badge to hand an expected guest when they arrive ({ badgeId } or null). */
  router.put("/api/events/:id/guests/:visitorId/badge", editVisitors, editBadges, (req, res) => {
    const visitorId = positiveInt(req.params.visitorId);
    const badgeId = req.body?.badgeId === null ? null : positiveInt(req.body?.badgeId);
    if (badgeId === null && req.body?.badgeId !== null) throw fail(400, "Choose the badge.");
    const badge = badgeId ? badges.get(badgeId, { sites: req.ctx.sites }) : null;
    if (badgeId && !badge) throw fail(404, "There's no such badge at your sites.");
    refuseUncovered(req, badgeId, visitorId);
    const event = events.setGuestBadge(positiveInt(req.params.id), visitorId, badgeId, { sites: req.ctx.sites });
    const guest = event.guests.find((g) => g.visitorId === visitorId);
    auditFrom(req, "event.guest_badge", event.title, `${guest.firstName} ${guest.lastName}: ${guest.badge?.source === "event" ? `badge ${guest.badge.label}${badge ? reservedNote(badge, "visitor", visitorId) : ""}` : "no badge picked"}`);
    return res.json({ ok: true, event: eventFor(req, event) });
  });

  /**
   * Says an expected guest needs no badge, or takes that back: { noBadge: true or false, scope
   * ("following": on the event's later dates too) }. Their check-in is then done once their ID
   * is checked.
   */
  router.put("/api/events/:id/guests/:visitorId/no-badge", editVisitors, editBadges, (req, res) => {
    if (typeof req.body?.noBadge !== "boolean") throw fail(400, "Say whether they need a badge.");
    const visitorId = positiveInt(req.params.visitorId);
    const scope = scopeOf(req.body?.scope);
    const event = events.setGuestNoBadge(positiveInt(req.params.id), visitorId, req.body.noBadge, { by: staffName(req), sites: req.ctx.sites, scope });
    const guest = event.guests.find((g) => g.visitorId === visitorId);
    auditFrom(req, "event.guest_badge", event.title, `${guest.firstName} ${guest.lastName}: ${req.body.noBadge ? "no badge necessary" : "a badge is needed again"}${scope === "following" && event.seriesId ? `, ${event.date} and later dates` : ""}`);
    return res.json({ ok: true, event: eventFor(req, event) });
  });

  router.delete("/api/events/:id/guests/:visitorId", editVisitors, (req, res) => {
    const before = events.get(positiveInt(req.params.id), { sites: req.ctx.sites });
    if (!before) throw fail(404, "No such event.");
    const guest = before.guests.find((g) => g.visitorId === positiveInt(req.params.visitorId));
    const scope = scopeOf(req.query.scope);
    const event = events.removeGuest(before.id, positiveInt(req.params.visitorId), { sites: req.ctx.sites, scope });
    const came = guest && guest.status !== "expected";
    if (guest) auditFrom(req, "event.guest_remove", event.title, `${guest.firstName} ${guest.lastName}${scope === "following" && before.seriesId ? (came ? `, the dates after ${before.date} (came on it)` : `, ${before.date} and later dates`) : ""}`);
    res.json({ ok: true, event: eventFor(req, event) });
  });

  // People in the directory on an event's list: it is held where even they need a visitor badge
  // (includePeople). They don't check in; the badge is lent to them for the day.

  /** The event and the person's entry on its list, or a 404. */
  function eventPerson(req) {
    const event = events.get(positiveInt(req.params.id), { sites: req.ctx.sites });
    if (!event) throw fail(404, "No such event.");
    const person = event.people.find((p) => p.personId === positiveInt(req.params.personId));
    if (!person) throw fail(404, "They aren't on this event's list.");
    return { event, person, name: `${person.firstName} ${person.lastName}` };
  }
  const readPeople = need(access.canReadDirectory, "This account can't see the directory.");

  /** Adds someone in the directory (at any site, as with points of contact): { personId, scope }. */
  router.post("/api/events/:id/people", editVisitors, readPeople, (req, res) => {
    const personId = positiveInt(req.body?.personId);
    if (!personId) throw fail(400, "Choose the person.");
    const scope = scopeOf(req.body?.scope);
    const event = events.addPerson(positiveInt(req.params.id), personId, { sites: req.ctx.sites, scope, by: staffName(req) });
    const person = event.people.find((p) => p.personId === personId);
    auditFrom(req, "event.guest_add", event.title, `${person.firstName} ${person.lastName} (in People)${scope === "following" && event.seriesId ? `, ${event.date} and later dates` : ""}`);
    res.json({ ok: true, event: eventFor(req, event) });
  });

  router.delete("/api/events/:id/people/:personId", editVisitors, (req, res) => {
    const { event: before, person, name } = eventPerson(req);
    const scope = scopeOf(req.query.scope);
    const event = events.removePerson(before.id, person.personId, { sites: req.ctx.sites, scope });
    const came = person.status !== "expected";
    auditFrom(req, "event.guest_remove", event.title, `${name} (in People)${scope === "following" && before.seriesId ? (came ? `, the dates after ${before.date} (came on it)` : `, ${before.date} and later dates`) : ""}`);
    res.json({ ok: true, event: eventFor(req, event) });
  });

  /**
   * The visitor badges someone in the directory can have at an event, as for a guest; and any
   * visitor badge lent to them already that is valid there (holding), which can serve for it.
   */
  router.get("/api/events/:id/people/:personId/badge-options", editVisitors, editBadges, (req, res) => {
    const { event, person } = eventPerson(req);
    const later = events.isLater(event);
    const holding = heldForEvent(req, event, person.personId);
    // For the day itself, while they have a badge on loan another can't be given; it can still be picked for a later date.
    const found = later ? badges.availableLater(person.personId, event.date, { sites: req.ctx.sites, kind: "person" }) : badges.availableFor("person", person.personId, { sites: req.ctx.sites, temporary: true });
    res.json({ later, holding: holding && { id: holding.id, label: holding.label }, available: eventBadges(req, event, found, { personId: person.personId }) });
  });

  /** The visitor badge lent to a person now, if it's valid at an event's site; else null. */
  function heldForEvent(req, event, personId) {
    const out = badges.holder("person", personId)?.temporaryOut || [];
    return out.map((b) => badges.get(b.id, { sites: req.ctx.sites })).find((b) => b && b.type === "visitor" && validAtSite(b, event.siteId)) || null;
  }

  /** Picks the visitor badge to hand them on the day ({ badgeId } or null). */
  router.put("/api/events/:id/people/:personId/badge", editVisitors, editBadges, (req, res) => {
    const { person, name } = eventPerson(req);
    const badgeId = req.body?.badgeId === null ? null : positiveInt(req.body?.badgeId);
    if (badgeId === null && req.body?.badgeId !== null) throw fail(400, "Choose the badge.");
    const badge = badgeId ? badges.get(badgeId, { sites: req.ctx.sites }) : null;
    if (badgeId && !badge) throw fail(404, "There's no such badge at your sites.");
    const why = badge && badges.clearanceRefusal(badge, badges.holder("person", person.personId), { levelNames: seesLevels(req) });
    if (why) throw fail(409, why);
    const event = events.setPersonBadge(positiveInt(req.params.id), person.personId, badgeId, { sites: req.ctx.sites });
    auditFrom(req, "event.guest_badge", event.title, `${name} (in People): ${badge ? `badge ${badge.label}${reservedNote(badge, "person", person.personId)}` : "no badge picked"}`);
    res.json({ ok: true, event: eventFor(req, event) });
  });

  /**
   * Hands them a visitor badge for the event, on its day ({ badgeId }): lent until the end of
   * that day. One lent to them already serves, when it's the one named.
   */
  router.post("/api/events/:id/people/:personId/give-badge", editVisitors, editBadges, (req, res) => {
    const { person, name } = eventPerson(req);
    const badgeId = positiveInt(req.body?.badgeId);
    const found = badgeId ? badges.get(badgeId, { sites: req.ctx.sites }) : null;
    if (!found) throw fail(404, "There's no such badge at your sites.");
    const { event, timeZone } = events.beforeLending(positiveInt(req.params.id), person.personId, found.id, { sites: req.ctx.sites });
    const already = heldForEvent(req, event, person.personId)?.id === found.id;
    let badge = found;
    let after;
    transaction(() => {
      if (!already) badge = badges.assign(found.id, { kind: "person", holderId: person.personId, forEvent: { timeZone } }, { by: staffName(req), sites: req.ctx.sites, levelNames: seesLevels(req) });
      after = events.notePersonBadge(event, person.personId, badge.holder.assignmentId);
    });
    if (already) auditFrom(req, "event.guest_badge", event.title, `${name} (in People): has badge ${badge.label} already`);
    else auditFrom(req, "badge.assign", badge.label, `to ${badge.holder.name}${badge.holder.company ? ` (${badge.holder.company})` : ""}; for ${event.title}${reservedNote(found, "person", person.personId)}; lent for the day, due back ${new Date(badge.holder.dueAt).toISOString()}`);
    res.json({ ok: true, badge: badgeOut(req, badge), already, event: eventFor(req, after) });
  });

  return router;
}

module.exports = { createBadgeRoutes };

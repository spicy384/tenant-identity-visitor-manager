/**
 * Routes for agreements other than leases (agreements.js) and the documents kept with them.
 *
 * Seen by those who see leases (facilities or finance read). Kept by those who change leases
 * and by Contracts. A rental's charge is logged and taken away by those who log charges
 * (Managers and Finance). Each follows the caller's sites: the companies they see, and for a
 * rental the rooms at their sites.
 */
const express = require("express");
const { readDocument, shownInBrowser, MAX_DOCUMENT_BYTES } = require("./stored-files");
const { timeWords, KINDS } = require("./agreements");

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

const STATUSES = ["open", "unsigned", "unbilled", "upcoming", "active", "ended"];

function createAgreementRoutes({ access, agreements, directory, auditFrom }) {
  const router = express.Router();
  const staffName = (req) => req.user?.displayName || req.user?.username || null;
  const need = (test, message) => (req, res, next) => (test(req.ctx) ? next() : res.status(403).json({ error: message }));
  const seesAgreements = need((ctx) => access.canReadFacilities(ctx) || access.canReadFinance(ctx), "This account can't see agreements.");
  const editAgreements = need(access.canEditAgreements, "Only those who change leases, and Contracts, keep agreements.");
  const editCharges = need(access.canEditCharges, "This account can't log charges.");
  const scope = (req) => req.ctx.sites;

  /** The companies the caller sees (a Set of ids), or null when it sees every one. */
  function companies(req) {
    if (!req.ctx.sites) return null;
    return new Set(directory.listCompanies({ sites: req.ctx.sites, limit: 1000000, includeInactive: true }).records.map((c) => c.id));
  }

  /** A company given by its plain id, which the caller sees; nothing given is no company. */
  function companyParam(req, value) {
    if (value === undefined || value === null || value === "") return null;
    const id = typeof value === "number" || (typeof value === "string" && /^\d{1,15}$/.test(value)) ? Number(value) : null;
    if (!Number.isInteger(id) || id < 1) throw fail(400, "Choose the company.");
    if (!directory.getCompany(id, { sites: req.ctx.sites })) throw fail(404, "No such company, or not at your sites.");
    return id;
  }

  function mustAgreement(req) {
    const agreement = agreements.get(positiveInt(req.params.id), { companies: companies(req) });
    if (!agreement) throw fail(404, "No such agreement, or not at your sites.");
    return agreement;
  }

  const hoursWords = (n) => `${n} ${n === 1 ? "hour" : "hours"}`;
  const nameOf = (a) => `${a.title}${a.reference ? ` ${a.reference}` : ""}`;
  /** An agreement in a line, for the audit log. */
  const words = (a) => (a.kind === "rental"
    ? `${a.companyName}: ${a.room.name} on ${a.startDate}, ${timeWords(a.startTime)} to ${timeWords(a.endTime)}, ${hoursWords(a.hours)}${a.billedHours > a.hours ? ` charged as the ${a.minHours}-hour minimum` : ""} at $${a.hourlyRate} = $${a.amount}; ${a.signedDate ? `signed ${a.signedDate}` : "not signed"}`
    : `${a.companyName}: from ${a.startDate}${a.endDate ? ` to ${a.endDate}` : ", no end date"}; ${a.signedDate ? `signed ${a.signedDate}` : "not signed"}`);

  router.get("/api/agreements", seesAgreements, (req, res) => {
    const kind = str(req.query.kind, 20);
    const status = str(req.query.status, 20);
    res.json({ agreements: agreements.list({
      companies: companies(req),
      kind: KINDS.includes(kind) ? kind : null,
      status: STATUSES.includes(status) ? status : null,
      companyId: companyParam(req, req.query.companyId),
      q: str(req.query.q) || ""
    }) });
  });

  /** Rooms rented today and in the next 30 days, soonest first, for Home: at the site asked for, if any. */
  router.get("/api/agreements/upcoming", seesAgreements, (req, res) => {
    const siteId = positiveInt(req.query.site);
    if (siteId && !access.siteVisible(req.ctx, siteId)) throw fail(403, "This account can't see that site.");
    res.json({ agreements: agreements.upcomingRentals({ companies: companies(req), siteId }) });
  });

  /** The rooms a rental can be for: those at the caller's sites, with no more than says which is which. */
  router.get("/api/agreements/rooms", seesAgreements, (req, res) => {
    res.json({ rooms: agreements.rooms({ scope: scope(req) }) });
  });

  router.get("/api/agreements/:id", seesAgreements, (req, res) => {
    res.json({ agreement: mustAgreement(req) });
  });

  router.post("/api/agreements", editAgreements, (req, res) => {
    const companyId = companyParam(req, req.body?.companyId);
    const agreement = agreements.create({ ...(req.body || {}), companyId }, { scope: scope(req), by: staffName(req) });
    auditFrom(req, "agreement.add", nameOf(agreement), words(agreement));
    res.json({ ok: true, agreement });
  });

  router.put("/api/agreements/:id", editAgreements, (req, res) => {
    const was = mustAgreement(req);
    const body = { ...(req.body || {}) };
    if (body.companyId !== undefined) body.companyId = companyParam(req, body.companyId);
    const agreement = agreements.update(was.id, body, { scope: scope(req), by: staffName(req) });
    auditFrom(req, "agreement.update", nameOf(agreement), words(agreement));
    res.json({ ok: true, agreement });
  });

  router.delete("/api/agreements/:id", editAgreements, (req, res) => {
    const agreement = agreements.remove(mustAgreement(req).id);
    auditFrom(req, "agreement.remove", nameOf(agreement), `${words(agreement)}${agreement.charge ? "; its charge deleted with it" : ""}`);
    res.json({ ok: true });
  });

  // --- a rental's charge ------------------------------------------------------------------------------

  router.post("/api/agreements/:id/charge", editCharges, (req, res) => {
    const agreement = agreements.logCharge(mustAgreement(req).id, { by: staffName(req) });
    auditFrom(req, "charge.add", agreement.companyName, `${agreement.startDate}: ${agreement.room.name}, ${hoursWords(agreement.billedHours)} × $${agreement.hourlyRate} = $${agreement.amount} (${nameOf(agreement)})`);
    res.json({ ok: true, agreement });
  });

  router.delete("/api/agreements/:id/charge", editCharges, (req, res) => {
    const was = mustAgreement(req);
    const agreement = agreements.removeCharge(was.id);
    auditFrom(req, "charge.remove", agreement.companyName, `${agreement.startDate}: ${agreement.room.name}, $${was.charge.amount} (${nameOf(agreement)})`);
    res.json({ ok: true, agreement });
  });

  // --- its documents ----------------------------------------------------------------------------------

  /** Adds a document, sent as the file itself: ?name= and ?description=. */
  router.post("/api/agreements/:id/documents", editAgreements, express.raw({ type: () => true, limit: MAX_DOCUMENT_BYTES }), (req, res) => {
    const agreement = mustAgreement(req);
    const file = readDocument(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), str(req.query.name, 200));
    const document = agreements.addDocument(agreement.id, file, { description: str(req.query.description, 200) }, { by: staffName(req) });
    auditFrom(req, "agreement.document_add", nameOf(agreement), `${agreement.companyName}: ${document.name}`);
    res.json({ ok: true, document });
  });

  /** A document, shown in the browser when it is a PDF or an image (checked when it came in), otherwise saved. */
  router.get("/api/agreement-documents/:ref", seesAgreements, (req, res) => {
    const file = agreements.documentFile(str(req.params.ref, 64));
    const agreement = file && agreements.get(file.agreementId, { companies: companies(req) });
    if (!agreement) throw fail(404, "No such document.");
    auditFrom(req, "agreement.document_open", nameOf(agreement), `${agreement.companyName}: ${file.name}`);
    res.set({
      "Content-Type": file.type,
      "Content-Length": String(file.data.length),
      "Content-Disposition": `${shownInBrowser(file.type) && !req.query.download ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store"
    });
    res.end(file.data);
  });

  router.delete("/api/agreement-documents/:id", editAgreements, (req, res) => {
    const document = agreements.getDocument(positiveInt(req.params.id));
    const agreement = document && agreements.get(document.agreementId, { companies: companies(req) });
    if (!agreement) throw fail(404, "No such document.");
    agreements.removeDocument(document.id);
    auditFrom(req, "agreement.document_remove", nameOf(agreement), `${agreement.companyName}: ${document.name}`);
    res.json({ ok: true });
  });

  return router;
}

module.exports = { createAgreementRoutes };

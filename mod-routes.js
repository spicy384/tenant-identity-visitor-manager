/**
 * Routes for MODs (mods.js) and their section templates. Those who see leases read them;
 * those who change leases (Managers) and Contracts write drafts, keep the templates, and send a
 * draft for review. Each party to the review (Operations, Contracts, Finance) gives its own
 * approval, and may change a MOD it is reviewing. Those who write MODs keep the document
 * template its PDF is written from, and follow an approved MOD through its signing: sent to the
 * client, the signed copies, and applying it to its lease. Everything follows the caller's
 * sites, through the MOD's lease.
 */
const express = require("express");
const { STAGES, COPY_STAGES, TAGS, PARTIES, PARTY_NAMES } = require("./mods");
const { readDocument, MAX_DOCUMENT_BYTES } = require("./stored-files");

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function createModRoutes({ access, mods, auditFrom, admin }) {
  const router = express.Router();
  const staffName = (req) => req.user?.displayName || req.user?.username || null;
  const need = (test, message) => (req, res, next) => (test(req.ctx) ? next() : res.status(403).json({ error: message }));
  const sees = need((ctx) => access.canReadFacilities(ctx) || access.canReadFinance(ctx), "This account can't see leases or their MODs.");
  const DRAFTERS_ONLY = "Only those who change leases, and Contracts, write MODs.";
  const drafts = need(access.canDraftMods, DRAFTERS_ONLY);
  const takesPart = need((ctx) => access.canDraftMods(ctx) || access.modParties(ctx).length > 0, "Only those who write or review MODs do that.");
  /** Whether the caller reviews this MOD: answers for one of the parties it needs. */
  const reviews = (req, mod) => mod.review.needed.some((p) => access.modParties(req.ctx).includes(p));
  const found = (req) => {
    const mod = mods.get(idOf(req), { scope: scope(req) });
    if (!mod) throw fail(404, "No such MOD, or not at your sites.");
    return mod;
  };
  const scope = (req) => req.ctx.sites;
  const idOf = (req, key = "id") => {
    const n = Number(req.params[key]);
    if (!Number.isInteger(n) || n <= 0) throw fail(404, "Not found.");
    return n;
  };
  const positive = (value) => { const n = Number(value); return Number.isInteger(n) && n > 0 ? n : null; };
  const target = (mod) => `${mod.companyName}, MOD ${mod.number}`;
  const leaseWords = (mod) => `lease ${mod.leaseReference || `#${mod.leaseId}`}`;

  // --- settings (administrators) ------------------------------------------------------------------

  router.get("/api/settings/mods", admin, (req, res) => {
    res.json({ settings: mods.settings() });
  });

  /** { financeReview }: whether Finance reviews MODs that change the rent. */
  router.put("/api/settings/mods", admin, (req, res) => {
    const saved = mods.saveSettings(req.body || {}, { by: staffName(req) });
    auditFrom(req, "mod.settings", "Finance's review", `${saved.financeReview ? "on" : "off"}${saved.approved ? `; ${saved.approved} in review approved, having waited only for Finance` : ""}`);
    res.json({ ok: true, settings: { financeReview: saved.financeReview }, approved: saved.approved });
  });

  // --- the document template ---------------------------------------------------------------------------

  const sendFile = (res, { type, data, name }) => {
    res.set({
      "Content-Type": type,
      "Content-Length": String(data.length),
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store"
    });
    res.end(data);
  };

  router.get("/api/mod-document", sees, (req, res) => {
    res.json({ document: mods.documentTemplate() });
  });

  router.put("/api/mod-document", drafts, (req, res) => {
    const document = mods.saveDocument(req.body || {}, { by: staffName(req) });
    auditFrom(req, "mod.document", "MOD document", "the template changed");
    res.json({ ok: true, document });
  });

  /** Its logo: { data (a data: URL of a PNG or JPEG), name }. */
  router.put("/api/mod-document/logo", drafts, (req, res) => {
    const document = mods.setLogo(String(req.body?.data || ""), String(req.body?.name || "").slice(0, 200), { by: staffName(req) });
    auditFrom(req, "mod.document", "MOD document", `logo: ${document.logo?.name || "none"}`);
    res.json({ ok: true, document });
  });

  router.delete("/api/mod-document/logo", drafts, (req, res) => {
    const document = mods.setLogo(null, null, { by: staffName(req) });
    auditFrom(req, "mod.document", "MOD document", "logo removed");
    res.json({ ok: true, document });
  });

  router.get("/api/mod-document/logo/:ref", sees, (req, res) => {
    const file = mods.logoFile(String(req.params.ref || "").slice(0, 64));
    if (!file) throw fail(404, "No such logo.");
    sendFile(res, file);
  });

  /** The template tried out on a made-up MOD. */
  router.get("/api/mod-document/sample.pdf", sees, (req, res) => {
    sendFile(res, { type: "application/pdf", data: mods.samplePdf(), name: "MOD sample.pdf" });
  });

  // --- section templates --------------------------------------------------------------------------

  router.get("/api/mod-templates", sees, (req, res) => {
    res.json({ templates: mods.listTemplates() });
  });

  router.post("/api/mod-templates", drafts, (req, res) => {
    const template = mods.createTemplate(req.body || {}, { by: staffName(req) });
    auditFrom(req, "mod.template_create", template.name, template.kindName);
    res.json({ ok: true, template });
  });

  router.put("/api/mod-templates/:id", drafts, (req, res) => {
    const template = mods.updateTemplate(idOf(req), req.body || {}, { by: staffName(req) });
    auditFrom(req, "mod.template_update", template.name, template.kindName);
    res.json({ ok: true, template });
  });

  router.delete("/api/mod-templates/:id", drafts, (req, res) => {
    const template = mods.removeTemplate(idOf(req));
    auditFrom(req, "mod.template_remove", template.name, template.kindName);
    res.json({ ok: true });
  });

  // --- MODs ---------------------------------------------------------------------------------------

  /**
   * MODs: ?status (draft, review, approved, sent, partial, executed), ?tag (renewal, rate, rooms, other), ?leaseId,
   * ?companyId, ?q, and ?awaiting=me for those in review the caller has still to approve. With
   * how many are in review in all (waiting), and how many of those wait for the caller (mine).
   */
  router.get("/api/mods", sees, (req, res) => {
    const parties = access.modParties(req.ctx);
    const list = mods.list({
      scope: scope(req), status: STAGES.includes(req.query.status) ? req.query.status : null, tag: TAGS.includes(req.query.tag) ? req.query.tag : null,
      leaseId: positive(req.query.leaseId), companyId: positive(req.query.companyId), q: String(req.query.q || "").slice(0, 100),
      awaiting: req.query.awaiting === "me" ? parties : null
    });
    res.json({ mods: list, waiting: mods.waiting({ scope: scope(req) }), mine: parties.length ? mods.list({ scope: scope(req), awaiting: parties }).length : 0 });
  });

  router.get("/api/mods/:id", sees, (req, res) => {
    const mod = mods.get(idOf(req), { scope: scope(req) });
    if (!mod) throw fail(404, "No such MOD, or not at your sites.");
    res.json({ mod });
  });

  /** What a MOD on this lease would say, without keeping it, and the number its next MOD would have. */
  router.post("/api/leases/:id/mods/preview", takesPart, (req, res) => {
    res.json({ preview: mods.preview(idOf(req), req.body || {}, { scope: scope(req) }), nextNumber: mods.nextNumber(idOf(req)) });
  });

  router.post("/api/leases/:id/mods", drafts, (req, res) => {
    const mod = mods.create(idOf(req), req.body || {}, { scope: scope(req), by: staffName(req) });
    auditFrom(req, "mod.create", target(mod), `${leaseWords(mod)}; ${mod.summary || "nothing in it yet"}`);
    res.json({ ok: true, mod });
  });

  /** Changes a draft (those who write MODs), or a MOD in review (its reviewers: the others then review it again). */
  router.put("/api/mods/:id", takesPart, (req, res) => {
    const before = found(req);
    if (before.status === "draft" && !access.canDraftMods(req.ctx)) return res.status(403).json({ error: DRAFTERS_ONLY });
    if (before.status !== "draft" && !reviews(req, before)) return res.status(403).json({ error: "Only its reviewers change a MOD in review." });
    const mod = mods.update(before.id, req.body || {}, { scope: scope(req), by: staffName(req) });
    const again = before.review.signed.filter((s) => !mod.review.signed.some((x) => x.party === s.party)).map((s) => PARTY_NAMES[s.party]);
    auditFrom(req, "mod.update", target(mod), `${leaseWords(mod)}; ${before.status === "draft" ? "" : "changed in review; "}${mod.summary || "nothing in it yet"}${again.length ? `; approvals cleared: ${again.join(", ")}` : ""}`);
    return res.json({ ok: true, mod });
  });

  router.delete("/api/mods/:id", drafts, (req, res) => {
    const mod = mods.remove(idOf(req), { scope: scope(req) });
    auditFrom(req, "mod.remove", target(mod), `${leaseWords(mod)}; a draft`);
    res.json({ ok: true });
  });

  /** Sends a draft for review. */
  router.post("/api/mods/:id/submit", drafts, (req, res) => {
    const mod = mods.submit(idOf(req), { scope: scope(req), by: staffName(req) });
    auditFrom(req, "mod.submit", target(mod), `${leaseWords(mod)}; sent for review by ${mod.review.needed.map((p) => PARTY_NAMES[p]).join(", ")}: ${mod.summary}`);
    res.json({ ok: true, mod });
  });

  /** One party's approval, { party }, by someone who answers for it; and taking it back. */
  const partyOf = (req) => {
    const party = String(req.body?.party || "");
    if (!PARTIES.includes(party)) throw fail(400, "Say whose approval this is: Operations, Contracts or Finance.");
    if (!access.modParties(req.ctx).includes(party)) throw fail(403, `Only ${PARTY_NAMES[party]} gives ${PARTY_NAMES[party]}'s approval.`);
    return party;
  };
  router.post("/api/mods/:id/approve", takesPart, (req, res) => {
    const party = partyOf(req);
    const mod = mods.approve(idOf(req), party, { scope: scope(req), by: staffName(req) });
    auditFrom(req, "mod.approve", target(mod), `${leaseWords(mod)}; approved for ${PARTY_NAMES[party]}${mod.status === "approved" ? "; every approval given" : ""}`);
    res.json({ ok: true, mod });
  });
  router.post("/api/mods/:id/unapprove", takesPart, (req, res) => {
    const party = partyOf(req);
    const mod = mods.unapprove(idOf(req), party, { scope: scope(req), by: staffName(req) });
    auditFrom(req, "mod.unapprove", target(mod), `${leaseWords(mod)}; ${PARTY_NAMES[party]}'s approval taken back`);
    res.json({ ok: true, mod });
  });

  /** Sends a MOD in review, or an approved one, back to draft: { note } says why. Those who write MODs, and its reviewers. */
  router.post("/api/mods/:id/withdraw", takesPart, (req, res) => {
    const before = found(req);
    if (!access.canDraftMods(req.ctx) && !reviews(req, before)) return res.status(403).json({ error: "Only those who write this MOD, and its reviewers, send it back to draft." });
    const note = String(req.body?.note || "").trim().slice(0, 500);
    const mod = mods.withdraw(before.id, { scope: scope(req), by: staffName(req), note });
    auditFrom(req, "mod.withdraw", target(mod), `${leaseWords(mod)}; sent back to draft${note ? `: ${note}` : ""}`);
    return res.json({ ok: true, mod });
  });

  // --- the PDF, signing, and the lease -------------------------------------------------------------------

  /** A MOD as a PDF: with its signature fields once it is approved, marked DRAFT before. */
  router.get("/api/mods/:id/pdf", sees, (req, res) => {
    const made = mods.pdf(idOf(req), { scope: scope(req) });
    auditFrom(req, "mod.pdf", target(made.mod), `${leaseWords(made.mod)}; ${made.draft ? "a draft" : "for signing"}`);
    sendFile(res, { type: "application/pdf", data: made.data, name: made.name });
  });

  /** Marks an approved MOD as sent to the client: { note }; { sent: false } takes that back. */
  router.post("/api/mods/:id/sent", drafts, (req, res) => {
    const sent = req.body?.sent !== false;
    const mod = mods.markSent(idOf(req), { scope: scope(req), by: staffName(req), sent, note: String(req.body?.note || "").trim().slice(0, 500) });
    auditFrom(req, "mod.sent", target(mod), `${leaseWords(mod)}; ${sent ? "sent to the client" : "not sent after all"}`);
    res.json({ ok: true, mod });
  });

  /**
   * A signed copy, sent as the file itself: ?stage= (partial: signed by the client; executed:
   * fully executed), ?name=, and ?apply=1 to apply a fully executed MOD to its lease then.
   */
  router.post("/api/mods/:id/copies", drafts, express.raw({ type: () => true, limit: MAX_DOCUMENT_BYTES }), (req, res) => {
    const before = found(req);
    const stage = String(req.query.stage || "");
    if (!COPY_STAGES.includes(stage)) throw fail(400, "Say which copy this is: signed by the client, or fully executed.");
    const file = readDocument(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), String(req.query.name || "").slice(0, 200));
    const { mod, notApplied } = mods.addCopy(before.id, stage, file, { scope: scope(req), by: staffName(req), apply: req.query.apply === "1" });
    auditFrom(req, "mod.copy", target(mod), `${leaseWords(mod)}; ${stage === "partial" ? "signed by the client" : "fully executed"}: ${file.name}`);
    if (mod.appliedAt) auditFrom(req, "mod.apply", target(mod), `${leaseWords(mod)}; ${mod.effects.join(" ") || "nothing on the lease changes"}`);
    res.json({ ok: true, mod, notApplied });
  });

  /** Applies a fully executed MOD to its lease. */
  router.post("/api/mods/:id/apply", drafts, (req, res) => {
    const mod = mods.apply(idOf(req), { scope: scope(req), by: staffName(req) });
    auditFrom(req, "mod.apply", target(mod), `${leaseWords(mod)}; ${mod.effects.join(" ") || "nothing on the lease changes"}`);
    res.json({ ok: true, mod });
  });

  return router;
}

module.exports = { createModRoutes };

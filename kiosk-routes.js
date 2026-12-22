/**
 * The kiosk's API, under /kiosk/api. It is separate from the staff API: a kiosk signs in
 * as a device (kiosks.js), not as a person, and can only look a visitor up by full name,
 * check them in or out, and list the tenants and hosts of its own site.
 *
 * What a kiosk ever shows about anyone is what a visitor already knows: their own first
 * name, the company they visit and their host's name. Never an email, a phone number or a
 * visit history. Lookups hand back short-lived references rather than record ids, so a
 * check-in can only be for someone a name lookup just found, and they are rate-limited
 * per kiosk.
 */
const crypto = require("crypto");
const express = require("express");
const { COUNTRIES, countryCode } = require("./countries");
const { VISITOR_TYPES } = require("./visitors");
const { createRateLimiter } = require("./rate-limit");
const { isFullName, normalizeName } = require("./names");
const { today } = require("./clearance");

const COOKIE = "ivm_kiosk";
const COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60; // the longest browsers keep a cookie
const REF_TTL_MS = 10 * 60 * 1000;
const LOOKUPS_PER_MINUTE = 30;
const VISITS_PER_MINUTE = 20;
const GUESSES_PER_NAME = 3;
const GUESS_WINDOW_MS = 10 * 60 * 1000;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}

function createKioskRoutes({ db, kiosks, visitors, events = null, sites, clock, season = () => null, cookieSecure = false }) {
  const router = express.Router();
  const raw = db.raw;

  // References handed out by a lookup: ref -> { kioskId, kind: "visitor" | "visit", id, expiresAt }.
  const refs = new Map();
  function makeRef(kioskId, kind, id) {
    const ref = crypto.randomBytes(12).toString("base64url");
    refs.set(ref, { kioskId, kind, id, expiresAt: Date.now() + REF_TTL_MS });
    if (refs.size > 5000) for (const [k, v] of refs) if (v.expiresAt < Date.now()) refs.delete(k);
    return ref;
  }
  function takeRef(kioskId, kind, ref) {
    const r = refs.get(String(ref || ""));
    if (!r || r.kioskId !== kioskId || r.kind !== kind || r.expiresAt < Date.now()) return null;
    return r.id;
  }

  // Secure when set so, or when the request came over HTTPS.
  function cookieValue(token, req) {
    return [`${COOKIE}=${token}`, "Path=/kiosk", "HttpOnly", "SameSite=Strict", `Max-Age=${COOKIE_MAX_AGE_S}`, cookieSecure || req?.secure ? "Secure" : null].filter(Boolean).join("; ");
  }

  function audit(req, action, target, detail = null) {
    try {
      db.audit({ username: req.kiosk ? `kiosk:${req.kiosk.name}` : "kiosk", ip: req.ip || null, action, target, detail });
    } catch (error) {
      console.error(`audit: could not record ${action}: ${error.message}`);
    }
  }

  // A state change must come from the kiosk page itself: the header forces a CORS
  // preflight from any other origin, and the cookie is SameSite=Strict besides.
  router.use((req, res, next) => {
    if (req.method !== "GET" && req.headers["x-kiosk-request"] !== "1") return res.status(403).json({ error: "Refused." });
    next();
  });

  const pairLimiter = createRateLimiter({ maxFailures: 10 });
  router.post("/pair", (req, res) => {
    const key = pairLimiter.clientAddress(req);
    const wait = pairLimiter.retryAfter(key);
    if (wait > 0) return res.status(429).json({ error: `Too many wrong codes. Try again in ${Math.ceil(wait / 60)} minutes.` });
    const result = kiosks.pair(req.body?.code, req.ip || null);
    if (!result) {
      pairLimiter.recordFailure(key);
      return res.status(401).json({ error: "That code isn't right, or it has expired. Ask an administrator for a new one." });
    }
    res.setHeader("Set-Cookie", cookieValue(result.token, req));
    db.audit({ username: `kiosk:${result.kiosk.name}`, ip: req.ip || null, action: "kiosk.pair", target: result.kiosk.name, detail: result.kiosk.siteName });
    res.json({ ok: true });
  });

  /** The kiosk this request comes from, or 401 (the page then shows the pairing screen). */
  router.use((req, res, next) => {
    const kiosk = kiosks.authenticate(parseCookies(req.headers.cookie)[COOKIE], req.ip || null);
    if (!kiosk) return res.status(401).json({ error: "This kiosk isn't paired.", paired: false });
    const site = sites.get(kiosk.siteId);
    if (!site || !site.active) return res.status(503).json({ error: "This kiosk's site is closed." });
    req.kiosk = kiosk;
    req.site = site;
    next();
  });

  router.get("/config", (req, res) => {
    // Keep the cookie fresh, so a kiosk in daily use never reaches the browser's limit.
    res.setHeader("Set-Cookie", cookieValue(parseCookies(req.headers.cookie)[COOKIE], req));
    res.json({
      kiosk: { name: req.kiosk.name },
      site: { name: req.site.kioskName || req.site.name, welcome: req.site.welcome, hasLogo: req.site.hasLogo, logoVersion: req.site.logoUpdatedAt },
      idleSeconds: clock.settings().kioskIdleSeconds,
      // The seasonal look, or null when the kiosks keep their own (season.js).
      season: season(),
      // For a visitor's citizenship (U.S. citizen, or which country).
      countries: COUNTRIES,
      visitorTypes: VISITOR_TYPES
    });
  });

  router.get("/logo", (req, res) => {
    const logo = sites.getLogo(req.site.id);
    if (!logo) throw fail(404, "No logo.");
    res.setHeader("Content-Type", logo.type);
    res.setHeader("Cache-Control", "private, max-age=300");
    res.send(logo.data);
  });

  /** Today's date at the kiosk's site (YYYY-MM-DD). */
  const siteToday = (siteId) => today(raw.prepare("SELECT time_zone FROM sites WHERE id = ?").get(siteId)?.time_zone, Date.now());

  /**
   * The site's tenants, names only: what a lobby directory board shows. With them, for the
   * day, companies from elsewhere holding a visitor event here.
   */
  router.get("/companies", (req, res) => {
    const rows = raw.prepare(`SELECT c.id, c.name FROM companies c WHERE c.active = 1
      AND (c.id IN (SELECT company_id FROM company_sites WHERE site_id = ?) OR c.id IN (SELECT company_id FROM visitor_events WHERE site_id = ? AND date = ?))
      ORDER BY c.name`).all(req.site.id, req.site.id, siteToday(req.site.id));
    res.json({ companies: rows });
  });

  function hostsOf(companyId, siteId) {
    return raw.prepare(`SELECT p.id, p.first_name, p.last_name, p.preferred_name FROM people p
      WHERE p.company_id = ? AND p.active = 1 AND p.can_host = 1
        AND (p.site_id IS NULL OR p.site_id = ? OR p.id IN (SELECT ec.person_id FROM event_contacts ec JOIN visitor_events e ON e.id = ec.event_id WHERE e.company_id = p.company_id AND e.site_id = ? AND e.date = ?))
      ORDER BY coalesce(p.preferred_name, p.first_name) COLLATE NOCASE, p.last_name COLLATE NOCASE`).all(companyId, siteId, siteId, siteToday(siteId))
      .map((p) => ({ id: p.id, name: visitors.hostDisplayName(p) }));
  }

  function companyAtSite(companyId, siteId) {
    const c = visitors.companyHere(companyId, siteId, Date.now());
    return c && { id: c.id, name: c.name };
  }

  router.get("/companies/:id/hosts", (req, res) => {
    const company = companyAtSite(req.params.id, req.site.id);
    if (!company) throw fail(404, "That company isn't here.");
    res.json({ hosts: hostsOf(company.id, req.site.id) });
  });

  const lookupLimiter = createRateLimiter({ windowMs: 60 * 1000, maxFailures: LOOKUPS_PER_MINUTE, keyFor: (req) => `kiosk:${req.kiosk.id}` });
  function countLookup(req) {
    const key = `kiosk:${req.kiosk.id}`;
    if (lookupLimiter.retryAfter(key) > 0) throw fail(429, "Please wait a moment and try again.");
    lookupLimiter.recordFailure(key);
  }

  // Check-ins and check-outs, a kiosk at a time: far more than a queue of people can make, and
  // few enough that a script on the device can't fill the visit log and the desk's list.
  const visitLimiter = createRateLimiter({ windowMs: 60 * 1000, maxFailures: VISITS_PER_MINUTE, keyFor: (req) => `kiosk:${req.kiosk.id}` });
  function countVisit(req) {
    const key = `kiosk:${req.kiosk.id}`;
    if (visitLimiter.retryAfter(key) > 0) throw fail(429, "Please wait a moment and try again.");
    visitLimiter.recordFailure(key);
  }

  /**
   * The one visitor on record who is plainly the person registering: the same name (capitals,
   * accents and punctuation aside) and the same company of their own, email or phone.
   */
  function sameVisitor(v, contact, isEmail) {
    const typed = normalizeName(`${v.firstName} ${v.lastName}`);
    const org = normalizeName(v.organization);
    const digits = (s) => String(s || "").replace(/\D/g, "");
    const same = visitors.findByName(`${v.firstName} ${v.lastName}`)
      .map((id) => raw.prepare("SELECT id, first_name, last_name, organization, email, phone, citizenship FROM visitors WHERE id = ?").get(id))
      .filter((r) => r && normalizeName(`${r.first_name} ${r.last_name}`) === typed)
      .filter((r) => (org && normalizeName(r.organization) === org)
        || (contact && isEmail && String(r.email || "").toLowerCase() === contact.toLowerCase())
        || (contact && !isEmail && digits(contact).length >= 7 && digits(r.phone) === digits(contact)));
    return same.length === 1 ? same[0] : null;
  }

  function needFullName(name) {
    if (!isFullName(name)) throw fail(400, "Please enter your first and last name.");
  }

  // Who someone visits is asked, never shown: a name alone gets nothing back. And a name tried
  // against one company after another is given up on for a while, however right the next guess.
  // Counted by the visitor the name finds, so spelling it another way doesn't start a new count;
  // and only when there was something to guess (they are known here, at another company).
  const guessLimiter = createRateLimiter({ windowMs: GUESS_WINDOW_MS, maxFailures: GUESSES_PER_NAME });
  const guessKey = (req, id) => `kiosk:${req.kiosk.id}:visitor:${id}`;
  const guessedOut = (req, ids) => ids.some((id) => guessLimiter.retryAfter(guessKey(req, id)) > 0);
  const countGuess = (req, ids) => { for (const id of ids) guessLimiter.recordFailure(guessKey(req, id)); };

  /**
   * Check-in lookup, once they have said who they are visiting: the visitor with this name who
   * is known to that company (visited it before, or is expected there today), with their usual
   * host there and which of their own company and citizenship check-in still needs (not what
   * they are). Nobody, for a name the company doesn't know: they carry on as someone new, and
   * what the kiosk shows doesn't say whether the name is on record.
   */
  router.post("/lookup", (req, res) => {
    const name = String(req.body?.name || "").slice(0, 120);
    needFullName(name);
    const company = companyAtSite(req.body?.companyId, req.site.id);
    if (!company) throw fail(400, "Please choose who you are visiting.");
    countLookup(req);
    const ids = visitors.findByName(name).slice(0, 5);
    if (guessedOut(req, ids)) return res.json({ matches: [] });
    const known = [];
    for (const id of ids) {
      const expected = events ? events.expectedToday(id, req.site.id).find((e) => e.companyId === company.id) || null : null;
      const link = raw.prepare(`SELECT p.id AS host_id, p.first_name, p.last_name, p.preferred_name, p.active AS host_active
        FROM visitor_links l LEFT JOIN people p ON p.id = l.host_id WHERE l.visitor_id = ? AND l.company_id = ?`).get(id, company.id);
      if (expected || link) known.push({ id, expected, link });
    }
    // Two of that name known to the company: offering either would describe the other. They go
    // on as someone new, and their own company tells them apart at check-in.
    if (known.length !== 1) {
      if (!known.length) {
        countGuess(req, ids.filter((id) => raw.prepare("SELECT 1 FROM visitor_links l JOIN company_sites cs ON cs.company_id = l.company_id AND cs.site_id = ? WHERE l.visitor_id = ?").get(req.site.id, id)
          || (events && events.expectedToday(id, req.site.id).length)));
      }
      return res.json({ matches: [] });
    }
    const [{ id, expected, link }] = known;
    const v = raw.prepare("SELECT first_name, organization, citizenship FROM visitors WHERE id = ?").get(id);
    const usual = link?.host_id && link.host_active ? { hostId: link.host_id, hostName: visitors.hostDisplayName(link) } : { hostId: null, hostName: null };
    res.json({
      matches: [{
        ref: makeRef(req.kiosk.id, "visitor", id),
        firstName: v.first_name,
        needs: { organization: !v.organization, citizenship: !v.citizenship },
        companyId: company.id,
        companyName: company.name,
        // Expected today: that event's host comes before their usual one.
        ...(expected ? { hostId: expected.hostId ?? null, hostName: expected.hostName ?? null, expected: true } : usual)
      }]
    });
  });

  /**
   * Checks someone in, for the front desk to check their ID and give them a badge. Either
   * `ref` (from a lookup), with `details` { organization, citizenship } filling in what their
   * record lacks (never changing what it has), or `visitor` { firstName, lastName,
   * organization, citizenship, visitorType, contact } for someone new; plus `companyId`,
   * optional `hostId`, and `purpose`.
   */
  router.post("/checkin", (req, res) => {
    countVisit(req);
    const body = req.body || {};
    const company = companyAtSite(body.companyId, req.site.id);
    if (!company) throw fail(400, "Please choose who you are visiting.");
    const purpose = String(body.purpose || "").trim().slice(0, 200);
    if (!purpose) throw fail(400, "Please tell us what brings you in today.");
    const citizenshipOf = (value) => {
      const code = countryCode(value);
      if (!code) throw fail(400, "Please tell us your citizenship.");
      return code;
    };
    // Everything is checked before anyone new is saved, so a refused check-in leaves nothing behind.
    let hostId = null;
    if (body.hostId !== undefined && body.hostId !== null && body.hostId !== "") {
      hostId = Number(body.hostId);
      if (!hostsOf(company.id, req.site.id).some((h) => h.id === hostId)) throw fail(400, "Please choose your host again.");
    }
    let visitorId;
    let created = false;
    if (body.ref) {
      visitorId = takeRef(req.kiosk.id, "visitor", body.ref);
      if (!visitorId) throw fail(409, "That took a little long. Please start again.");
      const known = raw.prepare("SELECT organization, citizenship FROM visitors WHERE id = ? AND person_id IS NULL").get(visitorId);
      // Deleted, or moved to People, since they were looked up.
      if (!known) throw fail(409, "That took a little long. Please start again.");
      const d = body.details || {};
      const fill = {};
      if (!known.organization) {
        fill.organization = String(d.organization ?? d.organisation ?? "").trim().slice(0, 120);
        if (!fill.organization) throw fail(400, "Please enter your company.");
      }
      if (!known.citizenship) fill.citizenship = citizenshipOf(d.citizenship);
      if (Object.keys(fill).length) visitors.update(visitorId, fill, {});
    } else {
      const v = body.visitor || {};
      if (!String(v.firstName || "").trim() || !String(v.lastName || "").trim()) throw fail(400, "Please enter your first and last name.");
      const contact = String(v.contact || "").trim().slice(0, 254);
      const isEmail = contact.includes("@");
      if (isEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) throw fail(400, "That email address doesn't look right.");
      // A kiosk page from before the spelling changed sends the British one, until it reloads.
      if (v.organization === undefined && v.organisation !== undefined) v.organization = v.organisation;
      if (!String(v.organization || "").trim()) throw fail(400, "Please enter your company.");
      const citizenship = citizenshipOf(v.citizenship);
      // On record already under this name, with the same company of their own or the same email
      // or phone: the same person, seeing a company here they haven't before. They keep their
      // record (what it has isn't changed), and the kiosk says nothing different.
      const same = sameVisitor(v, contact, isEmail);
      if (same) {
        visitorId = same.id;
        if (!same.citizenship) visitors.update(visitorId, { citizenship }, {});
      }
      const visitor = same ? null : visitors.create({
        firstName: v.firstName,
        lastName: v.lastName,
        organization: v.organization,
        citizenship,
        visitorType: VISITOR_TYPES.includes(v.visitorType) ? v.visitorType : "Guest",
        email: isEmail ? contact : undefined,
        phone: !isEmail && contact ? contact : undefined
      }, { source: "kiosk", verified: false });
      if (visitor) {
        visitorId = visitor.id;
        created = true;
        audit(req, "visitor.add", `${visitor.firstName} ${visitor.lastName}`, `registered at the kiosk (${req.site.name})`);
      }
    }
    const blocked = raw.prepare("SELECT blocked, first_name, last_name FROM visitors WHERE id = ?").get(visitorId);
    if (blocked.blocked) {
      audit(req, "kiosk.blocked", `${blocked.first_name} ${blocked.last_name}`, `tried to check in to see ${company.name}`);
      return res.json({ ok: false, seeReception: true });
    }
    // Expected today by this company: the event's other points of contact come with the visit,
    // after the one they chose (or all of them, when they weren't sure whom).
    const expected = events ? events.expectedToday(visitorId, req.site.id).find((e) => e.companyId === company.id && (!hostId || e.hostIds.includes(hostId))) : null;
    const hostIds = [...new Set([...(hostId ? [hostId] : []), ...(expected ? expected.hostIds : [])])];
    const { visit, already } = visitors.checkIn({ visitorId, siteId: req.site.id, companyId: company.id, hostIds, purpose, by: `kiosk:${req.kiosk.name}`, kioskId: req.kiosk.id });
    if (!already) audit(req, "visit.checkin", `${visit.visitor.firstName} ${visit.visitor.lastName}`, `${visit.companyName}${visit.hostName ? `, host ${visit.hostName}` : ""}${created ? "; new visitor" : ""}`);
    // "Jane Doe, Sam Roe and Lee Poe", for the kiosk's closing words.
    // noBadge: an expected guest marked as needing none, so the kiosk doesn't promise them one.
    res.json({ ok: true, already, firstName: visit.visitor.firstName, companyName: visit.companyName, hostName: visit.hostName ? visit.hostName.replace(/, ([^,]*)$/, " and $1") : null, noBadge: visitors.noBadgeNeeded(visit.id) });
  });

  /**
   * Check-out lookup: the open visit at this site under this name to the company they say they
   * visited. One answer for no such visit, the wrong company and a name tried too often: nothing.
   */
  router.post("/checkout/lookup", (req, res) => {
    const name = String(req.body?.name || "").slice(0, 120);
    needFullName(name);
    const companyId = Number(req.body?.companyId);
    if (!Number.isInteger(companyId) || companyId <= 0) throw fail(400, "Please choose who you visited.");
    countLookup(req);
    const ids = visitors.findByName(name);
    if (guessedOut(req, ids)) return res.json({ matches: [] });
    const wanted = new Set(ids);
    const theirs = visitors.openAtSite(req.site.id).filter((v) => wanted.has(v.visitorId));
    const open = theirs.filter((v) => v.companyId === companyId);
    // Two of that name seeing the same company at once are told apart at the desk.
    if (open.length !== 1) {
      if (!open.length) countGuess(req, theirs.map((v) => v.visitorId));
      return res.json({ matches: [] });
    }
    res.json({ matches: [{ ref: makeRef(req.kiosk.id, "visit", open[0].id), firstName: open[0].visitor.firstName }] });
  });

  router.post("/checkout", (req, res) => {
    countVisit(req);
    const visitId = takeRef(req.kiosk.id, "visit", req.body?.ref);
    if (!visitId) throw fail(409, "That took a little long. Please start again.");
    const { visit } = visitors.checkOut(visitId, { method: "kiosk", by: `kiosk:${req.kiosk.name}` });
    audit(req, "visit.checkout", `${visit.visitor.firstName} ${visit.visitor.lastName}`, visit.companyName);
    res.json({ ok: true, firstName: visit.visitor.firstName });
  });

  return { router, COOKIE };
}

module.exports = { createKioskRoutes };

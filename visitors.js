/**
 * Visitors, the companies they visit (each with a usual host), and their visits.
 *
 * A visitor is not a tenant person: they belong to no company of the building, but may
 * be linked to any number of them. Visits record where (site), whom (company, host) and
 * when; the company's and host's names are copied onto the visit so the log still reads
 * correctly after a company or person is removed.
 *
 * Site limits: an account limited to some sites sees a visitor when they are linked to a
 * company it can see, have visited one of its sites or were added for one, sees only those
 * links, and only the visits at its sites.
 */
const { normalizeValue } = require("./fields");
const { matchNames, normalizeName } = require("./names");
const { likeWord } = require("./directory");
const { cleanDate, today, statusFor, recheckDays } = require("./clearance");
const { countryCode } = require("./countries");
const { badgeLabel } = require("./badges");

// Guests of a tenant, and people who come to do work or maintenance (not tied to a tenant).
const VISITOR_TYPES = ["Guest", "Service Technician"];
// What the front desk may check a visitor's identity with.
const ID_TYPES = ["Driver's license", "Passport", "CAC", "State ID", "Other government ID"];
/** The ID type that needs saying what it was (idOther). */
const OTHER_ID = "Other government ID";

/**
 * What the desk wrote for an Other government ID: required for that type (at most 80
 * characters), and null for any other.
 */
function cleanIdOther(idType, idOther) {
  if (idType !== OTHER_ID) return null;
  const s = String(idOther ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (!s) throw fail(400, "Say what the other government ID was (a military ID, a tribal ID, ...).");
  return s;
}

/** The time of day at a site ("14:05"), as events keep theirs. */
const clockAt = (timeZone, ms) => new Intl.DateTimeFormat("en-GB", { timeZone: timeZone || undefined, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);

// The most visitor badges kept for one visitor.
const MAX_RESERVED = 20;
// The longest a comment on a visit may be.
const MAX_COMMENT = 1000;

/** An ID as written in the audit log: "Other government ID: Military ID", else just its type. */
const idText = (idType, idOther) => (idOther ? `${idType}: ${idOther}` : idType);
// A visit's check-in: waiting for the desk to check their ID, then for a badge, then done.
// Visits from before this have none (they count as done).
const STAGES = ["id", "badge", "done"];

const VISITOR_SELECT = `SELECT v.*, (SELECT name FROM clearance_levels WHERE id = v.clearance_level_id) AS clearance_level_name,
  EXISTS (SELECT 1 FROM clearance_requests q WHERE q.holder_kind = 'visitor' AND q.holder_id = v.id AND q.status = 'open') AS clearance_requested FROM visitors v`;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CHECKOUT_METHODS = ["kiosk", "staff", "auto"];

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function text(v, max = 200) {
  const s = String(v ?? "").trim().replace(/\s+/g, " ").slice(0, max);
  return s || null;
}

function longText(v, max = 4000) {
  const s = String(v ?? "").replace(/\r\n/g, "\n").trim().slice(0, max);
  return s || null;
}

const inList = (ids) => ids.map(() => "?").join(",");

// How many points of contact an event or a visit may have.
const MAX_CONTACTS = 10;

/**
 * The ids in a list of points of contact (or one id, or nothing), each once in the order
 * given; null when one of them isn't an id.
 */
function contactIds(value) {
  const list = Array.isArray(value) ? value : value === null || value === undefined || value === "" ? [] : [value];
  const ids = [...new Set(list.map(Number))];
  return ids.every((n) => Number.isInteger(n) && n > 0) ? ids : null;
}

/** "Jane Doe", or "Janie Doe" when she goes by another name: how a host is shown. */
function hostDisplayName(p) {
  return `${p.preferred_name || p.first_name} ${p.last_name}`.trim();
}

function createVisitors({ db, fields }) {
  const raw = db.raw;

  // --- scope -------------------------------------------------------------------------

  /** SQL (alias v) limiting visitors to those `sites` may see; empty when unlimited. */
  function visitorScope(sites) {
    if (!sites) return { sql: "", params: [] };
    const ids = [...sites];
    if (!ids.length) return { sql: "0", params: [] };
    return {
      sql: `(EXISTS (SELECT 1 FROM visitor_links l JOIN company_sites cs ON cs.company_id = l.company_id WHERE l.visitor_id = v.id AND cs.site_id IN (${inList(ids)}))
        OR EXISTS (SELECT 1 FROM visits x WHERE x.visitor_id = v.id AND x.site_id IN (${inList(ids)}))
        OR v.added_site_id IN (${inList(ids)}))`,
      params: [...ids, ...ids, ...ids]
    };
  }

  // Kiosk visits from before check-in stages, still in the building without a badge: waiting for the desk.
  if (!db.getSetting("visits.stages_seeded")) {
    db.transaction(() => {
      raw.prepare(`UPDATE visits SET checkin_stage = 'id' WHERE checkin_stage IS NULL AND kiosk_id IS NOT NULL AND checked_out_at IS NULL AND badge_waived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM badge_assignments a WHERE a.holder_kind = 'visitor' AND a.holder_id = visits.visitor_id AND a.returned_at IS NULL)`).run();
      db.setSetting("visits.stages_seeded", "1");
    });
  }

  /** Refuses to change a visitor who is in the directory now: `v` is a record or a row. */
  function notMoved(v) {
    if (v.personId ?? v.person_id) throw fail(409, `${v.firstName ?? v.first_name} ${v.lastName ?? v.last_name} is in People now, not a visitor.`);
  }

  function companyVisible(companyId, sites) {
    if (!sites) return true;
    const ids = [...sites];
    return ids.length > 0 && Boolean(raw.prepare(`SELECT 1 FROM company_sites WHERE company_id = ? AND site_id IN (${inList(ids)})`).get(companyId, ...ids));
  }

  // --- reading ------------------------------------------------------------------------

  /** Links of the given visitors: Map(visitorId -> [{ companyId, companyName, hostId, hostName, notes }]). */
  function linksFor(ids, sites = null) {
    const out = new Map();
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const rows = raw.prepare(`SELECT l.visitor_id, l.company_id, l.host_id, l.notes, c.name AS company_name, p.first_name, p.last_name, p.preferred_name
        FROM visitor_links l JOIN companies c ON c.id = l.company_id LEFT JOIN people p ON p.id = l.host_id
        WHERE l.visitor_id IN (${inList(chunk)}) ORDER BY c.name`).all(...chunk);
      for (const r of rows) {
        if (!companyVisible(r.company_id, sites)) continue;
        if (!out.has(r.visitor_id)) out.set(r.visitor_id, []);
        out.get(r.visitor_id).push({ companyId: r.company_id, companyName: r.company_name, hostId: r.host_id, hostName: r.first_name ? hostDisplayName(r) : null, notes: r.notes || null });
      }
    }
    return out;
  }

  /** A badge kept for visitor `visitorId`: holder is who has it now ({ name, theirs: it is that visitor }), or null in stock. */
  const reservedOut = (b, visitorId) => ({
    id: b.id, number: b.number, facilityCode: b.facility_code ?? null, label: badgeLabel(b.facility_code, b.number),
    holder: b.holder_name ? { name: b.holder_name, theirs: b.holder_kind === "visitor" && b.holder_id === visitorId } : null
  });

  function records(rows, sites) {
    const ids = rows.map((r) => r.id);
    const links = linksFor(ids, sites);
    // The badges kept for each, in the order reserved, each with whoever has it now, if anyone:
    // it can be given to someone else while they're away.
    const reserved = new Map();
    if (ids.length) {
      for (const b of raw.prepare(`SELECT vr.visitor_id, b.id, b.number, b.facility_code, a.holder_kind, a.holder_id, a.holder_name FROM visitor_reserved_badges vr JOIN badges b ON b.id = vr.badge_id
        LEFT JOIN badge_assignments a ON a.badge_id = b.id AND a.returned_at IS NULL WHERE vr.visitor_id IN (${inList(ids)}) ORDER BY vr.rowid`).all(...ids)) {
        if (!reserved.has(b.visitor_id)) reserved.set(b.visitor_id, []);
        reserved.get(b.visitor_id).push(reservedOut(b, b.visitor_id));
      }
    }
    const values = fields.valuesFor("visitor", ids);
    const days = recheckDays(db);
    return rows.map((r) => ({
      id: r.id,
      firstName: r.first_name,
      lastName: r.last_name,
      organization: r.organization,
      visitorType: r.visitor_type || "Guest",
      citizenship: r.citizenship ?? null,
      // The visitor badges kept for them; reservedBadge is the first (null with none).
      reservedBadges: reserved.get(r.id) || [],
      reservedBadge: reserved.get(r.id)?.[0] ?? null,
      email: r.email,
      phone: r.phone,
      notes: r.notes,
      clearanceLevel: r.clearance_level_id ?? null,
      clearanceLevelName: r.clearance_level_name ?? null,
      clearanceGranted: r.clearance_granted ?? null,
      clearanceDebriefed: r.clearance_debriefed ?? null,
      clearanceDebriefedBy: r.clearance_debriefed_by ?? null,
      clearanceValidatedAt: r.clearance_validated_at ?? null,
      clearanceValidatedBy: r.clearance_validated_by ?? null,
      clearanceStatus: statusFor("visitor", { clearanceValidatedAt: r.clearance_validated_at, clearanceRequested: r.clearance_requested }, days),
      verified: Boolean(r.verified),
      blocked: Boolean(r.blocked),
      // In the directory now (duplicates.js): the person they are there, when and by whom moved.
      personId: r.person_id ?? null,
      movedAt: r.person_id ? r.moved_at : null,
      movedBy: r.person_id ? r.moved_by : null,
      source: r.source,
      lastVisitAt: r.last_visit_at,
      companies: links.get(r.id) || [],
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      values: values.get(r.id) || new Map()
    }));
  }

  /**
   * Visitors the caller may see. filter: "review" (registered at a kiosk, not yet checked
   * by staff), "blocked", or null. search: { columns, fieldIds } from access.searchable().
   * Those moved to People aren't visitors any more, and aren't listed.
   */
  function list({ q = "", search = { columns: ["v.first_name", "v.last_name"], fieldIds: [] }, sites = null, filter = null, limit = 100, offset = 0 } = {}) {
    const where = ["v.person_id IS NULL"];
    const params = [];
    const scope = visitorScope(sites);
    if (scope.sql) { where.push(scope.sql); params.push(...scope.params); }
    if (filter === "review") where.push("v.verified = 0");
    if (filter === "blocked") where.push("v.blocked = 1");
    const words = String(q || "").trim().split(/\s+/).filter(Boolean).slice(0, 8);
    // The companies column must only match companies the caller can see.
    const columns = search.columns.map((c) => (c.includes("visitor_links") && sites
      ? `(SELECT group_concat(c3.name, ' ') FROM visitor_links l3 JOIN companies c3 ON c3.id = l3.company_id WHERE l3.visitor_id = v.id AND EXISTS (SELECT 1 FROM company_sites cs3 WHERE cs3.company_id = c3.id AND cs3.site_id IN (${[...sites].join(",") || "NULL"})))`
      : c));
    for (const word of words) {
      const pattern = likeWord(word);
      const ors = columns.map((c) => `coalesce(${c}, '') LIKE ? ESCAPE '\\'`);
      params.push(...columns.map(() => pattern));
      if (search.fieldIds.length) {
        ors.push(`EXISTS (SELECT 1 FROM field_values fv WHERE fv.record_id = v.id AND fv.field_id IN (${inList(search.fieldIds)}) AND fv.value LIKE ? ESCAPE '\\')`);
        params.push(...search.fieldIds, pattern);
      }
      where.push(ors.length ? `(${ors.join(" OR ")})` : "0");
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = raw.prepare(`SELECT count(*) AS n FROM visitors v ${clause}`).get(...params).n;
    const rows = raw.prepare(`${VISITOR_SELECT} ${clause} ORDER BY v.verified, coalesce(v.last_visit_at, v.created_at) DESC, v.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
    return { records: records(rows, sites), total };
  }

  function get(id, { sites = null } = {}) {
    const scope = visitorScope(sites);
    const row = raw.prepare(`${VISITOR_SELECT} WHERE v.id = ?${scope.sql ? ` AND ${scope.sql}` : ""}`).get(id, ...scope.params);
    return row ? records([row], sites)[0] : null;
  }

  function reviewCount(sites = null) {
    const scope = visitorScope(sites);
    return raw.prepare(`SELECT count(*) AS n FROM visitors v WHERE v.verified = 0 AND v.person_id IS NULL${scope.sql ? ` AND ${scope.sql}` : ""}`).get(...scope.params).n;
  }

  /**
   * Every visitor the caller may see, for comparing with the directory (duplicates.js): just who
   * they are and how to reach them. `id`: that one only.
   */
  function forMatching({ sites = null, id = null } = {}) {
    const scope = visitorScope(sites);
    return raw.prepare(`SELECT v.id, v.first_name AS firstName, v.last_name AS lastName, v.organization, v.email, v.phone, v.blocked, v.last_visit_at AS lastVisitAt
      FROM visitors v WHERE v.person_id IS NULL${id ? " AND v.id = ?" : ""}${scope.sql ? ` AND ${scope.sql}` : ""}`).all(...(id ? [id] : []), ...scope.params)
      .map((v) => ({ ...v, blocked: Boolean(v.blocked) }));
  }

  // --- writing ------------------------------------------------------------------------

  function clean(input, existing) {
    const out = {};
    for (const [key, label] of [["firstName", "First name"], ["lastName", "Last name"]]) {
      if (input[key] !== undefined || !existing) {
        const v = text(input[key], 80);
        if (!v) throw fail(400, `${label} is required.`);
        out[key] = v;
      }
    }
    // From a page or kiosk that hasn't reloaded since the British spelling was dropped.
    if (input.organization === undefined && input.organisation !== undefined) input = { ...input, organization: input.organisation };
    if (input.organization !== undefined) out.organization = text(input.organization, 120);
    if (input.visitorType !== undefined) {
      const t = VISITOR_TYPES.find((x) => x.toLowerCase() === String(input.visitorType || "").trim().toLowerCase());
      if (!t) throw fail(400, `Visitor type is ${VISITOR_TYPES.join(" or ")}.`);
      out.visitorType = t;
    }
    if (input.citizenship !== undefined) {
      if (input.citizenship === null || input.citizenship === "") out.citizenship = null;
      else {
        const code = countryCode(input.citizenship);
        if (!code) throw fail(400, `"${input.citizenship}" isn't a country this app knows.`);
        out.citizenship = code;
      }
    }
    if (input.email !== undefined) {
      const v = text(input.email, 254);
      if (v && !EMAIL_RE.test(v)) throw fail(400, "Email must be an email address.");
      out.email = v ? v.toLowerCase() : null;
    }
    if (input.phone !== undefined) out.phone = text(input.phone, 40);
    if (input.notes !== undefined) out.notes = longText(input.notes);
    if (input.verified !== undefined) out.verified = Boolean(input.verified);
    if (input.blocked !== undefined) out.blocked = Boolean(input.blocked);
    if (input.clearanceLevel !== undefined) {
      const v = input.clearanceLevel;
      if (v === null || v === "") out.clearanceLevel = null;
      else if (!raw.prepare("SELECT 1 FROM clearance_levels WHERE id = ?").get(Number(v))) throw fail(400, "That clearance level doesn't exist.");
      else out.clearanceLevel = Number(v);
    }
    if (input.clearanceGranted !== undefined) out.clearanceGranted = cleanDate(input.clearanceGranted, "Clearance granted");
    return out;
  }

  function customValues(custom, { creating = false, editable = [], current = new Map() } = {}) {
    const out = new Map();
    for (const [def, value] of custom) out.set(def.id, normalizeValue(def, value));
    for (const def of editable) {
      if (!def.required || def.builtIn) continue;
      const after = out.has(def.id) ? out.get(def.id) : current.get(def.id) ?? null;
      if (after === null && (creating || out.has(def.id))) throw fail(400, `${def.label} is required.`);
    }
    return out;
  }

  /** The usual host for a link: someone in that company who can host, or null. */
  function checkHost(companyId, hostId) {
    if (hostId === null || hostId === undefined || hostId === "") return null;
    const id = Number(hostId);
    const p = raw.prepare("SELECT id, can_host, active FROM people WHERE id = ? AND company_id = ?").get(id, companyId);
    if (!p) throw fail(400, "The host must be someone in that company.");
    return id;
  }

  /** Adds or updates a link; the company must be one the caller can see. */
  function setLink(visitorId, { companyId, hostId = null, notes } = {}, { sites = null } = {}) {
    const cid = Number(companyId);
    if (!Number.isInteger(cid) || !raw.prepare("SELECT 1 FROM companies WHERE id = ?").get(cid)) throw fail(400, "Choose a company.");
    if (!companyVisible(cid, sites)) throw fail(403, "That company is not at one of your sites.");
    notMoved(raw.prepare("SELECT first_name, last_name, person_id FROM visitors WHERE id = ?").get(visitorId) || {});
    const host = checkHost(cid, hostId);
    raw.prepare(`INSERT INTO visitor_links (visitor_id, company_id, host_id, notes, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(visitor_id, company_id) DO UPDATE SET host_id = excluded.host_id, notes = coalesce(excluded.notes, visitor_links.notes)`)
      .run(visitorId, cid, host, notes === undefined ? null : text(notes, 200), Date.now());
    raw.prepare("UPDATE visitors SET updated_at = ? WHERE id = ?").run(Date.now(), visitorId);
  }

  function removeLink(visitorId, companyId, { sites = null } = {}) {
    if (!companyVisible(Number(companyId), sites)) throw fail(403, "That company is not at one of your sites.");
    notMoved(raw.prepare("SELECT first_name, last_name, person_id FROM visitors WHERE id = ?").get(visitorId) || {});
    const info = raw.prepare("DELETE FROM visitor_links WHERE visitor_id = ? AND company_id = ?").run(visitorId, companyId);
    if (!info.changes) throw fail(404, "The visitor isn't linked to that company.");
    raw.prepare("UPDATE visitors SET updated_at = ? WHERE id = ?").run(Date.now(), visitorId);
  }

  /**
   * Adds a visitor. `links`: [{ companyId, hostId }]. `siteId`: the site they're arriving at,
   * from the desk; their point of contact can then be at any company. Without it, an account
   * limited to some sites must link at least one company it can see, or it couldn't find the
   * visitor again.
   */
  function create(input, { custom = new Map(), editable = [], sites = null, source = "staff", verified = true } = {}) {
    const v = clean(input, null);
    const links = Array.isArray(input.links) ? input.links : [];
    const addedSite = input.siteId ? Number(input.siteId) : null;
    if (addedSite && !raw.prepare("SELECT 1 FROM sites WHERE id = ?").get(addedSite)) throw fail(400, "No such site.");
    if (addedSite && sites && !sites.has(addedSite)) throw fail(403, "This account can't add visitors at that site.");
    if (sites && !links.length && !addedSite) throw fail(400, "Link the visitor to a company at one of your sites.");
    const values = customValues(custom, { creating: true, editable });
    const now = Date.now();
    let id;
    db.transaction(() => {
      id = raw.prepare(`INSERT INTO visitors (first_name, last_name, organization, visitor_type, citizenship, email, phone, notes, clearance_level_id, clearance_granted, verified, blocked, source, added_site_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(v.firstName, v.lastName, v.organization ?? null, v.visitorType || "Guest", v.citizenship ?? null, v.email ?? null, v.phone ?? null, v.notes ?? null, v.clearanceLevel ?? null, v.clearanceGranted ?? null,
          (v.verified ?? verified) ? 1 : 0, v.blocked ? 1 : 0, source, addedSite, now, now).lastInsertRowid;
      for (const link of links) setLink(id, link, { sites: addedSite ? null : sites });
      fields.writeValues(id, values);
    });
    nameCache = null;
    return get(id);
  }

  function update(id, input, { custom = new Map(), editable = [], sites = null, keepValidation = false } = {}) {
    const existing = get(id, { sites });
    if (!existing) throw fail(404, "No such visitor.");
    notMoved(existing);
    const v = clean(input, existing);
    const values = customValues(custom, { editable, current: existing.values });
    const next = { ...existing, ...v };
    // Security validated a clearance for the name the record had. Under another name (more than
    // capitals, accents or punctuation) it is no longer validated: Security checks it again.
    // Unless it is Security renaming them (keepValidation): then it stays, and that is noted.
    const renamed = Boolean(existing.clearanceValidatedAt) && normalizeName(`${existing.firstName} ${existing.lastName}`) !== normalizeName(`${next.firstName} ${next.lastName}`);
    const cleared = renamed && !keepValidation;
    db.transaction(() => {
      raw.prepare(`UPDATE visitors SET first_name = ?, last_name = ?, organization = ?, visitor_type = ?, citizenship = ?, email = ?, phone = ?, notes = ?, clearance_level_id = ?, clearance_granted = ?,
        verified = ?, blocked = ?, updated_at = ? WHERE id = ?`)
        .run(next.firstName, next.lastName, next.organization, next.visitorType || "Guest", next.citizenship ?? null, next.email, next.phone, next.notes, next.clearanceLevel ?? null, next.clearanceGranted ?? null,
          next.verified ? 1 : 0, next.blocked ? 1 : 0, Date.now(), id);
      if (cleared) raw.prepare("UPDATE visitors SET clearance_validated_at = NULL, clearance_validated_by = NULL WHERE id = ?").run(id);
      fields.writeValues(id, values);
    });
    nameCache = null;
    const record = get(id, { sites });
    // For the caller to note and tell Security (clearance.renamed); not part of the record.
    if (renamed) Object.defineProperty(record, cleared ? "validationCleared" : "validationKept", { value: { from: `${existing.firstName} ${existing.lastName}`, to: `${record.firstName} ${record.lastName}` }, enumerable: false });
    return record;
  }

  /**
   * Keeps a visitor badge for a visitor: check-in offers it to them first. A visitor may have
   * several kept for them, and a badge may be kept for several visitors.
   */
  function reserveBadge(id, badgeId, { sites = null, now = Date.now() } = {}) {
    const existing = get(id, { sites });
    if (!existing) throw fail(404, "No such visitor.");
    notMoved(existing);
    const badge = raw.prepare("SELECT id, number, facility_code, type, status FROM badges WHERE id = ?").get(Number(badgeId));
    if (!badge) throw fail(404, "No such badge.");
    badge.label = badgeLabel(badge.facility_code, badge.number);
    if (badge.type !== "visitor") throw fail(400, `Badge ${badge.label} isn't a visitor badge.`);
    if (badge.status !== "active") throw fail(400, `Badge ${badge.label} is ${badge.status}.`);
    if (existing.reservedBadges.some((b) => b.id === badge.id)) throw fail(409, `Badge ${badge.label} is reserved for ${existing.firstName} ${existing.lastName} already.`);
    if (existing.reservedBadges.length >= MAX_RESERVED) throw fail(400, `A visitor has at most ${MAX_RESERVED} badges reserved.`);
    raw.prepare("INSERT INTO visitor_reserved_badges (visitor_id, badge_id, created_at) VALUES (?, ?, ?)").run(id, badge.id, now);
    raw.prepare("UPDATE visitors SET updated_at = ? WHERE id = ?").run(now, id);
    return get(id, { sites });
  }

  /** Stops keeping a badge for a visitor. Returns { visitor, badge } (the badge as it was kept). */
  function releaseBadge(id, badgeId, { sites = null, now = Date.now() } = {}) {
    const existing = get(id, { sites });
    if (!existing) throw fail(404, "No such visitor.");
    const badge = existing.reservedBadges.find((b) => b.id === Number(badgeId));
    if (!badge) throw fail(404, "That badge isn't reserved for them.");
    raw.prepare("DELETE FROM visitor_reserved_badges WHERE visitor_id = ? AND badge_id = ?").run(id, badge.id);
    raw.prepare("UPDATE visitors SET updated_at = ? WHERE id = ?").run(now, id);
    return { visitor: get(id, { sites }), badge };
  }

  function remove(id) {
    const existing = get(id);
    if (!existing) throw fail(404, "No such visitor.");
    db.transaction(() => {
      fields.forgetRecord("visitor", id);
      raw.prepare("UPDATE clearance_requests SET status = 'canceled', resolved_at = ? WHERE holder_kind = 'visitor' AND holder_id = ? AND status = 'open'").run(Date.now(), id);
      raw.prepare("DELETE FROM visitors WHERE id = ?").run(id);
    });
    nameCache = null;
    return existing;
  }

  /**
   * Folds visitor `fromId` into `intoId`: visits move across, links the target lacks are
   * added, custom values the target lacks are copied, then `fromId` is deleted.
   * carryClearance: only when Security merges does a clearance move to the other record;
   * otherwise merging would hand someone a clearance Security never validated.
   */
  function merge(fromId, intoId, { sites = null, carryClearance = false } = {}) {
    if (Number(fromId) === Number(intoId)) throw fail(400, "Choose a different visitor to merge into.");
    const from = get(fromId, { sites });
    const into = get(intoId, { sites });
    if (!from || !into) throw fail(404, "No such visitor.");
    notMoved(from);
    notMoved(into);
    let moved = 0;
    let clearanceDropped = false;
    db.transaction(() => {
      moved = raw.prepare("UPDATE visits SET visitor_id = ? WHERE visitor_id = ?").run(intoId, fromId).changes;
      raw.prepare(`INSERT OR IGNORE INTO visitor_links (visitor_id, company_id, host_id, notes, created_at)
        SELECT ?, company_id, host_id, notes, created_at FROM visitor_links WHERE visitor_id = ?`).run(intoId, fromId);
      raw.prepare(`INSERT OR IGNORE INTO field_values (field_id, record_id, value)
        SELECT v.field_id, ?, v.value FROM field_values v JOIN field_definitions d ON d.id = v.field_id WHERE d.entity = 'visitor' AND d.record_id IS NULL AND v.record_id = ?`).run(intoId, fromId);
      const fill = (a, b) => a ?? b ?? null;
      raw.prepare("INSERT OR IGNORE INTO visitor_reserved_badges (visitor_id, badge_id, created_at) SELECT ?, badge_id, created_at FROM visitor_reserved_badges WHERE visitor_id = ? ORDER BY rowid").run(intoId, fromId);
      raw.prepare("DELETE FROM visitor_reserved_badges WHERE visitor_id = ?").run(fromId);
      raw.prepare("UPDATE visitors SET added_site_id = coalesce(added_site_id, (SELECT added_site_id FROM visitors WHERE id = ?)) WHERE id = ?").run(fromId, intoId);
      raw.prepare("UPDATE visitors SET organization = ?, citizenship = ?, email = ?, phone = ?, notes = ?, last_visit_at = (SELECT max(checked_in_at) FROM visits WHERE visitor_id = ?), blocked = max(blocked, ?), updated_at = ? WHERE id = ?")
        .run(fill(into.organization, from.organization), fill(into.citizenship, from.citizenship), fill(into.email, from.email), fill(into.phone, from.phone),
          [into.notes, from.notes].filter(Boolean).join("\n\n") || null, intoId, from.blocked ? 1 : 0, Date.now(), intoId);
      // A clearance only the merged-away record has is kept, with when it was validated, when
      // Security merges; anyone else's merge leaves it behind.
      if (!into.clearanceLevel && from.clearanceLevel && !carryClearance) clearanceDropped = true;
      if (!into.clearanceLevel && from.clearanceLevel && carryClearance) {
        raw.prepare("UPDATE visitors SET clearance_level_id = ?, clearance_granted = ?, clearance_validated_at = ?, clearance_validated_by = ?, clearance_debriefed = ?, clearance_debriefed_by = ? WHERE id = ?")
          .run(from.clearanceLevel, from.clearanceGranted, from.clearanceValidatedAt, from.clearanceValidatedBy, from.clearanceDebriefed, from.clearanceDebriefedBy, intoId);
      }
      // Waiting validation requests follow them too.
      raw.prepare("UPDATE clearance_requests SET holder_id = ? WHERE holder_kind = 'visitor' AND holder_id = ?").run(intoId, fromId);
      // Badges they held, and events they were expected at, follow them.
      raw.prepare("UPDATE badge_assignments SET holder_id = ? WHERE holder_kind = 'visitor' AND holder_id = ?").run(intoId, fromId);
      raw.prepare("INSERT OR IGNORE INTO event_guests (event_id, visitor_id, visit_id, badge_id, added_at) SELECT event_id, ?, visit_id, badge_id, added_at FROM event_guests WHERE visitor_id = ?").run(intoId, fromId);
      fields.forgetRecord("visitor", fromId);
      raw.prepare("DELETE FROM visitors WHERE id = ?").run(fromId);
    });
    nameCache = null;
    return { from, into: get(intoId, { sites }), visitsMoved: moved, clearanceDropped };
  }

  // --- finding by name (the kiosk) ------------------------------------------------------

  let nameCache = null; // [{ id, firstName, lastName }], rebuilt after any change

  /** Visitors whose name matches `typed` (see names.js), best first; never one who is in People now. */
  function findByName(typed) {
    if (!nameCache) nameCache = raw.prepare("SELECT id, first_name AS firstName, last_name AS lastName FROM visitors").all();
    // Asked each time: a move, or deleting the person, happens elsewhere.
    const moved = new Set(raw.prepare("SELECT id FROM visitors WHERE person_id IS NOT NULL").all().map((r) => r.id));
    return matchNames(typed, moved.size ? nameCache.filter((c) => !moved.has(c.id)) : nameCache).map((c) => c.id);
  }

  // --- visits ---------------------------------------------------------------------------

  function visitRow(r) {
    return r && {
      id: r.id,
      siteId: r.site_id,
      siteName: r.site_name,
      visitorId: r.visitor_id,
      visitor: { id: r.visitor_id, firstName: r.first_name, lastName: r.last_name, organization: r.organization, verified: Boolean(r.verified), blocked: Boolean(r.blocked), citizenship: r.citizenship ?? null },
      companyId: r.company_id,
      companyName: r.company_name,
      // Its points of contact: hostId is the first, hostIds all of them in the order given (those
      // still in the directory), and hostName their names as they were when the visit was made.
      hostId: r.host_id,
      hostIds: r.host_ids ? String(r.host_ids).split(",").map(Number) : r.host_id ? [r.host_id] : [],
      hostName: r.host_name,
      purpose: r.purpose,
      visitorType: r.visitor_type || null,
      checkinStage: r.checkin_stage || "done",
      idType: r.id_type || null,
      idOther: r.id_other || null,
      idVerifiedAt: r.id_verified_at ?? null,
      idVerifiedBy: r.id_verified_by || null,
      checkedInAt: r.checked_in_at,
      checkedInBy: r.checked_in_by,
      kioskId: r.kiosk_id,
      kioskName: r.kiosk_name,
      checkedOutAt: r.checked_out_at,
      checkoutMethod: r.checkout_method,
      checkedOutBy: r.checked_out_by,
      // No badge was needed (said at check-in, or ahead of time for an expected guest), and who said so.
      badgeWaivedAt: r.badge_waived_at ?? null,
      badgeWaivedBy: r.badge_waived_by || null,
      // How many times its check-in or check-out time has been corrected, which of them, and the latest.
      timesCorrected: r.time_changes || 0,
      timeChanged: r.time_changes ? { in: String(r.changed_fields || "").split(",").includes("in"), out: String(r.changed_fields || "").split(",").includes("out") } : null,
      lastCorrection: r.time_changes ? { reason: r.last_reason, by: r.last_by, at: r.last_at } : null,
      // How many times where it was, who they visited, what for, the ID shown or the badge has been corrected since.
      detailsChanged: r.detail_changes || 0,
      // The visitor badges they had on this visit, and whether one was recorded after it.
      badges: r.badge_labels ? String(r.badge_labels).split(", ") : [],
      badgeRecordedLater: Boolean(r.badge_recorded_later),
      // What staff have noted against it, oldest first: [{ id, body, by, at }].
      comments: r.comments_json ? JSON.parse(r.comments_json) : []
    };
  }

  // A visit's badges: given with it, or (given before badges went with visits) given to the
  // visitor while they were there.
  const VISIT_BADGE_WHERE = `a.holder_kind = 'visitor' AND a.holder_id = x.visitor_id AND (a.visit_id = x.id
    OR (a.visit_id IS NULL AND a.assigned_at >= x.checked_in_at AND a.assigned_at <= coalesce(x.checked_out_at, 9007199254740991)))`;
  const VISIT_BADGES = `(SELECT group_concat(coalesce(b.facility_code || '-', '') || b.number, ', ') FROM badge_assignments a JOIN badges b ON b.id = a.badge_id WHERE ${VISIT_BADGE_WHERE}) AS badge_labels,
    (SELECT max(a.note = 'Recorded after the visit') FROM badge_assignments a WHERE ${VISIT_BADGE_WHERE}) AS badge_recorded_later`;
  const VISIT_SELECT = `SELECT x.*, s.name AS site_name, v.first_name, v.last_name, v.organization, v.verified, v.blocked, v.citizenship, k.name AS kiosk_name,
    (SELECT count(*) FROM visit_time_changes c WHERE c.visit_id = x.id) AS time_changes,
    (SELECT count(*) FROM visit_changes c WHERE c.visit_id = x.id AND (c.field IN ('site', 'company', 'contact', 'purpose', 'id') OR (c.field = 'badge' AND c.from_text IS NOT NULL))) AS detail_changes,
    (SELECT group_concat(DISTINCT c.field) FROM visit_time_changes c WHERE c.visit_id = x.id) AS changed_fields,
    (SELECT c.reason FROM visit_time_changes c WHERE c.visit_id = x.id ORDER BY c.changed_at DESC, c.id DESC LIMIT 1) AS last_reason,
    (SELECT c.changed_by FROM visit_time_changes c WHERE c.visit_id = x.id ORDER BY c.changed_at DESC, c.id DESC LIMIT 1) AS last_by,
    (SELECT c.changed_at FROM visit_time_changes c WHERE c.visit_id = x.id ORDER BY c.changed_at DESC, c.id DESC LIMIT 1) AS last_at,
    (SELECT group_concat(vc.person_id ORDER BY vc.position, vc.person_id) FROM visit_contacts vc WHERE vc.visit_id = x.id) AS host_ids,
    (SELECT json_group_array(json_object('id', m.id, 'body', m.body, 'by', m.created_by, 'at', m.created_at) ORDER BY m.created_at, m.id) FROM visit_comments m WHERE m.visit_id = x.id) AS comments_json,
    ${VISIT_BADGES}
    FROM visits x JOIN sites s ON s.id = x.site_id JOIN visitors v ON v.id = x.visitor_id LEFT JOIN kiosks k ON k.id = x.kiosk_id`;

  function getVisit(id, { sites = null } = {}) {
    const ids = sites ? [...sites] : null;
    const r = raw.prepare(`${VISIT_SELECT} WHERE x.id = ?${ids ? ` AND x.site_id IN (${inList(ids) || "NULL"})` : ""}`).get(id, ...(ids || []));
    return visitRow(r);
  }

  /**
   * Visits the caller may see. status: "open", "closed" or "all". from/to: timestamps on
   * the check-in time. q: words matched against visitor, company and host names, and the
   * visit's comments.
   */
  function listVisits({ sites = null, siteId = null, status = "all", from = null, to = null, companyId = null, hostId = null, visitorId = null, corrected = false, q = "", limit = 100, offset = 0 } = {}) {
    const where = [];
    const params = [];
    if (sites) {
      const ids = [...sites];
      where.push(ids.length ? `x.site_id IN (${inList(ids)})` : "0");
      params.push(...ids);
    }
    if (siteId) { where.push("x.site_id = ?"); params.push(siteId); }
    if (status === "open") where.push("x.checked_out_at IS NULL");
    if (status === "closed") where.push("x.checked_out_at IS NOT NULL");
    if (from) { where.push("x.checked_in_at >= ?"); params.push(from); }
    if (to) { where.push("x.checked_in_at < ?"); params.push(to); }
    if (companyId) { where.push("x.company_id = ?"); params.push(companyId); }
    if (hostId) { where.push("(x.host_id = ? OR EXISTS (SELECT 1 FROM visit_contacts vc WHERE vc.visit_id = x.id AND vc.person_id = ?))"); params.push(hostId, hostId); }
    if (visitorId) { where.push("x.visitor_id = ?"); params.push(visitorId); }
    // Only visits whose times have been corrected.
    if (corrected) where.push("EXISTS (SELECT 1 FROM visit_time_changes c WHERE c.visit_id = x.id)");
    for (const word of String(q || "").trim().split(/\s+/).filter(Boolean).slice(0, 8)) {
      const p = likeWord(word);
      where.push("(v.first_name LIKE ? ESCAPE '\\' OR v.last_name LIKE ? ESCAPE '\\' OR coalesce(v.organization, '') LIKE ? ESCAPE '\\' OR coalesce(x.company_name, '') LIKE ? ESCAPE '\\' OR coalesce(x.host_name, '') LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM visit_comments m WHERE m.visit_id = x.id AND m.body LIKE ? ESCAPE '\\'))");
      params.push(p, p, p, p, p, p);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = raw.prepare(`SELECT count(*) AS n FROM visits x JOIN visitors v ON v.id = x.visitor_id ${clause}`).get(...params).n;
    const rows = raw.prepare(`${VISIT_SELECT} ${clause} ORDER BY ${status === "open" ? "x.checked_in_at" : "x.checked_in_at DESC"}, x.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
    return { visits: rows.map(visitRow), total };
  }

  /** The visitor's open visit at `siteId`, if any. */
  function openVisit(visitorId, siteId) {
    const r = raw.prepare(`${VISIT_SELECT} WHERE x.visitor_id = ? AND x.site_id = ? AND x.checked_out_at IS NULL ORDER BY x.checked_in_at DESC`).get(visitorId, siteId);
    return visitRow(r);
  }

  /**
   * An active company that may be visited at `siteId`: one at that site, or for the day one
   * with a visitor event there today (a tenant using another site's conference room).
   */
  function companyHere(companyId, siteId, now = Date.now()) {
    const site = raw.prepare("SELECT time_zone FROM sites WHERE id = ?").get(Number(siteId));
    if (!site) return null;
    return raw.prepare(`SELECT c.* FROM companies c WHERE c.id = ? AND c.active = 1
      AND (EXISTS (SELECT 1 FROM company_sites cs WHERE cs.company_id = c.id AND cs.site_id = ?)
        OR EXISTS (SELECT 1 FROM visitor_events e WHERE e.company_id = c.id AND e.site_id = ? AND e.date = ?))`)
      .get(Number(companyId), Number(siteId), Number(siteId), today(site.time_zone, now)) || null;
  }

  /**
   * The open sites a directory person is assigned to, as a point of contact: those of their
   * company (or, for the day, where it has a visitor event), and only their own site if they have one.
   */
  function sitesOfContact({ companyId, siteId = null }) {
    return raw.prepare("SELECT id FROM sites WHERE active = 1").all().map((s) => s.id)
      .filter((id) => (!siteId || siteId === id) && companyHere(companyId, id));
  }

  const activeCompany = (id) => raw.prepare("SELECT * FROM companies WHERE id = ? AND active = 1").get(Number(id)) || null;

  /**
   * The points of contact given for a visit to `company`, as their directory rows in the order
   * given: active people in that company. Throws when one isn't, or there are too many.
   */
  function contactsFor(company, given, { one = "The host must be someone in that company." } = {}) {
    const ids = contactIds(given);
    if (!ids) throw fail(400, one);
    if (ids.length > MAX_CONTACTS) throw fail(400, `A visit has at most ${MAX_CONTACTS} points of contact.`);
    const find = raw.prepare("SELECT * FROM people WHERE id = ? AND company_id = ? AND active = 1");
    const people = ids.map((id) => find.get(id, company.id));
    if (people.some((p) => !p)) throw fail(400, ids.length > 1 ? "Each point of contact must be someone in that company." : one);
    return people;
  }

  /** Makes `people` a visit's points of contact, in that order. */
  function setVisitContacts(visitId, people) {
    raw.prepare("DELETE FROM visit_contacts WHERE visit_id = ?").run(visitId);
    const add = raw.prepare("INSERT INTO visit_contacts (visit_id, person_id, position) VALUES (?, ?, ?)");
    people.forEach((p, i) => add.run(visitId, p.id, i));
  }

  /** The names of a visit's points of contact, as kept with it: "Jane Doe, Sam Roe". */
  const contactNames = (people) => people.map(hostDisplayName).join(", ") || null;

  /**
   * Checks a visitor in at `siteId` to see `companyId` and its points of contact there
   * (`hostIds`, a list, or `hostId`, one; optional). The company must be active, wherever it is
   * (a tenant may use a room at another site; the kiosk checks for itself that a company is at
   * its site), and each contact in that company. A visitor already in the building at that
   * site gets their open visit back rather than a second one. Links the visitor to the
   * company, with the first contact as their usual host when given.
   */
  function checkIn({ visitorId, siteId, companyId, hostId = null, hostIds = null, purpose = null, by = null, kioskId = null, idType = null, idOther = null, now = Date.now() }) {
    const visitor = raw.prepare("SELECT * FROM visitors WHERE id = ?").get(visitorId);
    if (!visitor) throw fail(404, "No such visitor.");
    notMoved(visitor);
    const site = raw.prepare("SELECT * FROM sites WHERE id = ?").get(siteId);
    if (!site || !site.active) throw fail(400, "That site isn't open.");
    const company = activeCompany(companyId);
    if (!company) throw fail(400, "Choose an active company.");
    const hosts = contactsFor(company, hostIds ?? hostId);
    const host = hosts[0] || null;
    if (idType !== null && !ID_TYPES.includes(idType)) throw fail(400, `The ID is one of: ${ID_TYPES.join(", ")}.`);
    const other = idType ? cleanIdOther(idType, idOther) : null;
    const already = openVisit(visitorId, siteId);
    if (already) return { visit: already, already: true };
    let id;
    db.transaction(() => {
      // Checked by the desk as they arrive: on to the badge. Otherwise (the kiosk) the desk checks their ID first.
      id = raw.prepare(`INSERT INTO visits (site_id, visitor_id, company_id, company_name, host_id, host_name, purpose, visitor_type, checkin_stage, id_type, id_other, id_verified_at, id_verified_by, checked_in_at, checked_in_by, kiosk_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(siteId, visitorId, company.id, company.name, host ? host.id : null, contactNames(hosts), text(purpose, 200), visitor.visitor_type || "Guest",
          idType ? "badge" : "id", idType, other, idType ? now : null, idType ? by : null, now, by, kioskId).lastInsertRowid;
      setVisitContacts(id, hosts);
      const link = raw.prepare("SELECT host_id FROM visitor_links WHERE visitor_id = ? AND company_id = ?").get(visitorId, company.id);
      if (!link) raw.prepare("INSERT INTO visitor_links (visitor_id, company_id, host_id, created_at) VALUES (?, ?, ?, ?)").run(visitorId, company.id, host ? host.id : null, now);
      else if (host && link.host_id !== host.id) raw.prepare("UPDATE visitor_links SET host_id = ? WHERE visitor_id = ? AND company_id = ?").run(host.id, visitorId, company.id);
      raw.prepare("UPDATE visitors SET last_visit_at = ?, updated_at = ? WHERE id = ?").run(now, now, visitorId);
      // Expected today at this site: the arrival is noted against the event. So is coming back
      // to one they left that is still on (its end time not reached, or with no times at all).
      raw.prepare(`UPDATE event_guests SET visit_id = ? WHERE visitor_id = ?
        AND event_id IN (SELECT id FROM visitor_events WHERE site_id = ? AND date = ?)
        AND (visit_id IS NULL OR (visit_id IN (SELECT id FROM visits WHERE checked_out_at IS NOT NULL)
          AND event_id IN (SELECT id FROM visitor_events WHERE end_time > ? OR (end_time IS NULL AND start_time IS NULL))))`)
        .run(id, visitorId, siteId, today(site.time_zone, now), clockAt(site.time_zone, now));
      waiveForGuest(id, now);
    });
    return { visit: getVisit(id), already: false };
  }

  /** The company a directory person is in (a point of contact), or null. */
  function companyOfPerson(personId) {
    return raw.prepare("SELECT company_id FROM people WHERE id = ? AND active = 1").get(Number(personId))?.company_id ?? null;
  }

  /**
   * The desk has checked the visitor's ID (`idType`, with `idOther` saying what an Other
   * government ID was): the visit goes on to its badge.
   */
  function verifyId(visitId, { idType, idOther = null, by = null, sites = null, now = Date.now() } = {}) {
    if (!ID_TYPES.includes(idType)) throw fail(400, `Choose the ID: ${ID_TYPES.join(", ")}.`);
    const other = cleanIdOther(idType, idOther);
    const visit = getVisit(visitId, { sites });
    if (!visit || visit.checkedOutAt) throw fail(404, "No such visit in the building.");
    // Checked again (the desk went back a step) until their badge is given; then it stands.
    if (!["id", "badge"].includes(visit.checkinStage)) throw fail(409, `${visit.visitor.firstName} ${visit.visitor.lastName}'s check-in is finished.`);
    db.transaction(() => {
      raw.prepare("UPDATE visits SET checkin_stage = 'badge', id_type = ?, id_other = ?, id_verified_at = ?, id_verified_by = ? WHERE id = ?").run(idType, other, now, by, visitId);
      waiveForGuest(visitId, now);
    });
    return getVisit(visitId);
  }

  // An expected guest marked as needing no badge, at an event this visit is noted against, with
  // no badge picked for them at another of the day's events.
  const NO_BADGE_GUEST = `SELECT g.no_badge_by FROM event_guests g WHERE g.visit_id = ? AND g.no_badge = 1
    AND NOT EXISTS (SELECT 1 FROM event_guests o WHERE o.visit_id = g.visit_id AND o.badge_id IS NOT NULL) LIMIT 1`;

  /** Whether a visit is an expected guest's who was marked as needing no badge. */
  function noBadgeNeeded(visitId) {
    return Boolean(raw.prepare(NO_BADGE_GUEST).get(Number(visitId)));
  }

  /**
   * An expected guest marked as needing no badge: once their ID is checked (the visit waits
   * for its badge), the check-in is done, on the word of whoever marked them.
   */
  function waiveForGuest(visitId, now) {
    const guest = raw.prepare(NO_BADGE_GUEST).get(visitId);
    if (guest) raw.prepare("UPDATE visits SET checkin_stage = 'done', badge_waived_at = ?, badge_waived_by = ? WHERE id = ? AND checkin_stage = 'badge'").run(now, guest.no_badge_by, visitId);
  }

  /** Moves a visit on to `stage` (done once a badge is given, or none is needed). */
  function setStage(visitId, stage) {
    if (!STAGES.includes(stage)) throw fail(400, "Unknown check-in stage.");
    raw.prepare("UPDATE visits SET checkin_stage = ? WHERE id = ?").run(stage, visitId);
    return getVisit(visitId);
  }

  /**
   * Changes an open visit's purpose, company and points of contact (the desk's confirm step):
   * `hostIds`, a list, or `hostId`, one. At least one is required.
   */
  function updateVisit(visitId, { companyId, hostId, hostIds, purpose } = {}, { sites = null } = {}) {
    const visit = getVisit(visitId, { sites });
    if (!visit || visit.checkedOutAt) throw fail(404, "No such visit in the building.");
    const company = activeCompany(companyId ?? visit.companyId);
    if (!company) throw fail(400, "Choose an active company.");
    const one = "Choose the point of contact, someone at that company.";
    const hosts = contactsFor(company, hostIds ?? hostId ?? visit.hostIds, { one });
    if (!hosts.length) throw fail(400, one);
    db.transaction(() => {
      raw.prepare("UPDATE visits SET company_id = ?, company_name = ?, host_id = ?, host_name = ?, purpose = ? WHERE id = ?")
        .run(company.id, company.name, hosts[0].id, contactNames(hosts), purpose !== undefined ? text(purpose, 200) : visit.purpose, visitId);
      setVisitContacts(visitId, hosts);
    });
    return getVisit(visitId);
  }

  /**
   * Cancels a check-in the desk hasn't finished (waiting for their ID to be checked, or for a
   * badge): the visit is taken off the record, as if they hadn't come, and an event they were
   * expected at expects them again. A finished check-in can't be cancelled: they are checked
   * out instead. Returns the visit as it was.
   */
  function cancelCheckIn(visitId, { sites = null } = {}) {
    const visit = getVisit(visitId, { sites });
    if (!visit || visit.checkedOutAt) throw fail(404, "No such visit in the building.");
    if (!["id", "badge"].includes(visit.checkinStage)) throw fail(409, `${visit.visitor.firstName} ${visit.visitor.lastName}'s check-in is finished. Check them out instead.`);
    db.transaction(() => {
      raw.prepare("DELETE FROM visits WHERE id = ?").run(visit.id);
      raw.prepare("UPDATE visitors SET last_visit_at = (SELECT max(checked_in_at) FROM visits WHERE visitor_id = ?) WHERE id = ?").run(visit.visitorId, visit.visitorId);
    });
    return visit;
  }

  /**
   * A guest who leaves before a later event of that day begins is expected at it again: the
   * events this visit was noted against that start after `outAt` (the site's time) let go of it,
   * so they show as expected, with the check-in the desk and the kiosk offer.
   */
  function releaseLaterEvents(visit, outAt) {
    const zone = raw.prepare("SELECT time_zone FROM sites WHERE id = ?").get(visit.siteId)?.time_zone;
    raw.prepare(`UPDATE event_guests SET visit_id = NULL WHERE visit_id = ?
      AND event_id IN (SELECT id FROM visitor_events WHERE date = ? AND start_time > ?)`).run(visit.id, today(zone, outAt), clockAt(zone, outAt));
  }

  /** Ends a visit. method: kiosk, staff or auto; `at` defaults to now. */
  function checkOut(visitId, { method = "staff", by = null, at = Date.now(), sites = null } = {}) {
    if (!CHECKOUT_METHODS.includes(method)) throw fail(400, "Unknown check-out method.");
    const visit = getVisit(visitId, { sites });
    if (!visit) throw fail(404, "No such visit.");
    if (visit.checkedOutAt) return { visit, already: true };
    const outAt = Math.max(at, visit.checkedInAt);
    db.transaction(() => {
      raw.prepare("UPDATE visits SET checked_out_at = ?, checkout_method = ?, checked_out_by = ? WHERE id = ? AND checked_out_at IS NULL").run(outAt, method, by, visitId);
      releaseLaterEvents(visit, outAt);
    });
    return { visit: getVisit(visitId), already: false };
  }

  /**
   * Notes a comment against a visit (open or ended), with who wrote it. Returns { visit, comment }.
   */
  function addComment(visitId, { body, by = null, sites = null, now = Date.now() } = {}) {
    const visit = getVisit(visitId, { sites });
    if (!visit) throw fail(404, "No such visit.");
    const words = String(body ?? "").replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    if (!words) throw fail(400, "Write the comment.");
    if (words.length > MAX_COMMENT) throw fail(400, `Keep a comment to ${MAX_COMMENT} characters.`);
    const id = Number(raw.prepare("INSERT INTO visit_comments (visit_id, body, created_by, created_at) VALUES (?, ?, ?, ?)").run(visit.id, words, by, now).lastInsertRowid);
    return { visit: getVisit(visit.id), comment: { id, body: words, by, at: now } };
  }

  /** Takes a comment off a visit; what it said stays in the visit's changes. Returns { visit, comment } (the comment as it was). */
  function removeComment(visitId, commentId, { sites = null, by = null } = {}) {
    const visit = getVisit(visitId, { sites });
    const comment = visit?.comments.find((c) => c.id === Number(commentId));
    if (!comment) throw fail(404, "No such comment.");
    db.transaction(() => {
      raw.prepare("DELETE FROM visit_comments WHERE id = ? AND visit_id = ?").run(comment.id, visit.id);
      logVisitChange(visit.id, { field: "comment", from: `${comment.by || "staff"}: ${comment.body}`, to: null, by });
    });
    return { visit: getVisit(visit.id), comment };
  }

  /** Keeps a change to a visit's entry with it: what it was, what it became, why, who and when. */
  function logVisitChange(visitId, { field, from = null, to = null, reason = null, by = null, at = Date.now() } = {}) {
    raw.prepare("INSERT INTO visit_changes (visit_id, field, from_text, to_text, reason, changed_by, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(Number(visitId), field, from === null ? null : String(from).slice(0, 2000), to === null ? null : String(to).slice(0, 2000), reason || null, by, at);
  }

  /**
   * Corrects a visit's entry in the log, open or ended: the site it was at (`siteId`, an open
   * one the caller sees), who they visited (`hostIds`, its points of contact, whose company
   * comes with them unless `companyId` says), what for (`purpose`), the ID they showed
   * (`idType`, with `idOther` for an Other government ID; once their ID has been checked), and
   * when they arrived and left (as correctTimes). Any change needs the `reason`. Only what is given and differs is
   * changed, all of it or none, and each change is kept with the visit. A visit moved to
   * another site lets go of the events it was noted against at the old one (their guest is
   * expected there again) and is noted against those of its day at the new one.
   * Returns { visit, changes: [{ field: site, company, contact, purpose or id, from, to }], times
   * (correctTimes' answer, or null), reason }.
   */
  function editVisit(visitId, { siteId, companyId, hostIds, purpose, idType, idOther, checkedInAt, checkedOutAt, reason, by = null, sites = null, now = Date.now(), allowNone = false } = {}) {
    const visit = getVisit(visitId, { sites });
    if (!visit) throw fail(404, "No such visit.");
    const why = String(reason ?? "").trim().replace(/\s+/g, " ");
    if (why.length > 500) throw fail(400, "Keep the reason to 500 characters.");
    const changes = [];
    let site = null;
    if (siteId !== undefined && Number(siteId) !== visit.siteId) {
      site = raw.prepare("SELECT * FROM sites WHERE id = ?").get(Number(siteId)) || null;
      if (!site || !site.active) throw fail(400, "Choose a site that is open.");
      if (sites && !sites.has(site.id)) throw fail(403, "This account can't see that site.");
      // Still in the building: not at a site where another visit of theirs is open.
      if (!visit.checkedOutAt && openVisit(visit.visitorId, site.id)) throw fail(409, `${visit.visitor.firstName} ${visit.visitor.lastName} is in the building at ${site.name} already, on another visit.`);
      changes.push({ field: "site", from: visit.siteName, to: site.name });
    }
    let company = null;
    let hosts = null;
    const given = hostIds === undefined ? undefined : contactIds(hostIds);
    if (given === null) throw fail(400, "Each point of contact must be someone in the directory.");
    if (given !== undefined && String(given) !== String(visit.hostIds)) {
      if (!given.length) throw fail(400, "Choose the point of contact, someone at the company they visited.");
      company = activeCompany(Number(companyId) > 0 ? companyId : companyOfPerson(given[0]));
      if (!company) throw fail(400, "That point of contact isn't in the directory.");
      hosts = contactsFor(company, given, { one: "The point of contact must be someone at that company." });
      if (company.name !== visit.companyName) changes.push({ field: "company", from: visit.companyName || null, to: company.name });
      if (contactNames(hosts) !== visit.hostName) changes.push({ field: "contact", from: visit.hostName || null, to: contactNames(hosts) });
    }
    const nextPurpose = purpose === undefined ? undefined : text(purpose, 200);
    const purposeChanged = nextPurpose !== undefined && nextPurpose !== (visit.purpose || null);
    if (purposeChanged) changes.push({ field: "purpose", from: visit.purpose || null, to: nextPurpose });
    // The ID they showed: one of the kinds the desk checks, corrected once theirs has been checked.
    let nextId = null;
    if (idType !== undefined && idType !== null && idType !== "") {
      if (!ID_TYPES.includes(idType)) throw fail(400, `The ID shown is one of: ${ID_TYPES.join(", ")}.`);
      const other = cleanIdOther(idType, idOther === undefined && idType === visit.idType ? visit.idOther : idOther);
      if (idType !== visit.idType || other !== (visit.idOther || null)) {
        if (visit.checkinStage === "id") throw fail(409, `${visit.visitor.firstName} ${visit.visitor.lastName}'s ID hasn't been checked yet: check it to finish their check-in.`);
        nextId = { type: idType, other };
        changes.push({ field: "id", from: visit.idType ? idText(visit.idType, visit.idOther) : null, to: idText(idType, other) });
      }
    }
    // Times given as they are on record aren't a correction.
    const times = {};
    if (checkedInAt !== undefined && Number(checkedInAt) !== visit.checkedInAt) times.checkedInAt = checkedInAt;
    const noOut = checkedOutAt === null || checkedOutAt === "";
    if (checkedOutAt !== undefined && !(noOut ? !visit.checkedOutAt : Number(checkedOutAt) === visit.checkedOutAt)) times.checkedOutAt = checkedOutAt;
    const timed = Object.keys(times).length > 0;
    if (!changes.length && !hosts && !timed) {
      if (allowNone) return { visit, changes, times: null, reason: why };
      throw fail(400, "Nothing was changed.");
    }
    // Whatever is changed, the entry says why.
    if (why.length < 5) throw fail(400, "Give the reason for the change.");
    let corrected = null;
    db.transaction(() => {
      if (site) {
        raw.prepare("UPDATE visits SET site_id = ? WHERE id = ?").run(site.id, visit.id);
        raw.prepare("UPDATE event_guests SET visit_id = NULL WHERE visit_id = ? AND event_id IN (SELECT id FROM visitor_events WHERE site_id != ?)").run(visit.id, site.id);
        raw.prepare("UPDATE event_guests SET visit_id = ? WHERE visitor_id = ? AND visit_id IS NULL AND event_id IN (SELECT id FROM visitor_events WHERE site_id = ? AND date = ?)")
          .run(visit.id, visit.visitorId, site.id, today(site.time_zone, visit.checkedInAt));
      }
      if (timed) corrected = correctTimes(visit.id, { ...times, reason: why, by, sites, now });
      if (hosts) {
        raw.prepare("UPDATE visits SET company_id = ?, company_name = ?, host_id = ?, host_name = ? WHERE id = ?").run(company.id, company.name, hosts[0].id, contactNames(hosts), visit.id);
        setVisitContacts(visit.id, hosts);
      }
      if (purposeChanged) raw.prepare("UPDATE visits SET purpose = ? WHERE id = ?").run(nextPurpose, visit.id);
      if (nextId) raw.prepare("UPDATE visits SET id_type = ?, id_other = ? WHERE id = ?").run(nextId.type, nextId.other, visit.id);
      const at = Date.now();
      for (const c of changes) logVisitChange(visit.id, { ...c, reason: why, by, at });
    });
    return { visit: getVisit(visit.id), changes, times: corrected, reason: why };
  }

  /**
   * Every change made to a visit's entry after it was recorded, newest first: { field ("in" or
   * "out" for when they arrived or left, site, company, contact, purpose, id, comment, badge), from, to
   * (timestamps for in and out, else text; null for nothing), reason, by, at }.
   */
  function visitHistory(visitId) {
    const rest = raw.prepare("SELECT * FROM visit_changes WHERE visit_id = ? ORDER BY changed_at DESC, id DESC").all(Number(visitId))
      .map((r) => ({ field: r.field, from: r.from_text, to: r.to_text, reason: r.reason || null, by: r.changed_by, at: r.changed_at }));
    return [...timeChanges(visitId), ...rest].sort((a, b) => b.at - a.at);
  }

  /**
   * Corrects when a visitor arrived or left (they didn't check in or out as they should have),
   * with the reason, kept with the visit. Times are timestamps; checkedOutAt on a visit still
   * open checks them out at that time, and a visit that has ended can't be opened again.
   * Returns { visit, changes: [{ field, from, to }], reason, timeZone (the site's) }.
   */
  function correctTimes(visitId, { checkedInAt, checkedOutAt, reason, by = null, sites = null, now = Date.now() } = {}) {
    const visit = getVisit(visitId, { sites });
    if (!visit) throw fail(404, "No such visit.");
    const why = String(reason ?? "").trim().replace(/\s+/g, " ");
    if (why.length < 5) throw fail(400, "Give the reason for the change.");
    if (why.length > 500) throw fail(400, "Keep the reason to 500 characters.");
    const when = (v, label) => {
      const n = Number(v);
      if (v === null || v === "" || !Number.isFinite(n) || n <= 0) throw fail(400, `${label} must be a date and time.`);
      // A minute's grace for a clock a little ahead.
      if (n > now + 60000) throw fail(400, `${label} can't be in the future.`);
      return Math.round(n);
    };
    const nextIn = checkedInAt === undefined ? visit.checkedInAt : when(checkedInAt, "The time they arrived");
    let nextOut = visit.checkedOutAt ?? null;
    if (checkedOutAt === null || checkedOutAt === "") {
      if (visit.checkedOutAt) throw fail(400, "A visit that has ended can't be opened again; correct the time they left instead.");
    } else if (checkedOutAt !== undefined) {
      nextOut = when(checkedOutAt, "The time they left");
    }
    if (nextOut !== null && nextOut < nextIn) throw fail(400, "They can't have left before they arrived.");
    const changes = [];
    if (nextIn !== visit.checkedInAt) changes.push({ field: "in", from: visit.checkedInAt, to: nextIn });
    if (nextOut !== (visit.checkedOutAt ?? null)) changes.push({ field: "out", from: visit.checkedOutAt ?? null, to: nextOut });
    if (!changes.length) throw fail(400, "Those are the times on record already.");
    const t = Date.now();
    db.transaction(() => {
      raw.prepare("UPDATE visits SET checked_in_at = ? WHERE id = ?").run(nextIn, visit.id);
      if (nextOut !== null && !visit.checkedOutAt) raw.prepare("UPDATE visits SET checked_out_at = ?, checkout_method = 'staff', checked_out_by = ? WHERE id = ?").run(nextOut, by, visit.id);
      else if (nextOut !== null) raw.prepare("UPDATE visits SET checked_out_at = ? WHERE id = ?").run(nextOut, visit.id);
      for (const c of changes) raw.prepare("INSERT INTO visit_time_changes (visit_id, field, from_at, to_at, reason, changed_by, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(visit.id, c.field, c.from, c.to, why, by, t);
      // Given a time they left: a later event of that day expects them again.
      if (changes.some((c) => c.field === "out")) releaseLaterEvents(visit, nextOut);
      // Their last visit follows.
      raw.prepare("UPDATE visitors SET last_visit_at = (SELECT max(checked_in_at) FROM visits WHERE visitor_id = ?) WHERE id = ?").run(visit.visitorId, visit.visitorId);
    });
    const timeZone = raw.prepare("SELECT time_zone FROM sites WHERE id = ?").get(visit.siteId)?.time_zone || null;
    return { visit: getVisit(visit.id), changes, reason: why, timeZone };
  }

  /** A visit's corrected times, newest first: { field, from, to, reason, by, at }. */
  function timeChanges(visitId) {
    return raw.prepare("SELECT * FROM visit_time_changes WHERE visit_id = ? ORDER BY changed_at DESC, id DESC").all(visitId)
      .map((r) => ({ field: r.field, from: r.from_at, to: r.to_at, reason: r.reason, by: r.changed_by, at: r.changed_at }));
  }

  /** Open visits at a site with their visitors' names, for the kiosk's check-out. */
  function openAtSite(siteId) {
    return listVisits({ siteId, status: "open", limit: 5000 }).visits;
  }

  /** How many are in the building now, per site the caller can see. */
  function hereNow(sites = null) {
    const ids = sites ? [...sites] : null;
    const rows = raw.prepare(`SELECT site_id, count(*) AS n FROM visits WHERE checked_out_at IS NULL${ids ? ` AND site_id IN (${inList(ids) || "NULL"})` : ""} GROUP BY site_id`).all(...(ids || []));
    return Object.fromEntries(rows.map((r) => [r.site_id, r.n]));
  }

  // --- retention -----------------------------------------------------------------------------

  // Visitors who registered themselves at a kiosk and were never checked by staff go with their
  // last visit, unless something still waits on them: a badge out or kept for them, a clearance
  // request, or an event they are a guest of (from the day given on). The preview and the
  // deleting use the one rule.
  const LET_GO = `v.verified = 0 AND v.source = 'kiosk' AND NOT EXISTS (SELECT 1 FROM visitor_reserved_badges r WHERE r.visitor_id = v.id)
    AND NOT EXISTS (SELECT 1 FROM badge_assignments b WHERE b.holder_kind = 'visitor' AND b.holder_id = v.id AND b.returned_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM clearance_requests q WHERE q.holder_kind = 'visitor' AND q.holder_id = v.id AND q.status = 'open')
    AND NOT EXISTS (SELECT 1 FROM event_guests g JOIN visitor_events e ON e.id = g.event_id WHERE g.visitor_id = v.id AND e.date >= ?)`;
  // Yesterday (UTC), so an event today anywhere in the world still counts as to come.
  const eventsFrom = (at) => new Date(at - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  /** What deleting visits that started before `cutoff` would remove. */
  function retentionPreview(cutoff, { now = Date.now() } = {}) {
    const visits = raw.prepare("SELECT count(*) AS n FROM visits WHERE checked_in_at < ? AND checked_out_at IS NOT NULL").get(cutoff).n;
    const visitors = raw.prepare(`SELECT count(*) AS n FROM visitors v WHERE ${LET_GO}
      AND NOT EXISTS (SELECT 1 FROM visits x WHERE x.visitor_id = v.id AND NOT (x.checked_in_at < ? AND x.checked_out_at IS NOT NULL))`).get(eventsFrom(now), cutoff).n;
    return { visits, visitors };
  }

  /**
   * Deletes finished visits that started before `cutoff`, then visitors who registered
   * themselves at a kiosk, were never checked by staff, and have no visits left.
   * Open visits are never deleted.
   */
  function applyRetention(cutoff, { now = Date.now() } = {}) {
    let visits = 0;
    let visitors = 0;
    db.transaction(() => {
      visits = raw.prepare("DELETE FROM visits WHERE checked_in_at < ? AND checked_out_at IS NOT NULL").run(cutoff).changes;
      const orphans = raw.prepare(`SELECT id FROM visitors v WHERE ${LET_GO} AND NOT EXISTS (SELECT 1 FROM visits x WHERE x.visitor_id = v.id)`).all(eventsFrom(now)).map((r) => r.id);
      for (const id of orphans) fields.forgetRecord("visitor", id);
      if (orphans.length) visitors = raw.prepare(`DELETE FROM visitors WHERE id IN (${inList(orphans)})`).run(...orphans).changes;
      raw.prepare("UPDATE visitors SET last_visit_at = (SELECT max(checked_in_at) FROM visits WHERE visitor_id = visitors.id)").run();
    });
    if (visitors) nameCache = null;
    return { visits, visitors };
  }

  /**
   * The visitor an imported row is: the one with this email, else the one with exactly this
   * name (any case). Null when there is none; an error when the name alone fits several.
   */
  function findMatch({ email = null, firstName, lastName }) {
    const mail = String(email || "").trim().toLowerCase();
    if (mail) {
      const byMail = raw.prepare("SELECT id FROM visitors WHERE email = ? AND person_id IS NULL").get(mail);
      if (byMail) return byMail.id;
    }
    const byName = raw.prepare("SELECT id, email FROM visitors WHERE lower(first_name) = lower(?) AND lower(last_name) = lower(?) AND person_id IS NULL").all(String(firstName || "").trim(), String(lastName || "").trim())
      .filter((r) => !mail || !r.email);
    if (byName.length > 1) throw fail(409, `More than one visitor is called ${firstName} ${lastName}; give an email to tell them apart.`);
    return byName[0]?.id ?? null;
  }

  return {
    correctTimes,
    timeChanges,
    editVisit, visitHistory, logVisitChange, noBadgeNeeded,
    verifyId, setStage, updateVisit, cancelCheckIn, reserveBadge, releaseBadge, companyOfPerson, companyHere, sitesOfContact,
    list,
    get,
    forMatching,
    findMatch,
    reviewCount,
    create,
    update,
    remove,
    merge,
    setLink,
    removeLink,
    companyVisible,
    findByName,
    getVisit,
    listVisits,
    openVisit,
    openAtSite,
    checkIn,
    checkOut,
    addComment,
    removeComment,
    hereNow,
    retentionPreview,
    applyRetention,
    hostDisplayName
  };
}

module.exports = { createVisitors, hostDisplayName, contactIds, MAX_CONTACTS, MAX_COMMENT, MAX_RESERVED, clockAt, CHECKOUT_METHODS, VISITOR_TYPES, ID_TYPES, OTHER_ID, cleanIdOther, idText, STAGES };

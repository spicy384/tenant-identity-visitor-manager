/**
 * Clearance levels.
 *
 * Levels are an ordered list: a higher rank covers every level below it, so someone at
 * TS//SCI FSP may hold a TS//SCI CI badge but not the other way round. Below them all is
 * Uncleared, built in: no level at all (null), which anyone may hold. It isn't a row, so it
 * can't be renamed, reordered or deleted, and no level may take its name.
 *
 * A clearance has no expiry date. It ends when its holder is debriefed (they leave, or fail a
 * periodic investigation): the Security role removes it as of a date, leaving them Uncleared
 * or at a lower level, and can validate a higher one again later.
 *
 * Validation: only the Security role sets a clearance, by validating it. Anyone who may
 * change a record can ask for validation, optionally with the last four digits of the
 * person's SSN. Those digits are held only in this process's memory, never in the database,
 * a log or a response other than the Security role's, and are wiped when the request is
 * validated or canceled, after the hours set under Settings > Logs and retention (at most a
 * week; CLEARANCE_DIGITS_HOURS, else 36, until one is saved), or when the process stops. They are kept and handed around as Buffers, never strings: a
 * string can't be overwritten and lingers until the garbage collector reuses its memory. A clearance
 * counts for badges only once validated; a visitor's only within the re-check period
 * (Settings, 90 days to start with).
 */
const SETTINGS_KEY = "clearance";
const DEFAULT_RECHECK_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_DIGITS_HOURS = 36;
const MAX_DIGITS_HOURS = 168;

/** True for a Buffer of exactly four ASCII digits. */
function isFourDigits(buf) {
  if (!Buffer.isBuffer(buf) || buf.length !== 4) return false;
  for (const b of buf) if (b < 0x30 || b > 0x39) return false;
  return true;
}

/** The visitor re-check period in days, from the settings. */
function recheckDays(db) {
  try {
    const n = Number(JSON.parse(db.getSetting(SETTINGS_KEY) || "{}").visitorRecheckDays);
    return Number.isInteger(n) && n > 0 ? n : DEFAULT_RECHECK_DAYS;
  } catch {
    return DEFAULT_RECHECK_DAYS;
  }
}

/**
 * Where someone's clearance validation stands: "requested" (waiting for Security),
 * "unvalidated", "validated", or for a visitor "recheck" (validated longer ago than the
 * re-check period). rec: { clearanceValidatedAt, clearanceRequested }.
 */
function statusFor(kind, rec, days = DEFAULT_RECHECK_DAYS, now = Date.now()) {
  if (rec.clearanceRequested) return "requested";
  if (!rec.clearanceValidatedAt) return "unvalidated";
  if (kind === "visitor" && rec.clearanceValidatedAt + days * DAY_MS < now) return "recheck";
  return "validated";
}

const DEFAULT_LEVELS = [
  ["Secret", 10],
  ["TS", 20],
  ["TS//SCI", 30],
  ["TS//SCI CI", 40],
  ["TS//SCI FSP", 50]
];
/** The built-in lowest level: no clearance. */
const UNCLEARED = "Uncleared";
/** Names that mean Uncleared where a level is given by name (an import). */
const isUnclearedName = (value) => ["uncleared", "none", "no clearance"].includes(String(value ?? "").trim().toLowerCase());

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/** Today's date as YYYY-MM-DD in `timeZone` (or the server's), for a debrief's date. */
function today(timeZone = undefined, now = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** A YYYY-MM-DD date, null for empty; throws for anything else. */
function cleanDate(value, label) {
  const s = String(value ?? "").trim();
  if (!s) return null;
  // A day that exists: 2027-02-30 is refused, not read as March 2.
  const t = Date.parse(`${s}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s) throw fail(400, `${label} must be a date (YYYY-MM-DD).`);
  return s;
}

function createClearance({ db, now = Date.now, digitsHours = DEFAULT_DIGITS_HOURS }) {
  /** How long digits are held, in hours: as saved in the settings, else `digitsHours` (the environment's). */
  function heldHours() {
    try {
      const n = Number(JSON.parse(db.getSetting(SETTINGS_KEY) || "{}").digitsHours);
      return Number.isFinite(n) && n > 0 && n <= MAX_DIGITS_HOURS ? n : digitsHours;
    } catch {
      return digitsHours;
    }
  }
  const raw = db.raw;

  // The defaults, once, on an empty database.
  if (!raw.prepare("SELECT 1 FROM clearance_levels LIMIT 1").get() && !db.getSetting("clearance.seeded")) {
    db.transaction(() => {
      for (const [name, rank] of DEFAULT_LEVELS) raw.prepare("INSERT INTO clearance_levels (name, rank, created_at) VALUES (?, ?, ?)").run(name, rank, now());
      db.setSetting("clearance.seeded", "1");
    });
  }

  // --- levels -----------------------------------------------------------------------

  function levelRow(r) {
    return r && { id: r.id, name: r.name, rank: r.rank, inUse: r.in_use ?? undefined };
  }

  function levels() {
    return raw.prepare(`SELECT l.*, (SELECT count(*) FROM people WHERE clearance_level_id = l.id) + (SELECT count(*) FROM visitors WHERE clearance_level_id = l.id)
      + (SELECT count(*) FROM badges WHERE clearance_level_id = l.id) AS in_use FROM clearance_levels l ORDER BY l.rank, l.name`).all().map(levelRow);
  }

  function level(id) {
    return levelRow(raw.prepare("SELECT * FROM clearance_levels WHERE id = ?").get(Number(id)));
  }

  function cleanLevel(input, existing = null) {
    const out = {};
    if (input.name !== undefined || !existing) {
      const name = String(input.name || "").trim().replace(/\s+/g, " ").slice(0, 40);
      if (!name) throw fail(400, "Give the clearance level a name.");
      if (isUnclearedName(name)) throw fail(409, `${UNCLEARED} is built in: it is the level below all the others, no clearance at all.`);
      const clash = raw.prepare("SELECT id FROM clearance_levels WHERE name = ?").get(name);
      if (clash && clash.id !== existing?.id) throw fail(409, "There is already a clearance level with that name.");
      out.name = name;
    }
    if (input.rank !== undefined || !existing) {
      const rank = Number(input.rank ?? ((raw.prepare("SELECT max(rank) AS r FROM clearance_levels").get().r || 0) + 10));
      if (!Number.isInteger(rank) || rank < 0 || rank > 100000) throw fail(400, "The order must be a whole number; higher covers lower.");
      out.rank = rank;
    }
    return out;
  }

  function createLevel(input) {
    const v = cleanLevel(input);
    return level(raw.prepare("INSERT INTO clearance_levels (name, rank, created_at) VALUES (?, ?, ?)").run(v.name, v.rank, now()).lastInsertRowid);
  }

  function updateLevel(id, input) {
    const existing = level(id);
    if (!existing) throw fail(404, "No such clearance level.");
    const next = { ...existing, ...cleanLevel(input, existing) };
    raw.prepare("UPDATE clearance_levels SET name = ?, rank = ? WHERE id = ?").run(next.name, next.rank, id);
    return level(id);
  }

  function removeLevel(id) {
    const existing = levels().find((l) => l.id === Number(id));
    if (!existing) throw fail(404, "No such clearance level.");
    if (existing.inUse) throw fail(409, `${existing.name} is used by ${existing.inUse} ${existing.inUse === 1 ? "person, visitor or badge" : "people, visitors or badges"}; change them first.`);
    db.transaction(() => {
      // Its badge template images go with it (badge-templates.js).
      raw.prepare("DELETE FROM badge_templates WHERE level_key = ?").run(Number(id));
      raw.prepare("DELETE FROM clearance_levels WHERE id = ?").run(id);
    });
    return existing;
  }

  // --- whose clearance covers what ----------------------------------------------------------

  /** A clearance level id from input: null for none, else an existing level. */
  function cleanLevelId(value) {
    if (value === null || value === undefined || value === "") return null;
    const l = level(value);
    if (!l) throw fail(400, "That clearance level doesn't exist.");
    return l.id;
  }

  /**
   * The level a holder's clearance counts as today: null when they have none, or it isn't
   * validated. holder: { kind, clearanceLevelId, clearanceValidatedAt }.
   */
  function effectiveLevel(holder) {
    if (!holder?.clearanceLevelId) return null;
    // Only a validated clearance counts; a visitor's only within the re-check period.
    if (!holder.clearanceValidatedAt) return null;
    if (holder.kind === "visitor" && holder.clearanceValidatedAt + recheckDays(db) * DAY_MS < now()) return null;
    return level(holder.clearanceLevelId);
  }

  /** Why a holder's clearance on record doesn't count today, or null when it does (or they have none). */
  function notCounting(holder) {
    if (!holder?.clearanceLevelId) return null;
    if (!holder.clearanceValidatedAt) return "hasn't been validated by Security";
    if (holder.kind === "visitor" && holder.clearanceValidatedAt + recheckDays(db) * DAY_MS < now()) return "is due to be re-checked by Security";
    return null;
  }

  // --- settings ---------------------------------------------------------------------------

  function settings() {
    return { visitorRecheckDays: recheckDays(db), digitsHours: heldHours() };
  }

  /** Saves what is given: visitorRecheckDays, digitsHours (whole hours, at most a week). */
  function saveSettings({ visitorRecheckDays, digitsHours: hours } = {}) {
    let stored = {};
    try {
      stored = JSON.parse(db.getSetting(SETTINGS_KEY) || "{}") || {};
    } catch {
      stored = {};
    }
    if (visitorRecheckDays !== undefined) {
      const n = Number(visitorRecheckDays);
      if (!Number.isInteger(n) || n < 1 || n > 3650) throw fail(400, "Re-check visitors' clearances every 1 to 3,650 days.");
      stored.visitorRecheckDays = n;
    }
    if (hours !== undefined) {
      const n = Number(hours);
      if (!Number.isInteger(n) || n < 1 || n > MAX_DIGITS_HOURS) throw fail(400, `Hold the digits for 1 to ${MAX_DIGITS_HOURS} hours.`);
      stored.digitsHours = n;
    }
    db.setSetting(SETTINGS_KEY, JSON.stringify(stored));
    // Held for less time now: digits already past it go at once.
    sweepDigits();
    return settings();
  }

  // --- the last four digits, in memory only ---------------------------------------------------

  // request id -> { digits: Buffer (four bytes, zero-filled when wiped), at (when given) }. Never written anywhere.
  const digitsStore = new Map();

  function wipeDigits(requestId) {
    const entry = digitsStore.get(requestId);
    if (entry) {
      entry.digits.fill(0);
      digitsStore.delete(requestId);
    }
  }

  /** Wipes digits past their time, and any whose request is no longer waiting (deleted holders). */
  function sweepDigits() {
    if (!digitsStore.size) return;
    const open = new Set(raw.prepare("SELECT id FROM clearance_requests WHERE status = 'open'").all().map((r) => r.id));
    // The hours as set now, so a shorter hold applies to digits already held.
    const ttl = heldHours() * HOUR_MS;
    for (const [id, entry] of digitsStore) if (entry.at + ttl <= now() || !open.has(id)) wipeDigits(id);
  }
  const sweeper = setInterval(sweepDigits, 10 * 60 * 1000);
  sweeper.unref();

  /** A copy of one request's digits as a Buffer (the caller zero-fills it when done), or null. */
  function digitsFor(requestId) {
    sweepDigits();
    const entry = digitsStore.get(requestId);
    if (!entry) return null;
    const copy = Buffer.alloc(4);
    entry.digits.copy(copy);
    return copy;
  }

  // --- validation requests ---------------------------------------------------------------------

  function holderRow(kind, id) {
    if (kind === "person") {
      const r = raw.prepare("SELECT p.*, c.name AS company_name FROM people p JOIN companies c ON c.id = p.company_id WHERE p.id = ?").get(Number(id));
      return r && { kind, id: r.id, name: `${r.first_name} ${r.last_name}`, organization: r.company_name };
    }
    if (kind === "visitor") {
      const r = raw.prepare("SELECT * FROM visitors WHERE id = ?").get(Number(id));
      return r && { kind, id: r.id, name: `${r.first_name} ${r.last_name}`, organization: r.organization, moved: Boolean(r.person_id) };
    }
    throw fail(400, "Clearances belong to people and visitors.");
  }

  /** Refuses a visitor who is in the directory now (duplicates.js): their clearance is the person's. */
  function notMoved(h) {
    if (h.moved) throw fail(409, `${h.name} is in People now: their clearance is on their record there.`);
  }

  function closeOpen(kind, id, status, by, levelId = null) {
    const open = raw.prepare("SELECT id FROM clearance_requests WHERE holder_kind = ? AND holder_id = ? AND status = 'open'").all(kind, Number(id));
    for (const r of open) {
      raw.prepare("UPDATE clearance_requests SET status = ?, resolved_by = ?, resolved_at = ?, level_id = ? WHERE id = ?").run(status, by, now(), levelId, r.id);
      wipeDigits(r.id);
    }
    return open.length;
  }

  /**
   * Asks the Security role to validate someone's clearance. `last4` (optional) is the last
   * four digits of their SSN as a Buffer: copied into memory for the Security role, nowhere
   * else (the caller wipes its own). A string is accepted for scripts and tests. A request
   * already open for them is replaced. Returns the request, without the digits.
   */
  function requestValidation({ kind, id, last4 = null, note = null, by = null }) {
    const h = holderRow(kind, id);
    if (!h) throw fail(404, "No such person or visitor.");
    notMoved(h);
    let digits = null;
    const given = typeof last4 === "string" ? Buffer.from(last4.trim(), "latin1") : last4;
    if (given !== null && given !== undefined && given.length) {
      if (!isFourDigits(given)) throw fail(400, "The last four of the SSN are four digits.");
      digits = Buffer.alloc(4);
      given.copy(digits);
    }
    if (typeof last4 === "string" && given) given.fill(0);
    const cleanNote = String(note ?? "").trim().slice(0, 500) || null;
    // The digits go in their own box, never in a note that is kept: not the ones given, not a
    // whole SSN, and not four digits beside the words people call them by (SSN, social, last four, digits).
    const ssnInNote = cleanNote && (/(?<!\d)\d{3}[- ]?\d{2}[- ]?\d{4}(?!\d)/.test(cleanNote) || /(\bssn\b|\bss ?#|\bsocial\b|\blast[ -]?(four|4)\b|\bdigits?\b)\D{0,20}\d{4}(?!\d)/i.test(cleanNote));
    if (cleanNote && (ssnInNote || (digits && Buffer.from(cleanNote.replace(/\D/g, ""), "latin1").indexOf(digits) !== -1))) {
      if (digits) digits.fill(0);
      throw fail(400, "Leave the SSN digits out of the note: the note is kept, the digits are not.");
    }
    let requestId;
    try {
      db.transaction(() => {
        closeOpen(kind, h.id, "replaced", by);
        requestId = raw.prepare("INSERT INTO clearance_requests (holder_kind, holder_id, requested_by, requested_at, note, had_digits) VALUES (?, ?, ?, ?, ?, ?)")
          .run(kind, h.id, by, now(), cleanNote, digits ? 1 : 0).lastInsertRowid;
      });
    } catch (error) {
      if (digits) digits.fill(0);
      throw error;
    }
    if (digits) digitsStore.set(Number(requestId), { digits, at: now() });
    digits = null;
    return { id: Number(requestId), holder: h, hadDigits: digitsStore.has(Number(requestId)) };
  }

  /**
   * Open requests, for the Security role's queue: never with the digits themselves, only
   * whether they are still held (digitsOf() gives them, one request at a time).
   */
  function openRequests() {
    sweepDigits();
    return raw.prepare("SELECT * FROM clearance_requests WHERE status = 'open' ORDER BY requested_at").all().map((r) => {
      const h = holderRow(r.holder_kind, r.holder_id);
      const current = r.holder_kind === "person"
        ? raw.prepare("SELECT clearance_level_id, clearance_validated_at FROM people WHERE id = ?").get(r.holder_id)
        : raw.prepare("SELECT clearance_level_id, clearance_validated_at FROM visitors WHERE id = ?").get(r.holder_id);
      return {
        id: r.id,
        kind: r.holder_kind,
        holderId: r.holder_id,
        name: h ? h.name : "(removed)",
        organization: h ? h.organization : null,
        currentLevel: current?.clearance_level_id ? level(current.clearance_level_id)?.name || null : null,
        lastValidatedAt: current?.clearance_validated_at || null,
        requestedBy: r.requested_by,
        requestedAt: r.requested_at,
        note: r.note,
        hadDigits: Boolean(r.had_digits),
        digitsHeld: digitsStore.has(r.id)
      };
    });
  }

  function openCount() {
    return raw.prepare("SELECT count(*) AS n FROM clearance_requests WHERE status = 'open'").get().n;
  }

  /** Whether someone has a request waiting. */
  function hasOpen(kind, id) {
    return Boolean(raw.prepare("SELECT 1 FROM clearance_requests WHERE holder_kind = ? AND holder_id = ? AND status = 'open'").get(kind, Number(id)));
  }

  /** The clearance someone has on record, as stored: { levelId, validatedAt, granted }. */
  function onRecord(kind, id) {
    const r = raw.prepare(`SELECT clearance_level_id, clearance_validated_at, clearance_granted FROM ${kind === "person" ? "people" : "visitors"} WHERE id = ?`).get(Number(id));
    return { levelId: r?.clearance_level_id ?? null, validatedAt: r?.clearance_validated_at ?? null, granted: r?.clearance_granted ?? null };
  }

  /**
   * The Security role validates a clearance: sets the level (null for "no clearance"), when it
   * was granted, and when and by whom it was validated. Every open request for them is closed
   * and its digits wiped. Returns how many requests were closed. Someone debriefed earlier can
   * be validated at any level again: a level above the one they were left with takes the
   * debrief off their record (the audit log keeps it).
   * `validatedAt`: when it was validated, for one checked earlier outside this system (default now).
   */
  function validate({ kind, id, levelId = null, granted, by, validatedAt = null }) {
    const h = holderRow(kind, id);
    if (!h) throw fail(404, "No such person or visitor.");
    notMoved(h);
    const lvl = cleanLevelId(levelId);
    const g = cleanDate(granted, "Clearance granted");
    const table = kind === "person" ? "people" : "visitors";
    const before = onRecord(kind, h.id);
    const raised = Boolean(lvl) && level(lvl).rank > (before.levelId ? level(before.levelId)?.rank ?? -1 : -1);
    let closed = 0;
    db.transaction(() => {
      raw.prepare(`UPDATE ${table} SET clearance_level_id = ?, clearance_granted = ?, clearance_validated_at = ?, clearance_validated_by = ?, updated_at = ? WHERE id = ?`)
        .run(lvl, lvl ? g : null, validatedAt ?? now(), by, now(), h.id);
      if (raised) raw.prepare(`UPDATE ${table} SET clearance_debriefed = NULL, clearance_debriefed_by = NULL WHERE id = ?`).run(h.id);
      closed = closeOpen(kind, h.id, "validated", by, lvl);
    });
    return { holder: h, level: lvl ? level(lvl) : null, closed };
  }

  /**
   * The Security role debriefs someone who has a validated clearance (they left, or failed a
   * periodic investigation). The clearance is removed as of `debriefed` (a date; today when
   * empty), leaving them Uncleared or at a lower level Security chooses, which counts from now.
   * The date and who did it stay on their record; waiting requests are closed and their digits
   * wiped. Returns the level they had, the one they have now, and the badges they still hold
   * that it no longer covers.
   */
  function debrief({ kind, id, levelId = null, debriefed = null, by }) {
    const h = holderRow(kind, id);
    if (!h) throw fail(404, "No such person or visitor.");
    notMoved(h);
    const before = onRecord(kind, h.id);
    const from = before.levelId && before.validatedAt ? level(before.levelId) : null;
    if (!from) throw fail(409, `${h.name} has no validated clearance to be debriefed from.`);
    const lvl = cleanLevelId(levelId);
    const to = lvl ? level(lvl) : null;
    if (to && to.rank >= from.rank) throw fail(400, "A debrief leaves someone Uncleared or at a lower level. To give this level, validate it instead.");
    const t = now();
    const on = cleanDate(debriefed, "The debrief date") || today(undefined, t);
    // A day's grace: today where the browser is can be ahead of today on the server.
    if (on > today(undefined, t + DAY_MS)) throw fail(400, `The debrief date, ${on}, is still to come.`);
    const table = kind === "person" ? "people" : "visitors";
    let closed = 0;
    db.transaction(() => {
      raw.prepare(`UPDATE ${table} SET clearance_level_id = ?, clearance_granted = ?, clearance_validated_at = ?, clearance_validated_by = ?, clearance_debriefed = ?, clearance_debriefed_by = ?, updated_at = ? WHERE id = ?`)
        .run(lvl, lvl ? before.granted : null, t, by, on, by, t, h.id);
      closed = closeOpen(kind, h.id, "validated", by, lvl);
    });
    const badges = raw.prepare(`SELECT b.number, b.facility_code, l.name AS level_name, l.rank FROM badge_assignments a JOIN badges b ON b.id = a.badge_id
      JOIN clearance_levels l ON l.id = b.clearance_level_id WHERE a.holder_kind = ? AND a.holder_id = ? AND a.returned_at IS NULL ORDER BY a.assigned_at`).all(kind, h.id)
      .filter((b) => !to || b.rank > to.rank)
      .map((b) => ({ label: b.facility_code ? `${b.facility_code}-${b.number}` : b.number, levelName: b.level_name }));
    return { holder: h, from, level: to, debriefed: on, closed, badges };
  }

  /**
   * The Security role validates the same clearance for several people (or visitors) at once,
   * all or nothing: for those already checked outside this system. Returns each holder and
   * how many requests were closed.
   */
  function validateMany({ kind, ids, levelId = null, granted, by }) {
    if (!Array.isArray(ids) || !ids.length) throw fail(400, "Choose at least one.");
    // Everything checked first: validating wipes digits held in memory, which a rollback
    // wouldn't bring back.
    const holders = ids.map((id) => holderRow(kind, id));
    if (holders.some((h) => !h)) throw fail(404, "One of them doesn't exist.");
    holders.forEach(notMoved);
    cleanLevelId(levelId);
    cleanDate(granted, "Clearance granted");
    const results = [];
    db.transaction(() => {
      for (const id of ids) results.push(validate({ kind, id, levelId, granted, by }));
    });
    return { holders: results.map((r) => r.holder), level: results[0].level, closed: results.reduce((n, r) => n + r.closed, 0) };
  }

  /** Cancels a request (and wipes its digits). */
  function cancelRequest(requestId, by) {
    const r = raw.prepare("SELECT * FROM clearance_requests WHERE id = ? AND status = 'open'").get(Number(requestId));
    if (!r) throw fail(404, "No such request waiting.");
    raw.prepare("UPDATE clearance_requests SET status = 'canceled', resolved_by = ?, resolved_at = ? WHERE id = ?").run(by, now(), r.id);
    wipeDigits(r.id);
    return { holder: holderRow(r.holder_kind, r.holder_id) };
  }

  /**
   * A visitor is becoming a person in the directory (duplicates.js): a request waiting for them
   * goes on waiting for the person, digits and all. With one waiting for the person already, one
   * is enough: theirs stays, unless only the visitor's still has its digits. Returns whether the
   * person has one waiting now.
   */
  function requestsToPerson(visitorId, personId, by = null) {
    sweepDigits();
    const open = (kind, id) => raw.prepare("SELECT id FROM clearance_requests WHERE holder_kind = ? AND holder_id = ? AND status = 'open'").all(kind, Number(id)).map((r) => r.id);
    const holdsDigits = (ids) => ids.some((id) => digitsStore.has(Number(id)));
    const visitors = open("visitor", visitorId);
    const persons = open("person", personId);
    if (!visitors.length) return persons.length > 0;
    if (persons.length && (holdsDigits(persons) || !holdsDigits(visitors))) {
      closeOpen("visitor", visitorId, "replaced", by);
      return true;
    }
    if (persons.length) closeOpen("person", personId, "replaced", by);
    raw.prepare("UPDATE clearance_requests SET holder_kind = 'person', holder_id = ? WHERE holder_kind = 'visitor' AND holder_id = ? AND status = 'open'").run(Number(personId), Number(visitorId));
    return true;
  }

  /**
   * Someone with a validated clearance was renamed, and the validation taken off their record
   * (visitors.js, directory.js): they go in the Security role's queue to be validated under
   * the new name. A request already waiting for them stays as it is, digits and all.
   * Returns { requested } (false when one was waiting).
   */
  function renamed({ kind, id, from, to, by = null }) {
    if (hasOpen(kind, id)) return { requested: false };
    const words = (s) => String(s ?? "").replace(/\d/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
    requestValidation({ kind, id, note: `Renamed from ${words(from)} to ${words(to)}: the validation was cleared. Validate it again under the new name.`, by });
    return { requested: true };
  }

  /**
   * After a person or visitor is saved: when the save renamed them and cleared their validation
   * (`record.validationCleared`), puts them in Security's queue and notes it. True when it did.
   */
  function noteRename(req, auditFrom, kind, record) {
    // Renamed by the Security role: the validation stays, and the log says so.
    const kept = record?.validationKept;
    if (kept) auditFrom(req, "clearance.validation_kept", kept.to, `${kind}; renamed from ${kept.from} by the Security role; still validated`);
    const c = record?.validationCleared;
    if (!c) return false;
    const { requested } = renamed({ kind, id: record.id, from: c.from, to: c.to, by: req.user?.displayName || req.user?.username || null });
    auditFrom(req, "clearance.validation_cleared", c.to, `${kind}; renamed from ${c.from}${requested ? "; put in Security's queue to validate again" : "; a request to validate was already waiting"}`);
    return true;
  }

  /** Someone is being deleted: their waiting requests go, digits and all. */
  function forgetHolder(kind, id, by = null) {
    closeOpen(kind, id, "canceled", by);
    sweepDigits();
  }

  function stop() {
    clearInterval(sweeper);
    for (const id of [...digitsStore.keys()]) wipeDigits(id);
  }

  // --- what is coming up (the Security pages and dashboard) -----------------------------------

  /**
   * Clearances that need attention soon: visitors whose validation runs out (re-check) within
   * \`withinDays\` or already has, and the debriefs and validations of the last \`recentDays\`.
   * Holders only, levels named: for roles that see clearance levels. The caller drops those it
   * can't see.
   */
  function overview({ withinDays = 30, recentDays = 30 } = {}) {
    const t = now();
    const days = recheckDays(db);
    const holders = (where, params = []) => [
      ...raw.prepare(`SELECT 'person' AS kind, p.id, p.first_name, p.last_name, c.name AS org, l.name AS level_name, p.clearance_debriefed, p.clearance_debriefed_by, p.clearance_validated_at, p.clearance_validated_by
        FROM people p JOIN companies c ON c.id = p.company_id LEFT JOIN clearance_levels l ON l.id = p.clearance_level_id WHERE ${where.replace(/\bX\./g, "p.")}`).all(...params),
      ...raw.prepare(`SELECT 'visitor' AS kind, v.id, v.first_name, v.last_name, v.organization AS org, l.name AS level_name, v.clearance_debriefed, v.clearance_debriefed_by, v.clearance_validated_at, v.clearance_validated_by
        FROM visitors v LEFT JOIN clearance_levels l ON l.id = v.clearance_level_id WHERE ${where.replace(/\bX\./g, "v.")}`).all(...params)
    ];
    const item = (r, extra = {}) => ({
      kind: r.kind, id: r.id, name: `${r.first_name} ${r.last_name}`, organization: r.org || null, levelName: r.level_name || null,
      debriefed: r.clearance_debriefed || null, debriefedBy: r.clearance_debriefed_by || null, validatedAt: r.clearance_validated_at || null, validatedBy: r.clearance_validated_by || null, ...extra
    });
    const recheckBy = t + withinDays * DAY_MS;
    const rechecks = raw.prepare(`SELECT 'visitor' AS kind, v.id, v.first_name, v.last_name, v.organization AS org, l.name AS level_name, v.clearance_debriefed, v.clearance_debriefed_by, v.clearance_validated_at, v.clearance_validated_by
        FROM visitors v JOIN clearance_levels l ON l.id = v.clearance_level_id
        WHERE v.clearance_validated_at IS NOT NULL AND v.clearance_validated_at + ? <= ? ORDER BY v.clearance_validated_at`).all(days * DAY_MS, recheckBy)
      .map((r) => item(r, { dueAt: r.clearance_validated_at + days * DAY_MS, overdue: r.clearance_validated_at + days * DAY_MS < t }));
    // Latest first; the level is the one they were left with (none for Uncleared).
    const debriefed = holders("X.clearance_debriefed IS NOT NULL AND X.clearance_debriefed >= ?", [today(undefined, t - recentDays * DAY_MS)])
      .map((r) => item(r))
      .sort((a, b) => b.debriefed.localeCompare(a.debriefed) || a.name.localeCompare(b.name));
    const recent = holders("X.clearance_validated_at >= ?", [t - recentDays * DAY_MS])
      .map((r) => item(r))
      .sort((a, b) => b.validatedAt - a.validatedAt);
    return { recheckDays: days, withinDays, recentDays, rechecks, debriefed, recent };
  }

  /** True when `holderLevel` (a level or null) covers `badgeLevel` (a level or null). */
  function covers(holderLevel, badgeLevel) {
    if (!badgeLevel) return true;
    return Boolean(holderLevel) && holderLevel.rank >= badgeLevel.rank;
  }

  /**
   * Clearances used to carry an expiry date; they don't any more. Any date still on record
   * from before is taken off at start-up. A clearance whose date had already passed counted
   * as none, so it is removed rather than brought back: Security validates it again if it
   * still stands.
   */
  function retireExpiry() {
    const day = today(undefined, now());
    db.transaction(() => {
      for (const [kind, table] of [["person", "people"], ["visitor", "visitors"]]) {
        const lapsed = raw.prepare(`SELECT x.id, x.first_name, x.last_name, x.clearance_expires, l.name AS level_name FROM ${table} x
          JOIN clearance_levels l ON l.id = x.clearance_level_id WHERE x.clearance_expires IS NOT NULL AND x.clearance_expires < ?`).all(day);
        for (const r of lapsed) {
          raw.prepare(`UPDATE ${table} SET clearance_level_id = NULL, clearance_granted = NULL WHERE id = ?`).run(r.id);
          db.audit({ action: "clearance.expiry_retired", target: `${r.first_name} ${r.last_name}`,
            detail: `${kind}; ${r.level_name} had passed its expiry date (${r.clearance_expires}) and counted as none, so it was removed when expiry dates were retired. Validate it again if it still stands.` });
        }
        raw.prepare(`UPDATE ${table} SET clearance_expires = NULL WHERE clearance_expires IS NOT NULL`).run();
      }
    });
  }
  retireExpiry();

  return {
    levels,
    level,
    createLevel,
    updateLevel,
    removeLevel,
    cleanLevelId,
    effectiveLevel,
    notCounting,
    covers,
    settings,
    saveSettings,
    requestValidation,
    openRequests,
    openCount,
    hasOpen,
    digitsOf: digitsFor,
    get DIGITS_TTL_HOURS() {
      return heldHours();
    },
    validate,
    validateMany,
    debrief,
    cancelRequest,
    forgetHolder,
    renamed,
    noteRename,
    requestsToPerson,
    sweepDigits,
    overview,
    stop
  };
}

module.exports = { createClearance, cleanDate, today, DEFAULT_LEVELS, UNCLEARED, isUnclearedName, recheckDays, statusFor, isFourDigits, DEFAULT_DIGITS_HOURS, MAX_DIGITS_HOURS, DEFAULT_RECHECK_DAYS };

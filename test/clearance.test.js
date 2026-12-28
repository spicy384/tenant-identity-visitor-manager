/**
 * Clearance validation: asking for it (optionally with the last four of the SSN), the
 * Security role's queue, validating and canceling, the digits held only in memory and
 * wiped (on validation, canceling, deletion, expiry and shutdown), the visitor re-check
 * period, and that the digits never reach the database, the audit log or the server's log.
 */
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createChecker } = require("./helpers/assert");
const { openDatabase, openEncrypted, DB_FILE } = require("../db");
const { generateKey } = require("../db-key");
const { createFields } = require("../fields");
const { createDirectory } = require("../directory");
const { createVisitors } = require("../visitors");
const { createClearance, statusFor } = require("../clearance");
const { createLogRetention } = require("../log-retention");
const { takeDigits, digitsBody } = require("../clearance-routes");

const { check, report } = createChecker("Clearance validation");
const throwsStatus = (fn, status, pattern = null) => {
  try { fn(); return false; } catch (error) { return error.status === status && (!pattern || pattern.test(error.message)) ? true : `${error.status}: ${error.message}`; }
};
const DAY = 24 * 60 * 60 * 1000;

// The digits used throughout, and a test for them standing on their own (not inside a
// hash or a timestamp, where any four digits turn up by chance).
const DIGITS = "6042";
const OTHER = "3187";
const standsAlone = (digits) => new RegExp(`(?<![0-9a-fA-F])${digits}(?![0-9a-fA-F])`);
const mentions = (text, digits = DIGITS) => standsAlone(digits).test(String(text));

/** Every text value in every table of an open database, joined. */
function everyText(raw) {
  const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
  const out = [];
  for (const t of tables) {
    for (const row of raw.prepare(`SELECT * FROM "${t}"`).all()) {
      for (const v of Object.values(row)) if (typeof v === "string") out.push(v);
    }
  }
  return out.join("\n");
}

// --- without HTTP, on a clock we move ------------------------------------------------------------
function inProcess() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ivm-clearance-"));
  const db = openDatabase({ dataDir: tmp, key: generateKey() });
  const fields = createFields({ db });
  const directory = createDirectory({ db, fields });
  const visitors = createVisitors({ db, fields });
  let t = Date.now();
  const clearance = createClearance({ db, now: () => t });
  const L = Object.fromEntries(clearance.levels().map((l) => [l.name, l]));

  const acme = directory.createCompany({ name: "Acme Corp" });
  const person = directory.createPerson({ firstName: "Pat", lastName: "Person", companyId: acme.id });
  const visitor = visitors.create({ firstName: "Val", lastName: "Visitor" });
  check("status: someone new is unvalidated", directory.getPerson(person.id).clearanceStatus === "unvalidated" && visitors.get(visitor.id).clearanceStatus === "unvalidated");

  check("request: the digits must be four digits", throwsStatus(() => clearance.requestValidation({ kind: "person", id: person.id, last4: "60a2" }), 400) === true);
  check("request: and an error never repeats them", throwsStatus(() => clearance.requestValidation({ kind: "person", id: person.id, last4: "12345" }), 400, /^(?!.*12345)/) === true);
  check("request: nor a whole SSN, or digits beside the word, digits given or not", throwsStatus(() => clearance.requestValidation({ kind: "person", id: person.id, note: "SSN 123-45-6789" }), 400, /note/) === true
    && throwsStatus(() => clearance.requestValidation({ kind: "person", id: person.id, note: "her social ends in 6042" }), 400, /note/) === true);
  check("request: nor four digits beside the other names for them, the box left empty", ["last four 6042", "Last 4: 6042", "last-4 is 6042", "digits 6042", "SS# 6042"].every((note) => throwsStatus(() => clearance.requestValidation({ kind: "person", id: person.id, note }), 400, /note/) === true));
  check("request: the digits can't go in the note, which is kept", throwsStatus(() => clearance.requestValidation({ kind: "person", id: person.id, last4: DIGITS, note: `SSN ends 60-42` }), 400, /note/) === true);
  check("request: nothing is kept from a refused request", clearance.openCount() === 0);

  const first = clearance.requestValidation({ kind: "person", id: person.id, last4: DIGITS, note: "New starter", by: "manny" });
  check("request: made, with the digits held", first.hadDigits === true && !mentions(JSON.stringify(first)));
  check("status: someone waiting is marked requested", directory.getPerson(person.id).clearanceStatus === "requested");
  const queue = clearance.openRequests();
  check("queue: lists the request, never the digits", queue.length === 1 && queue[0].name === "Pat Person" && queue[0].digitsHeld === true && queue[0].note === "New starter" && !mentions(JSON.stringify(queue)));
  check("queue: the digits come one request at a time, as bytes", Buffer.isBuffer(clearance.digitsOf(first.id)) && clearance.digitsOf(first.id).toString() === DIGITS);
  check("database: the digits aren't in it", !mentions(everyText(db.raw)));

  const second = clearance.requestValidation({ kind: "person", id: person.id, last4: OTHER, by: "manny" });
  check("request: asking again replaces the waiting request, and wipes its digits", clearance.openCount() === 1 && clearance.digitsOf(first.id) === null && clearance.digitsOf(second.id).toString() === OTHER);
  check("expiry: 36 hours to start with", clearance.DIGITS_TTL_HOURS === 36);
  t += 35 * 60 * 60 * 1000;
  check("expiry: still held before then", clearance.digitsOf(second.id) !== null);
  t += 60 * 60 * 1000 + 1000;
  check("expiry: the digits are wiped after their time", clearance.digitsOf(second.id) === null && clearance.openRequests()[0].digitsHeld === false);
  check("expiry: the request itself still waits", clearance.openCount() === 1 && clearance.openRequests()[0].hadDigits === true);

  // How long digits are held is a setting: shortened, it applies to digits held already.
  const heldReq = clearance.requestValidation({ kind: "person", id: person.id, last4: DIGITS, by: "manny" });
  t += 3 * 60 * 60 * 1000;
  check("hold: still held after 3 hours of 36", clearance.digitsOf(heldReq.id) !== null);
  check("hold: 1 to 168 hours", throwsStatus(() => clearance.saveSettings({ digitsHours: 169 }), 400) === true && throwsStatus(() => clearance.saveSettings({ digitsHours: 0 }), 400) === true && throwsStatus(() => clearance.saveSettings({ digitsHours: 1.5 }), 400) === true);
  clearance.saveSettings({ digitsHours: 2 });
  check("hold: shortened to 2 hours, digits held 3 are wiped at once", clearance.DIGITS_TTL_HOURS === 2 && clearance.digitsOf(heldReq.id) === null && clearance.openRequests()[0].digitsHeld === false);
  check("hold: the re-check period is kept beside it", clearance.settings().visitorRecheckDays === 90 && clearance.saveSettings({ visitorRecheckDays: 60 }).digitsHours === 2);
  clearance.saveSettings({ digitsHours: 36, visitorRecheckDays: 90 });

  // The audit log's retention: sign-ins and the rest, each its own number of days.
  const logs = createLogRetention({ db, now: () => t });
  db.raw.prepare("DELETE FROM audit").run();
  const add = (daysAgo, action) => db.raw.prepare("INSERT INTO audit (at, username, ip, action) VALUES (?, 'x', '10.0.0.1', ?)").run(t - daysAgo * DAY, action);
  add(400, "person.update"); add(100, "person.update"); add(10, "person.update");
  add(400, "auth.login"); add(40, "auth.login"); add(3, "auth.logout");
  check("retention: kept for ever to start with", logs.settings().auditDays === 0 && logs.settings().signinDays === 0 && logs.run().audit === 0 && db.raw.prepare("SELECT count(*) AS n FROM audit").get().n === 6);
  check("retention: at least 30 days for changes and 7 for sign-ins, unless for ever", throwsStatus(() => logs.save({ auditDays: 29 }), 400) === true && throwsStatus(() => logs.save({ signinDays: 6 }), 400) === true && throwsStatus(() => logs.save({ auditDays: 3651 }), 400) === true);
  logs.save({ auditDays: 365, signinDays: 30 });
  check("retention: what a run would delete, before it does", JSON.stringify(logs.preview()) === JSON.stringify({ audit: 1, signins: 2 }) && JSON.stringify(logs.preview({ auditDays: 30, signinDays: 0 })) === JSON.stringify({ audit: 2, signins: 0 }));
  const removed = logs.run();
  const left = db.raw.prepare("SELECT action, at FROM audit WHERE action <> 'audit.retention' ORDER BY at").all().map((r) => `${r.action}@${Math.round((t - r.at) / DAY)}`);
  check("retention: each part trimmed to its own days", removed.audit === 1 && removed.signins === 2 && left.join() === "person.update@100,person.update@10,auth.logout@3", left.join());
  check("retention: the run is recorded", /1 audit entries older than 365 days and 2 sign-ins older than 30 days deleted/.test(db.raw.prepare("SELECT detail FROM audit WHERE action = 'audit.retention'").get()?.detail || ""));

  const third = clearance.requestValidation({ kind: "person", id: person.id, last4: DIGITS, by: "manny" });
  const done = clearance.validate({ kind: "person", id: person.id, levelId: L.TS.id, granted: "2025-01-02", by: "sec" });
  check("validate: the request is closed and its digits wiped", done.closed === 1 && clearance.openCount() === 0 && clearance.digitsOf(third.id) === null);
  const p = directory.getPerson(person.id);
  check("validate: the level, dates, when and by whom are recorded", p.clearanceLevel === L.TS.id && p.clearanceGranted === "2025-01-02" && p.clearanceExpires === undefined && p.clearanceValidatedAt === t && p.clearanceValidatedBy === "sec" && p.clearanceStatus === "validated");
  check("validate: it now counts for badges", clearance.effectiveLevel({ kind: "person", clearanceLevelId: p.clearanceLevel, clearanceValidatedAt: p.clearanceValidatedAt })?.name === "TS");
  check("validate: no clearance at all can be validated too", clearance.validate({ kind: "visitor", id: visitor.id, levelId: null, by: "sec" }).level === null && visitors.get(visitor.id).clearanceStatus === "validated");
  check("validate: a clearance has no expiry date: one given is ignored, and a date long past doesn't end it", (() => {
    clearance.validate({ kind: "person", id: person.id, levelId: L.TS.id, granted: "2025-01-02", expires: "2020-01-01", by: "sec" });
    const now = directory.getPerson(person.id);
    return db.raw.prepare("SELECT clearance_expires FROM people WHERE id = ?").get(person.id).clearance_expires === null
      && clearance.effectiveLevel({ kind: "person", clearanceLevelId: now.clearanceLevel, clearanceValidatedAt: now.clearanceValidatedAt })?.name === "TS";
  })());
  check("validate: a bad granted date is refused", throwsStatus(() => clearance.validate({ kind: "person", id: person.id, levelId: L.TS.id, granted: "last spring", by: "sec" }), 400) === true);
  check("validate: an unknown level is refused", throwsStatus(() => clearance.validate({ kind: "person", id: person.id, levelId: 9999 }), 400) === true);

  // Several at once, for people already checked: all or nothing.
  const sam = directory.createPerson({ firstName: "Sam", lastName: "Second", companyId: acme.id });
  const samRequest = clearance.requestValidation({ kind: "person", id: sam.id, last4: OTHER });
  check("validate many: one that doesn't exist changes none of them", throwsStatus(() => clearance.validateMany({ kind: "person", ids: [sam.id, 99999], levelId: L.Secret.id, by: "sec" }), 404) === true
    && directory.getPerson(sam.id).clearanceStatus === "requested" && clearance.digitsOf(samRequest.id) !== null);
  const many = clearance.validateMany({ kind: "person", ids: [sam.id, person.id], levelId: L.TS.id, granted: "2025-01-02", by: "sec" });
  const samNow = directory.getPerson(sam.id);
  check("validate many: each gets the level and dates, validated by whom", many.holders.length === 2 && many.level.name === "TS" && many.closed === 1
    && samNow.clearanceLevel === L.TS.id && samNow.clearanceGranted === "2025-01-02" && samNow.clearanceValidatedBy === "sec" && samNow.clearanceStatus === "validated");
  check("validate many: their waiting requests close and the digits are wiped", clearance.digitsOf(samRequest.id) === null && !clearance.hasOpen("person", sam.id));
  check("validate many: none chosen is refused", throwsStatus(() => clearance.validateMany({ kind: "person", ids: [], levelId: L.TS.id }), 400) === true);

  // --- debrief: how a clearance ends ---------------------------------------------------------
  const dana = directory.createPerson({ firstName: "Dana", lastName: "Debrief", companyId: acme.id });
  const dayOf = (ms) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  check("debrief: nothing to end without a validated clearance", throwsStatus(() => clearance.debrief({ kind: "person", id: dana.id, by: "sec" }), 409) === true
    && throwsStatus(() => clearance.debrief({ kind: "person", id: 99999, by: "sec" }), 404) === true);
  clearance.validate({ kind: "person", id: dana.id, levelId: L["TS//SCI"].id, granted: "2021-03-04", by: "sec" });
  check("debrief: not to the same level or a higher one", throwsStatus(() => clearance.debrief({ kind: "person", id: dana.id, levelId: L["TS//SCI"].id, by: "sec" }), 400) === true
    && throwsStatus(() => clearance.debrief({ kind: "person", id: dana.id, levelId: L["TS//SCI FSP"].id, by: "sec" }), 400) === true
    && directory.getPerson(dana.id).clearanceLevel === L["TS//SCI"].id);
  check("debrief: not on a date still to come, or one that isn't a date", throwsStatus(() => clearance.debrief({ kind: "person", id: dana.id, debriefed: dayOf(t + 3 * 86400000), by: "sec" }), 400) === true
    && throwsStatus(() => clearance.debrief({ kind: "person", id: dana.id, debriefed: "yesterday", by: "sec" }), 400) === true);
  // Down a level: what is left counts from now, and the debrief stays on the record.
  const danaRequest = clearance.requestValidation({ kind: "person", id: dana.id, last4: DIGITS, by: "manny" });
  let down = clearance.debrief({ kind: "person", id: dana.id, levelId: L.TS.id, debriefed: "2026-02-03", by: "sec2" });
  let d = directory.getPerson(dana.id);
  check("debrief: to a lower level, with the date and by whom", down.from.name === "TS//SCI" && down.level.name === "TS" && down.debriefed === "2026-02-03"
    && d.clearanceLevel === L.TS.id && d.clearanceDebriefed === "2026-02-03" && d.clearanceDebriefedBy === "sec2" && d.clearanceGranted === "2021-03-04" && d.clearanceValidatedBy === "sec2");
  check("debrief: the lower level counts for badges, the old one doesn't", clearance.effectiveLevel({ kind: "person", clearanceLevelId: d.clearanceLevel, clearanceValidatedAt: d.clearanceValidatedAt })?.name === "TS");
  check("debrief: a waiting request is closed and its digits wiped", down.closed === 1 && clearance.digitsOf(danaRequest.id) === null && !clearance.hasOpen("person", dana.id));
  // Validated again at what they have: the debrief still shows. Then debriefed altogether.
  clearance.validate({ kind: "person", id: dana.id, levelId: L.TS.id, granted: "2021-03-04", by: "sec" });
  check("debrief: validating the same level again leaves it on the record", directory.getPerson(dana.id).clearanceDebriefed === "2026-02-03");
  down = clearance.debrief({ kind: "person", id: dana.id, by: "sec" });
  d = directory.getPerson(dana.id);
  check("debrief: to uncleared, today when no date is given", down.level === null && down.from.name === "TS" && d.clearanceLevel === null && d.clearanceGranted === null && d.clearanceDebriefed === dayOf(t)
    && d.clearanceStatus === "validated" && clearance.effectiveLevel({ kind: "person", clearanceLevelId: d.clearanceLevel, clearanceValidatedAt: d.clearanceValidatedAt }) === null);
  check("debrief: once uncleared there is nothing left to debrief", throwsStatus(() => clearance.debrief({ kind: "person", id: dana.id, by: "sec" }), 409) === true);
  // They come back: any level again, higher than before included.
  clearance.validate({ kind: "person", id: dana.id, levelId: L["TS//SCI FSP"].id, granted: "2027-05-06", by: "sec" });
  d = directory.getPerson(dana.id);
  check("debrief: someone debriefed can be given a higher clearance later, and the debrief comes off the record", d.clearanceLevel === L["TS//SCI FSP"].id && d.clearanceDebriefed === null && d.clearanceDebriefedBy === null
    && clearance.effectiveLevel({ kind: "person", clearanceLevelId: d.clearanceLevel, clearanceValidatedAt: d.clearanceValidatedAt })?.name === "TS//SCI FSP");
  check("debrief: a visitor too", (() => {
    const v = visitors.create({ firstName: "Vic", lastName: "Leaving" });
    clearance.validate({ kind: "visitor", id: v.id, levelId: L.Secret.id, by: "sec" });
    const r = clearance.debrief({ kind: "visitor", id: v.id, debriefed: "2026-01-05", by: "sec" });
    const now = visitors.get(v.id);
    visitors.remove(v.id);
    return r.from.name === "Secret" && now.clearanceLevel === null && now.clearanceDebriefed === "2026-01-05" && now.clearanceDebriefedBy === "sec";
  })());
  directory.deletePerson?.(dana.id);

  // An expiry date left from before: taken off at start-up; one already past doesn't bring the clearance back.
  check("expiry retired: a date left on record is removed, and a clearance that had lapsed stays gone", (() => {
    const old = directory.createPerson({ firstName: "Olga", lastName: "Old", companyId: acme.id });
    const fine = directory.createPerson({ firstName: "Fay", lastName: "Fine", companyId: acme.id });
    for (const x of [old, fine]) clearance.validate({ kind: "person", id: x.id, levelId: L.TS.id, by: "sec" });
    db.raw.prepare("UPDATE people SET clearance_expires = ? WHERE id = ?").run("2020-01-01", old.id);
    db.raw.prepare("UPDATE people SET clearance_expires = ? WHERE id = ?").run("2999-01-01", fine.id);
    const again = createClearance({ db, now: () => t });
    again.stop();
    const o = directory.getPerson(old.id);
    const f = directory.getPerson(fine.id);
    const logged = db.raw.prepare("SELECT target, detail FROM audit WHERE action = 'clearance.expiry_retired'").all();
    const left = db.raw.prepare("SELECT count(*) AS n FROM people WHERE clearance_expires IS NOT NULL").get().n;
    for (const x of [old, fine]) directory.deletePerson?.(x.id);
    return o.clearanceLevel === null && f.clearanceLevel === L.TS.id && left === 0 && logged.length === 1 && logged[0].target === "Olga Old" && /2020-01-01/.test(logged[0].detail);
  })());

  const canceled = clearance.requestValidation({ kind: "visitor", id: visitor.id, last4: DIGITS });
  clearance.cancelRequest(canceled.id, "sec");
  check("cancel: the request goes and its digits are wiped", clearance.openCount() === 0 && clearance.digitsOf(canceled.id) === null);

  // Visitors are re-checked every so often; people aren't.
  clearance.validate({ kind: "visitor", id: visitor.id, levelId: L.Secret.id, by: "sec" });
  const vRec = () => ({ kind: "visitor", clearanceLevelId: L.Secret.id, clearanceValidatedAt: visitors.get(visitor.id).clearanceValidatedAt });
  check("re-check: 90 days to start with", clearance.settings().visitorRecheckDays === 90);
  t += 89 * DAY;
  check("re-check: within the period a visitor's clearance counts", clearance.effectiveLevel(vRec())?.name === "Secret" && visitors.get(visitor.id).clearanceStatus === "validated");
  t += 2 * DAY;
  check("re-check: after it, it doesn't, and they're marked for re-checking", clearance.effectiveLevel(vRec()) === null && statusFor("visitor", visitors.get(visitor.id), 90, t) === "recheck" && /re-checked/.test(clearance.notCounting(vRec())));
  check("re-check: a person's validation doesn't lapse", directory.getPerson(person.id).clearanceStatus === "validated");
  clearance.saveSettings({ visitorRecheckDays: 120 });
  check("re-check: the period is a setting", clearance.settings().visitorRecheckDays === 120 && clearance.effectiveLevel(vRec())?.name === "Secret");
  check("re-check: it must be 1 to 3,650 days", throwsStatus(() => clearance.saveSettings({ visitorRecheckDays: 0 }), 400) === true && throwsStatus(() => clearance.saveSettings({ visitorRecheckDays: 4000 }), 400) === true);

  // Deleting someone wipes what was held for them.
  const gone = directory.createPerson({ firstName: "Gone", lastName: "Soon", companyId: acme.id });
  const goneReq = clearance.requestValidation({ kind: "person", id: gone.id, last4: DIGITS });
  directory.deletePerson(gone.id);
  clearance.sweepDigits();
  check("delete: their request is canceled and the digits wiped", clearance.openCount() === 0 && clearance.digitsOf(goneReq.id) === null);
  const mergeFrom = visitors.create({ firstName: "Val", lastName: "Visitor", phone: "555" });
  clearance.requestValidation({ kind: "visitor", id: mergeFrom.id, last4: DIGITS });
  visitors.merge(mergeFrom.id, visitor.id);
  check("merge: a waiting request follows the visitor merged into", clearance.openRequests()[0]?.holderId === visitor.id && visitors.get(visitor.id).clearanceStatus === "requested");
  const held = clearance.openRequests()[0].id;
  clearance.stop();
  check("shutdown: everything held is wiped", clearance.digitsOf(held) === null);
  check("database: the digits were never written, after all of that", !mentions(everyText(db.raw)) && !mentions(everyText(db.raw), OTHER));

  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

// --- reading the digits out of a raw body ----------------------------------------------------------
function rawBodies() {
  const take = (text) => {
    const buf = Buffer.from(text, "latin1");
    const digits = takeDigits(buf);
    return { digits: digits && digits.toString(), left: buf.toString("latin1"), parsed: JSON.parse(buf.toString("latin1")) };
  };
  let r = take(`{"kind":"person","id":1,"last4":"${DIGITS}","note":"New starter"}`);
  check("raw: the digits come out as bytes", r.digits === DIGITS);
  check("raw: and are blanked in the body, which still parses", !mentions(r.left) && r.parsed.last4 === null && r.parsed.note === "New starter" && r.parsed.id === 1);
  r = take(`{ "last4" :  "${DIGITS}" , "kind": "visitor" }`);
  check("raw: spaces around the key are fine", r.digits === DIGITS && !mentions(r.left) && r.parsed.kind === "visitor");
  check("raw: null or empty means no digits", take('{"last4":null,"kind":"person"}').digits === null && take('{"last4":"","kind":"person"}').digits === null && take('{"kind":"person"}').digits === null);
  const refuses = (text) => throwsStatus(() => takeDigits(Buffer.from(text, "latin1")), 400) === true;
  check("raw: digits sent as a number are refused", refuses(`{"last4":${DIGITS}}`));
  check("raw: anything but four digits is refused", refuses('{"last4":"60a2"}') && refuses('{"last4":"60421"}') && refuses(String.raw`{"last4":"\u0036042"}`));
  check("raw: the key given twice is refused", refuses(`{"last4":"${DIGITS}","last4":"${OTHER}"}`));
  const out = digitsBody(Buffer.from(DIGITS, "latin1"));
  check("raw: the answer to Security is valid JSON", JSON.parse(out.toString()).last4 === DIGITS);
}

// --- over HTTP --------------------------------------------------------------------------------------
const PORT = Number(process.env.TEST_CLEARANCE_PORT) || 3984;
const BASE = `http://127.0.0.1:${PORT}`;
const password = () => crypto.randomBytes(12).toString("base64url");

function client() {
  const jar = {};
  let csrf = null;
  async function call(method, url, body) {
    const h = {};
    if (body !== undefined) h["content-type"] = "application/json";
    if (csrf && method !== "GET") h["x-csrf-token"] = csrf;
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) h.cookie = cookie;
    const res = await fetch(BASE + url, { method, headers: h, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const i = pair.indexOf("=");
      jar[pair.slice(0, i)] = pair.slice(i + 1);
    }
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    if (data.csrfToken) csrf = data.csrfToken;
    return { status: res.status, data, text, cache: res.headers.get("cache-control"), etag: res.headers.get("etag") };
  }
  return { get: (u) => call("GET", u), post: (u, b = {}) => call("POST", u, b), put: (u, b = {}) => call("PUT", u, b), del: (u) => call("DELETE", u) };
}

async function waitFor(fn) {
  for (let i = 0; i < 80; i += 1) {
    try {
      if (await fn()) return true;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

/** A lifetime that makes no sense stops the server before it starts. */
function badLifetime() {
  const { spawnSync } = require("child_process");
  const r = spawnSync(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."), env: { ...process.env, CLEARANCE_DIGITS_HOURS: "0", DB_KEY: "", DB_KEY_FILE: "" }, encoding: "utf8", timeout: 15000 });
  check("lifetime: CLEARANCE_DIGITS_HOURS=0 is refused at start", r.status === 1 && /CLEARANCE_DIGITS_HOURS/.test(r.stderr), r.stderr);
}

let server;
async function overHttp() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ivm-clearance-http-"));
  const key = crypto.randomBytes(32).toString("hex");
  server = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), KIOSK_PORT: "", DATA_DIR: dataDir, DB_KEY: key, DB_KEY_FILE: "", LOGIN_RATE_LIMIT: "0", CLEARANCE_DIGITS_HOURS: "12", ENTRA_TENANT_ID: "", ENTRA_CLIENT_ID: "", TZ: "UTC" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let log = "";
  server.stdout.on("data", (d) => { log += d; });
  server.stderr.on("data", (d) => { log += d; });
  if (!(await waitFor(async () => (await fetch(`${BASE}/api/auth/me`)).ok))) {
    console.error(log);
    throw new Error("server did not start");
  }

  const admin = client();
  await admin.post("/api/auth/setup", { username: "admin", password: password(), siteName: "Harbor Point" });
  const site = (await admin.get("/api/config")).data.sites[0];
  const other = (await admin.post("/api/sites", { name: "Riverside", timeZone: "UTC" })).data.site;
  const acme = (await admin.post("/api/companies", { name: "Acme Corp", sites: [{ siteId: site.id }] })).data.company;
  const person = (await admin.post("/api/people", { firstName: "Pat", lastName: "Person", companyId: acme.id })).data.person;
  const visitor = (await admin.post("/api/visitors", { firstName: "Val", lastName: "Visitor" })).data.visitor;
  const { levels } = (await admin.get("/api/clearance")).data;
  const L = Object.fromEntries(levels.map((l) => [l.name, l]));

  const pw = {};
  for (const [username, role, extra] of [["manny", "manager"], ["desk", "frontdesk"], ["vic", "viewer"], ["sec", "security"], ["riversec", "security", { sites: [other.id] }]]) {
    pw[username] = password();
    await admin.post("/api/users", { username, password: pw[username], role, ...(extra || {}) });
  }
  const as = async (u) => { const c = client(); await c.post("/api/auth/login", { username: u, password: pw[u] }); return c; };
  const manager = await as("manny");
  const desk = await as("desk");
  const viewer = await as("vic");
  const security = await as("sec");
  const riverSecurity = await as("riversec");

  // Asking.
  let r = await manager.post("/api/clearance/requests", { kind: "person", id: person.id, last4: DIGITS, note: "New starter" });
  check("http: a manager asks for a person's validation, with the digits", r.status === 200 && r.data.request.hadDigits === true && !mentions(r.text));
  check("http: the answer isn't cached", r.cache === "no-store");
  check("http: front desk can't ask for a person (they only read the directory)", (await desk.post("/api/clearance/requests", { kind: "person", id: person.id })).status === 403);
  check("http: but can for a visitor (they manage visitors)", (await desk.post("/api/clearance/requests", { kind: "visitor", id: visitor.id, last4: OTHER })).status === 200);
  check("http: a viewer can't ask", (await viewer.post("/api/clearance/requests", { kind: "person", id: person.id })).status === 403);
  check("http: the tag shows the request to anyone who reads the directory", (await viewer.get(`/api/people/${person.id}`)).data.person.clearanceStatus === "requested");
  check("http: a JSON body that skipped the byte reader is refused (path spelled differently)", (await manager.post("/API/clearance/requests", { kind: "person", id: person.id, last4: OTHER })).status === 400
    && (await manager.post("/api/clearance/requests/", { kind: "person", id: person.id, last4: OTHER })).status === 400);
  check("http: digits sent as a number are refused", (await manager.post("/api/clearance/requests", `{"kind":"person","id":${person.id},"last4":${OTHER}}`)).status === 400);
  r = await manager.post("/api/clearance/requests", { kind: "person", id: person.id, last4: "60421" });
  check("http: bad digits are refused without repeating them", r.status === 400 && !/60421/.test(r.text));

  // Only Security sees the queue and the digits.
  for (const [who, c] of [["a manager", manager], ["front desk", desk], ["an administrator", admin]]) {
    check(`http: ${who} can't see the queue`, (await c.get("/api/clearance/requests")).status === 403);
  }
  r = await security.get("/api/clearance/requests");
  check("http: Security sees the queue, without the digits", r.status === 200 && r.data.requests.length === 2 && !mentions(r.text) && !mentions(r.text, OTHER));
  const personReq = r.data.requests.find((q) => q.kind === "person");
  const visitorReq = r.data.requests.find((q) => q.kind === "visitor");
  check("http: the queue names who asked, and that digits are held", personReq.requestedBy && personReq.name === "Pat Person" && personReq.digitsHeld === true);
  check("http: nobody else can read the digits", (await admin.post(`/api/clearance/requests/${personReq.id}/digits`)).status === 403 && (await manager.post(`/api/clearance/requests/${personReq.id}/digits`)).status === 403);
  check("http: Security limited to another site doesn't see these requests", (await riverSecurity.get("/api/clearance/requests")).data.requests.filter((q) => q.kind === "person").length === 0
    && (await riverSecurity.post(`/api/clearance/requests/${personReq.id}/digits`)).status === 404);
  r = await security.post(`/api/clearance/requests/${personReq.id}/digits`);
  check("http: Security reads them, one request at a time, never cached", r.status === 200 && r.data.last4 === DIGITS && r.cache === "no-store");
  check("http: with no ETag (a hash of four digits gives them away)", r.etag === null);
  check("http: the lifetime comes from CLEARANCE_DIGITS_HOURS", (await security.get("/api/clearance/requests")).data.digitsHeldHours === 12 && (await manager.get("/api/config")).data.clearance.digitsHeldHours === 12);

  // Settings > Logs and retention.
  check("retention: only administrators", (await security.get("/api/settings/retention")).status === 403 && (await security.put("/api/settings/retention", { digitsHours: 2 })).status === 403);
  r = await admin.get("/api/settings/retention");
  check("retention: each log's keeping, the environment's hours to start with", r.status === 200 && r.data.clearance.digitsHours === 12 && r.data.clearance.maxDigitsHours === 168
    && r.data.audit.auditDays === 0 && r.data.visits.retentionMonths === 0 && r.data.securityMail.keepDays === 365, JSON.stringify(r.data));
  check("retention: a blank isn't for ever", (await Promise.all([{ auditDays: "" }, { signinDays: " " }, { visitsMonths: null }, { digitsHours: "" }].map((b) => admin.put("/api/settings/retention", b)))).every((x) => x.status === 400));
  check("retention: a bad value saves nothing", (await admin.put("/api/settings/retention", { auditDays: 365, digitsHours: 200 })).status === 400 && (await admin.get("/api/settings/retention")).data.audit.auditDays === 0);
  r = await admin.put("/api/settings/retention", { auditDays: 365, signinDays: 90, visitsMonths: 24, securityMailDays: 400, digitsHours: 8 });
  check("retention: all saved together", r.status === 200 && r.data.audit.auditDays === 365 && r.data.audit.signinDays === 90 && r.data.visits.retentionMonths === 24 && r.data.securityMail.keepDays === 400 && r.data.clearance.digitsHours === 8, JSON.stringify(r.data));
  check("retention: the hours reach Security's queue at once", (await security.get("/api/clearance/requests")).data.digitsHeldHours === 8 && (await manager.get("/api/config")).data.clearance.digitsHeldHours === 8);
  check("retention: the change in the audit log", (await admin.get("/api/audit?action=settings.retention")).data.entries.some((e) => /audit log 365 days; sign-ins 90 days; visits 24 months; alarms and guard reports 400 days; SSN digits held 8 hours/.test(e.detail)));
  check("retention: the preview for other days", typeof (await admin.get("/api/settings/retention/preview?auditDays=30&signinDays=7")).data.audit === "number");

  // The audit log's filters: user, action, sign-ins, IP, dates.
  const all = (await admin.get("/api/audit?limit=500")).data.entries;
  const facets = (await admin.get("/api/audit/facets")).data;
  check("filters: the users and actions to choose from", facets.users.includes("admin") && facets.users.includes("sec") && facets.actions.includes("auth.login") && facets.actions.includes("settings.retention"));
  r = await admin.get("/api/audit?username=sec&limit=500");
  check("filters: by user", r.data.entries.length > 0 && r.data.entries.every((e) => e.username === "sec"));
  r = await admin.get("/api/audit?action=auth.login&limit=500");
  check("filters: by action", r.data.entries.length > 0 && r.data.entries.every((e) => e.action === "auth.login"));
  check("filters: by a group of actions", (await admin.get("/api/audit?action=clearance.&limit=500")).data.entries.every((e) => e.action.startsWith("clearance.")));
  check("filters: sign-ins only, or none", (await admin.get("/api/audit?signins=only&limit=500")).data.entries.every((e) => e.action.startsWith("auth."))
    && !(await admin.get("/api/audit?signins=hide&limit=500")).data.entries.some((e) => e.action.startsWith("auth.")));
  const anIp = all.find((e) => e.ip)?.ip;
  r = await admin.get(`/api/audit?ip=${encodeURIComponent(anIp.slice(0, 4))}&limit=500`);
  check("filters: by the start of an IP address", r.data.entries.length > 0 && r.data.entries.every((e) => String(e.ip).startsWith(anIp.slice(0, 4))) && (await admin.get("/api/audit?ip=203.0.113.&limit=500")).data.entries.length === 0);
  const day = new Date(); const ymd = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  check("filters: by dates", (await admin.get(`/api/audit?from=${ymd}&to=${ymd}&limit=500`)).data.entries.length === all.length && (await admin.get("/api/audit?to=2000-01-01")).data.entries.length === 0);
  check("filters: together", (await admin.get(`/api/audit?username=sec&signins=only&limit=500`)).data.entries.every((e) => e.username === "sec" && e.action.startsWith("auth.")));
  check("filters: administrators only", (await security.get("/api/audit")).status === 403 && (await security.get("/api/audit/facets")).status === 403);
  check("http: the config tells Security how many wait", (await security.get("/api/config")).data.clearance.queue === 2 && (await manager.get("/api/config")).data.clearance.queue === 0);

  // Only Security sets a clearance.
  check("http: a manager can't validate", (await manager.post("/api/clearance/validate", { kind: "person", id: person.id, levelId: L.TS.id })).status === 403);
  check("http: nor an administrator", (await admin.post("/api/clearance/validate", { kind: "person", id: person.id, levelId: L.TS.id })).status === 403);
  check("http: nor set it in the record", (await admin.put(`/api/people/${person.id}`, { clearanceLevel: L.TS.id })).status === 403 && (await manager.put(`/api/visitors/${visitor.id}`, { clearanceLevel: L.TS.id })).status === 403);
  check("http: nor be given edit on it in the grid", (await admin.put("/api/field-access", { changes: [{ roleId: "manager", entity: "person", field: "clearanceLevel", access: "edit" }] })).status === 400);
  r = await security.post("/api/clearance/validate", { kind: "person", id: person.id, levelId: L.TS.id, granted: "2025-01-02" });
  check("http: Security validates", r.status === 200 && r.data.level.name === "TS" && r.data.closed === 1);
  check("http: the digits are gone with the request", (await security.post(`/api/clearance/requests/${personReq.id}/digits`)).status === 404);
  const p = (await manager.get(`/api/people/${person.id}`)).data.person;
  check("http: the person is validated, by whom and when", p.clearanceStatus === "validated" && p.clearanceLevelName === "TS" && p.clearanceValidatedBy === "sec" && p.clearanceValidatedAt > 0);
  check("http: Security limited to another site can't validate them", (await riverSecurity.post("/api/clearance/validate", { kind: "person", id: person.id, levelId: L.Secret.id })).status === 404);
  check("http: canceling is Security's too", (await manager.post(`/api/clearance/requests/${visitorReq.id}/cancel`)).status === 403);
  check("http: Security cancels a request", (await security.post(`/api/clearance/requests/${visitorReq.id}/cancel`)).status === 200 && (await security.get("/api/clearance/requests")).data.requests.length === 0);

  // Several at once: Security only, people it can see, all or nothing.
  check("http: a manager can't validate several at once, nor an administrator", (await manager.post("/api/clearance/validate-bulk", { kind: "person", ids: [person.id], levelId: L.Secret.id })).status === 403
    && (await admin.post("/api/clearance/validate-bulk", { kind: "person", ids: [person.id], levelId: L.Secret.id })).status === 403);
  check("http: Security at another site can't validate them in a batch", (await riverSecurity.post("/api/clearance/validate-bulk", { kind: "person", ids: [person.id], levelId: L.Secret.id })).status === 404);
  check("http: one unknown in the batch changes none", (await security.post("/api/clearance/validate-bulk", { kind: "person", ids: [person.id, 99999], levelId: L.Secret.id })).status === 404
    && (await manager.get(`/api/people/${person.id}`)).data.person.clearanceLevelName === "TS");
  check("http: more than 1,000 is refused", (await security.post("/api/clearance/validate-bulk", { kind: "person", ids: Array.from({ length: 1001 }, (_, n) => n + 1), levelId: L.TS.id })).status === 400);
  r = await security.post("/api/clearance/validate-bulk", { kind: "person", ids: [person.id], levelId: L.TS.id, granted: "2025-01-02" });
  check("http: Security validates a batch", r.status === 200 && r.data.validated === 1 && r.data.level.name === "TS");
  r = await security.post("/api/clearance/validate-bulk", { kind: "visitor", ids: [visitor.id], levelId: null });
  check("http: visitors too, and no clearance is a validation", r.status === 200 && r.data.level === null && (await manager.get(`/api/visitors/${visitor.id}`)).data.visitor.clearanceStatus === "validated");

  // The re-check period is an administrator's setting.
  check("http: Security can't change the re-check period", (await security.put("/api/clearance/settings", { visitorRecheckDays: 30 })).status === 403);
  r = await admin.put("/api/clearance/settings", { visitorRecheckDays: 30 });
  check("http: an administrator can", r.status === 200 && r.data.visitorRecheckDays === 30 && (await viewer.get("/api/config")).data.clearance.visitorRecheckDays === 30);

  // --- clearances coming up (Security > Re-checks and expiry, and the dashboard) -----------------------
  r = await security.get("/api/clearance/overview");
  check("overview: Security sees what was validated lately, with the level", r.status === 200 && r.data.recent.some((x) => x.name === "Pat Person" && x.levelName === "TS" && x.validatedBy === "sec"));
  check("overview: so do administrators", (await admin.get("/api/clearance/overview")).status === 200);
  check("overview: nobody else", (await manager.get("/api/clearance/overview")).status === 403 && (await desk.get("/api/clearance/overview")).status === 403 && (await viewer.get("/api/clearance/overview")).status === 403);
  check("overview: Security at another site doesn't see Harbor Point's people", !(await riverSecurity.get("/api/clearance/overview")).data.recent.some((x) => x.name === "Pat Person"));
  await security.post("/api/clearance/validate", { kind: "visitor", id: visitor.id, levelId: L.Secret.id });
  r = await security.get("/api/clearance/overview?within=60");
  check("overview: a visitor's re-check, with its due date", r.data.rechecks.some((x) => x.name === "Val Visitor" && x.dueAt > Date.now() && !x.overdue));
  check("overview: no clearance expires any more", r.data.expiring === undefined && Array.isArray(r.data.debriefed));

  // --- debrief over HTTP: Security only ------------------------------------------------------------
  const leaver = (await manager.post("/api/people", { firstName: "Lou", lastName: "Leaver", companyId: acme.id })).data.person;
  await security.post("/api/clearance/validate", { kind: "person", id: leaver.id, levelId: L["TS//SCI"].id });
  const debriefBody = { kind: "person", id: leaver.id, levelId: L.Secret.id, debriefed: "2026-03-04" };
  check("debrief http: only the Security role", (await admin.post("/api/clearance/debrief", debriefBody)).status === 403 && (await manager.post("/api/clearance/debrief", debriefBody)).status === 403
    && (await desk.post("/api/clearance/debrief", debriefBody)).status === 403 && (await riverSecurity.post("/api/clearance/debrief", debriefBody)).status === 404);
  r = await security.post("/api/clearance/debrief", debriefBody);
  check("debrief http: Security debriefs to a lower level", r.status === 200 && r.data.from.name === "TS//SCI" && r.data.level.name === "Secret" && r.data.debriefed === "2026-03-04" && r.data.badges.length === 0, JSON.stringify(r.data));
  check("debrief http: not up a level", (await security.post("/api/clearance/debrief", { kind: "person", id: leaver.id, levelId: L.TS.id })).status === 400);
  r = await security.get(`/api/people/${leaver.id}`);
  check("debrief http: Security sees it on the record", r.data.person.clearanceLevelName === "Secret" && r.data.person.clearanceDebriefed === "2026-03-04" && Boolean(r.data.person.clearanceDebriefedBy));
  r = await desk.get(`/api/people/${leaver.id}`);
  check("debrief http: a role that doesn't see clearances sees neither the level nor the debrief", r.status === 200 && r.data.person.clearanceLevel === undefined && r.data.person.clearanceDebriefed === undefined && r.data.person.clearanceDebriefedBy === undefined, JSON.stringify(Object.keys(r.data.person)));
  r = await admin.get("/api/audit?action=clearance.debrief");
  check("debrief http: in the audit log, with both levels", r.data.entries.some((e) => e.target === "Lou Leaver" && /person; debriefed 2026-03-04 from TS\/\/SCI; now Secret/.test(e.detail)), JSON.stringify(r.data.entries.slice(0, 2)));
  await security.post("/api/clearance/debrief", { kind: "person", id: leaver.id });
  r = await security.get("/api/clearance/overview");
  check("overview: who was debriefed lately, and what they were left with", r.data.debriefed.some((x) => x.name === "Lou Leaver" && x.levelName === null && Boolean(x.debriefed) && Boolean(x.debriefedBy)), JSON.stringify(r.data.debriefed));
  check("overview: Security at another site doesn't see them", !(await riverSecurity.get("/api/clearance/overview")).data.debriefed.some((x) => x.name === "Lou Leaver"));
  r = await security.post("/api/clearance/validate", { kind: "person", id: leaver.id, levelId: L["TS//SCI FSP"].id });
  check("debrief http: and they can be validated higher again", r.status === 200 && (await security.get(`/api/people/${leaver.id}`)).data.person.clearanceLevelName === "TS//SCI FSP");
  check("overview: never the SSN digits", !mentions(JSON.stringify(r.data)) && !mentions(JSON.stringify(r.data), OTHER));

  // --- each person's preferences: their site and dashboard ----------------------------------------
  r = await security.get("/api/me/prefs");
  check("prefs: Security starts with the clearance modules", r.data.dashboard[0] === "clearanceQueue" && r.data.dashboard.includes("rechecks") && r.data.site === null);
  r = await desk.get("/api/me/prefs");
  check("prefs: front desk with its own, and no clearance modules on offer", r.data.dashboard[0] === "here" && r.data.available.includes("badgeNeeded") && !r.data.available.some((m) => ["clearanceQueue", "rechecks", "debriefed", "validations"].includes(m)));
  check("prefs: the temporary badges out are on the desk's Home from the start, and Security's", r.data.dashboard.includes("temporaryOut") && r.data.dashboard.indexOf("temporaryOut") === r.data.dashboard.indexOf("badgesOut") + 1
    && (await security.get("/api/me/prefs")).data.dashboard.includes("temporaryOut"));
  check("prefs: a module they may not have is refused", (await desk.put("/api/me/prefs", { dashboard: ["here", "clearanceQueue"] })).status === 403);
  r = await desk.put("/api/me/prefs", { dashboard: ["tenants", "here"], site: other.id });
  check("prefs: their own order and site are kept", r.status === 200 && r.data.dashboard.join() === "tenants,here" && r.data.site === other.id && (await desk.get("/api/me/prefs")).data.site === other.id);
  check("prefs: only their own", (await security.get("/api/me/prefs")).data.site === null);
  check("prefs: not a site they can't see", (await riverSecurity.put("/api/me/prefs", { site: site.id })).status === 403);
  check("prefs: nor one that doesn't exist", (await desk.put("/api/me/prefs", { site: 9999 })).status === 400);
  check("start site: all of them, until they choose otherwise", (await desk.get("/api/me/prefs")).data.startSite === "all" && (await desk.get("/api/me/prefs")).data.site === other.id);
  check("start site: the one chosen last", (await desk.put("/api/me/prefs", { startSite: "last" })).data.startSite === "last" && (await desk.get("/api/me/prefs")).data.startSite === "last");
  check("start site: or a particular one", (await desk.put("/api/me/prefs", { startSite: String(site.id) })).data.startSite === site.id);
  check("start site: choosing a site in the header doesn't change it", (await desk.put("/api/me/prefs", { site: other.id })).data.startSite === site.id);
  check("start site: only their own", (await security.get("/api/me/prefs")).data.startSite === "all");
  check("start site: not a site they can't see", (await riverSecurity.put("/api/me/prefs", { startSite: site.id })).status === 403);
  check("start site: nor one that doesn't exist", (await desk.put("/api/me/prefs", { startSite: 9999 })).status === 400);
  check("start site: nor anything else", (await desk.put("/api/me/prefs", { startSite: "soon" })).status === 400 && (await desk.put("/api/me/prefs", { startSite: null })).status === 400 && (await desk.put("/api/me/prefs", { startSite: -1 })).status === 400);
  check("start site: back to all of them", (await desk.put("/api/me/prefs", { startSite: "all" })).data.startSite === "all");
  r = await desk.put("/api/me/prefs", { dashboard: null, site: null });
  check("prefs: back to the defaults", r.data.dashboard[0] === "here" && r.data.site === null);
  check("prefs: administrators see re-checks but not the queue", (await admin.get("/api/me/prefs")).data.available.includes("rechecks") && !(await admin.get("/api/me/prefs")).data.available.includes("clearanceQueue"));

  // --- who keeps the badge stock --------------------------------------------------------------------
  check("badges: Security adds them", (await security.post("/api/badges", { number: "SEC-1", type: "visitor" })).status === 200);
  check("badges: front desk and managers don't", (await desk.post("/api/badges", { number: "D-1", type: "visitor" })).status === 403
    && (await manager.post("/api/badges", { number: "M-1", type: "visitor" })).status === 403);
  const secBadge = (await security.get("/api/badges?q=SEC-1")).data.badges[0];
  check("badges: but they issue and take them back", (await desk.post(`/api/badges/${secBadge.id}/assign`, { kind: "visitor", holderId: visitor.id })).status === 200
    && (await manager.post(`/api/badges/${secBadge.id}/return`)).status === 200);
  check("badges: only Security changes one", (await desk.put(`/api/badges/${secBadge.id}`, { notes: "x" })).status === 403 && (await security.put(`/api/badges/${secBadge.id}`, { notes: "spare" })).status === 200);
  // --- a person's badge following the clearance Security validated ---------------------------------
  const holderP = (await manager.post("/api/people", { firstName: "Bea", lastName: "Badged", companyId: acme.id })).data.person;
  await security.post("/api/clearance/validate", { kind: "person", id: holderP.id, levelId: L["TS//SCI"].id });
  const ownBadge = (await security.post("/api/badges", { number: "OWN-1", type: "tenant", clearanceLevelId: L["TS//SCI"].id })).data.badge;
  await desk.post(`/api/badges/${ownBadge.id}/assign`, { kind: "person", holderId: holderP.id });
  r = await security.post("/api/clearance/validate", { kind: "person", id: holderP.id, levelId: L["TS//SCI"].id });
  check("match http: validating the level the badge already has names no badge", r.status === 200 && r.data.badges.length === 0, JSON.stringify(r.data));
  r = await security.post("/api/clearance/validate", { kind: "person", id: holderP.id, levelId: L.TS.id });
  check("match http: validating another level names the person's own badge, with its level", r.data.badges.length === 1 && r.data.badges[0].id === ownBadge.id && r.data.badges[0].label === "OWN-1" && r.data.badges[0].levelName === "TS//SCI" && r.data.badges[0].holderName === "Bea Badged", JSON.stringify(r.data.badges));
  check("match http: nothing changes until Security says so", (await security.get(`/api/badges/${ownBadge.id}`)).data.badge.clearanceLevelId === L["TS//SCI"].id);
  const matchBody = { badgeIds: [ownBadge.id] };
  check("match http: only the Security role", (await admin.post("/api/clearance/match-badges", matchBody)).status === 403 && (await manager.post("/api/clearance/match-badges", matchBody)).status === 403
    && (await desk.post("/api/clearance/match-badges", matchBody)).status === 403 && (await riverSecurity.post("/api/clearance/match-badges", matchBody)).status === 404
    && (await security.get(`/api/badges/${ownBadge.id}`)).data.badge.clearanceLevelId === L["TS//SCI"].id);
  // A visitor's badge is never offered, nor changed.
  const visBadge = (await security.post("/api/badges", { number: "VIS-9", type: "visitor", clearanceLevelId: L.Secret.id })).data.badge;
  await security.post("/api/clearance/validate", { kind: "visitor", id: visitor.id, levelId: L.Secret.id });
  await desk.post(`/api/badges/${visBadge.id}/assign`, { kind: "visitor", holderId: visitor.id });
  r = await security.post("/api/clearance/validate", { kind: "visitor", id: visitor.id, levelId: L.TS.id });
  check("match http: a visitor's validation never names a badge, and a visitor badge can't be matched", r.status === 200 && r.data.badges.length === 0
    && (await security.post("/api/clearance/match-badges", { badgeIds: [visBadge.id] })).status === 404 && (await security.get(`/api/badges/${visBadge.id}`)).data.badge.clearanceLevelId === L.Secret.id, JSON.stringify(r.data));
  await desk.post(`/api/badges/${visBadge.id}/return`);
  check("match http: no badges given is refused", (await security.post("/api/clearance/match-badges", { badgeIds: [] })).status === 400 && (await security.post("/api/clearance/match-badges", { badgeIds: ["x"] })).status === 400);
  r = await security.post("/api/clearance/match-badges", matchBody);
  check("match http: on a yes, the badge takes the validated level", r.status === 200 && r.data.changed.length === 1 && r.data.changed[0].from === "TS//SCI" && r.data.changed[0].to === "TS"
    && (await security.get(`/api/badges/${ownBadge.id}`)).data.badge.clearanceLevelId === L.TS.id && (await security.get(`/api/badges/${ownBadge.id}`)).data.badge.holder.name === "Bea Badged", JSON.stringify(r.data));
  r = await admin.get("/api/audit?action=badge.match_clearance");
  check("match http: in the audit log, with both levels and whose clearance", r.data.entries.some((e) => e.target === "OWN-1" && /^TS\/\/SCI to TS, to match Bea Badged's validated clearance$/.test(e.detail)), JSON.stringify(r.data.entries.slice(0, 2)));
  r = await security.post("/api/clearance/validate-bulk", { kind: "person", ids: [holderP.id], levelId: L["TS//SCI CI"].id });
  check("match http: validating several names their badges too", r.status === 200 && r.data.badges.length === 1 && r.data.badges[0].id === ownBadge.id && r.data.badges[0].levelName === "TS");
  // --- Security edits the level of a badge a person holds -------------------------------------------
  r = await security.put(`/api/badges/${ownBadge.id}`, { clearanceLevelId: L.Secret.id });
  check("held http: Security changes the level of a badge a person holds", r.status === 200 && r.data.badge.clearanceLevelId === L.Secret.id && r.data.badge.holder.name === "Bea Badged", JSON.stringify(r.data));
  check("held http: not above the holder's clearance", (await security.put(`/api/badges/${ownBadge.id}`, { clearanceLevelId: L["TS//SCI FSP"].id })).status === 409);
  check("held http: an administrator without the Security role doesn't", (await admin.put(`/api/badges/${ownBadge.id}`, { clearanceLevelId: L.TS.id })).status !== 200
    && (await security.get(`/api/badges/${ownBadge.id}`)).data.badge.clearanceLevelId === L.Secret.id);
  r = await admin.get("/api/audit?action=badge.update");
  check("held http: the audit log has both levels and who held it", r.data.entries.some((e) => e.target === "OWN-1" && /clearance level TS to Secret while held by Bea Badged$/.test(e.detail)), JSON.stringify(r.data.entries.slice(0, 2)));
  r = await security.post("/api/badges/bulk", { ids: [ownBadge.id], patch: { clearanceLevelId: L.TS.id } });
  check("held http: several at once, each in the audit log", r.status === 200 && (await security.get(`/api/badges/${ownBadge.id}`)).data.badge.clearanceLevelId === L.TS.id
    && (await admin.get("/api/audit?action=badge.update")).data.entries.some((e) => e.target === "OWN-1" && e.detail === "clearance level Secret to TS while held by Bea Badged"), JSON.stringify(r.data));
  await security.post(`/api/badges/${visBadge.id}/assign`, { kind: "visitor", holderId: visitor.id });
  check("held http: never a badge a visitor holds", (await security.put(`/api/badges/${visBadge.id}`, { clearanceLevelId: null })).status === 409
    && (await security.get(`/api/badges/${visBadge.id}`)).data.badge.clearanceLevelId === L.Secret.id);
  await desk.post(`/api/badges/${visBadge.id}/return`);
  await desk.post(`/api/badges/${ownBadge.id}/return`);

  check("roles: badge access has a manage level", (await admin.get("/api/roles")).data.badgeLevels.join() === "none,read,edit,manage"
    && (await admin.get("/api/roles")).data.roles.find((x) => x.id === "security").badges === "manage" && (await admin.get("/api/roles")).data.roles.find((x) => x.id === "frontdesk").badges === "edit");

  {
    // A validated clearance belongs to the name Security validated. Renamed, by anyone, it is no
    // longer validated, and the person goes in Security's queue to be validated under the new name.
    const queueFor = async (name) => (await security.get("/api/clearance/requests")).data.requests.filter((x) => x.name === name);
    const rita = (await manager.post("/api/people", { firstName: "Rita", lastName: "Renamed", companyId: acme.id })).data.person;
    await security.post("/api/clearance/validate", { kind: "person", id: rita.id, levelId: L.TS.id, granted: "2025-01-02" });
    r = await manager.put(`/api/people/${rita.id}`, { firstName: "RITA", lastName: "  Renamed " });
    check("rename: capitals and spacing aren't a rename", r.status === 200 && r.data.person.clearanceStatus === "validated" && r.data.validationCleared === undefined);
    r = await manager.put(`/api/people/${rita.id}`, { jobTitle: "Analyst" });
    check("rename: nor is another field changing", r.data.person.clearanceStatus === "validated" && !r.data.validationCleared);
    r = await manager.put(`/api/people/${rita.id}`, { firstName: "Mallory", lastName: "Renamed" });
    check("rename: a person's validated clearance is cleared, and the one saving is told", r.status === 200 && r.data.validationCleared === true && r.data.person.clearanceStatus === "requested", JSON.stringify(r.data));
    const after = (await security.get(`/api/people/${rita.id}`)).data.person;
    check("rename: the level stays on record, unvalidated, for Security to check again", after.clearanceLevel === L.TS.id && !after.clearanceValidatedAt && !after.clearanceValidatedBy, JSON.stringify(after));
    const q = await queueFor("Mallory Renamed");
    check("rename: they are in Security's queue, saying who they were", q.length === 1 && /Renamed from Rita Renamed to Mallory Renamed/i.test(q[0].note) && q[0].digitsHeld === false, JSON.stringify(q));
    r = await admin.get("/api/audit?limit=200");
    check("rename: in the audit log, without the level", r.data.entries.some((e) => e.action === "clearance.validation_cleared" && e.target === "Mallory Renamed" && /person; renamed from Rita Renamed; put in Security's queue/i.test(e.detail) && !/TS/.test(e.detail)));
    r = await security.post("/api/clearance/validate", { kind: "person", id: rita.id, levelId: L.TS.id, granted: "2025-01-02" });
    check("rename: Security validates under the new name, which closes the request", r.status === 200 && (await queueFor("Mallory Renamed")).length === 0 && (await manager.get(`/api/people/${rita.id}`)).data.person.clearanceStatus === "validated");
    r = await manager.put(`/api/people/${rita.id}`, { lastName: "Renamed-Married" });
    check("rename: each time the name changes", r.data.validationCleared === true && r.data.person.clearanceStatus === "requested" && (await queueFor("Mallory Renamed-Married")).length === 1);

    {
      // Security corrects a name itself, and the validation stays: it is who validated it.
      const sal = (await manager.post("/api/people", { firstName: "Sal", lastName: "Single", companyId: acme.id })).data.person;
      check("rename by Security: only for someone with a validated clearance", (await security.post("/api/clearance/rename", { kind: "person", id: sal.id, firstName: "Sal", lastName: "Married" })).status === 409);
      await security.post("/api/clearance/validate", { kind: "person", id: sal.id, levelId: L.Secret.id, granted: "2025-01-02" });
      const stamp = (await security.get(`/api/people/${sal.id}`)).data.person.clearanceValidatedAt;
      check("rename by Security: not for a manager, an administrator or the desk", (await manager.post("/api/clearance/rename", { kind: "person", id: sal.id, firstName: "Sal", lastName: "Married" })).status === 403
        && (await admin.post("/api/clearance/rename", { kind: "person", id: sal.id, firstName: "Sal", lastName: "Married" })).status === 403 && (await desk.post("/api/clearance/rename", { kind: "person", id: sal.id, firstName: "Sal", lastName: "Married" })).status === 403);
      check("rename by Security: nor Security at another site, and both names are needed", (await riverSecurity.post("/api/clearance/rename", { kind: "person", id: sal.id, firstName: "Sal", lastName: "Married" })).status === 404
        && (await security.post("/api/clearance/rename", { kind: "person", id: sal.id, firstName: "Sal", lastName: " " })).status === 400);
      check("rename by Security: Security alone still can't edit the record itself", (await security.put(`/api/people/${sal.id}`, { lastName: "Married" })).status === 403);
      r = await security.post("/api/clearance/rename", { kind: "person", id: sal.id, firstName: "Sal", lastName: "Married" });
      const kept = (await security.get(`/api/people/${sal.id}`)).data.person;
      check("rename by Security: the name changes and the clearance stays validated, as it was", r.status === 200 && r.data.changed === true && kept.lastName === "Married" && kept.clearanceStatus === "validated" && kept.clearanceValidatedAt === stamp
        && kept.clearanceLevel === L.Secret.id && (await queueFor("Sal Married")).length === 0, JSON.stringify([r.data, kept.clearanceStatus]));
      r = await admin.get("/api/audit?limit=200");
      check("rename by Security: in the audit log, with who they were", r.data.entries.some((e) => e.action === "clearance.rename" && e.target === "Sal Married" && /person; renamed from Sal Single by the Security role; still validated/.test(e.detail)));
      const vee = (await desk.post("/api/visitors", { firstName: "Vee", lastName: "Visitor" })).data.visitor;
      await security.post("/api/clearance/validate", { kind: "visitor", id: vee.id, levelId: L.Secret.id, granted: "2025-01-02" });
      r = await security.post("/api/clearance/rename", { kind: "visitor", id: vee.id, firstName: "Vee", lastName: "Renamed" });
      check("rename by Security: a visitor's too", r.status === 200 && (await security.get(`/api/visitors/${vee.id}`)).data.visitor.clearanceStatus === "validated" && (await security.get(`/api/visitors/${vee.id}`)).data.visitor.lastName === "Renamed");
      // An account that is Security and also edits the directory keeps it on an ordinary save.
      pw.secmanager = password();
      await admin.post("/api/users", { username: "secmanager", password: pw.secmanager, roles: ["security", "manager"] });
      const both = await as("secmanager");
      r = await both.put(`/api/people/${sal.id}`, { lastName: "Married-Again" });
      check("rename by Security: an account with the Security role and another keeps it on an ordinary save", r.status === 200 && !r.data.validationCleared && r.data.person.clearanceStatus === "validated", JSON.stringify([r.status, r.data.validationCleared, r.data.person?.clearanceStatus]));
      check("rename by Security: which is noted too", (await admin.get("/api/audit?limit=200")).data.entries.some((e) => e.action === "clearance.validation_kept" && e.target === "Sal Married-Again"));
      r = await manager.put(`/api/people/${sal.id}`, { lastName: "Someone-Else" });
      check("rename by Security: anyone else's still takes the validation off", r.data.validationCleared === true && r.data.person.clearanceStatus === "requested");
    }
    const vic2 = (await desk.post("/api/visitors", { firstName: "Vera", lastName: "Visiting" })).data.visitor;
    await security.post("/api/clearance/validate", { kind: "visitor", id: vic2.id, levelId: L.Secret.id, granted: "2025-01-02" });
    await desk.post("/api/clearance/requests", { kind: "visitor", id: vic2.id, note: "Back next week" });
    r = await desk.put(`/api/visitors/${vic2.id}`, { firstName: "Eve", lastName: "Else" });
    const waiting = await queueFor("Eve Else");
    check("rename: a visitor's too; a request already waiting stays as it was", r.status === 200 && r.data.validationCleared === true && waiting.length === 1 && waiting[0].note === "Back next week", JSON.stringify([r.data.validationCleared, waiting]));
    const plain = (await desk.post("/api/visitors", { firstName: "Nora", lastName: "Nothing" })).data.visitor;
    r = await desk.put(`/api/visitors/${plain.id}`, { lastName: "Something" });
    check("rename: nothing to clear for someone with no validated clearance", r.status === 200 && !r.data.validationCleared && (await queueFor("Nora Something")).length === 0);
  }

  // Where the digits must never be.
  const audit = await admin.get("/api/audit?limit=500");
  check("audit: requests, views and validations are recorded", ["clearance.request", "clearance.digits_view", "clearance.validate", "clearance.cancel"].every((a) => audit.data.entries.some((e) => e.action === a)));
  check("audit: the digits aren't in it", !mentions(audit.text) && !mentions(audit.text, OTHER));
  const raw = openEncrypted(path.join(dataDir, DB_FILE), key);
  const stored = everyText(raw);
  raw.close();
  check("database: the digits aren't in it (WAL included)", stored.length > 0 && !mentions(stored) && !mentions(stored, OTHER));
  const files = fs.readdirSync(dataDir).filter((f) => f.startsWith(DB_FILE)).map((f) => fs.readFileSync(path.join(dataDir, f)).toString("latin1")).join("");
  check("database: nor readable in its files on disk", !files.includes(`"${DIGITS}"`) && !files.includes("Pat Person"));
  check("log: the server never logged them", !mentions(log) && !mentions(log, OTHER));

  server.kill();
  await new Promise((r2) => setTimeout(r2, 300));
  fs.rmSync(dataDir, { recursive: true, force: true });
}

(async () => {
  try {
    inProcess();
    rawBodies();
    badLifetime();
    await overHttp();
  } catch (error) {
    check("ran without throwing", false, error.stack || error.message);
  } finally {
    if (server && server.exitCode === null) server.kill();
  }
  process.exit(report() ? 0 : 1);
})();

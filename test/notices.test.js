/**
 * Lease notices and the mail they go by: a lease's notice date and where it stands on it; the
 * mail the app sends through Microsoft Graph (against a stand-in); the two emails to staff
 * about a notice date, each once for a term, stopping when the tenant's notice is recorded;
 * and over HTTP, the Contracts role, who records a notice, and that only administrators set
 * the mail and the notices up.
 */
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createChecker } = require("./helpers/assert");
const { openDatabase } = require("../db");
const { generateKey } = require("../db-key");
const { createSites } = require("../sites");
const { createFields } = require("../fields");
const { createDirectory } = require("../directory");
const { createFacilities } = require("../facilities");
const { createStoredFiles } = require("../stored-files");
const { createLeases } = require("../leases");
const { createMailer, addressList } = require("../mailer");
const { createLeaseNotices, composeNotice } = require("../lease-notices");
const { noticeOf, addDays } = require("../notice-terms");

const { check, report } = createChecker("Lease notices and outgoing mail");
const PORT = Number(process.env.TEST_NOTICES_PORT) || 3977;
const BASE = `http://127.0.0.1:${PORT}`;
const password = () => crypto.randomBytes(12).toString("base64url");
const statusOf = async (fn) => {
  try { await fn(); return 200; } catch (error) { return error.status || 500; }
};
const throwsStatus = (fn, status) => {
  try { fn(); return false; } catch (error) { return error.status === status; }
};
const DAY = 86400000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// --- the notice date -----------------------------------------------------------------------------

function termsTests() {
  const terms = { noticeDays: 60, beforeDays: 10, afterDays: 5 };
  const on = (day, extra = {}) => noticeOf({ endDate: "2027-03-31", ...extra }, terms, day);
  check("date: the usual period before the end", on("2026-12-01").deadline === "2027-01-30" && on("2026-12-01").usual === true && on("2026-12-01").days === 60);
  check("date: far off is later", on("2027-01-19").state === "later" && on("2027-01-19").daysLeft === 11);
  check("date: due from the reminder days to the day itself", on("2027-01-20").state === "due" && on("2027-01-20").daysLeft === 10 && on("2027-01-30").state === "due" && on("2027-01-30").daysLeft === 0);
  check("date: past the day after", on("2027-01-31").state === "past" && on("2027-01-31").daysLeft === -1);
  check("date: a notice given is received, whenever", on("2027-02-20", { noticeDate: "2027-02-01", noticeIntent: "renew" }).state === "received" && on("2027-02-20", { noticeDate: "2027-02-01", noticeIntent: "renew" }).received.intent === "renew");
  check("date: an unknown intent is kept as none", on("2027-01-01", { noticeDate: "2027-01-01", noticeIntent: "maybe" }).received.intent === null);
  check("date: over once the lease has ended", on("2027-04-01").state === "over");
  check("date: the lease's own period", on("2027-01-01", { noticeDays: 30 }).deadline === "2027-03-01" && on("2027-01-01", { noticeDays: 30 }).usual === false);
  check("date: no end date, or a period of 0, has none", noticeOf({ endDate: null }, terms, "2027-01-01") === null && on("2027-01-01", { noticeDays: 0 }) === null
    && noticeOf({ endDate: "2027-03-31" }, { ...terms, noticeDays: 0 }, "2027-01-01") === null);
  check("date: adding days crosses months and years", addDays("2026-12-25", 10) === "2027-01-04" && addDays("2028-03-01", -1) === "2028-02-29");
}

// --- the mail -------------------------------------------------------------------------------------

/** A stand-in for Microsoft Graph's sendMail: keeps what was posted, answers as told. */
function fakeGraph() {
  const g = { posts: [], answer: { status: 202, body: null } };
  g.fetch = async (url, init) => {
    g.posts.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) });
    const { status, body } = g.answer;
    return { ok: status >= 200 && status < 300, status, json: async () => { if (body === null) throw new Error("no body"); return body; } };
  };
  return g;
}

function memoryStore() {
  const docs = new Map();
  return { read: (key, fallback) => (docs.has(key) ? docs.get(key) : fallback), write: (key, value) => { docs.set(key, value); } };
}

async function mailerTests() {
  const graph = fakeGraph();
  const quiet = { warn: () => {} };
  const mailer = createMailer({ store: memoryStore(), token: async () => "tok-1", graphBase: () => "https://graph.example", fetchImpl: graph.fetch, now: () => 1000, log: quiet });
  check("mail: off to begin with", mailer.ready() === false && mailer.settings().enabled === false);
  check("mail: nothing goes while it is off", (await statusOf(() => mailer.send({ to: ["a@example.com"], subject: "s", text: "t" }))) === 409 && graph.posts.length === 0);
  check("mail: turning it on needs a mailbox", throwsStatus(() => mailer.save({ enabled: true }), 400));
  check("mail: the mailbox must be an address", throwsStatus(() => mailer.save({ from: "not an address" }), 400));
  mailer.save({ enabled: true, from: "Notices@Example.com" });
  check("mail: on, the mailbox kept in lower case", mailer.ready() && mailer.settings().from === "notices@example.com");

  const sent = await mailer.send({ to: "Ana@Example.com; bo@example.com", cc: ["ana@example.com", "cy@example.com"], subject: "Hello\nthere", text: "One <b> & two", what: "Test message" });
  const post = graph.posts[0];
  check("mail: posted to the mailbox's sendMail as the app", post.url === "https://graph.example/v1.0/users/notices%40example.com/sendMail" && post.auth === "Bearer tok-1");
  check("mail: to and cc, each once", post.body.message.toRecipients.map((r) => r.emailAddress.address).join() === "ana@example.com,bo@example.com"
    && post.body.message.ccRecipients.map((r) => r.emailAddress.address).join() === "cy@example.com" && sent.count === 3);
  check("mail: the subject on one line, the text escaped, a copy kept", post.body.message.subject === "Hello there" && post.body.message.body.contentType === "HTML"
    && post.body.message.body.content.includes("One &lt;b&gt; &amp; two") && post.body.saveToSentItems === true);
  const log = mailer.settings().log;
  check("mail: the log counts, and names no one", log.length === 1 && log[0].ok && log[0].what === "Test message" && log[0].count === 3 && !JSON.stringify(log).includes("example.com"));

  check("mail: no one to send to", (await statusOf(() => mailer.send({ to: [], subject: "s", text: "t" }))) === 400);
  check("mail: a bad address refused", (await statusOf(() => mailer.send({ to: ["nope"], subject: "s", text: "t" }))) === 400 && throwsStatus(() => addressList("a@example.com, b@"), 400));
  check("mail: a subject is needed", (await statusOf(() => mailer.send({ to: ["a@example.com"], subject: " ", text: "t" }))) === 400);

  graph.answer = { status: 403, body: { error: { message: "Access is denied.\nmore" } } };
  let message = "";
  try { await mailer.send({ to: ["a@example.com"], subject: "s", text: "t" }); } catch (error) { message = error.message; }
  check("mail: refused by Microsoft says what to grant", /Mail\.Send application permission/.test(message) && /Access is denied\.\)/.test(message) && mailer.settings().lastError === message);
  check("mail: the failure is in the log", mailer.settings().log[0].ok === false && mailer.settings().log.length === 2);
  graph.answer = { status: 404, body: {} };
  check("mail: no such mailbox", (await statusOf(() => mailer.send({ to: ["a@example.com"], subject: "s", text: "t" }))) === 502 && /no mailbox notices@example\.com/.test(mailer.settings().lastError));
  graph.answer = { status: 202, body: null };
  await mailer.send({ to: ["a@example.com"], subject: "s", text: "t" });
  check("mail: a send that works clears the error", mailer.settings().lastError === null && mailer.settings().lastSent === 1000);
}

// --- the notices, with real leases and a clock ---------------------------------------------------

async function noticeTests() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ivm-notices-"));
  const db = openDatabase({ dataDir: tmp, key: generateKey() });
  const clock = { now: Date.UTC(2026, 11, 1, 15) };
  const now = () => clock.now;
  const sites = createSites({ db });
  sites.ensureDefault();
  const fields = createFields({ db });
  const directory = createDirectory({ db, fields });
  const facilities = createFacilities({ db, sites, directory, now });
  const leases = createLeases({ db, facilities, directory, files: createStoredFiles({ db }), now });
  const store = { read: db.readDoc, write: db.writeDoc };
  const graph = fakeGraph();
  const quiet = { warn: () => {} };
  const mailer = createMailer({ store, token: async () => "tok", graphBase: () => "https://graph.example", fetchImpl: graph.fetch, now, log: quiet });
  const notices = createLeaseNotices({ store, leases, directory, mailer, appUrl: "https://ivm.example", now, log: quiet });
  const siteId = sites.list()[0].id;
  const company = (name) => directory.createCompany({ name, sites: [{ siteId }] }).id;
  const acme = company("Acme & Sons");
  const globex = company("Globex");
  directory.addContact(acme, { role: "Office manager", name: "Pat Lee", email: "pat@acme.example", phone: "555-0100" });
  directory.addContact(acme, { role: "Billing", email: "ap@acme.example" });
  const today = isoDay(clock.now);
  const lease = (companyId, endDate, extra = {}) => leases.create({ companyId, startDate: "2026-01-01", endDate, rentMode: "fixed", monthlyRent: 1000, reference: `L-${companyId}`, ...extra });

  // Acme's notice date is 12 days off; Globex's lease runs on.
  const a = lease(acme, addDays(today, 72));
  const g = lease(globex, null);
  check("lease: a notice date from the usual 60 days", a.notice.deadline === addDays(today, 12) && a.notice.state === "later" && a.notice.usual && a.noticeDays === null && a.notice.sent.length === 0);
  check("lease: none without an end date", g.notice === null);
  check("lease: its own period, and none", leases.update(g.id, { endDate: addDays(today, 100), noticeDays: 30 }).notice.deadline === addDays(today, 70)
    && leases.update(g.id, { noticeDays: 0 }).notice === null && leases.update(g.id, { noticeDays: null }).notice.days === 60);
  check("lease: a new notice period is kept among the lease's changes", leases.get(g.id).changes.map((c) => c.summary.split("; ").filter((s) => /^Notice period/.test(s)).join()).filter(Boolean).join(" | ")
    === "Notice period: the usual, now 30 days | Notice period: 30 days, now none | Notice period: none, now the usual", JSON.stringify(leases.get(g.id).changes.map((c) => c.summary)));
  check("lease: the period must be whole days from 0 to 730", throwsStatus(() => leases.update(g.id, { noticeDays: -1 }), 400) && throwsStatus(() => leases.update(g.id, { noticeDays: 1.5 }), 400) && throwsStatus(() => leases.update(g.id, { noticeDays: 731 }), 400));
  leases.update(g.id, { endDate: null });

  check("settings: off, 60 days, 10 before and 5 after to begin with", JSON.stringify([notices.settings().enabled, notices.settings().noticeDays, notices.settings().beforeDays, notices.settings().afterDays]) === "[false,60,10,5]");
  check("settings: on needs someone to write to", throwsStatus(() => notices.save({ enabled: true }), 400));
  check("settings: whole numbers in range", throwsStatus(() => notices.save({ beforeDays: 0 }), 400) && throwsStatus(() => notices.save({ afterDays: 91 }), 400) && throwsStatus(() => notices.save({ noticeDays: "" }), 400));
  check("settings: addresses checked", throwsStatus(() => notices.save({ recipients: "ops@example.com, nope" }), 400));
  notices.save({ enabled: true, recipients: "Contracts@Example.com\nops@example.com, ops@example.com" });
  check("settings: saved, each address once", notices.settings().enabled && notices.settings().recipients.join() === "contracts@example.com,ops@example.com");
  mailer.save({ enabled: true, from: "notices@example.com" });

  check("due: nothing while the date is far off", notices.due().length === 0 && (await notices.run({ by: "test" })).before === 0 && graph.posts.length === 0);
  clock.now += 2 * DAY;
  check("due: the first one, ten days out", notices.pending().map((p) => `${p.companyName}:${p.kind}:${p.daysLeft}`).join() === "Acme & Sons:before:10" && leases.get(a.id).notice.state === "due");
  let entry = await notices.run();
  const first = graph.posts[0]?.body.message;
  check("run: one email, to the people listed", entry.ok && entry.before === 1 && entry.after === 0 && graph.posts.length === 1 && first.toRecipients.map((r) => r.emailAddress.address).join() === "contracts@example.com,ops@example.com");
  check("email: says who, how long and by when", first.subject === "Lease notice due in 10 days: Acme & Sons" && first.body.content.includes("Acme &amp; Sons has until") && first.body.content.includes("10 days from now"));
  check("email: names the lease and its points of contact", first.body.content.includes("L-" + acme) && first.body.content.includes("Pat Lee (Office manager)") && first.body.content.includes("mailto:pat@acme.example") && first.body.content.includes("ap@acme.example (Billing)"));
  check("email: no phone numbers, and a link to the lease", !first.body.content.includes("555-0100") && first.body.content.includes(`https://ivm.example/#lease/${a.id}`));
  check("run: kept on the lease, and not sent twice", leases.get(a.id).notice.sent.map((s) => s.kind).join() === "before" && notices.due().length === 0 && (await notices.run()).before === 0 && graph.posts.length === 1);
  check("run: on schedule, a run with nothing to send isn't logged", notices.settings().log.length === 2 && notices.settings().log.every((x) => x.ok));

  clock.now += 10 * DAY;
  check("due: on the day itself, nothing new", leases.get(a.id).notice.daysLeft === 0 && notices.due().length === 0);
  clock.now += 4 * DAY;
  check("due: four days past, not yet", leases.get(a.id).notice.state === "past" && notices.due().length === 0);
  clock.now += DAY;
  check("due: five days past, the second one", notices.pending().map((p) => p.kind).join() === "after");
  graph.answer = { status: 403, body: { error: { message: "denied" } } };
  entry = await notices.run();
  check("run: a refusal is kept, and nothing marked sent", entry.ok === false && /Mail\.Send/.test(notices.settings().lastError) && leases.get(a.id).notice.sent.length === 1 && notices.due().length === 1);
  check("run: by hand, a refusal is the answer", (await statusOf(() => notices.run({ by: "Ana" }))) === 502);
  graph.answer = { status: 202, body: null };
  entry = await notices.run({ by: "Ana" });
  const second = graph.posts.at(-1).body.message;
  check("run: then it goes, and the error clears", entry.after === 1 && notices.settings().lastError === null && notices.settings().log[0].by === "Ana");
  check("email: the second says how long past", second.subject === "Lease notice 5 days overdue: Acme & Sons" && second.body.content.includes("5 days ago") && second.body.content.includes("past the notice date"));
  check("run: both kept, nothing more to send", leases.get(a.id).notice.sent.map((s) => s.kind).join() === "before,after" && notices.due().length === 0);

  // A new end date is a new term: written about again, and a notice given stops it.
  const posts = graph.posts.length;
  let renewed = leases.update(a.id, { endDate: addDays(isoDay(clock.now), 65) });
  check("term: a new end date starts over", renewed.notice.state === "due" && renewed.notice.sent.length === 0 && notices.pending().map((p) => p.kind).join() === "before");
  renewed = leases.recordNotice(a.id, { date: isoDay(clock.now), intent: "renew" }, { by: "Cy" });
  check("notice: recorded, and the reminders stop", renewed.notice.state === "received" && renewed.notice.received.intent === "renew" && renewed.notice.received.by === "Cy" && notices.due().length === 0 && (await notices.run()).before === 0 && graph.posts.length === posts);
  check("notice: not in the future, and renewing or leaving only", throwsStatus(() => leases.recordNotice(a.id, { date: addDays(isoDay(clock.now), 1) }), 400) && throwsStatus(() => leases.recordNotice(a.id, { date: isoDay(clock.now), intent: "maybe" }), 400));
  check("notice: taken back, the reminder is due again", leases.clearNotice(a.id).notice.state === "due" && notices.due().length === 1 && throwsStatus(() => leases.clearNotice(a.id), 409));
  leases.recordNotice(a.id, { date: isoDay(clock.now) });
  check("notice: another end date clears what was given", leases.update(a.id, { endDate: addDays(isoDay(clock.now), 200) }).notice.received === null && leases.update(a.id, { notes: "x" }).notice.state === "later");
  check("notice: none to give on a lease that runs on", throwsStatus(() => leases.recordNotice(g.id, { date: isoDay(clock.now) }), 409));

  // A lease first seen long after its notice date gets the second email only; an ended one none.
  const late = lease(globex, addDays(isoDay(clock.now), 20), { reference: "LATE" });
  const over = lease(globex, addDays(isoDay(clock.now), -3), { reference: "OVER" });
  check("late: past its date, the overdue email only", leases.get(late.id).notice.state === "past" && leases.get(over.id).notice.state === "over" && notices.pending().map((p) => `${p.reference}:${p.kind}`).join() === "LATE:after");
  check("late: no points of contact said so", composeNotice(leases.get(late.id), "after").text.includes("No points of contact are recorded") && !composeNotice(leases.get(late.id), "after").text.includes("http"));
  check("due: the list for the Leases page, soonest first", leases.noticesDue().map((l) => l.reference).join() === "LATE");

  notices.save({ enabled: false });
  check("settings: off keeps who gets them", notices.settings().enabled === false && notices.settings().recipients.length === 2);
  db.close();
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a leftover temp directory is not a failure */ }
}

// --- over HTTP ------------------------------------------------------------------------------------

function client() {
  const jar = {};
  let csrf = null;
  async function call(method, url, body) {
    const h = {};
    if (body !== undefined) h["content-type"] = "application/json";
    if (csrf && method !== "GET") h["x-csrf-token"] = csrf;
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) h.cookie = cookie;
    const res = await fetch(BASE + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const i = pair.indexOf("=");
      jar[pair.slice(0, i)] = pair.slice(i + 1);
    }
    const data = await res.json().catch(() => ({}));
    if (data.csrfToken) csrf = data.csrfToken;
    return { status: res.status, data };
  }
  return { get: (u) => call("GET", u), post: (u, b = {}) => call("POST", u, b), put: (u, b = {}) => call("PUT", u, b), del: (u) => call("DELETE", u) };
}

async function waitFor(fn) {
  for (let i = 0; i < 80; i += 1) {
    try { if (await fn()) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

let server;
let dataDir;
async function httpTests() {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ivm-notices-http-"));
  server = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), KIOSK_PORT: "", DATA_DIR: dataDir, DB_KEY: crypto.randomBytes(32).toString("hex"), DB_KEY_FILE: "", LOGIN_RATE_LIMIT: "0", ENTRA_TENANT_ID: "", ENTRA_CLIENT_ID: "", TZ: "UTC" },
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
  const pw = { cora: password(), mel: password(), vic: password(), fin: password() };
  for (const [username, roles] of [["cora", ["contracts"]], ["mel", ["manager"]], ["vic", ["viewer"]], ["fin", ["finance"]]]) await admin.post("/api/users", { username, password: pw[username], roles });
  const as = async (u) => { const c = client(); await c.post("/api/auth/login", { username: u, password: pw[u] }); return c; };
  const cora = await as("cora");
  const mel = await as("mel");
  const vic = await as("vic");
  const fin = await as("fin");

  const roles = (await admin.get("/api/roles")).data.roles;
  const contracts = roles.find((r) => r.id === "contracts");
  check("role: Contracts is built in, reads the tenants and leases, and does Contracts' work", contracts?.builtIn && contracts.directory === "read" && contracts.facilities === "read" && contracts.finance === "none" && contracts.contracts === true);
  check("role: administrators do it too, the other built-in roles don't", roles.find((r) => r.id === "admin").contracts === true && ["manager", "finance", "viewer", "security", "frontdesk"].every((id) => roles.find((r) => r.id === id).contracts === false));
  check("role: Contracts always does its work", (await admin.put("/api/roles/contracts", { contracts: false })).status === 400);
  let r = await admin.post("/api/roles", { name: "Leasing", facilities: "read", contracts: true });
  check("role: another role can be given it", r.status === 200 && r.data.role.contracts === true && (await admin.put(`/api/roles/${r.data.role.id}`, { contracts: false })).data.role.contracts === false);
  check("role: the audit log says so", (await admin.get("/api/audit?action=role.add")).data.entries.some((e) => /does Contracts' work/.test(e.detail || "")));
  const access = async (c) => (await c.get("/api/config")).data.access;
  check("config: who records a notice", (await access(cora)).recordNotice === true && (await access(cora)).contracts === true && (await access(mel)).recordNotice === true && (await access(mel)).contracts === false
    && (await access(vic)).recordNotice === false && (await access(fin)).recordNotice === false);
  check("home: Contracts starts with the notices due; a viewer has no such module", (await cora.get("/api/me/prefs")).data.dashboard[0] === "leaseNotices" && (await mel.get("/api/me/prefs")).data.dashboard.includes("leaseNotices")
    && !(await vic.get("/api/me/prefs")).data.available.includes("leaseNotices"));

  const acme = (await admin.post("/api/companies", { name: "Acme", sites: [{ siteId: site.id }] })).data.company;
  const today = new Date().toISOString().slice(0, 10);
  r = await mel.post("/api/leases", { companyId: acme.id, startDate: "2026-01-01", endDate: addDays(today, 65), rentMode: "fixed", monthlyRent: 1200, reference: "A-1" });
  const lease = r.data.lease;
  check("lease: made with its notice date, five days off", r.status === 200 && lease.notice.deadline === addDays(today, 5) && lease.notice.state === "due" && lease.noticeDays === null);
  check("lease: its own period over HTTP, checked", (await mel.put(`/api/leases/${lease.id}`, { noticeDays: 45 })).data.lease.notice.deadline === addDays(today, 20) && (await mel.put(`/api/leases/${lease.id}`, { noticeDays: 800 })).status === 400);
  check("lease: the audit log notes the period", (await admin.get("/api/audit?action=lease.update")).data.entries.some((e) => /notice 45 days/.test(e.detail || "")));
  await mel.put(`/api/leases/${lease.id}`, { noticeDays: null });

  check("see: Contracts reads leases but doesn't change them", (await cora.get(`/api/leases/${lease.id}`)).status === 200 && (await cora.put(`/api/leases/${lease.id}`, { notes: "x" })).status === 403);
  check("due: listed for those who see leases", (await cora.get("/api/leases/notices")).data.leases.map((l) => l.reference).join() === "A-1" && (await fin.get("/api/leases/notices")).status === 200 && (await vic.get("/api/leases/notices")).status === 403);
  {
    // Not on the dashboard for a company marked inactive: it has left. The lease keeps its notice date.
    const companyId = (await cora.get(`/api/leases/${lease.id}`)).data.lease.companyId;
    await admin.put(`/api/companies/${companyId}`, { active: false });
    check("due: not listed for a company marked inactive, though the lease still says it is due", (await cora.get("/api/leases/notices")).data.leases.length === 0 && (await cora.get(`/api/leases/${lease.id}`)).data.lease.notice.state === "due");
    await admin.put(`/api/companies/${companyId}`, { active: true });
    check("due: listed again once the company is active", (await cora.get("/api/leases/notices")).data.leases.map((l) => l.reference).join() === "A-1");
  }
  check("record: not a viewer, nor Finance", (await vic.put(`/api/leases/${lease.id}/notice`, { date: today })).status === 403 && (await fin.put(`/api/leases/${lease.id}/notice`, { date: today, intent: "renew" })).status === 403);
  // Contracts' work without seeing leases reaches none of them.
  const blind = (await admin.post("/api/roles", { name: "Clerk", contracts: true })).data.role;
  pw.kit = password();
  await admin.post("/api/users", { username: "kit", password: pw.kit, roles: [blind.id] });
  const kit = await as("kit");
  check("record: not a role that can't see leases, whatever else it does", blind.contracts === true && (await access(kit)).recordNotice === false && (await kit.put(`/api/leases/${lease.id}/notice`, { date: today })).status === 403
    && (await kit.get(`/api/leases/${lease.id}`)).status === 403);
  check("record: a date is needed, not a future one", (await cora.put(`/api/leases/${lease.id}/notice`, {})).status === 400 && (await cora.put(`/api/leases/${lease.id}/notice`, { date: addDays(today, 2) })).status === 400);
  r = await cora.put(`/api/leases/${lease.id}/notice`, { date: today, intent: "leave" });
  check("record: Contracts records it", r.status === 200 && r.data.lease.notice.state === "received" && r.data.lease.notice.received.intent === "leave" && r.data.lease.notice.received.by === "cora");
  check("record: no longer due", (await cora.get("/api/leases/notices")).data.leases.length === 0);
  check("record: a Manager changes it", (await mel.put(`/api/leases/${lease.id}/notice`, { date: today, intent: "renew" })).data.lease.notice.received.intent === "renew");
  check("record: in the audit log", (await admin.get("/api/audit?action=lease.notice_recorded")).data.entries.some((e) => /Acme: given .*, leaving; notice date/.test(e.detail || "")));
  check("clear: not a viewer; then taken back once", (await vic.del(`/api/leases/${lease.id}/notice`)).status === 403 && (await cora.del(`/api/leases/${lease.id}/notice`)).data.lease.notice.state === "due" && (await cora.del(`/api/leases/${lease.id}/notice`)).status === 409);
  check("clear: in the audit log", (await admin.get("/api/audit?action=lease.notice_cleared")).data.entries.length === 1);

  // Setting it up: administrators only.
  for (const url of ["/api/settings/outgoing-mail", "/api/settings/lease-notices"]) {
    check(`settings: ${url.split("/").pop()} is for administrators`, (await mel.get(url)).status === 403 && (await cora.put(url, {})).status === 403 && (await admin.get(url)).status === 200);
  }
  r = await admin.get("/api/settings/lease-notices");
  check("settings: what would go is shown while it is off", r.data.settings.enabled === false && r.data.mail.ready === false && r.data.pending.map((p) => `${p.companyName}:${p.kind}`).join() === "Acme:before");
  check("settings: on needs addresses", (await admin.put("/api/settings/lease-notices", { enabled: true })).status === 400);
  r = await admin.put("/api/settings/lease-notices", { enabled: true, noticeDays: 90, beforeDays: 14, afterDays: 7, recipients: "contracts@example.com\nops@example.com" });
  check("settings: saved", r.status === 200 && r.data.settings.noticeDays === 90 && r.data.settings.beforeDays === 14 && r.data.settings.recipients.length === 2);
  check("settings: the usual period moves every lease that uses it", (await mel.get(`/api/leases/${lease.id}`)).data.lease.notice.deadline === addDays(today, -25) && (await mel.get(`/api/leases/${lease.id}`)).data.lease.notice.state === "past");
  check("settings: the audit log counts addresses, and names none", (await admin.get("/api/audit?action=lease.notice_settings")).data.entries.some((e) => /usual notice 90 days; written 14 days before and 7 days after; 2 addresses/.test(e.detail || "") && !/example\.com/.test(e.detail || "")));
  check("run: nothing goes while mail is off", (await admin.post("/api/settings/lease-notices/run", {})).status === 409 && (await mel.post("/api/settings/lease-notices/run", {})).status === 403);
  check("mail: on needs a mailbox, which must be an address", (await admin.put("/api/settings/outgoing-mail", { enabled: true })).status === 400 && (await admin.put("/api/settings/outgoing-mail", { from: "nope" })).status === 400);
  r = await admin.put("/api/settings/outgoing-mail", { enabled: true, from: "notices@example.com" });
  check("mail: saved", r.status === 200 && r.data.settings.enabled && r.data.settings.from === "notices@example.com");
  check("mail: a test needs one address", (await admin.post("/api/settings/outgoing-mail/test", { to: "" })).status === 400 && (await admin.post("/api/settings/outgoing-mail/test", { to: "a@example.com, b@example.com" })).status === 400 && (await mel.post("/api/settings/outgoing-mail/test", { to: "a@example.com" })).status === 403);
  r = await admin.post("/api/settings/outgoing-mail/test", { to: "a@example.com" });
  check("mail: without the app registration, a test says to set it up", r.status === 409 && /app registration/.test(r.data.error || ""));
  r = await admin.post("/api/settings/lease-notices/run", {});
  check("run: likewise, and the lease isn't marked as written about", r.status === 409 && (await mel.get(`/api/leases/${lease.id}`)).data.lease.notice.sent.length === 0);
  check("mail: the log has the failures, by kind and count only", (await admin.get("/api/settings/outgoing-mail")).data.settings.log.map((x) => `${x.what}:${x.count}:${x.ok}`).join() === "Lease notice overdue:2:false,Test message:1:false");
}

async function main() {
  termsTests();
  await mailerTests();
  await noticeTests();
  await httpTests();
}

main()
  .then(() => report())
  .catch((error) => {
    console.error(error);
    return false;
  })
  .then(async (ok) => {
    if (server && server.exitCode === null) {
      const exited = new Promise((resolve) => server.once("exit", resolve));
      server.kill();
      await exited;
    }
    try {
      if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A leftover temp directory is not a test failure.
    }
    process.exit(ok ? 0 : 1);
  });

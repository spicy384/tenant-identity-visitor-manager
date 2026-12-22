/**
 * Badges and visitor events over HTTP: who may see and change badges, clearance fields
 * through the API, deleting someone who holds a badge, events and their guests, and an
 * expected guest at the kiosk.
 */
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createChecker } = require("./helpers/assert");

const { check, report } = createChecker("Badges and visitor events over HTTP");
const PROJECT = path.join(__dirname, "..");
const PORT = Number(process.env.TEST_EVENTS_PORT) || 3982;
const KIOSK_PORT = Number(process.env.TEST_EVENTS_KIOSK_PORT) || 3981;
const BASE = `http://127.0.0.1:${PORT}`;
const KBASE = `http://127.0.0.1:${KIOSK_PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ivm-events-"));
const password = () => crypto.randomBytes(12).toString("base64url");

function client({ kiosk = false } = {}) {
  const jar = {};
  let csrf = null;
  async function call(method, url, body) {
    const h = {};
    if (body !== undefined) h["content-type"] = "application/json";
    if (csrf && method !== "GET") h["x-csrf-token"] = csrf;
    if (kiosk && method !== "GET") h["x-kiosk-request"] = "1";
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) h.cookie = cookie;
    const res = await fetch((kiosk ? KBASE : BASE) + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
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
    try {
      if (await fn()) return true;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

let server;
async function main() {
  server = spawn(process.execPath, ["server.js"], {
    cwd: PROJECT,
    env: { ...process.env, PORT: String(PORT), KIOSK_PORT: String(KIOSK_PORT), DATA_DIR, DB_KEY: crypto.randomBytes(32).toString("hex"), DB_KEY_FILE: "", LOGIN_RATE_LIMIT: "0", ENTRA_TENANT_ID: "", ENTRA_CLIENT_ID: "", TZ: "UTC" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let log = "";
  server.stdout.on("data", (d) => { log += d; });
  server.stderr.on("data", (d) => { log += d; });
  if (!(await waitFor(async () => (await fetch(`${BASE}/api/auth/me`)).ok)) || !(await waitFor(async () => (await fetch(`${KBASE}/kiosk/`)).ok))) {
    console.error(log);
    throw new Error("server did not start");
  }

  const admin = client();
  await admin.post("/api/auth/setup", { username: "admin", password: password(), siteName: "Harbor Point" });
  const site = (await admin.get("/api/config")).data.sites[0];
  await admin.put(`/api/sites/${site.id}`, { timeZone: "UTC" });
  const other = (await admin.post("/api/sites", { name: "Riverside", timeZone: "UTC" })).data.site;
  const acme = (await admin.post("/api/companies", { name: "Acme Corp", sites: [{ siteId: site.id }] })).data.company;
  let r = await admin.post("/api/companies", { name: "Harbor Security", buildingStaff: true, sites: [{ siteId: site.id }] });
  check("companies: building staff is set through the API", r.status === 200 && r.data.company.buildingStaff === true);
  const { levels } = (await admin.get("/api/clearance")).data;
  const L = Object.fromEntries(levels.map((l) => [l.name, l]));
  check("clearance: the levels end with TS//SCI FSP", levels.map((l) => l.name).join(",") === "Secret,TS,TS//SCI,TS//SCI CI,TS//SCI FSP");
  const host = (await admin.post("/api/people", { firstName: "Hana", lastName: "Host", companyId: acme.id })).data.person;
  r = await admin.post("/api/people", { firstName: "Tess", lastName: "Secret", companyId: acme.id, clearanceLevel: L.TS.id });
  check("people: a clearance can't be set in the record, even by an administrator", r.status === 403);
  r = await admin.post("/api/people", { firstName: "Tess", lastName: "Secret", companyId: acme.id });
  const tess = r.data.person;
  check("people: a new person's clearance is unvalidated", tess.clearanceStatus === "unvalidated");

  const pw = { desk: password(), viewer: password(), manager: password(), none: password(), river: password(), security: password() };
  await admin.post("/api/users", { username: "sec", password: pw.security, role: "security" });
  await admin.post("/api/roles", { name: "No badges", directory: "read", visitors: "read", badges: "none" });
  await admin.post("/api/users", { username: "desk", password: pw.desk, role: "frontdesk" });
  await admin.post("/api/users", { username: "vic", password: pw.viewer, role: "viewer" });
  await admin.post("/api/users", { username: "manny", password: pw.manager, role: "manager" });
  await admin.post("/api/users", { username: "nobadge", password: pw.none, role: "no-badges" });
  await admin.post("/api/users", { username: "river", password: pw.river, role: "frontdesk", sites: [other.id] });
  const as = async (u, p) => { const c = client(); await c.post("/api/auth/login", { username: u, password: p }); return c; };
  const desk = await as("desk", pw.desk);
  const viewer = await as("vic", pw.viewer);
  const manager = await as("manny", pw.manager);
  const nobadge = await as("nobadge", pw.none);
  const river = await as("river", pw.river);
  const security = await as("sec", pw.security);
  r = await security.post("/api/clearance/validate", { kind: "person", id: tess.id, levelId: L.TS.id, granted: "2025-05-01" });
  check("people: Security validates the clearance, with its name", r.status === 200 && (await admin.get(`/api/people/${tess.id}`)).data.person.clearanceLevelName === "TS");

  // --- clearance through the API ---------------------------------------------------------------
  check("clearance: front desk doesn't see a person's clearance by default", (await desk.get(`/api/people/${tess.id}`)).data.person.clearanceLevel === undefined);
  check("clearance: a manager sees it but can't change it", (await manager.get(`/api/people/${tess.id}`)).data.person.clearanceLevelName === "TS" && (await manager.put(`/api/people/${tess.id}`, { clearanceLevel: L["TS//SCI"].id })).status === 403);
  check("clearance: front desk can't change it", (await desk.put(`/api/people/${tess.id}`, { clearanceLevel: L.Secret.id })).status === 403);
  check("clearance: a manager can't validate", (await manager.post("/api/clearance/validate", { kind: "person", id: tess.id, levelId: L["TS//SCI"].id })).status === 403);
  check("clearance: Security re-validates at a new level", (await security.post("/api/clearance/validate", { kind: "person", id: tess.id, levelId: L["TS//SCI"].id, granted: "2025-05-01" })).status === 200);
  check("clearance: only administrators change the levels", (await manager.post("/api/clearance/levels", { name: "Q" })).status === 403);
  check("clearance: a level in use can't be removed", (await admin.del(`/api/clearance/levels/${L["TS//SCI"].id}`)).status === 409);

  // --- badges ------------------------------------------------------------------------------------
  check("badges: front desk can't add badges (only Security keeps the stock)", (await desk.post("/api/badges", { number: "T-099", type: "tenant", clearanceLevelId: L.TS.id })).status === 403);
  r = await security.post("/api/badges", { number: "T-100", type: "tenant", clearanceLevelId: L["TS//SCI"].id });
  check("badges: a manager can't either", (await manager.post("/api/badges", { number: "T-098", type: "tenant" })).status === 403);
  check("badges: Security adds one, with its level", r.status === 200 && r.data.badge.clearanceLevelName === "TS//SCI");
  const sciBadge = r.data.badge;
  const tsBadge = (await security.post("/api/badges", { number: "T-101", type: "tenant", clearanceLevelId: L.TS.id })).data.badge;
  const fspBadge = (await security.post("/api/badges", { number: "T-102", type: "tenant", clearanceLevelId: L["TS//SCI FSP"].id })).data.badge;
  const riverBadge = (await admin.post("/api/badges", { number: "R-1", type: "tenant", siteIds: [other.id] })).data.badge;
  check("badges: a role without badge access sees none", (await nobadge.get("/api/badges")).status === 403);
  check("badges: a viewer sees them", (await viewer.get("/api/badges")).data.total === 4);
  check("badges: a viewer can't give one out", (await viewer.post(`/api/badges/${sciBadge.id}/assign`, { kind: "person", holderId: tess.id })).status === 403);
  r = await desk.post(`/api/badges/${fspBadge.id}/assign`, { kind: "person", holderId: tess.id });
  check("badges: someone whose clearance doesn't cover it is refused, without naming the level to front desk", r.status === 409 && /clearance doesn't cover/.test(r.data.error) && !/TS|FSP/.test(r.data.error));
  r = await desk.post(`/api/badges/${sciBadge.id}/assign`, { kind: "person", holderId: tess.id });
  check("badges: someone whose clearance covers it gets it", r.status === 200 && r.data.badge.holder.name === "Tess Secret" && r.data.badge.holder.assignedBy === "desk");
  r = await desk.get(`/api/badge-holders/person/${tess.id}`);
  check("holders: their badges and what else they could be given", r.data.current.map((a) => a.badgeNumber).join() === "T-100" && r.data.available.map((b) => b.number).sort().join() === "R-1,T-101");
  check("holders: a viewer sees their badges but isn't offered any", (await viewer.get(`/api/badge-holders/person/${tess.id}`)).data.available.length === 0);
  check("sites: a Riverside desk can't see Harbor Point's people to give them badges", (await river.post(`/api/badges/${riverBadge.id}/assign`, { kind: "person", holderId: tess.id })).status === 404);
  const harborOnly = (await admin.post("/api/badges", { number: "H-1", type: "tenant", siteIds: [site.id] })).data.badge;
  check("sites: nor badges valid only at Harbor Point", (await river.get(`/api/badges/${harborOnly.id}`)).status === 404 && (await river.get(`/api/badges/${sciBadge.id}`)).status === 200);
  const both = (await admin.post("/api/badges", { number: "B-1", type: "tenant", siteIds: [site.id, other.id] })).data.badge;
  check("sites: a badge valid at both sites is seen at both", both.sites.length === 2 && (await river.get(`/api/badges/${both.id}`)).status === 200);
  r = await admin.post(`/api/badges/${riverBadge.id}/assign`, { kind: "person", holderId: tess.id });
  check("sites: a Riverside badge can go to someone who works at Harbor Point", r.status === 200);
  await admin.post(`/api/badges/${riverBadge.id}/return`);
  check("delete: someone holding a badge can't be deleted", (await admin.del(`/api/people/${tess.id}`)).status === 409);
  check("delete: nor their company", (await admin.del(`/api/companies/${acme.id}`)).status === 409);
  r = await desk.post(`/api/badges/${sciBadge.id}/return`, { note: "left the company" });
  check("return: taken back", r.status === 200 && !r.data.badge.holder);
  r = await desk.get(`/api/badges/${sciBadge.id}`);
  check("history: the badge's history shows who had it", r.data.history.length === 1 && r.data.history[0].holderName === "Tess Secret" && r.data.history[0].returnedBy === "desk");
  check("audit: giving and taking back are recorded", (await admin.get("/api/audit?action=badge.")).data.entries.some((e) => e.action === "badge.assign") && (await admin.get("/api/audit?action=badge.")).data.entries.some((e) => e.action === "badge.return"));
  void tsBadge;

  // --- events and the kiosk --------------------------------------------------------------------------
  const day = new Date().toISOString().slice(0, 10);
  check("events: a viewer can't add one", (await viewer.post("/api/events", { siteId: site.id, title: "X", date: day })).status === 403);
  r = await desk.post("/api/events", { siteId: site.id, title: "Board meeting", date: day, startTime: "09:00", companyId: acme.id, hostId: host.id });
  check("events: front desk adds one", r.status === 200 && r.data.event.hostName === "Hana Host");
  const meeting = r.data.event;
  r = await desk.post(`/api/events/${meeting.id}/guests`, { visitor: { firstName: "Grace", lastName: "Hopper", organization: "Navy" } });
  check("guests: someone new is added as a visitor, linked to the company and host", r.status === 200 && r.data.event.guests[0].status === "expected");
  const graceId = r.data.event.guests[0].visitorId;
  const grace = (await admin.get(`/api/visitors/${graceId}`)).data.visitor;
  r = await desk.post(`/api/events/${meeting.id}/guests`, { visitor: { firstName: "grace", lastName: "hopper" } });
  check("guests: adding someone new who is already on record asks first", r.status === 409 && r.data.error.startsWith("Already on record: Grace Hopper (Navy)"), r.data.error);
  r = await desk.post(`/api/events/${meeting.id}/guests`, { visitor: { firstName: "Grace", lastName: "Hopper" }, addAnyway: true });
  check("guests: ...and adds them anyway when told to", r.status === 200 && r.data.event.guests.length === 2);
  await desk.del(`/api/events/${meeting.id}/guests/${r.data.event.guests.find((g) => g.visitorId !== graceId).visitorId}`);
  await admin.del(`/api/visitors/${r.data.event.guests.find((g) => g.visitorId !== graceId).visitorId}`);
  check("guests: the new visitor is checked and linked", grace.verified === true && grace.companies[0].hostName === "Hana Host");
  r = await desk.get(`/api/events?date=${day}`);
  check("expected: today's events with their guests", r.data.events.length === 1 && r.data.events[0].guests.length === 1);
  check("expected: counted for the navigation", (await desk.get("/api/visits/summary")).data.expected === 1);

  // A second company, so the kiosk has a choice to skip.
  const beta = (await admin.post("/api/companies", { name: "Beta LLC", sites: [{ siteId: site.id }] })).data.company;
  await admin.post(`/api/visitors/${graceId}/links`, { companyId: beta.id });
  const kiosk = client({ kiosk: true });
  const code = (await admin.post("/api/kiosks", { name: "Lobby", siteId: site.id })).data.code;
  await kiosk.post("/kiosk/api/pair", { code });
  r = await kiosk.post("/kiosk/api/lookup", { name: "Grace Hopper", companyId: acme.id });
  const match = r.data.matches[0];
  check("kiosk: an expected guest, saying who they are seeing, is offered their event's host", r.data.matches.length === 1 && match.expected === true && match.companyName === "Acme Corp" && match.hostName === "Hana Host", JSON.stringify(r.data));
  const atBeta = (await kiosk.post("/kiosk/api/lookup", { name: "Grace Hopper", companyId: beta.id })).data.matches;
  check("kiosk: at another company they know, their usual there, not the event's", atBeta.length === 1 && atBeta[0].companyName === "Beta LLC" && !atBeta[0].expected && atBeta[0].hostName === null, JSON.stringify(atBeta));
  r = await kiosk.post("/kiosk/api/checkin", { ref: match.ref, companyId: acme.id, hostId: host.id, purpose: "Meeting", details: { organization: "Navy", citizenship: "US" } });
  check("kiosk: checks in", r.data.ok);
  r = await desk.get(`/api/events?date=${day}`);
  check("expected: the guest shows as here", r.data.events[0].guests[0].status === "here");
  check("expected: no one left to expect", (await desk.get("/api/visits/summary")).data.expected === 0);

  // A visitor badge with the check-in, which stays out after they leave.
  const vBadge = (await security.post("/api/badges", { number: "V-1", type: "visitor" })).data.badge;
  const visit = (await desk.get("/api/visits?status=open")).data.visits[0];
  r = await desk.post(`/api/badges/${vBadge.id}/assign`, { kind: "visitor", holderId: graceId, visitId: visit.id });
  check("visitor badge: given with the visit", r.status === 200 && r.data.badge.holder.visitId === visit.id);
  check("visitor badge: check-out asks about it first", (await desk.post(`/api/visits/${visit.id}/checkout`)).status === 409);
  await desk.post(`/api/visits/${visit.id}/checkout`, { badges: [{ id: vBadge.id, returned: false }] });
  check("visitor badge: still out after check-out", Boolean((await desk.get(`/api/badges/${vBadge.id}`)).data.badge.holder));
  check("visitor badge: counted as out with someone who has left", (await desk.get("/api/visits/summary")).data.badgesLeft === 1 && (await desk.get("/api/badges?state=left")).data.badges[0].number === "V-1");
  check("delete: a visitor holding a badge can't be deleted", (await admin.del(`/api/visitors/${graceId}`)).status === 409);
  await desk.post(`/api/badges/${vBadge.id}/return`);
  check("visitor badge: taken back, the count clears", (await desk.get("/api/visits/summary")).data.badgesLeft === 0);

  // A temporary badge for someone who forgot theirs.
  const own = (await security.post("/api/badges", { number: "T-200", type: "tenant" })).data.badge;
  const tmp = (await security.post("/api/badges", { number: "TMP-1", type: "tenant", temporary: true })).data.badge;
  r = await desk.get(`/api/badge-holders/person/${host.id}`);
  check("temporary: offered to lend, not to give for good", r.data.temporary.some((b) => b.number === "TMP-1") && !r.data.available.some((b) => b.number === "TMP-1"));
  await desk.post(`/api/badges/${own.id}/assign`, { kind: "person", holderId: host.id });
  r = await desk.get(`/api/badge-holders/person/${host.id}`);
  check("temporary: the temporary stock offered first, then visitor badges", r.data.temporary[0].number === "TMP-1" && r.data.temporary.slice(1).every((b) => b.type === "visitor"));
  r = await desk.post(`/api/badges/${tmp.id}/assign`, { kind: "person", holderId: host.id, replacesBadgeId: own.id });
  check("temporary: lent for the day, in place of their badge", r.status === 200 && r.data.badge.holder.temporary && r.data.badge.holder.replacesNumber === "T-200" && r.data.badge.holder.dueAt > Date.now());
  check("temporary: the loan is in the audit log", (await admin.get("/api/audit?action=badge.assign")).data.entries.some((e) => /lent for the day, in place of T-200/.test(e.detail)));
  check("temporary: not overdue yet", (await desk.get("/api/visits/summary")).data.tempOverdue === 0 && (await desk.get("/api/badges?state=temporary")).data.total === 1);
  await desk.post(`/api/badges/${tmp.id}/return`);
  check("temporary: back, nothing out", (await desk.get("/api/badges?state=temporary")).data.total === 0);
  // Or a visitor badge, lent the same way.
  const vLend = (await security.post("/api/badges", { number: "V-LEND", type: "visitor" })).data.badge;
  r = await desk.post(`/api/badges/${vLend.id}/assign`, { kind: "person", holderId: host.id });
  check("temporary: a visitor badge lent to a tenant for the day", r.status === 200 && r.data.badge.holder.temporary && r.data.badge.holder.replacesNumber === "T-200"
    && (await desk.get("/api/badges?state=temporary")).data.badges.map((b) => b.number).join() === "V-LEND");
  await desk.post(`/api/badges/${vLend.id}/return`);

  // --- the log of temporary badges ----------------------------------------------------------------------
  const logOf = async (query = "") => (await desk.get(`/api/badges/temporary-log${query}`)).data;
  const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  let tLog = await logOf();
  check("temporary log: each loan, the latest first, with who had it and what it stood in for", tLog.total === 2 && tLog.entries.map((e) => e.badgeLabel).join() === "V-LEND,TMP-1"
    && tLog.entries.every((e) => e.temporary && e.holderName === "Hana Host" && e.replacesNumber === "T-200" && e.assignedBy && e.returnedAt && e.returnedBy && e.dueAt && e.late === false), JSON.stringify(tLog).slice(0, 400));
  check("temporary log: a badge given for good isn't in it", !tLog.entries.some((e) => e.badgeLabel === "T-200"));
  check("temporary log: nothing about clearance levels in it", !/level/i.test(JSON.stringify(tLog)));
  const tmpLog = (await security.post("/api/badges", { number: "TMP-LOG", type: "tenant", temporary: true })).data.badge;
  await desk.post(`/api/badges/${tmpLog.id}/assign`, { kind: "person", holderId: host.id, replacesBadgeId: own.id });
  tLog = await logOf("?status=out");
  check("temporary log: those still out", tLog.total === 1 && tLog.entries[0].badgeLabel === "TMP-LOG" && tLog.entries[0].returnedAt === null && (await logOf()).entries[0].badgeLabel === "TMP-LOG");
  check("temporary log: those returned", (await logOf("?status=returned")).total === 2 && (await logOf("?status=late")).total === 0 && (await logOf("?status=lost")).total === 0);
  await desk.post(`/api/badges/${tmpLog.id}/return`, { outcome: "lost", note: "Left on the train" });
  tLog = await logOf("?status=lost");
  check("temporary log: one lost, with its note", tLog.total === 1 && tLog.entries[0].badgeLabel === "TMP-LOG" && tLog.entries[0].outcome === "lost" && tLog.entries[0].note === "Left on the train"
    && (await logOf("?status=returned")).total === 2 && (await logOf("?status=out")).total === 0);
  check("temporary log: found by the badge, who had it, their company or the badge it stood in for", (await logOf("?q=v-lend")).total === 1 && (await logOf("?q=hana")).total === 3
    && (await logOf("?q=acme")).total === 3 && (await logOf("?q=T-200")).total === 3 && (await logOf("?q=nobody")).total === 0);
  check("temporary log: by the day it was lent", (await logOf(`?from=${ymd(Date.now())}&to=${ymd(Date.now())}`)).total === 3 && (await logOf(`?from=${ymd(Date.now() + 86400000)}`)).total === 0
    && (await logOf(`?to=${ymd(Date.now() - 86400000)}`)).total === 0);
  check("temporary log: a date that isn't one is refused", (await desk.get("/api/badges/temporary-log?from=yesterday")).status === 400);
  check("temporary log: in pages", (await logOf("?limit=2")).entries.length === 2 && (await logOf("?limit=2&offset=2")).entries.length === 1 && (await logOf("?limit=2&offset=2")).total === 3);
  check("temporary log: not for an account that can't see badges", (await nobadge.get("/api/badges/temporary-log")).status === 403);

  // --- repeating events -------------------------------------------------------------------------------
  const { datesOf, cleanRule } = require("../events");
  const dates = (rule, start) => datesOf(cleanRule(rule, start), start).join();
  check("repeat: every other week on Tuesday and Thursday", dates({ freq: "weekly", interval: 2, days: [2, 4], until: "2026-11-21" }, "2026-10-27") === "2026-10-27,2026-10-29,2026-11-10,2026-11-12");
  check("repeat: every weekday", dates({ freq: "weekdays", until: "2026-11-03" }, "2026-10-30") === "2026-10-30,2026-11-02,2026-11-03");
  check("repeat: monthly on the second Tuesday", dates({ freq: "monthly", by: "weekday", until: "2027-01-31" }, "2026-10-13") === "2026-10-13,2026-11-10,2026-12-08,2027-01-12");
  check("repeat: monthly on the last Friday", dates({ freq: "monthly", by: "weekday", until: "2026-12-31" }, "2026-10-30") === "2026-10-30,2026-11-27,2026-12-25");
  check("repeat: monthly on day 31 skips the shorter months", dates({ freq: "monthly", by: "date", until: "2027-03-31" }, "2026-10-31") === "2026-10-31,2026-12-31,2027-01-31,2027-03-31");
  let tooLong = null;
  try { cleanRule({ freq: "daily", until: "2027-10-28" }, "2026-10-27"); } catch (error) { tooLong = error; }
  check("repeat: for at most a year", tooLong?.status === 400 && cleanRule({ freq: "daily", until: "2027-10-27" }, "2026-10-27").until === "2027-10-27");

  r = await desk.post("/api/events", { siteId: site.id, title: "Standup", date: "2099-03-01", startTime: "09:00", companyId: acme.id, hostId: host.id, repeat: { freq: "daily", until: "2099-03-05" } });
  check("series: one event a date", r.status === 200 && r.data.event.count === 5 && r.data.event.seriesId === r.data.event.id && r.data.event.repeatText === "Every day, until 2099-03-05", JSON.stringify(r.data));
  check("series: not more than a year ahead", (await desk.post("/api/events", { siteId: site.id, title: "Too long", date: "2099-03-01", repeat: { freq: "daily", until: "2100-03-02" } })).status === 400);
  const standup = r.data.event;
  const series = async () => (await desk.get("/api/events?from=2099-03-01&to=2099-03-31")).data.events.filter((e) => e.seriesId === standup.id);
  r = await desk.post(`/api/events/${standup.id}/guests`, { visitor: { firstName: "Ada", lastName: "Lovelace", organization: "Engines" }, scope: "following" });
  const ada = r.data.event.guests[0].visitorId;
  let list = await series();
  check("series: a guest added at the start is expected on every date", list.length === 5 && list.every((e) => e.guests.some((g) => g.visitorId === ada)));
  const third = list[2];
  r = await desk.put(`/api/events/${third.id}`, { title: "Standup B", startTime: "09:30", scope: "following" });
  list = await series();
  check("series: a change to a date and the later ones", r.data.event.count === 3 && list.map((e) => e.title).join() === "Standup,Standup,Standup B,Standup B,Standup B" && list[4].startTime === "09:30" && list[1].startTime === "09:00");
  check("series: the later ones keep their dates", list.map((e) => e.date.slice(-2)).join() === "01,02,03,04,05");
  await desk.put(`/api/events/${list[1].id}`, { date: "2099-03-10", scope: "one" });
  list = await series();
  check("series: a date moved alone", list.map((e) => e.date.slice(-2)).join() === "01,03,04,05,10");
  r = await desk.post(`/api/events/${list[2].id}/guests`, { visitor: { firstName: "Alan", lastName: "Turing" } });
  const alan = r.data.event.guests.find((g) => g.lastName === "Turing").visitorId;
  list = await series();
  check("series: a guest added to one date only", list.filter((e) => e.guests.some((g) => g.visitorId === alan)).map((e) => e.date).join() === "2099-03-04");
  await desk.del(`/api/events/${list[2].id}/guests/${ada}?scope=following`);
  list = await series();
  check("series: a guest taken off a date and the later ones", list.filter((e) => e.guests.some((g) => g.visitorId === ada)).map((e) => e.date.slice(-2)).join() === "01,03");
  r = await desk.del(`/api/events/${list[3].id}?scope=following`);
  list = await series();
  check("series: a date and the later ones canceled", r.data.count === 2 && list.map((e) => e.date.slice(-2)).join() === "01,03,04");
  r = await desk.del(`/api/events/${list[0].id}`);
  check("series: one date canceled alone", r.data.count === 1 && (await series()).length === 2);
  check("series: in the audit log", (await admin.get("/api/audit?action=event.add")).data.entries.some((e) => /every day, until 2099-03-05 \(5 dates\)/.test(e.detail)));

  // A guest who came stays on that date; they can only be taken off the later ones.
  check("remove: a guest who came stays on a one-off event", (await desk.del(`/api/events/${meeting.id}/guests/${graceId}`)).status === 409
    && (await desk.get(`/api/events/${meeting.id}`)).data.event.guests.some((g) => g.visitorId === graceId));
  const soon = (n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  r = await desk.post("/api/events", { siteId: site.id, title: "Daily walk-through", date: day, companyId: acme.id, hostId: host.id, repeat: { freq: "daily", until: soon(2) } });
  const walk = r.data.event;
  await desk.post(`/api/events/${walk.id}/guests`, { visitorId: graceId, scope: "following" });
  const walks = async () => (await desk.get(`/api/events?from=${day}&to=${soon(2)}`)).data.events.filter((e) => e.seriesId === walk.id);
  r = await desk.post("/api/checkins", { visitorId: graceId, siteId: site.id, hostId: host.id, purpose: "Walk-through", idType: "Passport" });
  check("remove: she came to today's walk-through", r.status === 200 && (await walks())[0].guests.find((g) => g.visitorId === graceId)?.status === "here", JSON.stringify(r.data));
  check("remove: not from today's, where she came", (await desk.del(`/api/events/${walk.id}/guests/${graceId}?scope=one`)).status === 409);
  r = await desk.del(`/api/events/${walk.id}/guests/${graceId}?scope=following`);
  const after = await walks();
  check("remove: from the later dates, keeping today's", r.status === 200 && after.length === 3 && after[0].guests.some((g) => g.visitorId === graceId) && after.slice(1).every((e) => !e.guests.some((g) => g.visitorId === graceId)));
  check("remove: in the audit log, saying she came", (await admin.get("/api/audit?action=event.guest_remove")).data.entries.some((e) => e.target === "Daily walk-through" && /the dates after .+ \(came on it\)/.test(e.detail)));

  await peopleAtEvents({ admin, desk, site, day, soon, graceId });
}

/** An event held where even people in the directory need a visitor badge. */
async function peopleAtEvents({ admin, desk, site, day, soon, graceId }) {
  let r;
  const contoso = (await admin.post("/api/companies", { name: "Contoso Legal", sites: [{ siteId: site.id }] })).data.company;
  const mia = (await admin.post("/api/people", { firstName: "Mia", lastName: "Torres", companyId: contoso.id })).data.person;
  const raj = (await admin.post("/api/people", { firstName: "Raj", lastName: "Mehta", companyId: contoso.id })).data.person;
  const mk = async (number, more = {}) => (await admin.post("/api/badges", { number, type: "visitor", ...more })).data.badge;
  const [c1, c2, miaOwn] = [await mk("C-901"), await mk("C-902"), await mk("C-903", { type: "tenant" })];
  check("people: Mia has her own badge", (await admin.post(`/api/badges/${miaOwn.id}/assign`, { kind: "person", holderId: mia.id })).status === 200);
  const plain = (await desk.post("/api/events", { siteId: site.id, title: "Visitors only", date: day })).data.event;
  check("people: an event is for visitors only unless said", plain.includePeople === false && (await desk.post(`/api/events/${plain.id}/people`, { personId: mia.id })).status === 409);
  const conf = (await desk.post("/api/events", { siteId: site.id, title: "Conference", date: day, includePeople: true, repeat: { freq: "daily", until: soon(2) } })).data.event;
  const confs = async () => (await desk.get(`/api/events?from=${day}&to=${soon(2)}`)).data.events.filter((e) => e.seriesId === conf.id);
  const before = (await desk.get("/api/visits/summary")).data.expected;
  r = await desk.post(`/api/events/${conf.id}/people`, { personId: mia.id, scope: "following" });
  const entry = r.data.event?.people?.[0];
  check("people: added to every date", conf.includePeople === true && r.status === 200 && (await confs()).length === 3 && (await confs()).every((e) => e.people.length === 1 && e.guests.length === 0), JSON.stringify(r.data));
  check("people: shown as expected, with their company", entry?.personId === mia.id && entry.status === "expected" && entry.companyName === "Contoso Legal");
  check("people: counted as expected today", (await desk.get("/api/visits/summary")).data.expected === before + 1);
  await desk.post(`/api/events/${conf.id}/people`, { personId: raj.id });
  check("people: added to one date alone", (await confs()).map((e) => e.people.length).join() === "2,1,1");
  await desk.post(`/api/events/${conf.id}/people`, { personId: raj.id });
  check("people: adding twice changes nothing", (await confs())[0].people.length === 2);
  const at = (p, e = conf) => `/api/events/${e.id}/people/${p.id}`;
  r = await desk.get(`${at(mia)}/badge-options`);
  check("people: offered the free visitor badges, not tenant ones", r.data.available.some((b) => b.label === c1.label) && !r.data.available.some((b) => b.id === miaOwn.id) && r.data.holding === null, JSON.stringify(r.data).slice(0, 300));
  check("people: a badge picked ahead", (await desk.put(`${at(mia)}/badge`, { badgeId: c1.id })).data.event?.people.find((p) => p.personId === mia.id)?.badge?.id === c1.id);
  check("people: not picked for a second person that day", (await desk.put(`${at(raj)}/badge`, { badgeId: c1.id })).status === 409 && !(await desk.get(`${at(raj)}/badge-options`)).data.available.some((b) => b.id === c1.id));
  check("people: nor for a visitor there that day", (await desk.post(`/api/events/${plain.id}/guests`, { visitorId: graceId })).status === 200 && (await desk.put(`/api/events/${plain.id}/guests/${graceId}/badge`, { badgeId: c1.id })).status === 409);
  check("people: a tenant badge can't be picked or given", (await desk.put(`${at(raj)}/badge`, { badgeId: miaOwn.id })).status === 400 && (await desk.post(`${at(raj)}/give-badge`, { badgeId: miaOwn.id })).status === 400);
  const tomorrow = (await confs())[1];
  check("people: a badge is given only on the day", (await desk.post(`${at(mia, tomorrow)}/give-badge`, { badgeId: c1.id })).status === 409);
  r = await desk.post(`${at(mia)}/give-badge`, { badgeId: c1.id });
  const lent = r.data.badge?.holder;
  check("people: given it, lent for the day, not in place of their own", r.status === 200 && lent?.kind === "person" && lent.temporary === true && lent.replacesNumber === null && lent.dueAt > Date.now() && lent.dueAt <= Date.now() + 86400000, JSON.stringify(r.data).slice(0, 400));
  check("people: shown as having it", (await confs())[0].people.find((p) => p.personId === mia.id).status === "here" && (await confs())[1].people[0].status === "expected");
  check("people: no visit is logged for them", !(await admin.get("/api/visits?q=Torres")).data.visits?.length);
  check("people: not given a second", (await desk.post(`${at(mia)}/give-badge`, { badgeId: c2.id })).status === 409);
  check("people: their badge can be picked for a later date, being due back", (await desk.get(`${at(mia, tomorrow)}/badge-options`)).data.available.some((b) => b.id === c1.id && b.outNow));
  check("people: having come, not taken off that date", (await desk.del(`${at(mia)}?scope=one`)).status === 409);
  check("people: taken off the later ones", (await desk.del(`${at(mia)}?scope=following`)).status === 200 && (await confs()).map((e) => e.people.length).join() === "2,0,0");
  // A badge lent to them already, from their own page, can serve.
  await admin.post(`/api/badges/${c2.id}/assign`, { kind: "person", holderId: raj.id });
  r = await desk.get(`${at(raj)}/badge-options`);
  check("people: a visitor badge they have already is offered as theirs", r.data.holding?.id === c2.id);
  r = await desk.post(`${at(raj)}/give-badge`, { badgeId: c2.id });
  check("people: and noted, not given again", r.data.already === true && r.data.event.people.find((p) => p.personId === raj.id).status === "here");
  await desk.post(`/api/badges/${c1.id}/return`);
  const back = (await confs())[0].people.find((p) => p.personId === mia.id);
  check("people: left once the badge is back, and may have one again", back.status === "left" && back.mayReturn === true && (await desk.post(`${at(mia)}/give-badge`, { badgeId: c1.id })).status === 200);
  // Who had the badge, and when, stays on record: with the badge, with the person, and in the temporary badges' log.
  const history = (await desk.get(`/api/badges/${c1.id}`)).data;
  const ofBadge = (history.history || history.badge?.history || []).filter((a) => /Mia Torres/.test(a.holderName || a.holder?.name || ""));
  check("people: the badge's history names them, each time, with when it came back", ofBadge.length === 2 && ofBadge.filter((a) => a.returnedAt).length === 1 && ofBadge.every((a) => a.assignedAt && a.assignedBy) && ofBadge.every((a) => a.eventTitle === "Conference"), JSON.stringify(history).slice(0, 700));
  const theirs = (await desk.get(`/api/badge-holders/person/${mia.id}`)).data;
  check("people: their own record lists it as out now and in the past", theirs.current.some((a) => a.badgeId === c1.id && a.temporary && a.eventTitle === "Conference") && (theirs.history || theirs.past || []).some((a) => a.badgeId === c1.id && a.returnedAt), JSON.stringify(theirs).slice(0, 700));
  const lentLog = (await desk.get("/api/badges/temporary-log?q=Torres")).data;
  check("people: the temporary badges' log lists both times", (lentLog.entries || lentLog.log || []).filter((x) => x.badgeId === c1.id || x.badgeLabel === c1.label).length === 2, JSON.stringify(lentLog).slice(0, 500));
  check("people: turned off, those on the list stay and no one is added", (await desk.put(`/api/events/${conf.id}`, { includePeople: false })).data.event.people.length === 2 && (await desk.post(`/api/events/${conf.id}/people`, { personId: raj.id })).status === 409);
  check("people: another edit leaves the choice as it was", (await desk.put(`/api/events/${tomorrow.id}`, { notes: "Bring a laptop" })).data.event.includePeople === true);
  await admin.put(`/api/people/${raj.id}`, { active: false });
  check("people: someone inactive isn't added", (await desk.post(`/api/events/${tomorrow.id}/people`, { personId: raj.id })).status === 409);
  await desk.del(`/api/events/${conf.id}?scope=one`);
  check("people: with the event deleted, the badge's history still says who had it and for what", (await desk.get(`/api/badges/${c1.id}`)).data.history.filter((a) => a.holderName === "Mia Torres" && a.eventTitle === "Conference").length === 2);
  const log = (await admin.get("/api/audit?limit=200")).data.entries;
  check("people: in the audit log", log.some((e) => e.action === "event.guest_add" && /Mia Torres \(in People\)/.test(e.detail)) && log.some((e) => e.action === "badge.assign" && /for Conference; lent for the day/.test(e.detail)));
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
      fs.rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A leftover temp directory is not a test failure.
    }
    process.exit(ok ? 0 : 1);
  });

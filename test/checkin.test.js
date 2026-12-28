/**
 * Checking a visitor in at the desk, step by step, over HTTP: visitor type and citizenship
 * on the record, the desk's check-in with the ID checked, the ID step for kiosk arrivals,
 * the badge step (the badge picked for an event, or reserved for a regular, or typed in),
 * and who may do each.
 */
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createChecker } = require("./helpers/assert");

const { check, report } = createChecker("Checking visitors in at the desk");
const PROJECT = path.join(__dirname, "..");
const PORT = Number(process.env.TEST_CHECKIN_PORT) || 3995;
const KIOSK_PORT = Number(process.env.TEST_CHECKIN_KIOSK_PORT) || 3994;
const BASE = `http://127.0.0.1:${PORT}`;
const KBASE = `http://127.0.0.1:${KIOSK_PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ivm-checkin-"));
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
  const mgmt = (await admin.post("/api/companies", { name: "Harbor Management", buildingStaff: true, sites: [{ siteId: site.id }] })).data.company;
  const host = (await admin.post("/api/people", { firstName: "Hana", lastName: "Host", companyId: acme.id, phone: "555-0100" })).data.person;
  const facilities = (await admin.post("/api/people", { firstName: "Fred", lastName: "Fixit", companyId: mgmt.id, canHost: false })).data.person;

  const pw = { desk: password(), viewer: password(), security: password() };
  await admin.post("/api/users", { username: "desk", password: pw.desk, role: "frontdesk" });
  await admin.post("/api/users", { username: "vic", password: pw.viewer, role: "viewer" });
  await admin.post("/api/users", { username: "sec", password: pw.security, role: "security" });
  const as = async (u, p) => { const c = client(); await c.post("/api/auth/login", { username: u, password: p }); return c; };
  const desk = await as("desk", pw.desk);
  const viewer = await as("vic", pw.viewer);
  const security = await as("sec", pw.security);

  // --- the record: visitor type and citizenship -------------------------------------------------
  let r = await desk.get("/api/config");
  check("config: the countries and the IDs the desk checks", r.data.checkin.countries.length > 200 && r.data.checkin.countries.some((c) => c.code === "US") && r.data.checkin.idTypes.includes("Passport"));
  check("record: citizenship must be a country", (await desk.post("/api/visitors", { firstName: "A", lastName: "B", citizenship: "Narnia" })).status === 400);
  check("record: the visitor type is Guest or Service Technician", (await desk.post("/api/visitors", { firstName: "A", lastName: "B", visitorType: "Plumber" })).status === 400);
  r = await desk.post("/api/visitors", { firstName: "Ann", lastName: "Arrival", organization: "Arrival Ltd", citizenship: "united kingdom" });
  const ann = r.data.visitor;
  check("record: a country by name is kept as its code, and the type starts as Guest", r.status === 200 && ann.citizenship === "GB" && ann.visitorType === "Guest", JSON.stringify(r.data));
  // The edit form builds its Visitor type dropdown from the choices sent with the field.
  r = await desk.get(`/api/visitors/${ann.id}`);
  check("record: the visitor type comes with its choices, for the edit form", r.data.fields.find((f) => f.key === "visitorType")?.choices.join() === "Guest,Service Technician", JSON.stringify(r.data.fields.find((f) => f.key === "visitorType")));
  check("record: and the type can be changed and changed back", (await desk.put(`/api/visitors/${ann.id}`, { visitorType: "Service Technician" })).data.visitor?.visitorType === "Service Technician"
    && (await desk.put(`/api/visitors/${ann.id}`, { visitorType: "Guest" })).data.visitor?.visitorType === "Guest");
  const tech = (await desk.post("/api/visitors", { firstName: "Tom", lastName: "Tech", organization: "Lift Co", citizenship: "US", visitorType: "Service Technician" })).data.visitor;
  check("record: a service technician", tech.visitorType === "Service Technician" && tech.citizenship === "US");
  const bare = (await desk.post("/api/visitors", { firstName: "Ben", lastName: "Bare" })).data.visitor;

  // --- the desk checks someone in ---------------------------------------------------------------
  const base = { visitorId: ann.id, siteId: site.id, hostId: host.id, purpose: "Quarterly review", idType: "Driver's license" };
  check("desk: a viewer can't check anyone in", (await viewer.post("/api/checkins", base)).status === 403);
  check("desk: the company and citizenship must be on record first", (await desk.post("/api/checkins", { ...base, visitorId: bare.id })).status === 400);
  check("desk: what the visit is for is needed", (await desk.post("/api/checkins", { ...base, purpose: "" })).status === 400);
  check("desk: so is the point of contact", (await desk.post("/api/checkins", { ...base, hostId: null })).status === 400);
  check("desk: and which ID was checked", (await desk.post("/api/checkins", { ...base, idType: undefined })).status === 400 && (await desk.post("/api/checkins", { ...base, idType: "Gym card" })).status === 400
    && (await desk.post("/api/checkins", { ...base, idType: "Other government ID" })).status === 400);
  r = await desk.post("/api/checkins", base);
  const annVisit = r.data.visit;
  check("desk: checked in, the company from the contact, the ID on record, waiting for a badge", r.status === 200 && annVisit.companyName === "Acme Corp" && annVisit.hostName === "Hana Host"
    && annVisit.checkinStage === "badge" && annVisit.idType === "Driver's license" && annVisit.idVerifiedBy === "desk" && annVisit.visitorType === "Guest" && annVisit.purpose === "Quarterly review", JSON.stringify(r.data));
  check("desk: and in the audit log, which ID but no number", (await admin.get("/api/audit?action=visit.checkin")).data.entries.some((e) => e.target === "Ann Arrival" && /ID checked \(Driver's license\)/.test(e.detail)));
  check("desk: on the list waiting for a badge", (await desk.get("/api/visits/badge-needed")).data.visits.some((v) => v.visitId === annVisit.id && v.stage === "badge"));
  r = await desk.post(`/api/visits/${annVisit.id}/verify-id`, { idType: "Passport", purpose: "Quarterly review and lunch" });
  check("id: back a step before the badge, the ID is checked again and the purpose changed", r.status === 200 && r.data.visit.checkinStage === "badge" && r.data.visit.idType === "Passport" && r.data.visit.purpose === "Quarterly review and lunch", JSON.stringify(r.data));
  check("id: the audit log says it was checked again", (await admin.get("/api/audit?action=visit.id_checked")).data.entries.some((e) => e.target === "Ann Arrival" && e.detail.includes("checked again (was Driver's license)")));
  // An Other government ID: the desk says what it was.
  check("id: an other government ID needs saying what it was", (await desk.post(`/api/visits/${annVisit.id}/verify-id`, { idType: "Other government ID" })).status === 400
    && (await desk.post(`/api/visits/${annVisit.id}/verify-id`, { idType: "Other government ID", idOther: "   " })).status === 400);
  r = await desk.post(`/api/visits/${annVisit.id}/verify-id`, { idType: "Other government ID", idOther: "  Military   ID " });
  check("id: what it was is kept with the visit", r.status === 200 && r.data.visit.idType === "Other government ID" && r.data.visit.idOther === "Military ID", JSON.stringify(r.data));
  check("id: and written in the audit log", (await admin.get("/api/audit?action=visit.id_checked")).data.entries.some((e) => e.target === "Ann Arrival" && e.detail.includes("Other government ID: Military ID")));
  r = await desk.post(`/api/visits/${annVisit.id}/verify-id`, { idType: "Passport", idOther: "ignored" });
  check("id: another type drops it", r.data.visit.idType === "Passport" && r.data.visit.idOther === null
    && (await admin.get("/api/audit?action=visit.id_checked")).data.entries.some((e) => e.target === "Ann Arrival" && e.detail.includes("checked again (was Other government ID: Military ID)")));

  // A service technician: the point of contact can be anyone in the directory, not only hosts.
  r = await desk.post("/api/checkins", { visitorId: tech.id, siteId: site.id, hostId: facilities.id, purpose: "Lift service", idType: "State ID" });
  const techVisit = r.data.visit;
  check("technician: anyone in the directory can be their contact, the visit going to that company", r.status === 200 && techVisit.companyName === "Harbor Management" && techVisit.visitorType === "Service Technician", JSON.stringify(r.data));

  // --- the badge step ---------------------------------------------------------------------------
  const v1 = (await security.post("/api/badges", { number: "V-1", type: "visitor" })).data.badge;
  const v2 = (await security.post("/api/badges", { number: "V-2", type: "visitor" })).data.badge;
  const v3 = (await security.post("/api/badges", { number: "V-3", type: "visitor" })).data.badge;
  const vRiver = (await security.post("/api/badges", { number: "VR-9", type: "visitor", siteIds: [other.id] })).data.badge;
  const tenantBadge = (await security.post("/api/badges", { number: "T-1", type: "tenant" })).data.badge;
  r = await desk.get(`/api/visits/${annVisit.id}/badge-plan`);
  check("plan: nothing kept for Ann, the visitor badges valid here on offer", r.status === 200 && r.data.assigned === null && r.data.available.map((b) => b.number).join() === "V-1,V-2,V-3" && r.data.holding.length === 0, JSON.stringify(r.data));
  check("plan: not for a viewer", (await viewer.get(`/api/visits/${annVisit.id}/badge-plan`)).status === 403);
  check("badge: a number that isn't a badge", (await desk.post(`/api/visits/${annVisit.id}/badge`, { number: "V-99" })).status === 404);
  check("badge: a tenant badge isn't for visitors", (await desk.post(`/api/visits/${annVisit.id}/badge`, { number: "T-1" })).status === 400 && tenantBadge.id);
  check("badge: one valid only at another site", (await desk.post(`/api/visits/${annVisit.id}/badge`, { number: "VR-9" })).status === 400 && vRiver.id);
  check("badge: nothing typed", (await desk.post(`/api/visits/${annVisit.id}/badge`, { number: "  " })).status === 400);
  r = await desk.post(`/api/visits/${annVisit.id}/badge`, { number: "v-1" });
  check("badge: typed in (any case), given, and the check-in is done", r.status === 200 && r.data.badge.number === "V-1" && r.data.badge.holder.visitId === annVisit.id
    && (await desk.get(`/api/visits?status=open`)).data.visits.find((v) => v.id === annVisit.id).checkinStage === "done"
    && !(await desk.get("/api/visits/badge-needed")).data.visits.some((v) => v.visitId === annVisit.id));
  const annOpen = (await desk.get("/api/visits?status=open")).data.visits.find((v) => v.id === annVisit.id);
  check("badge: someone in the building is listed with the badge they hold, and its image (none set here)", annOpen.heldBadges.length === 1 && annOpen.heldBadges[0].label === "V-1" && annOpen.heldBadges[0].template === null, JSON.stringify(annOpen.heldBadges));
  check("badge: the visit is done, so there's no more badge step for it", (await desk.post(`/api/visits/${annVisit.id}/badge`, { badgeId: v2.id })).status === 409 && (await desk.get(`/api/visits/${annVisit.id}/badge-plan`)).status === 409);
  check("id: once the badge is given, the check-in stands", (await desk.post(`/api/visits/${annVisit.id}/verify-id`, { idType: "CAC" })).status === 409);
  check("badge: a badge that's out is refused", (await desk.post(`/api/visits/${techVisit.id}/badge`, { badgeId: v1.id })).status === 409);

  // --- badges reserved for a regular -----------------------------------------------------------
  const reserve = (visitorId, badgeId, c = desk) => c.post(`/api/visitors/${visitorId}/reserved-badges`, { badgeId });
  const release = (visitorId, badgeId, c = desk) => c.del(`/api/visitors/${visitorId}/reserved-badges/${badgeId}`);
  const recordOf = async (visitorId) => (await desk.get(`/api/visitors/${visitorId}`)).data.visitor;
  check("reserve: only a visitor badge", (await reserve(tech.id, tenantBadge.id)).status === 400);
  check("reserve: not by a viewer", (await reserve(tech.id, v3.id, viewer)).status === 403 && (await release(tech.id, v3.id, viewer)).status === 403);
  r = await reserve(tech.id, v3.id);
  check("reserve: V-3 is kept for Tom", r.status === 200 && r.data.reservedBadges.map((b) => b.number).join() === "V-3" && (await recordOf(tech.id)).reservedBadge.number === "V-3" && (await recordOf(tech.id)).reservedBadges.length === 1, JSON.stringify(r.data));
  check("reserve: not twice for the same visitor", (await reserve(tech.id, v3.id)).status === 409);
  // Kept for Tom, it can still go to someone else while he is away: offered last, saying whose it is, and nothing more is asked.
  r = await desk.get(`/api/badge-holders/visitor/${bare.id}`);
  check("reserve: others are offered it last, told who it is kept for", r.data.available.at(-1)?.number === "V-3" && r.data.available.at(-1).reservedFor === "Tom Tech" && r.data.available.filter((b) => b.reservedFor).length === 1, JSON.stringify(r.data.available.map((b) => [b.number, b.reservedFor])));
  r = await desk.get(`/api/badge-holders/visitor/${tech.id}`);
  check("reserve: Tom is offered it first, as his own", r.data.available[0]?.number === "V-3" && r.data.available[0].reservedFor === null && r.data.reserved.map((b) => b.number).join() === "V-3" && r.data.reserved[0].holder === null && r.data.reserved[0].sharedWith.length === 0, JSON.stringify(r.data.reserved));
  r = await desk.post(`/api/badges/${v3.id}/assign`, { kind: "visitor", holderId: bare.id });
  check("reserve: given to someone else without a question", r.status === 200 && r.data.badge.holder.name === "Ben Bare" && r.data.badge.reservedFor.map((x) => x.name).join() === "Tom Tech", JSON.stringify(r.data).slice(0, 300));
  r = (await recordOf(tech.id)).reservedBadge;
  check("reserve: Tom's record says who has his badge", r.number === "V-3" && r.holder?.name === "Ben Bare" && r.holder.theirs === false, JSON.stringify(r));
  r = await desk.get(`/api/visits/${techVisit.id}/badge-plan`);
  check("plan: Tom's badge is out, so check-in asks for another", r.data.assigned?.number === "V-3" && r.data.assigned.problem === "It's with Ben Bare." && r.data.kept.length === 1, JSON.stringify(r.data.assigned));
  check("reserve: the audit log says it was someone's reserved badge", (await admin.get("/api/audit?action=badge.assign")).data.entries.some((e) => e.target === "V-3" && /to Ben Bare.*; reserved for Tom Tech/.test(e.detail)));
  await desk.post(`/api/badges/${v3.id}/return`);
  check("reserve: back in stock, nobody has it", (await recordOf(tech.id)).reservedBadge.holder === null);
  r = await desk.get(`/api/visits/${techVisit.id}/badge-plan`);
  check("plan: Tom is to be handed his reserved badge", r.data.assigned && r.data.assigned.number === "V-3" && r.data.assigned.source === "reserved" && r.data.assigned.problem === null, JSON.stringify(r.data));
  check("plan: his badge is the one on offer to him too", r.data.available.some((b) => b.number === "V-3"));
  r = await desk.post(`/api/visits/${techVisit.id}/badge`, { badgeId: v3.id });
  check("reserve: handed over, and still his", r.status === 200 && (await recordOf(tech.id)).reservedBadge.number === "V-3" && (await recordOf(tech.id)).reservedBadge.holder.theirs === true);
  r = await desk.get(`/api/badge-holders/visitor/${tech.id}`);
  check("holders: the badge he has, and the ones kept for him, each with its image (none set here)", r.data.current.length === 1 && r.data.current[0].template === null && r.data.reserved[0].template === null && r.data.reserved[0].holder.theirs === true);
  await desk.post(`/api/visits/${techVisit.id}/checkout`, { badges: [{ id: v3.id, returned: true }] });
  check("reserve: back in stock after the visit, still kept for him", !(await desk.get(`/api/badges/${v3.id}`)).data.badge.holder && (await recordOf(tech.id)).reservedBadge.number === "V-3");
  // The same badge kept for a second visitor, and a second badge kept for Tom.
  r = await reserve(ann.id, v3.id);
  check("reserve: the same badge for a second visitor", r.status === 200 && (await desk.get(`/api/badges/${v3.id}`)).data.badge.reservedFor.map((x) => x.name).join() === "Ann Arrival,Tom Tech", JSON.stringify(r.data));
  check("reserve: others are told both names", (await desk.get(`/api/badge-holders/visitor/${bare.id}`)).data.available.at(-1).reservedFor === "Ann Arrival and Tom Tech");
  r = await desk.post(`/api/visitors/${tech.id}/reserved-badges`, { number: "V-2" });
  check("reserve: a second badge for Tom, by its number as typed", r.status === 200 && r.data.reservedBadges.map((b) => b.number).join() === "V-3,V-2" && r.data.badge.label === "V-2", JSON.stringify(r.data));
  check("reserve: a number that isn't a badge", (await desk.post(`/api/visitors/${tech.id}/reserved-badges`, { number: "V-404" })).status === 404 && (await desk.post(`/api/visitors/${tech.id}/reserved-badges`, {})).status === 400);
  r = await desk.get(`/api/badge-holders/visitor/${tech.id}`);
  check("holders: both kept for him, in the order reserved, the shared one saying with whom", r.data.reserved.map((b) => b.number).join() === "V-3,V-2" && r.data.reserved[0].sharedWith.join() === "Ann Arrival" && r.data.reserved[1].sharedWith.length === 0
    && r.data.available.slice(0, 2).map((b) => b.number).sort().join() === "V-2,V-3", JSON.stringify(r.data.reserved));
  r = await release(tech.id, v3.id);
  check("reserve: one released, the other stays", r.status === 200 && r.data.reservedBadges.map((b) => b.number).join() === "V-2" && (await desk.get(`/api/badges/${v3.id}`)).data.badge.reservedFor.map((x) => x.name).join() === "Ann Arrival");
  check("reserve: one that isn't theirs can't be released", (await release(tech.id, v3.id)).status === 404);
  await release(tech.id, v2.id);
  await release(ann.id, v3.id);
  check("reserve: all released", (await recordOf(tech.id)).reservedBadge === null && (await recordOf(tech.id)).reservedBadges.length === 0 && (await desk.get(`/api/badges/${v3.id}`)).data.badge.reservedFor.length === 0);
  r = (await admin.get("/api/audit?action=visitor.reserved_badge")).data.entries;
  check("reserve: each in the audit log, a shared one saying with whom", r.length === 6 && r.some((e) => e.target === "Ann Arrival" && e.detail === "badge V-3; also kept for Tom Tech") && r.filter((e) => /^released /.test(e.detail)).length === 3, JSON.stringify(r.map((e) => e.detail)));

  // --- a badge picked for an expected guest --------------------------------------------------------
  const day = new Date().toISOString().slice(0, 10);
  const event = (await desk.post("/api/events", { siteId: site.id, title: "Board meeting", date: day, companyId: acme.id, hostId: host.id })).data.event;
  r = await desk.post(`/api/events/${event.id}/guests`, { visitor: { firstName: "Gail", lastName: "Guest", organization: "Guest Co", citizenship: "CA" } });
  const gail = r.data.event.guests.find((g) => g.lastName === "Guest");
  check("event: a new guest with their citizenship", (await desk.get(`/api/visitors/${gail.visitorId}`)).data.visitor.citizenship === "CA");
  check("event: a badge valid at another site can't be picked", (await desk.put(`/api/events/${event.id}/guests/${gail.visitorId}/badge`, { badgeId: vRiver.id })).status === 400);
  check("event: nor a viewer pick one", (await viewer.put(`/api/events/${event.id}/guests/${gail.visitorId}/badge`, { badgeId: v2.id })).status === 403);
  r = await desk.put(`/api/events/${event.id}/guests/${gail.visitorId}/badge`, { badgeId: v2.id });
  check("event: V-2 picked for Gail, shown with the guest", r.status === 200 && r.data.event.guests.find((g) => g.visitorId === gail.visitorId).badge.number === "V-2");
  r = await desk.post(`/api/events/${event.id}/guests`, { visitorId: bare.id });
  check("event: the same badge isn't picked for two guests that day", (await desk.put(`/api/events/${event.id}/guests/${bare.id}/badge`, { badgeId: v2.id })).status === 409);

  // Gail checks in at the kiosk; the desk checks her ID, then hands over V-2.
  const kiosk = client({ kiosk: true });
  await kiosk.post("/kiosk/api/pair", { code: (await admin.post("/api/kiosks", { name: "Lobby", siteId: site.id })).data.code });
  r = await kiosk.post("/kiosk/api/lookup", { name: "Gail Guest", companyId: acme.id });
  check("kiosk: Gail's record has what check-in needs", r.data.matches[0].needs.organization === false && r.data.matches[0].needs.citizenship === false);
  await kiosk.post("/kiosk/api/checkin", { ref: r.data.matches[0].ref, companyId: acme.id, hostId: host.id, purpose: "Board meeting" });
  const gailWaiting = (await desk.get("/api/visits/badge-needed")).data.visits.find((v) => v.name === "Gail Guest");
  check("kiosk: she's waiting for the desk to check her ID", gailWaiting && gailWaiting.stage === "id");
  check("expected: shown at the event as arrived, check-in not finished", (await desk.get(`/api/events/${event.id}`)).data.event.guests.find((g) => g.visitorId === gail.visitorId).checkinStage === "id");
  check("badge: not before her ID is checked", (await desk.get(`/api/visits/${gailWaiting.visitId}/badge-plan`)).status === 409 && (await desk.post(`/api/visits/${gailWaiting.visitId}/badge`, { badgeId: v2.id })).status === 409);
  r = await desk.post(`/api/visits/${gailWaiting.visitId}/verify-id`, { idType: "Passport", purpose: "Board meeting, then lunch" });
  check("id: checked, with the purpose changed", r.status === 200 && r.data.visit.checkinStage === "badge" && r.data.visit.purpose === "Board meeting, then lunch");
  check("id: in the audit log", (await admin.get("/api/audit?action=visit.id_checked")).data.entries.some((e) => e.target === "Gail Guest" && /Passport/.test(e.detail)));
  r = await desk.get(`/api/visits/${gailWaiting.visitId}/badge-plan`);
  check("plan: the badge picked for her event", r.data.assigned && r.data.assigned.number === "V-2" && r.data.assigned.source === "event" && r.data.assigned.eventTitle === "Board meeting" && r.data.assigned.problem === null, JSON.stringify(r.data));
  // V-2 has gone missing: she gets another, V-3 being free again.
  r = await desk.post(`/api/visits/${gailWaiting.visitId}/badge`, { badgeId: v3.id });
  check("badge: a different badge when the picked one can't be found", r.status === 200 && r.data.badge.number === "V-3");
  check("expected: and she shows as here", (await desk.get(`/api/events/${event.id}`)).data.event.guests.find((g) => g.visitorId === gail.visitorId).checkinStage === null);

  // A visitor already holding a badge: the desk confirms it rather than giving another.
  const ann2 = (await desk.post(`/api/visits/${annVisit.id}/checkout`, { badges: [{ id: v1.id, returned: false }] })).data.visit;
  check("visit: Ann leaves with V-1 still on her", ann2.checkedOutAt && (await desk.get(`/api/badges/${v1.id}`)).data.badge.holder.name === "Ann Arrival");
  r = await desk.post("/api/checkins", base);
  const again = r.data.visit;
  r = await desk.get(`/api/visits/${again.id}/badge-plan`);
  check("plan: she holds V-1 already", r.data.holding.map((b) => b.number).join() === "V-1");
  r = await desk.post(`/api/visits/${again.id}/badge`, { badgeId: v1.id });
  check("badge: one she holds is confirmed, not given twice", r.status === 200 && r.data.already === true && (await desk.get(`/api/visits?status=open`)).data.visits.find((v) => v.id === again.id).checkinStage === "done");

  // No badge needed (an escort, say): only once the ID is checked.
  r = await desk.post("/api/checkins", { visitorId: tech.id, siteId: site.id, hostId: facilities.id, purpose: "Inspection", idType: "CAC" });
  check("no badge: marked, the check-in is done", (await desk.post(`/api/visits/${r.data.visit.id}/badge-not-needed`)).status === 200
    && (await desk.get(`/api/visits?status=open`)).data.visits.find((v) => v.id === r.data.visit.id).checkinStage === "done");

  // --- the badge image: uncleared until Security validates their clearance ---------------------------
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const secret = (await admin.get("/api/clearance")).data.levels.find((l) => l.name === "Secret");
  const unclearedImage = (await admin.put("/api/badge-templates/0/visitor", { dataUrl: PNG })).data.template.ref;
  const secretImage = (await admin.put(`/api/badge-templates/${secret.id}/visitor`, { dataUrl: PNG })).data.template.ref;
  await security.post("/api/badges", { number: "VC-1", type: "visitor", clearanceLevelId: secret.id });
  // The only uncleared visitor badge left is retired: just the cleared one is in stock.
  await security.put(`/api/badges/${v2.id}`, { status: "retired" });
  const val = (await desk.post("/api/visitors", { firstName: "Val", lastName: "Idated", organization: "Clear Co", citizenship: "US" })).data.visitor;
  const valVisit = (await desk.post("/api/checkins", { visitorId: val.id, siteId: site.id, hostId: host.id, purpose: "Briefing", idType: "CAC" })).data.visit;
  r = await desk.get(`/api/visits/${valVisit.id}/badge-plan`);
  check("image: not validated, the uncleared visitor badge is shown, even with none free", r.data.uncleared === true && r.data.suggested === unclearedImage && r.data.available.length === 0
    && r.data.kind.cleared === false && r.data.kind.levelName === null, JSON.stringify(r.data));
  check("list: the rest of the uncleared visitor badges are there too, each saying why it can't be given", r.data.unavailable.some((b) => b.number === "V-2" && b.unavailable === "Retired")
    && r.data.unavailable.some((b) => /^With /.test(b.unavailable)) && r.data.unavailable.every((b) => b.unavailable && b.type === "visitor" && !b.cleared)
    && !r.data.unavailable.some((b) => b.number === "VC-1" || b.number === "T-1"), JSON.stringify(r.data.unavailable.map((b) => `${b.number}: ${b.unavailable}`)));
  check("image: the same on their visitor page", (await desk.get(`/api/badge-holders/visitor/${val.id}`)).data.suggested === unclearedImage);
  await security.post("/api/clearance/validate", { kind: "visitor", id: val.id, levelId: secret.id, granted: "2025-01-01" });
  r = await desk.get(`/api/visits/${valVisit.id}/badge-plan`);
  check("image: once Security validates it, the badge their clearance allows", r.data.uncleared === false && r.data.suggested === secretImage && r.data.available.map((b) => b.number).join() === "VC-1", JSON.stringify(r.data));
  check("list: of their own kind only, and none that is free is among those that can't be given", r.data.unavailable.every((b) => b.cleared) && !r.data.unavailable.some((b) => b.number === "V-2" || b.number === "VC-1"), JSON.stringify(r.data.unavailable));
  check("image: its kind is said, the level's name only to those who see level names", r.data.kind.cleared === true && r.data.kind.levelName === null
    && (await security.get(`/api/visits/${valVisit.id}/badge-plan`)).data.kind.levelName === "Secret");
  // Cleared at a level with no badge in stock: the image of that level's badge is shown all the same.
  const bare2 = (await admin.get("/api/clearance")).data.levels.find((l) => l.id !== secret.id);
  const lee = (await desk.post("/api/visitors", { firstName: "Lee", lastName: "Level", organization: "Clear Co", citizenship: "US" })).data.visitor;
  const leeVisit = (await desk.post("/api/checkins", { visitorId: lee.id, siteId: site.id, hostId: host.id, purpose: "Briefing", idType: "CAC" })).data.visit;
  await security.post("/api/clearance/validate", { kind: "visitor", id: lee.id, levelId: bare2.id, granted: "2025-01-01" });
  r = await security.get(`/api/visits/${leeVisit.id}/badge-plan`);
  check("image: with no image set for their kind of badge, the plan still says which kind it is", r.data.suggested === null && r.data.available.length === 0 && r.data.kind.cleared === true && r.data.kind.levelName === bare2.name, JSON.stringify(r.data));
  const bareImage = (await admin.put(`/api/badge-templates/${bare2.id}/visitor`, { dataUrl: PNG })).data.template.ref;
  r = await desk.get(`/api/visits/${leeVisit.id}/badge-plan`);
  check("image: the badge at their own level is shown even with none of them free", r.data.suggested === bareImage && r.data.available.length === 0 && r.data.uncleared === false, JSON.stringify(r.data));
  await desk.post(`/api/visits/${leeVisit.id}/badge-not-needed`);

  // --- facility codes: optional, 2-3 digits, the same number under several -----------------------------
  const add = (body) => security.post("/api/badges", { type: "visitor", ...body });
  check("code: 2 or 3 digits", (await add({ number: "777", facilityCode: "7" })).status === 400 && (await add({ number: "777", facilityCode: "1234" })).status === 400 && (await add({ number: "777", facilityCode: "1a" })).status === 400);
  r = await add({ number: "777", facilityCode: "101" });
  const fc101 = r.data.badge;
  check("code: kept apart from the number, and written together", r.status === 200 && fc101.facilityCode === "101" && fc101.number === "777" && fc101.label === "101-777");
  const fc205 = (await add({ number: "777", facilityCode: "205" })).data.badge;
  check("code: the same number under another code is another badge", fc205 && fc205.label === "205-777");
  check("code: but not twice under the same code", (await add({ number: "777", facilityCode: "101" })).status === 409);
  const uncoded = (await add({ number: "777" })).data.badge;
  check("code: without one is a code of its own", uncoded && uncoded.label === "777" && uncoded.facilityCode === null && (await add({ number: "777" })).status === 409);
  check("code: only Security adds them", (await desk.post("/api/badges", { type: "visitor", number: "778", facilityCode: "101" })).status === 403);
  check("code: anyone who sees badges sees it", (await viewer.get(`/api/badges/${fc101.id}`)).data.badge.facilityCode === "101");
  check("code: found by search, alone or written with the number", (await desk.get("/api/badges?q=205-777")).data.badges.map((b) => b.id).join() === String(fc205.id)
    && (await desk.get("/api/badges?q=101")).data.badges.some((b) => b.id === fc101.id));
  check("code: changed, or taken away, when editing", (await security.put(`/api/badges/${fc205.id}`, { facilityCode: "206" })).data.badge?.label === "206-777"
    && (await security.put(`/api/badges/${fc205.id}`, { facilityCode: "" })).status === 409);
  r = await security.post("/api/badges/bulk", { ids: [fc205.id], patch: { facilityCode: "301" } });
  check("code: set on several at once", r.status === 200 && (await desk.get(`/api/badges/${fc205.id}`)).data.badge.label === "301-777");

  // At check-in, a number under several codes needs its code.
  const tia = (await desk.post("/api/visitors", { firstName: "Tia", lastName: "Typed", organization: "Code Co", citizenship: "US" })).data.visitor;
  const tiaVisit = (await desk.post("/api/checkins", { visitorId: tia.id, siteId: site.id, hostId: host.id, purpose: "Audit", idType: "Passport" })).data.visit;
  r = await desk.post(`/api/visits/${tiaVisit.id}/badge`, { number: "777" });
  check("check-in: a number under several codes asks for the code, naming them", r.status === 409 && /101-777/.test(r.data.error) && /301-777/.test(r.data.error) && /facility code/.test(r.data.error), r.data.error);
  check("check-in: a code with no badge of that number", (await desk.post(`/api/visits/${tiaVisit.id}/badge`, { number: "777", facilityCode: "999" })).status === 404);
  r = await desk.post(`/api/visits/${tiaVisit.id}/badge`, { number: "777", facilityCode: "301" });
  check("check-in: with its code, that badge", r.status === 200 && r.data.badge.label === "301-777");
  const tim = (await desk.post("/api/visitors", { firstName: "Tim", lastName: "Typed", organization: "Code Co", citizenship: "US" })).data.visitor;
  const timVisit = (await desk.post("/api/checkins", { visitorId: tim.id, siteId: site.id, hostId: host.id, purpose: "Audit", idType: "Passport" })).data.visit;
  r = await desk.post(`/api/visits/${timVisit.id}/badge`, { number: "101-777" });
  check("check-in: or written together", r.status === 200 && r.data.badge.label === "101-777");
  check("check-in: the audit names the code too", (await admin.get("/api/audit?action=badge.assign")).data.entries.some((e) => e.target === "101-777"));

  // --- correcting when a visitor arrived and left ------------------------------------------------------
  const HOUR = 3600 * 1000;
  const inAt = Date.now() - 6 * HOUR;
  const leftAt = Date.now() - 2 * HOUR;
  const times = (id, body) => desk.put(`/api/visits/${id}/times`, body);
  check("times: only those who check visitors in", (await viewer.put(`/api/visits/${tiaVisit.id}/times`, { checkedInAt: inAt, reason: "Arrived earlier" })).status === 403);
  check("times: not without a reason", (await times(tiaVisit.id, { checkedInAt: inAt })).status === 400 && (await times(tiaVisit.id, { checkedInAt: inAt, reason: "   " })).status === 400);
  check("times: not in the future", (await times(tiaVisit.id, { checkedInAt: Date.now() + 2 * HOUR, reason: "Typo in the time" })).status === 400);
  check("times: not leaving before arriving", (await times(tiaVisit.id, { checkedInAt: inAt, checkedOutAt: inAt - HOUR, reason: "Forgot to check out" })).status === 400);
  check("times: not the same as on record", (await times(tiaVisit.id, { checkedInAt: tiaVisit.checkedInAt, reason: "No change at all" })).status === 400);
  r = await times(tiaVisit.id, { checkedInAt: inAt, reason: "Signed in at the kiosk late" });
  check("times: arrival corrected, still in the building", r.status === 200 && r.data.visit.checkedInAt === inAt && !r.data.visit.checkedOutAt && r.data.visit.timesCorrected === 1 && r.data.timeChanges[0].reason === "Signed in at the kiosk late", JSON.stringify(r.data));
  check("times: the visitor's last visit follows the corrected arrival", (await desk.get(`/api/visitors/${tia.id}`)).data.visitor.lastVisitAt === inAt);
  r = await times(tiaVisit.id, { checkedOutAt: leftAt, reason: "Left without checking out; host says 2 hours ago" });
  check("times: a check-out time on an open visit checks them out then", r.status === 200 && r.data.visit.checkedOutAt === leftAt && r.data.visit.checkoutMethod === "staff" && r.data.visit.checkedOutBy === "desk");
  check("times: and they're no longer in the building", !(await desk.get("/api/visits?status=open")).data.visits.some((v) => v.id === tiaVisit.id));
  check("times: an ended visit can't be opened again", (await times(tiaVisit.id, { checkedOutAt: null, reason: "Still here after all" })).status === 400);
  r = await desk.get(`/api/visits/${tiaVisit.id}`);
  check("times: each correction kept with the visit, newest first, with who and why", r.data.visit.timesCorrected === 2 && r.data.timeChanges.length === 2
    && r.data.timeChanges[0].field === "out" && r.data.timeChanges[0].from === null && r.data.timeChanges[0].to === leftAt && r.data.timeChanges[0].by === "desk"
    && r.data.timeChanges[1].field === "in" && r.data.timeChanges[1].from === tiaVisit.checkedInAt && r.data.timeChanges[1].to === inAt);
  const corrected = (await admin.get("/api/audit?action=visit.times_corrected")).data.entries;
  check("times: each in the audit log, before and after, with the reason", corrected.length === 2 && corrected.every((e) => e.target === "Tia Typed")
    && corrected.some((e) => /arrived .+ -> .+\. Reason: Signed in at the kiosk late/.test(e.detail)) && corrected.some((e) => /left not checked out -> .+\. Reason: Left without checking out/.test(e.detail)), JSON.stringify(corrected));
  check("times: the log shows it was corrected", (await desk.get(`/api/visits?visitorId=${tia.id}`)).data.visits[0].timesCorrected === 2);
  const logged = (await desk.get(`/api/visits?visitorId=${tia.id}`)).data.visits[0];
  check("times: which times changed, and the latest reason", logged.timeChanged.in === true && logged.timeChanged.out === true
    && logged.lastCorrection.reason === "Left without checking out; host says 2 hours ago" && logged.lastCorrection.by === "desk");
  r = await desk.get("/api/visits?corrected=1&limit=1000");
  check("times: the log lists only corrected visits when asked", r.data.total === 1 && r.data.visits[0].id === tiaVisit.id && (await desk.get("/api/visits?limit=1000")).data.total > 1);
  check("times: an uncorrected visit has no marks", (await desk.get(`/api/visits?visitorId=${tim.id}`)).data.visits[0].timeChanged === null);
  // Security corrects times too, though it otherwise only reads visitors.
  r = await security.put(`/api/visits/${timVisit.id}/times`, { checkedInAt: timVisit.checkedInAt - HOUR, reason: "The door log shows an earlier arrival" });
  check("times: Security corrects them too", r.status === 200 && r.data.visit.timesCorrected === 1, JSON.stringify(r.data).slice(0, 200));
  check("times: Security still can't change a visitor", (await security.put(`/api/visitors/${tim.id}`, { organization: "Other Co" })).status === 403);

  // --- the badge each visit had, and entering one later ----------------------------------------------
  const visitOf = async (visitorId) => (await desk.get(`/api/visits?visitorId=${visitorId}`)).data.visits[0];
  check("badge: the log shows the badge given at check-in", (await visitOf(tia.id)).badges.join() === "301-777" && (await visitOf(tia.id)).badgeRecordedLater === false);
  await admin.post("/api/roles", { name: "Visit reader", directory: "none", visitors: "read", badges: "none" });
  const vrPw = `Pw-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  await admin.post("/api/users", { username: "visitreader", password: vrPw, role: "visit-reader" });
  const visitReader = await as("visitreader", vrPw);
  r = await visitReader.get(`/api/visits?visitorId=${tia.id}`);
  check("badge: not to those who don't see badges", r.status === 200 && r.data.visits[0].badges === undefined, JSON.stringify(r.data).slice(0, 200));
  r = await visitReader.get("/api/visits?status=open");
  check("badge: nor the badges held by those in the building", r.data.visits.length > 0 && r.data.visits.every((v) => v.heldBadges === undefined), JSON.stringify(r.data).slice(0, 200));
  check("badge: a visit that is over holds none", (await visitOf(tia.id)).heldBadges === undefined);
  // --- a badge reserved on a guest's record, shown with them at the event ---------------------------
  const keptA = (await security.post("/api/badges", { number: "KEPT-A", type: "visitor" })).data.badge;
  const keptB = (await security.post("/api/badges", { number: "KEPT-B", type: "visitor" })).data.badge;
  const keptEvent = (await desk.post("/api/events", { siteId: site.id, title: "Standing meeting", date: day, companyId: acme.id, hostId: host.id })).data.event;
  const regular = (await desk.post(`/api/events/${keptEvent.id}/guests`, { visitor: { firstName: "Reggie", lastName: "Regular", organization: "Guest Co", citizenship: "US" } })).data.event.guests[0];
  const guestNow = async (c = desk) => (await c.get(`/api/events/${keptEvent.id}`)).data.event.guests[0];
  // Keeps this badge alone for Reggie: what was kept before is released first.
  const reserveFor = async (badgeId) => {
    for (const b of (await recordOf(regular.visitorId)).reservedBadges) await release(regular.visitorId, b.id);
    return reserve(regular.visitorId, badgeId);
  };
  const pickKept = (badgeId) => desk.put(`/api/events/${keptEvent.id}/guests/${regular.visitorId}/badge`, { badgeId });
  check("kept: nothing kept, nothing shown", (await guestNow()).badge === null);
  await reserveFor(keptA.id);
  r = await guestNow();
  check("kept: a badge reserved on their record shows with the guest", r.badge?.number === "KEPT-A" && r.badge.source === "reserved", JSON.stringify(r));
  check("kept: and on the day's list", (await desk.get(`/api/events?date=${day}&site=${site.id}`)).data.events.find((e) => e.id === keptEvent.id).guests[0].badge?.number === "KEPT-A");
  check("kept: not to those who don't see badges", (await guestNow(visitReader)).badge === undefined && (await visitReader.get(`/api/events?date=${day}&site=${site.id}`)).data.events.find((e) => e.id === keptEvent.id).guests[0].badge === undefined);
  r = await pickKept(keptB.id);
  check("kept: one picked for the event goes ahead of it", r.status === 200 && r.data.event.guests[0].badge.number === "KEPT-B" && r.data.event.guests[0].badge.source === "event");
  r = await pickKept(null);
  check("kept: clearing the pick goes back to the reserved one", r.data.event.guests[0].badge.number === "KEPT-A" && r.data.event.guests[0].badge.source === "reserved");
  check("kept: and the audit log says no badge is picked", (await admin.get("/api/audit?action=event.guest_badge")).data.entries[0].detail.endsWith("no badge picked"));
  await reserveFor(vRiver.id);
  check("kept: one that can't be used at the event's site isn't shown, as check-in won't hand it over", (await guestNow()).badge === null);
  await reserve(regular.visitorId, keptA.id);
  check("kept: with several kept for them, the first that can be used there shows", (await guestNow()).badge?.number === "KEPT-A" && (await recordOf(regular.visitorId)).reservedBadges.map((b) => b.number).join() === "VR-9,KEPT-A");
  await desk.post("/api/checkins", { visitorId: regular.visitorId, siteId: site.id, hostId: host.id, purpose: "Standing meeting", idType: "Passport" });
  r = await guestNow();
  check("kept: once they've arrived, the reservation says nothing about this visit", r.status === "here" && r.badge === null, JSON.stringify(r));
  // --- which badges can be picked: as they'll stand at the event, not as they stand now -------------
  const dayAfter = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const optionNames = async (ev, visitorId, c = desk) => (await c.get(`/api/events/${ev.id}/guests/${visitorId}/badge-options`)).data.available.map((b) => b.number);
  const outBadge = (await security.post("/api/badges", { number: "OUT-1", type: "visitor" })).data.badge;
  const soonGone = (await security.post("/api/badges", { number: "SOON-1", type: "visitor", expiresOn: dayAfter(3) })).data.badge;
  const lostOne = (await security.post("/api/badges", { number: "LOST-1", type: "visitor" })).data.badge;
  await security.put(`/api/badges/${lostOne.id}`, { status: "lost" });
  const olive = (await desk.post("/api/visitors", { firstName: "Olive", lastName: "Holder", organization: "Guest Co", citizenship: "US" })).data.visitor;
  r = await desk.post(`/api/badges/${outBadge.id}/assign`, { kind: "visitor", holderId: olive.id });
  check("options: a badge is out with someone now", r.status === 200 && (await desk.get(`/api/badges/${outBadge.id}`)).data.badge.holder.name === "Olive Holder", JSON.stringify(r.data));
  const optionGuest = async (ev, firstName) => (await desk.post(`/api/events/${ev.id}/guests`, { visitor: { firstName, lastName: "Option", organization: "Guest Co", citizenship: "US" } })).data.event.guests.find((g) => g.firstName === firstName).visitorId;
  const eventOn = async (date, title) => (await desk.post("/api/events", { siteId: site.id, title, date, companyId: acme.id, hostId: host.id })).data.event;
  const nowEvent = await eventOn(dayAfter(-1), "Yesterday's");
  const nowGuest = await optionGuest(nowEvent, "Paula");
  let names = await optionNames(nowEvent, nowGuest);
  check("options: today or earlier, only what's free now", !names.includes("OUT-1") && names.includes("SOON-1"), names.join());
  const timedToday = async (startTime) => { const ev = (await desk.post("/api/events", { siteId: site.id, title: `Today ${startTime}`, date: day, startTime, companyId: acme.id, hostId: host.id })).data.event; return { ev, guest: await optionGuest(ev, `Tim${startTime.replace(":", "")}`) }; };
  const started = await timedToday("00:00");
  check("options: today, once it has started, only what's free now", !(await optionNames(started.ev, started.guest)).includes("OUT-1"));
  const toCome = await timedToday("23:59");
  check("options: today, before it starts, those out now too", (await optionNames(toCome.ev, toCome.guest)).includes("OUT-1"));
  const anyTime = await eventOn(day, "Today, any time");
  check("options: today with no start time, those out now too", (await optionNames(anyTime, await optionGuest(anyTime, "Una"))).includes("OUT-1"));
  const later5 = await eventOn(dayAfter(5), "Next week");
  const fran = await optionGuest(later5, "Fran");
  const opts = (await desk.get(`/api/events/${later5.id}/guests/${fran}/badge-options`)).data;
  names = opts.available.map((b) => b.number);
  check("options: a later date lists a badge out now, marked so", opts.later === true && opts.available.find((b) => b.number === "OUT-1")?.outNow === true, names.join());
  check("options: and one free now isn't marked out", opts.available.find((b) => b.number === "KEPT-B")?.outNow === false, names.join());
  check("options: nor one expiring before that date", !names.includes("SOON-1"), names.join());
  check("options: nor a lost one, or one valid elsewhere", !names.includes("LOST-1") && !names.includes("VR-9"), names.join());
  check("options: one reserved for someone else comes last, saying whose", names.at(-1) === "KEPT-A" && opts.available.at(-1).reservedFor === "Reggie Regular" && opts.available.filter((b) => b.reservedFor).length === 1, JSON.stringify(opts.available.map((b) => [b.number, b.reservedFor])));
  r = await desk.put(`/api/events/${later5.id}/guests/${fran}/badge`, { badgeId: keptA.id });
  check("options: it can be picked, without a question", r.status === 200 && r.data.event.guests[0].badge.number === "KEPT-A" && r.data.event.guests[0].badge.source === "event", JSON.stringify(r.data).slice(0, 200));
  check("options: the audit log says whose it is", (await admin.get("/api/audit?action=event.guest_badge")).data.entries[0].detail === "Fran Option: badge KEPT-A; reserved for Reggie Regular");
  check("options: not for a viewer", (await viewer.get(`/api/events/${later5.id}/guests/${fran}/badge-options`)).status === 403);
  check("options: only for a guest of that event", (await desk.get(`/api/events/${later5.id}/guests/${olive.id}/badge-options`)).status === 404);
  r = await desk.put(`/api/events/${later5.id}/guests/${fran}/badge`, { badgeId: outBadge.id });
  check("options: the one that's out can be picked", r.status === 200 && r.data.event.guests[0].badge.number === "OUT-1", JSON.stringify(r.data).slice(0, 200));
  const gus = await optionGuest(later5, "Gus");
  check("options: then it's not offered to another guest that day", !(await optionNames(later5, gus)).includes("OUT-1") && (await optionNames(later5, fran)).includes("OUT-1"));
  const later6 = await eventOn(dayAfter(6), "The day after");
  check("options: but it is the day after", (await optionNames(later6, await optionGuest(later6, "Hal"))).includes("OUT-1"));
  check("badge: a visit with one can't have another entered", (await desk.post(`/api/visits/${tiaVisit.id}/badge-record`, { number: "V-3", reason: "Entered after the fact" })).status === 409);
  const rita = (await desk.post("/api/visitors", { firstName: "Rita", lastName: "Record", organization: "Late Co", citizenship: "US" })).data.visitor;
  const ritaVisit = (await desk.post("/api/checkins", { visitorId: rita.id, siteId: site.id, hostId: host.id, purpose: "Audit", idType: "Passport" })).data.visit;
  await desk.post(`/api/visits/${ritaVisit.id}/badge-not-needed`);
  await desk.post(`/api/visits/${ritaVisit.id}/checkout`);
  check("badge: none recorded", (await visitOf(rita.id)).badges.length === 0);
  const vRec = (await security.post("/api/badges", { number: "V-REC", type: "visitor" })).data.badge;
  const tRec = (await security.post("/api/badges", { number: "T-REC", type: "tenant" })).data.badge;
  check("badge: only those who give badges and check visitors in", (await viewer.post(`/api/visits/${ritaVisit.id}/badge-record`, { number: "V-REC" })).status === 403);
  check("badge: a number that isn't a badge", (await desk.post(`/api/visits/${ritaVisit.id}/badge-record`, { number: "NOPE-1" })).status === 404);
  check("badge: only a visitor badge", (await desk.post(`/api/visits/${ritaVisit.id}/badge-record`, { badgeId: tRec.id })).status === 400);
  r = await desk.post(`/api/visits/${ritaVisit.id}/badge-record`, { number: "101-777", reason: "Entered after the fact" });
  check("badge: not one that was with someone else then", r.status === 409 && /was with Tim Typed then/.test(r.data.error), r.data.error);
  r = await security.post(`/api/visits/${ritaVisit.id}/badge-record`, { number: "v-rec", reason: "Entered from the paper log" });
  check("badge: entered (by Security) for a visit that ended, held for its time and back", r.status === 200 && r.data.recorded === true && !r.data.badge.holder, JSON.stringify(r.data));
  const ritaLogged = await visitOf(rita.id);
  check("badge: the log shows it, marked entered later", ritaLogged.badges.join() === "V-REC" && ritaLogged.badgeRecordedLater === true);
  const recHistory = (await desk.get(`/api/badges/${vRec.id}`)).data;
  const recRow = (recHistory.history || recHistory.badge.history || [])[0];
  check("badge: in the badge's history, noted", recRow && recRow.holderName === "Rita Record" && recRow.note === "Recorded after the visit" && recRow.assignedAt === ritaVisit.checkedInAt, JSON.stringify(recHistory).slice(0, 400));
  check("badge: in the audit log", (await admin.get("/api/audit?action=visit.badge_recorded")).data.entries.some((e) => e.target === "Rita Record" && /V-REC, recorded after the visit/.test(e.detail)));
  // Someone still here: entered from the log, it is given to them now.
  const ola = (await desk.post("/api/visitors", { firstName: "Ola", lastName: "Open", organization: "Now Co", citizenship: "US" })).data.visitor;
  const olaVisit = (await desk.post("/api/checkins", { visitorId: ola.id, siteId: site.id, hostId: host.id, purpose: "Audit", idType: "Passport" })).data.visit;
  const vNow = (await security.post("/api/badges", { number: "V-NOW", type: "visitor" })).data.badge;
  r = await desk.post(`/api/visits/${olaVisit.id}/badge-record`, { number: "V-NOW" });
  check("badge: entered only with the reason", r.status === 400 && /reason/i.test(r.data.error) && (await desk.post(`/api/visits/${olaVisit.id}/badge-record`, { number: "V-NOW", reason: " no " })).status === 400 && !(await visitOf(ola.id)).badges.length);
  r = await desk.post(`/api/visits/${olaVisit.id}/badge-record`, { number: "V-NOW", reason: "Given at the desk, not entered" });
  check("badge: for someone still here, given now", r.status === 200 && r.data.recorded === false && r.data.badge.holder?.name === "Ola Open" && (await visitOf(ola.id)).badges.join() === "V-NOW");
  await desk.post(`/api/badges/${vNow.id}/return`);
  // A badge given from the visitor's page while they're here goes with that visit.
  const vPage = (await security.post("/api/badges", { number: "V-PAGE", type: "visitor" })).data.badge;
  await desk.post(`/api/badges/${vPage.id}/assign`, { kind: "visitor", holderId: ola.id });
  check("badge: given from their page, it goes with the visit they're on", (await visitOf(ola.id)).badges.includes("V-PAGE"));

  // --- a point of contact from anywhere in the directory ------------------------------------------
  const riverCo = (await admin.post("/api/companies", { name: "River Partners", sites: [{ siteId: other.id }] })).data.company;
  const riverRita = (await admin.post("/api/people", { firstName: "Rita", lastName: "Riverton", companyId: riverCo.id, canHost: false })).data.person;
  const guest = async (firstName, extra = {}) => (await desk.post("/api/visitors", { firstName, lastName: "Crossing", organization: "Guest Co", citizenship: "US", ...extra })).data.visitor;
  r = await desk.post("/api/checkins", { visitorId: (await guest("Gail")).id, siteId: site.id, hostId: riverRita.id, purpose: "Conference room", idType: "Passport" });
  check("contact: a guest's can be someone at another site who doesn't host, the visit staying here", r.status === 200 && r.data.visit.siteName === "Harbor Point" && r.data.visit.companyName === "River Partners" && r.data.visit.hostName === "Rita Riverton", JSON.stringify(r.data));
  const moving = (await desk.post("/api/checkins", { visitorId: (await guest("Mo")).id, siteId: site.id, hostId: host.id, purpose: "Meeting", idType: "Passport" })).data.visit;
  r = await desk.post(`/api/visits/${moving.id}/verify-id`, { idType: "Passport", hostId: riverRita.id, companyId: riverCo.id });
  check("contact: changed to someone at another site, once the visit is open", r.status === 200 && r.data.visit.hostName === "Rita Riverton" && r.data.visit.companyName === "River Partners", JSON.stringify(r.data));
  check("contact: not a visitor, or anyone who isn't in the directory", (await desk.post("/api/checkins", { visitorId: (await guest("Vi")).id, siteId: site.id, hostId: 999999, purpose: "Meeting", idType: "Passport" })).status === 400);
  await admin.post("/api/users", { username: "harbordesk", password: pw.desk, role: "frontdesk", sites: [site.id] });
  const harborDesk = await as("harbordesk", pw.desk);
  check("contact: a desk limited to its site can't browse the other site's people", !(await harborDesk.get("/api/people?q=Riverton")).data.people.length);
  r = await harborDesk.get("/api/contacts?q=Riverton");
  check("contact: but finds them as a point of contact, by name", r.status === 200 && r.data.people.map((p) => p.id).join() === String(riverRita.id) && r.data.people[0].companyName === "River Partners", JSON.stringify(r.data));
  check("contact: and opens them", (await harborDesk.get(`/api/contacts/${riverRita.id}`)).data.person?.id === riverRita.id);
  {
    // Someone at another site is a contact only: who they are and how to reach them, not their notes or clearance.
    await admin.put(`/api/people/${riverRita.id}`, { notes: "Prefers mornings", email: "rita@river.example" });
    const far = (await harborDesk.get(`/api/contacts/${riverRita.id}`)).data.person;
    const near = (await desk.get(`/api/contacts/${riverRita.id}`)).data.person;
    check("contact: one at another site comes without notes or clearance; with them for staff who see that site", far.firstName === "Rita" && far.email === "rita@river.example" && !("notes" in far) && !("clearanceStatus" in far) && !("clearanceLevel" in far) && !Object.keys(far.custom || {}).length
      && near.notes === "Prefers mornings", JSON.stringify(far));
  }
  check("contact: which says the sites they're assigned to, for the desk's warning", r.data.people[0].assignedSiteIds.join() === String(other.id));
  const atRiverOnly = (await admin.post("/api/people", { firstName: "Paula", lastName: "Pinned", companyId: (await admin.post("/api/companies", { name: "Two Sites", sites: [{ siteId: site.id }, { siteId: other.id }] })).data.company.id, siteId: other.id })).data.person;
  check("contact: someone with a site of their own is assigned only there", (await harborDesk.get(`/api/contacts?q=Pinned`)).data.people[0].assignedSiteIds.join() === String(other.id), JSON.stringify(atRiverOnly));
  check("contact: a name is needed to search", (await harborDesk.get("/api/contacts")).data.people.length === 0);
  check("contact: not for those who can't check anyone in", (await viewer.get("/api/contacts?q=Riverton")).status === 403);
  const newGuest = { firstName: "Nia", lastName: "Newcomer", organization: "Guest Co", citizenship: "US", links: [{ companyId: riverCo.id, hostId: riverRita.id }] };
  check("contact: a limited desk can't link another site's company without saying where they're arriving", (await harborDesk.post("/api/visitors", newGuest)).status === 403);
  check("contact: nor at a site that isn't its own", (await harborDesk.post("/api/visitors", { ...newGuest, siteId: other.id })).status === 403);
  r = await harborDesk.post("/api/visitors", { ...newGuest, siteId: site.id });
  const nia = r.data.visitor;
  check("contact: arriving at its site, it adds them and can still find them", r.status === 200 && (await harborDesk.get(`/api/visitors/${nia.id}`)).status === 200, JSON.stringify(r.data));
  r = await harborDesk.post("/api/checkins", { visitorId: nia.id, siteId: site.id, hostId: riverRita.id, purpose: "Conference room", idType: "Passport" });
  check("contact: and checks them in with that contact", r.status === 200 && r.data.visit.hostName === "Rita Riverton", JSON.stringify(r.data));
  // --- a clearance decides what can be kept for a visitor ahead of time, too --------------------------
  const levelIds = Object.fromEntries((await security.get("/api/config")).data.clearanceLevels.map((l) => [l.name, l.id]));
  const levelBadge = async (number, level) => (await security.post("/api/badges", { number, type: "visitor", clearanceLevelId: level ? levelIds[level] : null })).data.badge;
  const ofUncleared = await levelBadge("CL-U", null);
  const ofSecret = await levelBadge("CL-S", "Secret");
  const ofTs = await levelBadge("CL-TS", "TS");
  const ofSci = await levelBadge("CL-SCI", "TS//SCI");
  const ofFsp = await levelBadge("CL-FSP", "TS//SCI FSP");
  const cleo = await guest("Cleo");
  await security.post("/api/clearance/validate", { kind: "visitor", id: cleo.id, levelId: levelIds.TS });
  const offered = (list) => list.map((b) => b.number).filter((n) => n.startsWith("CL-")).sort().join();
  const atSite = (await desk.get(`/api/badge-holders/visitor/${cleo.id}?site=${site.id}`)).data.available;
  check("clearance: TS is offered only TS badges, on the list Pick badge shows", offered(atSite) === "CL-TS", offered(atSite));
  check("clearance: so is the list of an event still to come", offered((await desk.get(`/api/badge-holders/visitor/${cleo.id}`)).data.available) === "CL-TS");
  const clearedEvent = (await desk.post("/api/events", { siteId: site.id, title: "Cleared review", date: new Date().toISOString().slice(0, 10), companyId: acme.id, hostId: host.id })).data.event;
  await desk.post(`/api/events/${clearedEvent.id}/guests`, { visitorId: cleo.id });
  const pickFor = (visitor, badge) => desk.put(`/api/events/${clearedEvent.id}/guests/${visitor.id}/badge`, { badgeId: badge.id });
  r = await pickFor(cleo, ofFsp);
  check("clearance: a higher badge can't be picked ahead for a guest, nor its level named to the desk", r.status === 409 && /doesn't cover badge CL-FSP/.test(r.data.error) && !/TS\/\/SCI/.test(r.data.error), JSON.stringify(r.data));
  r = await reserve(cleo.id, ofSci.id);
  check("clearance: nor reserved", r.status === 409 && /doesn't cover badge CL-SCI/.test(r.data.error), JSON.stringify(r.data));
  check("clearance: their own level can be picked", (await pickFor(cleo, ofTs)).status === 200);
  check("clearance: and a lower one reserved", (await reserve(cleo.id, ofSecret.id)).status === 200);
  check("clearance: a lower one kept for them is on offer to them, first, though not at their own level", (await desk.get(`/api/badge-holders/visitor/${cleo.id}`)).data.available[0]?.number === "CL-S");
  await release(cleo.id, ofSecret.id);
  const nora = await guest("Nora");
  await desk.post(`/api/events/${clearedEvent.id}/guests`, { visitorId: nora.id });
  r = await pickFor(nora, ofSecret);
  check("clearance: with none validated, only uncleared ones", r.status === 409 && (await pickFor(nora, ofUncleared)).status === 200, JSON.stringify(r.data));
  await security.post("/api/clearance/validate", { kind: "visitor", id: cleo.id, levelId: levelIds.Secret });
  const cleoVisit = (await desk.post("/api/checkins", { visitorId: cleo.id, siteId: site.id, hostId: host.id, purpose: "Review", idType: "Passport" })).data.visit;
  r = (await desk.get(`/api/visits/${cleoVisit.id}/badge-plan`)).data;
  check("clearance: one kept before a lower validation can't be handed over, and check-in says why", r.assigned?.number === "CL-TS" && /doesn't cover badge CL-TS/.test(r.assigned.problem || "") && offered(r.available) === "CL-S", JSON.stringify(r).slice(0, 300));
  check("clearance: nor issued by number", (await desk.post(`/api/visits/${cleoVisit.id}/badge`, { number: "CL-TS" })).status === 409);
  check("clearance: a lower badge they may hold isn't offered, but can still be given by its number", (await desk.post(`/api/visits/${cleoVisit.id}/badge`, { number: "CL-U" })).status === 200);
  // Levels can share a weighting: a badge at any of them is on offer to a visitor at another.
  const secretRank = (await admin.get("/api/clearance")).data.levels.find((l) => l.name === "Secret").rank;
  const likeSecret = (await admin.post("/api/clearance/levels", { name: "Secret Partner", rank: secretRank })).data.level;
  await security.post("/api/badges", { number: "CL-SP", type: "visitor", clearanceLevelId: likeSecret.id });
  const ofPartnerOut = (await security.post("/api/badges", { number: "CL-SPX", type: "visitor", clearanceLevelId: likeSecret.id })).data.badge;
  await security.put(`/api/badges/${ofPartnerOut.id}`, { status: "retired" });
  const wade = await guest("Wade");
  await security.post("/api/clearance/validate", { kind: "visitor", id: wade.id, levelId: levelIds.Secret });
  check("same weighting: a visitor is offered the badges at a level weighted as their own", offered((await desk.get(`/api/badge-holders/visitor/${wade.id}?site=${site.id}`)).data.available) === "CL-S,CL-SP");
  const wadeVisit = (await desk.post("/api/checkins", { visitorId: wade.id, siteId: site.id, hostId: host.id, purpose: "Review", idType: "Passport" })).data.visit;
  r = (await desk.get(`/api/visits/${wadeVisit.id}/badge-plan`)).data;
  check("same weighting: check-in lists them, and those of that weighting that can't be given", offered(r.available) === "CL-S,CL-SP" && r.unavailable.some((b) => b.number === "CL-SPX" && b.unavailable === "Retired")
    && !r.unavailable.some((b) => ["CL-TS", "CL-U", "CL-S", "CL-SP"].includes(b.number)), JSON.stringify(r.unavailable.map((b) => b.number)));
  check("same weighting: its level isn't named to the desk", r.kind.cleared === true && r.kind.levelName === null && !("rank" in r.kind) && !/Partner/.test(JSON.stringify(r)));
  r = await desk.post(`/api/visits/${wadeVisit.id}/badge`, { number: "CL-SP" });
  check("same weighting: and one is issued", r.status === 200, JSON.stringify(r.data));

  check("contact: but not at a site that isn't its own", (await harborDesk.post("/api/checkins", { visitorId: nia.id, siteId: other.id, hostId: riverRita.id, purpose: "Conference room", idType: "Passport" })).status === 403);

  // --- several points of contact -------------------------------------------------------------------
  const second = (await admin.post("/api/people", { firstName: "Sol", lastName: "Second", companyId: acme.id })).data.person;
  const third = (await admin.post("/api/people", { firstName: "Tess", lastName: "Third", companyId: acme.id })).data.person;
  r = await desk.post("/api/checkins", { visitorId: (await guest("Pia")).id, siteId: site.id, hostIds: [second.id, host.id], purpose: "Workshop", idType: "Passport" });
  const piaVisit = r.data.visit;
  check("contacts http: the desk checks someone in with two", r.status === 200 && piaVisit.hostIds.join() === `${second.id},${host.id}` && piaVisit.hostId === second.id && piaVisit.hostName === "Sol Second, Hana Host" && piaVisit.companyName === "Acme Corp", JSON.stringify(r.data));
  check("contacts http: the audit log names them", (await admin.get("/api/audit?action=visit.checkin")).data.entries.some((e) => /contact Sol Second, Hana Host;/.test(e.detail)));
  check("contacts http: each at the first one's company", (await desk.post("/api/checkins", { visitorId: (await guest("Quin")).id, siteId: site.id, hostIds: [host.id, riverRita.id], purpose: "Workshop", idType: "Passport" })).status === 400);
  r = await desk.post(`/api/visits/${piaVisit.id}/verify-id`, { idType: "Passport", hostIds: [host.id, second.id, third.id] });
  check("contacts http: changed until the badge is given", r.status === 200 && r.data.visit.hostIds.join() === [host.id, second.id, third.id].join() && r.data.visit.hostName === "Hana Host, Sol Second, Tess Third", JSON.stringify(r.data));
  r = await desk.post(`/api/visits/${piaVisit.id}/verify-id`, { idType: "Passport" });
  check("contacts http: kept when none are sent", r.status === 200 && r.data.visit.hostIds.length === 3);
  check("contacts http: the visit log finds it by any of them", (await desk.get(`/api/visits?hostId=${third.id}`)).data.visits.some((v) => v.id === piaVisit.id)
    && !(await desk.get(`/api/visits?hostId=${riverRita.id}`)).data.visits.some((v) => v.id === piaVisit.id));
  // An event with two: an expected guest who names one at the kiosk gets both on their visit.
  const twoEvent = (await desk.post("/api/events", { siteId: site.id, title: "Two contacts", date: day, companyId: acme.id, hostIds: [host.id, second.id] })).data.event;
  check("contacts http: an event has two", twoEvent.hosts.map((p) => p.name).join() === "Hana Host,Sol Second" && twoEvent.hostName === "Hana Host", JSON.stringify(twoEvent.hosts));
  r = await desk.put(`/api/events/${twoEvent.id}`, { hostIds: [second.id, host.id] });
  check("contacts http: in a new order", r.status === 200 && r.data.event.hosts[0].id === second.id && r.data.event.hostId === second.id);
  check("contacts http: each in the event's company", (await desk.put(`/api/events/${twoEvent.id}`, { hostIds: [second.id, riverRita.id] })).status === 400
    && (await desk.get(`/api/events/${twoEvent.id}`)).data.event.hosts.length === 2);
  await desk.post(`/api/events/${twoEvent.id}/guests`, { visitor: { firstName: "Kit", lastName: "Kiosker", organization: "Guest Co", citizenship: "US" } });
  r = await kiosk.post("/kiosk/api/lookup", { name: "Kit Kiosker", companyId: acme.id });
  check("contacts http: the kiosk offers the event's first", r.data.matches[0]?.hostName === "Sol Second" && r.data.matches[0].expected === true, JSON.stringify(r.data));
  r = await kiosk.post("/kiosk/api/checkin", { ref: r.data.matches[0].ref, companyId: acme.id, hostId: host.id, purpose: "Two contacts" });
  check("contacts http: the kiosk names them all", r.data.ok && r.data.hostName === "Hana Host and Sol Second", JSON.stringify(r.data));
  const kitVisit = (await desk.get("/api/visits?status=open&q=Kiosker")).data.visits[0];
  check("contacts http: the kiosk visit has the event's, the one chosen first", kitVisit?.hostIds.join() === `${host.id},${second.id}`, JSON.stringify(kitVisit?.hostIds));

  // --- checking out with a badge: was it returned? ----------------------------------------------------
  const quinn = (await desk.post("/api/visitors", { firstName: "Quinn", lastName: "Quits", organization: "Leaver Co", citizenship: "US" })).data.visitor;
  const outA = (await security.post("/api/badges", { number: "V-OUT-A", type: "visitor" })).data.badge;
  const outB = (await security.post("/api/badges", { number: "V-OUT-B", type: "visitor" })).data.badge;
  const arrive = async () => (await desk.post("/api/checkins", { visitorId: quinn.id, siteId: site.id, hostId: host.id, purpose: "Audit", idType: "Passport" })).data.visit;
  const holderOf = async (badge) => (await desk.get(`/api/badges/${badge.id}`)).data.badge.holder;
  let quinnVisit = await arrive();
  await desk.post(`/api/visits/${quinnVisit.id}/badge`, { badgeId: outA.id });
  const leave = (body) => desk.post(`/api/visits/${quinnVisit.id}/checkout`, body);
  r = await leave();
  check("check-out: with a badge, asks first whether it was returned", r.status === 409 && r.data.code === "badges_out" && r.data.badges.length === 1 && r.data.badges[0].id === outA.id && r.data.badges[0].label === "V-OUT-A", JSON.stringify(r.data));
  check("check-out: they stay in until it is said", (await desk.get(`/api/visits/${quinnVisit.id}`)).data.visit.checkedOutAt === null && Boolean(await holderOf(outA)));
  check("check-out: an answer about another badge, or no yes or no, isn't one", (await leave({ badges: [{ id: outB.id, returned: true }] })).status === 409 && (await leave({ badges: [{ id: outA.id, returned: "yes" }] })).status === 409 && (await leave({ badges: "all" })).status === 409);
  r = await leave({ badges: [{ id: outA.id, returned: true }] });
  check("check-out: returned, the badge is taken back with it", r.status === 200 && r.data.visit.checkedOutAt && r.data.badges[0].returned === true && !(await holderOf(outA)), JSON.stringify(r.data).slice(0, 300));
  r = await desk.get(`/api/badges/${outA.id}`);
  check("check-out: the badge's history says who took it back", r.data.history[0].returnedBy === "desk" && r.data.history[0].outcome === "returned" && r.data.history[0].visitId === quinnVisit.id);
  check("check-out: and the audit log that it was at check-out", (await admin.get("/api/audit?action=badge.return")).data.entries.some((e) => e.target === "V-OUT-A" && /Quinn Quits, at check-out/.test(e.detail)));
  check("check-out: checked out already, nothing more is asked", (await leave()).data.already === true);

  // Two badges: each is answered for; the one not returned stays out with them.
  quinnVisit = await arrive();
  await desk.post(`/api/visits/${quinnVisit.id}/badge`, { badgeId: outA.id });
  r = await desk.post(`/api/badges/${outB.id}/assign`, { kind: "visitor", holderId: quinn.id, visitId: quinnVisit.id });
  check("check-out: a second badge on the visit", r.status === 200, JSON.stringify(r.data));
  r = await leave();
  check("check-out: asks about both", r.status === 409 && r.data.badges.map((b) => b.label).join() === "V-OUT-A,V-OUT-B" && /each was/.test(r.data.error), JSON.stringify(r.data));
  check("check-out: one answer of two isn't enough", (await leave({ badges: [{ id: outA.id, returned: true }] })).status === 409 && Boolean(await holderOf(outA)));
  r = await leave({ badges: [{ id: outA.id, returned: false }, { id: outB.id, returned: true }] });
  check("check-out: one kept, one returned", r.status === 200 && r.data.badges.map((b) => b.returned).join() === "false,true" && (await holderOf(outA))?.name === "Quinn Quits" && !(await holderOf(outB)));
  check("check-out: the one kept is out with a visitor who has left", (await desk.get("/api/badges?state=left&limit=200")).data.badges.some((b) => b.id === outA.id));
  check("check-out: the audit log says it wasn't returned", (await admin.get("/api/audit?action=visit.checkout")).data.entries.some((e) => e.target === "Quinn Quits" && /badge V-OUT-A not returned/.test(e.detail)));
  await desk.post(`/api/badges/${outA.id}/return`);

  // No badge: nothing to ask.
  quinnVisit = await arrive();
  await desk.post(`/api/visits/${quinnVisit.id}/badge-not-needed`);
  r = await leave();
  check("check-out: without a badge, straight out", r.status === 200 && r.data.visit.checkedOutAt && r.data.badges.length === 0);

  // An account that checks visitors out but takes no badges back isn't asked: the badge stays out.
  await admin.post("/api/roles", { name: "Greeter", directory: "read", visitors: "edit", badges: "none" });
  const greeterPw = password();
  await admin.post("/api/users", { username: "greta", password: greeterPw, role: "greeter" });
  const greeter = await as("greta", greeterPw);
  quinnVisit = await arrive();
  await desk.post(`/api/visits/${quinnVisit.id}/badge`, { badgeId: outA.id });
  r = await greeter.post(`/api/visits/${quinnVisit.id}/checkout`);
  check("check-out: those who can't take badges back aren't asked, and it stays out", r.status === 200 && r.data.visit.checkedOutAt && r.data.badges.length === 0 && Boolean(await holderOf(outA)), JSON.stringify(r.data).slice(0, 300));
  await desk.post(`/api/badges/${outA.id}/return`);

  // A corrected time that checks them out says which badges they still have.
  // (A couple of seconds ahead, within the minute's grace: this clock and the server's can differ by a few milliseconds.)
  quinnVisit = await arrive();
  await desk.post(`/api/visits/${quinnVisit.id}/badge`, { badgeId: outA.id });
  r = await desk.put(`/api/visits/${quinnVisit.id}/times`, { checkedOutAt: Date.now() + 2000, reason: "Left without checking out" });
  check("times: a time that checks them out names the badge they still have", r.status === 200 && r.data.visit.checkedOutAt && r.data.badgesOut.length === 1 && r.data.badgesOut[0].label === "V-OUT-A", JSON.stringify(r.data).slice(0, 300));
  r = await desk.put(`/api/visits/${quinnVisit.id}/times`, { checkedOutAt: Date.now() + 9000, reason: "A little later than first entered" });
  check("times: changing a time they had left at asks nothing", r.status === 200 && r.data.badgesOut.length === 0);
  await desk.post(`/api/badges/${outA.id}/return`);

  // --- a badge handed on after its visitor left, who was checked out late --------------------------------
  const pause = (ms = 40) => new Promise((done) => { setTimeout(done, ms); });
  const comer = async (first) => {
    const person = (await desk.post("/api/visitors", { firstName: first, lastName: "Handover", organization: "Relay Co", citizenship: "US" })).data.visitor;
    return (await desk.post("/api/checkins", { visitorId: person.id, siteId: site.id, hostId: host.id, purpose: "Audit", idType: "Passport" })).data.visit;
  };
  const relayBadge = async (number) => (await security.post("/api/badges", { number, type: "visitor" })).data.badge;
  const trailOf = async (badge) => { const d = (await desk.get(`/api/badges/${badge.id}`)).data; return d.history || d.badge.history || []; };
  const enter = (visit, number, more = {}) => desk.post(`/api/visits/${visit.id}/badge-record`, { number, reason: "Given at the desk, not entered", ...more });
  const returnCorrected = async (label) => (await admin.get("/api/audit?action=badge.return_corrected")).data.entries.filter((e) => e.target === label);

  // Handed in at a check-out done hours late: correcting when they left frees the badge from then.
  const relay = await relayBadge("V-RELAY");
  let earlier = await comer("Ann");
  await desk.post(`/api/visits/${earlier.id}/badge`, { badgeId: relay.id });
  await pause();
  const annLeft = Date.now();
  await pause();
  let later = await comer("Ben");
  await desk.post(`/api/visits/${later.id}/badge-not-needed`);
  await pause();
  await desk.post(`/api/visits/${earlier.id}/checkout`, { badges: [{ id: relay.id, returned: true }] });
  await pause();
  await desk.post(`/api/visits/${later.id}/checkout`);
  r = await enter(later, "V-RELAY");
  check("handover: a badge on record with the visitor before, until after the next arrived, is refused", r.status === 409 && /was with Ann Handover then/.test(r.data.error) && !r.data.code, JSON.stringify(r.data));
  r = await desk.put(`/api/visits/${earlier.id}/times`, { checkedOutAt: annLeft, reason: "Left earlier; checked out late" });
  let trail = await trailOf(relay);
  check("handover: correcting when they left moves the return of the badge handed in at their check-out", r.status === 200 && trail[0].holderName === "Ann Handover" && trail[0].returnedAt === annLeft, JSON.stringify(trail[0]));
  check("handover: that move is in the audit log", (await returnCorrected("V-RELAY")).some((e) => /back from Ann Handover/.test(e.detail) && /corrected time they left/.test(e.detail)));
  r = await enter(later, "V-RELAY");
  trail = await trailOf(relay);
  check("handover: the badge is then entered for the visitor it was given to next", r.status === 200 && r.data.recorded === true && trail[0].holderName === "Ben Handover" && trail[0].assignedAt === later.checkedInAt && trail[1].returnedAt === annLeft, JSON.stringify(trail.slice(0, 2)));

  // Taken back long after they left (not at their check-out): the page is told, so it can ask.
  const relay2 = await relayBadge("V-RELAY-2");
  earlier = await comer("Cal");
  await desk.post(`/api/visits/${earlier.id}/badge`, { badgeId: relay2.id });
  await pause();
  const calLeft = Date.now();
  await pause();
  later = await comer("Dee");
  await desk.post(`/api/visits/${later.id}/badge-not-needed`);
  await pause();
  await desk.post(`/api/visits/${earlier.id}/checkout`, { badges: [{ id: relay2.id, returned: false }] });
  await pause();
  await desk.post(`/api/visits/${later.id}/checkout`);
  await desk.put(`/api/visits/${earlier.id}/times`, { checkedOutAt: calLeft, reason: "Left earlier; checked out late" });
  await desk.post(`/api/badges/${relay2.id}/return`);
  check("handover: a badge taken back long after stays as it was when the time is corrected", (await trailOf(relay2))[0].returnedAt > calLeft && !(await returnCorrected("V-RELAY-2")).length);
  r = await enter(later, "V-RELAY-2");
  check("handover: back later than they left: refused, saying so and when", r.status === 409 && r.data.code === "badge_back_later" && r.data.badge === "V-RELAY-2" && r.data.holder === "Cal Handover" && r.data.leftAt === calLeft && r.data.returnedAt > calLeft, JSON.stringify(r.data));
  check("handover: nothing changed by the refusal", (await trailOf(relay2)).length === 1 && (await trailOf(relay2))[0].returnedAt > calLeft);
  r = await enter(later, "V-RELAY-2", { backWhenLeft: true });
  trail = await trailOf(relay2);
  check("handover: said to be back when they left, its return moves there and the badge is entered", r.status === 200 && r.data.recorded === true && trail[0].holderName === "Dee Handover" && trail[0].assignedAt === later.checkedInAt
    && trail[1].holderName === "Cal Handover" && trail[1].returnedAt === calLeft, JSON.stringify(trail.slice(0, 2)));
  check("handover: and that is in the audit log, with the visit it was said for", (await returnCorrected("V-RELAY-2")).some((e) => /back from Cal Handover/.test(e.detail) && /Dee Handover's visit/.test(e.detail)));

  // Still out with a visitor who has left, and the next one was waiting when they did: theirs from then.
  const relay3 = await relayBadge("V-RELAY-3");
  earlier = await comer("Eve");
  await desk.post(`/api/visits/${earlier.id}/badge`, { badgeId: relay3.id });
  await pause();
  later = await comer("Fay");
  await desk.post(`/api/visits/${later.id}/badge-not-needed`);
  await pause();
  const eveLeft = Date.now();
  await pause();
  await desk.post(`/api/visits/${earlier.id}/checkout`, { badges: [{ id: relay3.id, returned: false }] });
  await pause();
  await desk.post(`/api/visits/${later.id}/checkout`);
  await desk.put(`/api/visits/${earlier.id}/times`, { checkedOutAt: eveLeft, reason: "Left earlier; checked out late" });
  r = await enter(later, "V-RELAY-3");
  check("handover: still out with someone who has left: asked about as well", r.status === 409 && r.data.code === "badge_back_later" && r.data.returnedAt === null && r.data.leftAt === eveLeft, JSON.stringify(r.data));
  r = await enter(later, "V-RELAY-3", { backWhenLeft: true });
  trail = await trailOf(relay3);
  check("handover: it is taken back as of when they left, and the next has it from then", r.status === 200 && trail[0].holderName === "Fay Handover" && trail[0].assignedAt === eveLeft && trail[1].returnedAt === eveLeft
    && trail[1].note === "Back when they left, per the visit log" && !(await desk.get(`/api/badges/${relay3.id}`)).data.badge.holder, JSON.stringify(trail.slice(0, 2)));

  // The wrong number on the next visitor's entry, corrected to the badge that was handed on.
  const relay4 = await relayBadge("V-RELAY-4");
  const wrong = await relayBadge("V-RELAY-X");
  earlier = await comer("Gil");
  await desk.post(`/api/visits/${earlier.id}/badge`, { badgeId: relay4.id });
  await pause();
  const gilLeft = Date.now();
  await pause();
  later = await comer("Hal");
  await desk.post(`/api/visits/${later.id}/badge`, { badgeId: wrong.id });
  await pause();
  await desk.post(`/api/visits/${earlier.id}/checkout`, { badges: [{ id: relay4.id, returned: false }] });
  await desk.put(`/api/visits/${earlier.id}/times`, { checkedOutAt: gilLeft, reason: "Left earlier; checked out late" });
  r = await enter(later, "V-RELAY-4", { replace: true });
  check("handover: correcting a number to a badge handed on asks the same", r.status === 409 && r.data.code === "badge_back_later" && r.data.holder === "Gil Handover", JSON.stringify(r.data));
  r = await enter(later, "V-RELAY-4", { replace: true, backWhenLeft: true });
  trail = await trailOf(relay4);
  check("handover: and corrects it once that is said", r.status === 200 && r.data.corrected === true && trail[0].holderName === "Hal Handover" && trail[1].returnedAt === gilLeft, JSON.stringify(trail.slice(0, 2)));
  await desk.post(`/api/visits/${later.id}/checkout`, { badges: [{ id: relay4.id, returned: true }] });

  // A corrected time checks them out, and the badge they still had is said to be back: back as of then.
  const relay5 = await relayBadge("V-RELAY-5");
  earlier = await comer("Ida");
  await desk.post(`/api/visits/${earlier.id}/badge`, { badgeId: relay5.id });
  await pause();
  const idaLeft = Date.now();
  await pause();
  r = await desk.put(`/api/visits/${earlier.id}/times`, { checkedOutAt: idaLeft, reason: "Left without checking out" });
  check("handover: a corrected time that checks them out names the badge", r.status === 200 && r.data.badgesOut.length === 1 && r.data.badgesOut[0].id === relay5.id);
  await desk.post(`/api/badges/${relay5.id}/return`, { outcome: "returned", leftVisitId: earlier.id });
  check("handover: said then to be back, it is back as of when they left", (await trailOf(relay5))[0].returnedAt === idaLeft, JSON.stringify((await trailOf(relay5))[0]));
  // Someone who hasn't left is never taken to have handed a badge back.
  const relay6 = await relayBadge("V-RELAY-6");
  earlier = await comer("Jo");
  await desk.post(`/api/visits/${earlier.id}/badge`, { badgeId: relay6.id });
  await pause();
  later = await comer("Kit");
  await desk.post(`/api/visits/${later.id}/badge-not-needed`);
  await pause();
  await desk.post(`/api/visits/${later.id}/checkout`);
  r = await enter(later, "V-RELAY-6", { backWhenLeft: true });
  check("handover: a badge with a visitor who is still here stays theirs, whatever is said", r.status === 409 && !r.data.code && /was with Jo Handover then/.test(r.data.error) && (await desk.get(`/api/badges/${relay6.id}`)).data.badge.holder?.name === "Jo Handover", JSON.stringify(r.data));
  await desk.post(`/api/visits/${earlier.id}/checkout`, { badges: [{ id: relay6.id, returned: true }] });

  // --- badges kept for several visitors, and given to someone else while they're away -----------------
  const rsv = (await security.post("/api/badges", { number: "RSV-1", type: "visitor" })).data.badge;
  const rsv2 = (await security.post("/api/badges", { number: "RSV-2", type: "visitor" })).data.badge;
  const rhea = (await desk.post("/api/visitors", { firstName: "Rhea", lastName: "Regular", organization: "Weekly Co", citizenship: "US" })).data.visitor;
  const rory = (await desk.post("/api/visitors", { firstName: "Rory", lastName: "Regular", organization: "Weekly Co", citizenship: "US" })).data.visitor;
  check("shared: RSV-1 kept for Rhea and for Rory, RSV-2 for Rhea too", (await reserve(rhea.id, rsv.id)).status === 200 && (await reserve(rory.id, rsv.id)).status === 200 && (await reserve(rhea.id, rsv2.id)).status === 200
    && (await recordOf(rhea.id)).reservedBadges.map((b) => b.number).join() === "RSV-1,RSV-2" && (await recordOf(rory.id)).reservedBadges.map((b) => b.number).join() === "RSV-1");
  const planOf = async (visit) => (await desk.get(`/api/visits/${visit.id}/badge-plan`)).data;
  const checkInOf = async (visitor) => (await desk.post("/api/checkins", { visitorId: visitor.id, siteId: site.id, hostId: host.id, purpose: "Weekly", idType: "Passport" })).data.visit;
  quinnVisit = await arrive();
  r = await planOf(quinnVisit);
  check("shared: on offer to someone else, last, saying whose they are", r.available.slice(-2).map((b) => `${b.number}:${b.reservedFor}`).join() === "RSV-1:Rhea Regular and Rory Regular,RSV-2:Rhea Regular" && r.kept.length === 0 && r.assigned === null, JSON.stringify(r.available.slice(-2)));
  r = await desk.post(`/api/visits/${quinnVisit.id}/badge`, { number: "RSV-1" });
  check("shared: typed in at check-in for someone else, given without a question", r.status === 200 && r.data.code === undefined && r.data.badge.holder.name === "Quinn Quits" && (await desk.get(`/api/visits/${quinnVisit.id}`)).data.visit.checkinStage === "done", JSON.stringify(r.data).slice(0, 300));
  check("shared: still kept for Rhea, whose record says who has it", (await recordOf(rhea.id)).reservedBadges[0].holder.name === "Quinn Quits" && (await recordOf(rhea.id)).reservedBadges[1].holder === null);
  const rheaVisit = await checkInOf(rhea);
  r = await planOf(rheaVisit);
  check("shared: Rhea arrives while one is out, and is handed the other kept for her", r.assigned.number === "RSV-2" && r.assigned.problem === null && r.kept.map((k) => `${k.number}:${k.problem}`).join() === "RSV-1:It's with Quinn Quits.,RSV-2:null", JSON.stringify(r.kept));
  let roryVisit = await checkInOf(rory);
  r = await planOf(roryVisit);
  check("shared: Rory arrives while his only one is out, and check-in says so", r.assigned.number === "RSV-1" && r.assigned.problem === "It's with Quinn Quits." && r.kept.length === 1);
  await leave({ badges: [{ id: rsv.id, returned: true }] });
  check("shared: back, it is the first to hand either of them", (await planOf(rheaVisit)).assigned.number === "RSV-1" && (await planOf(roryVisit)).assigned.problem === null);
  check("shared: Rhea is handed it", (await desk.post(`/api/visits/${rheaVisit.id}/badge`, { badgeId: rsv.id })).status === 200);
  check("shared: so Rory, for whom it is kept too, gets another", (await planOf(roryVisit)).assigned.problem === "It's with Rhea Regular.");
  r = (await desk.get(`/api/badge-holders/visitor/${rhea.id}`)).data;
  check("shared: Rhea's badges say which she has, and with whom one is shared", r.current[0].badgeLabel === "RSV-1" && r.reserved[0].holder.theirs === true && r.reserved[0].sharedWith.join() === "Rory Regular" && r.reserved[1].sharedWith.length === 0);
  check("shared: the audit log says whose it was when it went to someone else", (await admin.get("/api/audit?action=badge.assign")).data.entries.some((e) => e.target === "RSV-1" && /to Quinn Quits.*; reserved for Rhea Regular and Rory Regular/.test(e.detail))
    && !(await admin.get("/api/audit?action=badge.assign")).data.entries.some((e) => e.target === "RSV-1" && /to Rhea Regular.*reserved for/.test(e.detail)));
  await desk.post(`/api/visits/${rheaVisit.id}/checkout`, { badges: [{ id: rsv.id, returned: true }] });

  // --- cancelling a check-in that isn't finished -------------------------------------------------------
  const cancel = (visit, body, c = desk) => c.post(`/api/visits/${visit.id}/cancel-checkin`, body);
  check("cancel: not by a viewer", (await cancel(roryVisit, {}, viewer)).status === 403);
  r = await cancel(roryVisit, { reason: "  Wrong   person  " });
  check("cancel: a check-in waiting for its badge is taken off the record", r.status === 200 && (await desk.get(`/api/visits/${roryVisit.id}`)).status === 404 && (await desk.get(`/api/visits?visitorId=${rory.id}`)).data.total === 0 && !(await recordOf(rory.id)).lastVisitAt);
  check("cancel: nobody is left waiting at the desk", !(await desk.get("/api/visits/badge-needed")).data.visits.some((v) => v.visitorId === rory.id));
  check("cancel: the audit log keeps who was turned away, and why", (await admin.get("/api/audit?action=visit.checkin_canceled")).data.entries.some((e) => e.target === "Rory Regular" && /Acme Corp, contact Hana Host; started by desk, no badge given\. Reason: Wrong person$/.test(e.detail)), JSON.stringify((await admin.get("/api/audit?action=visit.checkin_canceled")).data.entries.map((e) => e.detail)));
  check("cancel: not twice", (await cancel(roryVisit)).status === 404);
  // An expected guest whose check-in is cancelled is expected again.
  const cancelEvent = (await desk.post("/api/events", { siteId: site.id, title: "Cancelled arrival", date: day, companyId: acme.id, hostId: host.id })).data.event;
  await desk.post(`/api/events/${cancelEvent.id}/guests`, { visitorId: rory.id });
  const roryAt = async () => (await desk.get(`/api/events/${cancelEvent.id}`)).data.event.guests[0];
  roryVisit = await checkInOf(rory);
  check("cancel: arrived for an event, waiting for a badge", (await roryAt()).status === "here" && (await roryAt()).checkinStage === "badge");
  await cancel(roryVisit);
  check("cancel: expected again once the check-in is cancelled", (await roryAt()).status === "expected" && (await roryAt()).visitId === null);
  await desk.del(`/api/events/${cancelEvent.id}`);
  // A finished check-in is a visit: they are checked out, not cancelled.
  quinnVisit = await arrive();
  await desk.post(`/api/visits/${quinnVisit.id}/badge-not-needed`);
  r = await cancel(quinnVisit);
  check("cancel: not once the check-in is finished", r.status === 409 && /Check them out instead/.test(r.data.error) && (await desk.get(`/api/visits/${quinnVisit.id}`)).status === 200);
  // From the visit log, for someone still here: a badge kept for others, without a question.
  r = await desk.post(`/api/visits/${quinnVisit.id}/badge-record`, { number: "RSV-1", reason: "Entered after the fact" });
  check("shared: entered from the visit log for someone else", r.status === 200 && r.data.recorded === false && r.data.badge.holder.name === "Quinn Quits");
  await leave({ badges: [{ id: rsv.id, returned: true }] });
  // Lent to a tenant who forgot theirs.
  r = await desk.post(`/api/badges/${rsv.id}/assign`, { kind: "person", holderId: host.id });
  check("shared: lent to a tenant for the day", r.status === 200 && r.data.badge.holder.temporary === true);
  await desk.post(`/api/badges/${rsv.id}/return`);
  await release(rhea.id, rsv.id);
  await release(rhea.id, rsv2.id);
  await release(rory.id, rsv.id);

  // --- comments on a visit ---------------------------------------------------------------------------
  const noted = (await desk.get(`/api/visits?visitorId=${quinn.id}`)).data.visits[0];
  const comment = (who, body) => who.post(`/api/visits/${noted.id}/comments`, { body });
  check("comments: none to start with", Array.isArray(noted.comments) && noted.comments.length === 0);
  check("comments: not from a viewer", (await comment(viewer, "Hello")).status === 403);
  check("comments: not empty, nor too long", (await comment(desk, "   ")).status === 400 && (await comment(desk, "x".repeat(1001))).status === 400 && (await desk.post(`/api/visits/${noted.id}/comments`)).status === 400);
  check("comments: not on a visit that doesn't exist", (await desk.post("/api/visits/999999/comments", { body: "Hello" })).status === 404);
  r = await comment(desk, "  Left a laptop bag\r\nat the desk.  ");
  check("comments: kept with who wrote it and when", r.status === 200 && r.data.visit.comments.length === 1 && r.data.visit.comments[0].body === "Left a laptop bag\nat the desk." && r.data.visit.comments[0].by === "desk" && r.data.visit.comments[0].at > 0, JSON.stringify(r.data).slice(0, 300));
  r = await comment(security, "Collected at 3 PM");
  check("comments: Security notes them too, oldest first", r.status === 200 && r.data.visit.comments.map((c) => c.by).join() === "desk,sec");
  check("comments: a viewer reads them in the log", (await viewer.get(`/api/visits?visitorId=${quinn.id}`)).data.visits.find((v) => v.id === noted.id).comments.length === 2);
  check("comments: other visits have none of them", (await desk.get(`/api/visits?visitorId=${quinn.id}`)).data.visits.filter((v) => v.comments.length).length === 1);
  r = await desk.get("/api/visits?q=laptop&limit=1000");
  check("comments: the log finds a visit by what a comment says", r.data.total === 1 && r.data.visits[0].id === noted.id && (await desk.get("/api/visits?q=zebracrossing")).data.total === 0);
  const firstComment = (await desk.get(`/api/visits/${noted.id}`)).data.visit.comments[0];
  check("comments: only an administrator removes one", (await desk.del(`/api/visits/${noted.id}/comments/${firstComment.id}`)).status === 403 && (await security.del(`/api/visits/${noted.id}/comments/${firstComment.id}`)).status === 403);
  check("comments: not one that isn't there, or is another visit's", (await admin.del(`/api/visits/${noted.id}/comments/999999`)).status === 404 && (await admin.del(`/api/visits/${tiaVisit.id}/comments/${firstComment.id}`)).status === 404);
  r = await admin.del(`/api/visits/${noted.id}/comments/${firstComment.id}`);
  check("comments: removed", r.status === 200 && r.data.visit.comments.length === 1 && r.data.visit.comments[0].body === "Collected at 3 PM");
  check("comments: each in the audit log, and what a removed one said", (await admin.get("/api/audit?action=visit.comment")).data.entries.filter((e) => e.action === "visit.comment" && e.target === "Quinn Quits").length === 2
    && (await admin.get("/api/audit?action=visit.comment_removed")).data.entries.some((e) => /desk wrote: Left a laptop bag/.test(e.detail)));

  // --- back the same day: an event with no times is on all day -----------------------------------------
  const allDay = (await desk.post("/api/events", { siteId: site.id, title: "Fit-out works", date: day, companyId: acme.id, hostId: host.id })).data.event;
  await desk.post(`/api/events/${allDay.id}/guests`, { visitorId: quinn.id });
  const quinnAt = async () => (await desk.get(`/api/events/${allDay.id}`)).data.event.guests.find((g) => g.visitorId === quinn.id);
  check("return: expected, and not yet someone who may come back", (await quinnAt()).status === "expected" && (await quinnAt()).mayReturn === false);
  quinnVisit = await arrive();
  await desk.post(`/api/visits/${quinnVisit.id}/badge-not-needed`);
  check("return: here", (await quinnAt()).status === "here" && (await quinnAt()).mayReturn === false);
  await leave();
  check("return: left an event still on, they may be checked in again", (await quinnAt()).status === "left" && (await quinnAt()).mayReturn === true);
  const back = await arrive();
  check("return: back, a new visit, and here again", back.id !== quinnVisit.id && (await quinnAt()).status === "here" && (await quinnAt()).visitId === back.id);
  await desk.post(`/api/visits/${back.id}/badge-not-needed`);
  await desk.post(`/api/visits/${back.id}/checkout`);

  // --- a visit's entry, corrected, with what it was before ------------------------------------------
  const eva = (await desk.post("/api/visitors", { firstName: "Eva", lastName: "Entry", organization: "Edit Co", citizenship: "US" })).data.visitor;
  const evaVisit = (await desk.post("/api/checkins", { visitorId: eva.id, siteId: site.id, hostId: host.id, purpose: "Meeting", idType: "Passport" })).data.visit;
  await desk.post(`/api/visits/${evaVisit.id}/badge-not-needed`);
  // With a reason, unless the check is about going without one.
  const entry = (id, body, c = desk) => c.put(`/api/visits/${id}`, { reason: "Corrected at the desk", ...body });
  const entryNow = async (c = desk) => (await c.get(`/api/visits/${evaVisit.id}`)).data;
  check("entry: as recorded, it has no changes", (await entryNow()).history.length === 0 && (await entryNow()).visit.detailsChanged === 0 && (await entryNow()).visit.badgeWaivedAt > 0);
  check("entry: only those who correct visits", (await entry(evaVisit.id, { purpose: "Audit" }, viewer)).status === 403 && (await entry(999999, { purpose: "Audit" })).status === 404);
  check("entry: something must change", (await entry(evaVisit.id, { purpose: "Meeting", hostIds: [host.id], checkedInAt: evaVisit.checkedInAt, checkedOutAt: null })).status === 400 && (await entry(evaVisit.id, {})).status === 400);
  r = await entry(evaVisit.id, { purpose: "Site audit", reason: "" });
  check("entry: any change needs its reason", r.status === 400 && /reason/i.test(r.data.error) && (await entry(evaVisit.id, { purpose: "Site audit", reason: undefined })).status === 400
    && (await entry(evaVisit.id, { hostIds: [riverRita.id], reason: "no" })).status === 400 && (await entry(evaVisit.id, { siteId: other.id, reason: " " })).status === 400 && (await entryNow()).history.length === 0);
  r = await entry(evaVisit.id, { purpose: "  Site   audit " });
  check("entry: the purpose changed, with what it was, who changed it and when", r.status === 200 && r.data.visit.purpose === "Site audit" && r.data.history.length === 1 && r.data.history[0].field === "purpose"
    && r.data.history[0].from === "Meeting" && r.data.history[0].to === "Site audit" && r.data.history[0].by === "desk" && r.data.history[0].at > 0 && r.data.history[0].reason === "Corrected at the desk", JSON.stringify(r.data.history));
  check("entry: a point of contact is someone in the directory, at the company", (await entry(evaVisit.id, { hostIds: [999999] })).status === 400 && (await entry(evaVisit.id, { hostIds: ["x"] })).status === 400
    && (await entry(evaVisit.id, { hostIds: [riverRita.id], companyId: acme.id })).status === 400 && (await entry(evaVisit.id, { hostIds: [] })).status === 400 && (await entryNow()).visit.hostName === "Hana Host");
  r = await entry(evaVisit.id, { hostIds: [riverRita.id], reason: "They came for River Partners" });
  const fieldOf = (history, field) => history.find((c) => c.field === field);
  check("entry: who they visited changed, the company coming with the contact", r.status === 200 && r.data.visit.companyName === "River Partners" && r.data.visit.companyId === riverCo.id && r.data.visit.hostName === "Rita Riverton"
    && r.data.visit.hostIds.join() === String(riverRita.id) && r.data.history.length === 3 && fieldOf(r.data.history, "company").from === "Acme Corp" && fieldOf(r.data.history, "company").to === "River Partners"
    && fieldOf(r.data.history, "contact").from === "Hana Host" && fieldOf(r.data.history, "contact").to === "Rita Riverton" && fieldOf(r.data.history, "contact").reason === "They came for River Partners"
    && r.data.history[2].field === "purpose" && r.data.visit.detailsChanged === 3, JSON.stringify(r.data.history));
  r = await entry(evaVisit.id, { purpose: "Changed again", checkedInAt: evaVisit.checkedInAt - HOUR, reason: "" });
  check("entry: a time needs its reason, and without it nothing at all is changed", r.status === 400 && /reason/i.test(r.data.error) && (await entryNow()).visit.purpose === "Site audit" && (await entryNow()).history.length === 3, JSON.stringify(r.data));
  r = await entry(evaVisit.id, { purpose: "Changed again", checkedInAt: evaVisit.checkedInAt - HOUR, checkedOutAt: evaVisit.checkedInAt - HOUR / 2, reason: "Arrived earlier; left after half an hour" });
  check("entry: times and details corrected in one go", r.status === 200 && r.data.visit.checkedInAt === evaVisit.checkedInAt - HOUR && r.data.visit.checkedOutAt === evaVisit.checkedInAt - HOUR / 2 && r.data.visit.purpose === "Changed again"
    && r.data.visit.timesCorrected === 2 && r.data.visit.detailsChanged === 4 && r.data.history.length === 6 && Array.isArray(r.data.badgesOut), JSON.stringify(r.data));
  check("entry: its changes are listed newest first, times as times", r.data.history.slice(0, 3).map((c) => c.field).sort().join() === "in,out,purpose" && fieldOf(r.data.history, "in").from === evaVisit.checkedInAt
    && fieldOf(r.data.history, "in").to === evaVisit.checkedInAt - HOUR && fieldOf(r.data.history, "out").from === null && fieldOf(r.data.history, "out").to === evaVisit.checkedInAt - HOUR / 2
    && r.data.history.every((c, i, all) => !i || all[i - 1].at >= c.at) && r.data.history.slice(0, 3).every((c) => c.reason === "Arrived earlier; left after half an hour"));
  r = await entry(evaVisit.id, { purpose: "Seen by Security" }, security);
  check("entry: Security corrects them too", r.status === 200 && r.data.history[0].by === "sec" && r.data.history[0].from === "Changed again");
  check("entry: whoever sees visits sees what was changed", (await entryNow(viewer)).history.length === 7 && (await visitOf(eva.id)).detailsChanged === 5);
  const edited = (await admin.get("/api/audit?action=visit.edited")).data.entries.filter((e) => e.target === "Eva Entry").map((e) => e.detail);
  check("entry: each change is in the audit log", edited.length === 4 && edited.some((d) => d.includes('purpose "Meeting" -> "Site audit"')) && edited.some((d) => d.includes('visiting "Acme Corp" -> "River Partners"; point of contact "Hana Host" -> "Rita Riverton". Reason: They came for River Partners'))
    && (await admin.get("/api/audit?action=visit.times_corrected")).data.entries.some((e) => e.target === "Eva Entry" && /Arrived earlier; left after half an hour/.test(e.detail)), JSON.stringify(edited));
  const evaNote = (await desk.post(`/api/visits/${evaVisit.id}/comments`, { body: "Wrong desk" })).data.visit.comments[0];
  await admin.del(`/api/visits/${evaVisit.id}/comments/${evaNote.id}`);
  r = await entryNow();
  check("entry: a comment taken off stays among its changes", r.history[0].field === "comment" && r.history[0].from === "desk: Wrong desk" && r.history[0].to === null && r.history[0].by === "admin" && r.visit.detailsChanged === 5, JSON.stringify(r.history[0]));
  check("entry: so does a badge entered later", (await desk.get(`/api/visits/${ritaVisit.id}`)).data.history.some((c) => c.field === "badge" && c.from === null && c.to === "V-REC" && c.reason === "Entered from the paper log" && c.by === "sec"));

  // Who corrects an entry: those who check visitors in (the front desk, managers) and Security, who also choose its points of contact.
  await admin.post("/api/users", { username: "mgr", password: pw.desk, role: "manager" });
  const mgr = await as("mgr", pw.desk);
  r = await entry(evaVisit.id, { purpose: "Seen by the manager" }, mgr);
  check("entry: a manager corrects them", r.status === 200 && r.data.history[0].by === "mgr" && r.data.history[0].to === "Seen by the manager");
  check("entry: Security finds a point of contact in the directory, a viewer doesn't", (await security.get("/api/contacts?q=Hana")).data.people?.some((p) => p.id === host.id) && (await security.get(`/api/contacts/${host.id}`)).status === 200
    && (await viewer.get("/api/contacts?q=Hana")).status === 403);
  r = await entry(evaVisit.id, { hostIds: [host.id] }, security);
  check("entry: and Security changes who was visited", r.status === 200 && r.data.visit.companyName === "Acme Corp" && r.data.visit.hostName === "Hana Host" && r.data.history[0].by === "sec");
  // The site it was at.
  check("entry: the site is one that is open, and one the account sees", (await entry(evaVisit.id, { siteId: 999999 })).status === 400 && (await entry(evaVisit.id, { siteId: "x" })).status === 400
    && (await entry(evaVisit.id, { siteId: other.id }, harborDesk)).status === 403 && (await entryNow()).visit.siteId === site.id);
  r = await entry(evaVisit.id, { siteId: other.id, reason: "They were at Riverside" });
  check("entry: the site changed, with what it was", r.status === 200 && r.data.visit.siteId === other.id && r.data.visit.siteName === "Riverside" && r.data.history[0].field === "site"
    && r.data.history[0].from === site.name && r.data.history[0].to === "Riverside" && r.data.history[0].reason === "They were at Riverside" && r.data.history[0].by === "desk", JSON.stringify(r.data.history[0]));
  check("entry: it is in the audit log, and the visit is now the other site's", (await admin.get("/api/audit?action=visit.edited")).data.entries.some((e) => e.target === "Eva Entry" && e.detail.includes(`site "${site.name}" -> "Riverside". Reason: They were at Riverside`))
    && (await harborDesk.get(`/api/visits/${evaVisit.id}`)).status === 404 && (await desk.get(`/api/visits?visitorId=${eva.id}&site=${other.id}`)).data.total === 1);
  check("entry: the same site is no change", (await entry(evaVisit.id, { siteId: other.id })).status === 400);
  const dot = (await desk.post("/api/visitors", { firstName: "Dot", lastName: "Double", organization: "Two Co", citizenship: "US" })).data.visitor;
  const dotHere = (await desk.post("/api/checkins", { visitorId: dot.id, siteId: site.id, hostId: host.id, purpose: "Meeting", idType: "Passport" })).data.visit;
  const dotThere = (await desk.post("/api/checkins", { visitorId: dot.id, siteId: other.id, hostId: host.id, purpose: "Meeting", idType: "Passport" })).data.visit;
  r = await entry(dotHere.id, { siteId: other.id });
  check("entry: someone still in the building isn't moved to a site where another visit of theirs is open", dotThere.id !== dotHere.id && r.status === 409 && /in the building at Riverside already/.test(r.data.error), JSON.stringify(r.data));
  // Expected at the other site, but checked in at this one by mistake: the correction notes them as arrived there.
  const riverEvent = (await desk.post("/api/events", { siteId: other.id, title: "River briefing", date: day, companyId: riverCo.id, hostId: riverRita.id })).data.event;
  const wes = (await desk.post(`/api/events/${riverEvent.id}/guests`, { visitor: { firstName: "Wes", lastName: "Wrongdoor", organization: "Guest Co", citizenship: "US" } })).data.event.guests[0];
  const wesVisit = (await desk.post("/api/checkins", { visitorId: wes.visitorId, siteId: site.id, hostId: host.id, purpose: "Briefing", idType: "Passport" })).data.visit;
  const wesAtEvent = async () => (await desk.get(`/api/events/${riverEvent.id}`)).data.event.guests[0];
  check("entry: (checked in at the wrong site, they are still expected at the other)", (await wesAtEvent()).status === "expected");
  r = await entry(wesVisit.id, { siteId: other.id, hostIds: [riverRita.id] });
  check("entry: moved to the site of the event they were expected at, they have arrived for it", r.status === 200 && r.data.visit.siteId === other.id && r.data.visit.companyName === "River Partners"
    && (await wesAtEvent()).status === "here" && (await wesAtEvent()).visitId === wesVisit.id && r.data.history.map((c) => c.field).sort().join() === "company,contact,site", JSON.stringify(r.data.history));
  r = await entry(wesVisit.id, { siteId: site.id });
  check("entry: moved away again, the event expects them once more", r.status === 200 && (await wesAtEvent()).status === "expected" && (await wesAtEvent()).visitId === null);

  // The ID they showed.
  check("entry: the ID shown is one of the kinds the desk checks; another government ID is named", (await entry(evaVisit.id, { idType: "Library card" })).status === 400 && (await entry(evaVisit.id, { idType: "Other government ID" })).status === 400
    && (await entry(evaVisit.id, { idType: "Passport" })).status === 400 && (await entryNow()).visit.idType === "Passport");
  r = await entry(evaVisit.id, { idType: "Driver's license", reason: "It was their license" });
  check("entry: the ID shown changed, with what it was", r.status === 200 && r.data.visit.idType === "Driver's license" && r.data.history[0].field === "id" && r.data.history[0].from === "Passport" && r.data.history[0].to === "Driver's license"
    && r.data.history[0].reason === "It was their license" && r.data.visit.idVerifiedBy === evaVisit.idVerifiedBy, JSON.stringify(r.data.history[0]));
  r = await entry(evaVisit.id, { idType: "CAC", reason: "" });
  check("entry: the ID shown is changed only with the reason", r.status === 400 && /reason/i.test(r.data.error) && (await entry(evaVisit.id, { idType: "CAC", reason: "No" })).status === 400 && (await entryNow()).visit.idType === "Driver's license");
  r = await entry(evaVisit.id, { idType: "Other government ID", idOther: "  Tribal   ID ", reason: "It was a tribal ID" });
  check("entry: another government ID, saying which", r.status === 200 && r.data.visit.idType === "Other government ID" && r.data.visit.idOther === "Tribal ID" && r.data.history[0].to === "Other government ID: Tribal ID"
    && (await admin.get("/api/audit?action=visit.edited")).data.entries.some((e) => e.target === "Eva Entry" && e.detail.includes(`ID shown "Passport" -> "Driver's license". Reason: It was their license`)));
  const ivy = (await desk.post("/api/visitors", { firstName: "Ivy", lastName: "Unchecked", organization: "Wait Co", citizenship: "US" })).data.visitor;
  const ivyVisit = (await desk.post("/api/visits", { visitorId: ivy.id, siteId: site.id, companyId: acme.id, hostId: host.id, purpose: "Meeting" })).data.visit;
  check("entry: an ID that hasn't been checked yet is checked, not corrected", ivyVisit.checkinStage === "id" && (await entry(ivyVisit.id, { idType: "Passport" })).status === 409 && (await entry(ivyVisit.id, { purpose: "Lunch" })).status === 200);
  await desk.post(`/api/visits/${ivyVisit.id}/cancel-checkin`, {});
  // The badge number.
  const fixA = (await security.post("/api/badges", { number: "V-FIXA", type: "visitor" })).data.badge;
  const fixB = (await security.post("/api/badges", { number: "V-FIXB", type: "visitor" })).data.badge;
  const fixC = (await security.post("/api/badges", { number: "V-FIXC", type: "visitor" })).data.badge;
  const correctBadge = (visitId, body, c = desk) => c.post(`/api/visits/${visitId}/badge-record`, { replace: true, reason: "The wrong number was recorded", ...body });
  r = await correctBadge(ritaVisit.id, { number: "V-FIXA", reason: "" });
  check("badge number: corrected only with the reason", r.status === 400 && /reason/i.test(r.data.error) && (await correctBadge(ritaVisit.id, { number: "V-FIXA", reason: undefined })).status === 400 && (await visitOf(rita.id)).badges.join() === "V-REC");
  check("badge number: corrected by those who give badges out and correct visits", (await correctBadge(ritaVisit.id, { number: "V-FIXA" }, viewer)).status === 403);
  check("badge number: a visit with none has none to correct", (await correctBadge(evaVisit.id, { number: "V-FIXA" })).status === 409);
  check("badge number: not the one on record, nor one that was with someone else then", (await correctBadge(ritaVisit.id, { number: "V-REC" })).status === 400 && /was with Tim Typed then/.test((await correctBadge(ritaVisit.id, { number: "101-777" })).data.error)
    && (await correctBadge(ritaVisit.id, { badgeId: tRec.id })).status === 400 && (await visitOf(rita.id)).badges.join() === "V-REC");
  r = await correctBadge(ritaVisit.id, { number: "v-fixa", reason: "Typed the wrong number" });
  check("badge number: corrected on a visit that ended, for the same time", r.status === 200 && r.data.corrected === true && r.data.from === "V-REC" && (await visitOf(rita.id)).badges.join() === "V-FIXA"
    && !(await holderOf(fixA)) && !(await holderOf(vRec)) && (await visitOf(rita.id)).detailsChanged === 1, JSON.stringify(r.data));
  r = (await desk.get(`/api/visits/${ritaVisit.id}`)).data.history[0];
  check("badge number: what it was is among the entry's changes, and in the audit log", r.field === "badge" && r.from === "V-REC" && r.to === "V-FIXA" && r.reason === "Typed the wrong number" && r.by === "desk"
    && (await admin.get("/api/audit?action=visit.badge_corrected")).data.entries.some((e) => e.target === "Rita Record" && /badge V-REC -> V-FIXA\. Reason: Typed the wrong number/.test(e.detail)), JSON.stringify(r));
  const bo = (await desk.post("/api/visitors", { firstName: "Bo", lastName: "Badged", organization: "Swap Co", citizenship: "US" })).data.visitor;
  const boVisit = (await desk.post("/api/checkins", { visitorId: bo.id, siteId: site.id, hostId: host.id, purpose: "Meeting", idType: "Passport" })).data.visit;
  await desk.post(`/api/visits/${boVisit.id}/badge`, { badgeId: fixB.id });
  r = await correctBadge(boVisit.id, { badgeId: fixC.id });
  check("badge number: corrected for someone still here, who then has that badge and not the other", r.status === 200 && (await holderOf(fixC))?.name === "Bo Badged" && !(await holderOf(fixB)) && (await visitOf(bo.id)).badges.join() === "V-FIXC", JSON.stringify(r.data));
  const cy = (await desk.post("/api/visitors", { firstName: "Cy", lastName: "Clash", organization: "Swap Co", citizenship: "US" })).data.visitor;
  const cyVisit = (await desk.post("/api/checkins", { visitorId: cy.id, siteId: site.id, hostId: host.id, purpose: "Meeting", idType: "Passport" })).data.visit;
  await desk.post(`/api/visits/${cyVisit.id}/badge`, { badgeId: fixB.id });
  check("badge number: not to one that someone else has now", /was with Bo Badged then/.test((await correctBadge(cyVisit.id, { badgeId: fixC.id })).data.error) && (await holderOf(fixB))?.name === "Cy Clash");
  check("badge number: without asking for a correction, a visit with a badge still can't have another entered", (await desk.post(`/api/visits/${boVisit.id}/badge-record`, { badgeId: fixB.id, reason: "Entered after the fact" })).status === 409);

  // --- an expected guest who needs no badge --------------------------------------------------------
  const vEsc = (await security.post("/api/badges", { number: "V-ESC", type: "visitor" })).data.badge;
  const tour = (await desk.post("/api/events", { siteId: site.id, title: "Escorted tour", date: day, companyId: acme.id, hostId: host.id })).data.event;
  const addEscorted = async (firstName, extra = {}) => (await desk.post(`/api/events/${tour.id}/guests`, { visitor: { firstName, lastName: "Escorted", organization: "Tour Co", citizenship: "US" }, ...extra })).data.event.guests.find((g) => g.firstName === firstName);
  const escorted = async (firstName) => (await desk.get(`/api/events/${tour.id}`)).data.event.guests.find((g) => g.firstName === firstName);
  const noBadge = (g, on, c = desk) => c.put(`/api/events/${tour.id}/guests/${g.visitorId}/no-badge`, { noBadge: on });
  const waiting = async (name) => (await desk.get("/api/visits/badge-needed")).data.visits.find((v) => v.name === name);
  const ned = await addEscorted("Ned");
  check("no badge: a guest needs one unless it is said they don't", ned.noBadge === false && ned.noBadgeBy === null);
  check("no badge: said by those who give badges out, yes or no", (await noBadge(ned, true, viewer)).status === 403 && (await desk.put(`/api/events/${tour.id}/guests/${ned.visitorId}/no-badge`, {})).status === 400
    && (await desk.put(`/api/events/${tour.id}/guests/999999/no-badge`, { noBadge: true })).status === 404);
  await desk.put(`/api/events/${tour.id}/guests/${ned.visitorId}/badge`, { badgeId: vEsc.id });
  r = await noBadge(ned, true);
  check("no badge: marked, with who said so, and the badge picked for them let go", r.status === 200 && (await escorted("Ned")).noBadge === true && (await escorted("Ned")).noBadgeBy === "desk" && (await escorted("Ned")).badge === null);
  check("no badge: in the audit log", (await admin.get("/api/audit?action=event.guest_badge")).data.entries.some((e) => e.target === "Escorted tour" && e.detail === "Ned Escorted: no badge necessary"));
  r = await desk.post("/api/checkins", { visitorId: ned.visitorId, siteId: site.id, hostId: host.id, purpose: "Tour", idType: "Passport" });
  check("no badge: checked in at the desk with their ID checked, and that is all", r.status === 200 && r.data.visit.checkinStage === "done" && r.data.visit.badgeWaivedAt > 0 && r.data.visit.badgeWaivedBy === "desk" && !(await waiting("Ned Escorted")), JSON.stringify(r.data));
  check("no badge: the audit log says why none was given", (await admin.get("/api/audit?action=visit.checkin")).data.entries.some((e) => e.target === "Ned Escorted" && /no badge necessary, as marked for the expected guest by desk/.test(e.detail)));
  check("no badge: once they have arrived, it is said as they are checked in", (await noBadge(ned, false)).status === 409 && (await escorted("Ned")).noBadge === true);
  const kay = await addEscorted("Kay", { noBadge: true });
  check("no badge: said as a guest is added", kay.noBadge === true && (await admin.get("/api/audit?action=event.guest_add")).data.entries.some((e) => e.detail === "Kay Escorted; no badge necessary"));
  r = await desk.post("/api/visits", { visitorId: kay.visitorId, siteId: site.id, companyId: acme.id, hostId: host.id, purpose: "Tour" });
  check("no badge: arrived with their ID still to check, the desk is told that is all there is", r.data.visit.checkinStage === "id" && (await waiting("Kay Escorted")).stage === "id" && (await waiting("Kay Escorted")).noBadge === true && (await waiting("Gail Guest"))?.noBadge !== true);
  r = await desk.post(`/api/visits/${r.data.visit.id}/verify-id`, { idType: "Passport" });
  check("no badge: their ID checked, the check-in is done", r.status === 200 && r.data.visit.checkinStage === "done" && r.data.visit.badgeWaivedAt > 0 && !(await waiting("Kay Escorted")), JSON.stringify(r.data));
  const pat = await addEscorted("Pat", { noBadge: true });
  r = await desk.put(`/api/events/${tour.id}/guests/${pat.visitorId}/badge`, { badgeId: vEsc.id });
  check("no badge: a badge picked for them means they need one after all", r.status === 200 && (await escorted("Pat")).noBadge === false && (await escorted("Pat")).badge.label === "V-ESC");
  const una = await addEscorted("Una", { noBadge: true });
  check("no badge: taken back, check-in waits for a badge as usual", (await noBadge(una, false)).status === 200 && (await escorted("Una")).noBadge === false
    && (await desk.post("/api/checkins", { visitorId: una.visitorId, siteId: site.id, hostId: host.id, purpose: "Tour", idType: "Passport" })).data.visit.checkinStage === "badge");
  const walks = (await desk.post("/api/events", { siteId: site.id, title: "Daily walk", date: dayAfter(1), companyId: acme.id, hostId: host.id, repeat: { freq: "daily", until: dayAfter(3) } })).data.event;
  const sam = (await desk.post(`/api/events/${walks.id}/guests`, { visitor: { firstName: "Sam", lastName: "Series", organization: "Tour Co", citizenship: "US" }, scope: "following" })).data.event.guests[0];
  const walkDays = async () => (await desk.get(`/api/events?from=${dayAfter(1)}&to=${dayAfter(3)}`)).data.events.filter((e) => e.title === "Daily walk").map((e) => e.guests[0].noBadge);
  await desk.put(`/api/events/${walks.id}/guests/${sam.visitorId}/no-badge`, { noBadge: true, scope: "following" });
  check("no badge: on a repeating event's later dates too, when asked", (await walkDays()).join() === "true,true,true", String(await walkDays()));
  await desk.put(`/api/events/${walks.id}/guests/${sam.visitorId}/no-badge`, { noBadge: false });
  check("no badge: or on the one date", (await walkDays()).join() === "false,true,true", String(await walkDays()));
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

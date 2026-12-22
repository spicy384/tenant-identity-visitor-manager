/**
 * Visitors who are, or become, people in the directory: which pairs are offered as duplicates and
 * which aren't, saying two are different people, merging a visitor into a person and moving one to
 * People as someone new, what follows them (a waiting clearance request, digits and all; a
 * clearance only by Security) and what ends, that a moved visitor is a visitor no more anywhere
 * (the list, the kiosk, check-in, badges, events, imports) while their visits stay in the log,
 * putting them back, and who may do any of it.
 */
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createChecker } = require("./helpers/assert");
const { openDatabase } = require("../db");
const { generateKey } = require("../db-key");
const { createFields } = require("../fields");
const { createDirectory } = require("../directory");
const { createVisitors } = require("../visitors");
const { createClearance } = require("../clearance");
const { createBadges } = require("../badges");
const { createEvents } = require("../events");
const { createDuplicates, phoneKey, companyKey } = require("../duplicates");

const { check, report } = createChecker("Visitors and People: duplicates and moving");
const throwsStatus = (fn, status, pattern = null) => {
  try { fn(); return false; } catch (error) { return error.status === status && (!pattern || pattern.test(error.message)); }
};
const DAY = 24 * 60 * 60 * 1000;
const DIGITS = "6042";
const OTHER = "3187";

function inProcess() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ivm-duplicates-"));
  const db = openDatabase({ dataDir: tmp, key: generateKey() });
  const fields = createFields({ db });
  const directory = createDirectory({ db, fields });
  const visitors = createVisitors({ db, fields });
  let t = Date.now();
  const now = () => t;
  const clearance = createClearance({ db, now });
  const badges = createBadges({ db, clearance, now });
  const events = createEvents({ db, now });
  const dup = createDuplicates({ db, directory, visitors, clearance, badges, now });
  const L = Object.fromEntries(clearance.levels().map((l) => [l.name, l]));
  const site = db.raw.prepare("INSERT INTO sites (name, time_zone, created_at, updated_at) VALUES ('Harbor Point', 'UTC', 1, 1)").run().lastInsertRowid;
  const acme = directory.createCompany({ name: "Acme Corp", sites: [{ siteId: site }] });
  const labs = directory.createCompany({ name: "Northwind Labs, LLC", sites: [{ siteId: site }] });
  const person = (firstName, lastName, more = {}) => directory.createPerson({ firstName, lastName, companyId: acme.id, ...more });
  const visitor = (firstName, lastName, more = {}) => visitors.create({ firstName, lastName, ...more });
  const signs = (v, p) => dup.find().pairs.find((x) => x.visitor.id === v.id && x.person.id === p.id);

  // --- comparing -------------------------------------------------------------------------------
  check("compare: a phone by its last ten digits, without an extension; a short one says nothing", phoneKey("+1 (703) 555-0100 x12") === "7035550100" && phoneKey("703.555.0100") === "7035550100" && phoneKey("x12") === null);
  check("compare: a company without Inc, LLC and the like", companyKey("Northwind Labs, LLC") === companyKey("The Northwind Labs") && companyKey("Acme Corp") !== companyKey("Acme Tools"));

  const rob = person("Robert", "Fielding", { email: "rob@acme.example", mobile: "703-555-0100", companyId: labs.id });
  const bob = visitor("Bob", "Fielding", { organization: "Northwind Labs", phone: "(703) 555-0100" });
  let hit = signs(bob, rob);
  check("find: a nickname, the same phone and the same company", hit && hit.signs.join() === "phone,similar,company" && hit.strength === "very likely");
  const typo = visitor("Robert", "Feilding");
  check("find: one typo in a name, only possible", signs(typo, rob)?.signs.join() === "similar" && signs(typo, rob).strength === "possible");
  const jane = visitor("Jane", "Fielding");
  const initial = visitor("R", "Fielding");
  check("find: not someone else of the same last name, nor a first initial", !signs(jane, rob) && !signs(initial, rob));
  const married = visitor("Roberta", "Quill", { email: "ROB@acme.example" });
  check("find: the same email under another name", signs(married, rob)?.signs.join() === "email" && signs(married, rob).strength === "likely");
  check("find: the likeliest first", dup.find().pairs[0].visitor.id === bob.id);
  const gone = person("Gail", "Former", { active: false });
  const gail = visitor("Gail", "Former");
  check("find: nobody inactive in People", !signs(gail, gone));
  check("find: but they are offered when moving that visitor", dup.matchesFor(gail.id).some((m) => m.person.id === gone.id && m.person.active === false));

  // A main line several people have.
  const one = person("Ona", "Desk", { workPhone: "703-555-0199" });
  person("Tom", "Desk", { workPhone: "703-555-0199" });
  const caller = visitor("Zed", "Caller", { phone: "703-555-0199" });
  const onna = visitor("Onna", "Desk", { phone: "703-555-0199" });
  check("find: a phone several share says nothing by itself, only beside a like name", !dup.find().pairs.some((p) => p.visitor.id === caller.id) && signs(onna, one)?.signs.includes("phone"));
  check("find: a field the caller doesn't see isn't compared or hinted at", !dup.find({ can: { email: false, visitorPhone: false } }).pairs.some((p) => p.signs.some((s) => ["email", "phone", "company"].includes(s)))
    && !dup.find({ can: { visitorPhone: true, email: true } }).pairs.some((p) => p.signs.includes("phone")));

  // Different people.
  dup.sayDifferent(typo.id, rob.id, { by: "manny" });
  check("different: not offered again, and listed with who said so", !signs(typo, rob) && dup.saidDifferent().some((d) => d.visitor.id === typo.id && d.person.id === rob.id && d.by === "manny"));
  dup.unsayDifferent(typo.id, rob.id);
  check("different: undone, offered again", Boolean(signs(typo, rob)) && dup.saidDifferent().length === 0 && throwsStatus(() => dup.unsayDifferent(typo.id, rob.id), 404));

  // --- what stops a move ------------------------------------------------------------------------
  visitors.update(jane.id, { blocked: true });
  check("move: not a blocked visitor", throwsStatus(() => dup.move(jane.id, rob.id), 409, /blocked/));
  const visit = visitors.checkIn({ visitorId: bob.id, siteId: site, companyId: acme.id, purpose: "Meeting", now: t }).visit;
  const vb = badges.create({ number: "V-1", type: "visitor" });
  const vb2 = badges.create({ number: "V-2", type: "visitor" });
  badges.assign(vb.id, { kind: "visitor", holderId: bob.id });
  check("move: not one checked in, or with a badge; both reasons given", dup.plan(bob.id).blockers.length === 2 && throwsStatus(() => dup.move(bob.id, rob.id), 409, /checked in.*V-1/));
  check("move: nothing changed by a refusal", visitors.get(bob.id).personId === null);
  badges.takeBack(vb.id);
  visitors.checkOut(visit.id, { method: "staff", by: "desk" });

  // --- the clearance ------------------------------------------------------------------------------
  visitors.reserveBadge(bob.id, vb2.id);
  const day = (n) => new Date(t + n * DAY).toISOString().slice(0, 10);
  const soon = events.create({ siteId: site, title: "Board meeting", date: day(3), companyId: acme.id, hostId: one.id });
  events.addGuest(soon.id, bob.id);
  clearance.validate({ kind: "visitor", id: bob.id, levelId: L.Secret.id, by: "sec" });
  const p1 = dup.plan(bob.id, { personId: rob.id });
  check("plan: says what will happen, before it does", p1.visits === 1 && p1.reserved.join() === "V-2" && p1.events.length === 1 && p1.events[0].title === "Board meeting" && p1.clearance === "ask" && visitors.get(bob.id).personId === null);
  check("plan: only Security carries a clearance over", dup.plan(bob.id, { personId: rob.id, security: true }).clearance === "carry");
  const done = dup.move(bob.id, rob.id, { by: "manny" });
  const robNow = directory.getPerson(rob.id);
  const request = clearance.openRequests()[0];
  check("merge: without Security the clearance isn't given; Security is asked, and told what they had", done.asked === true && robNow.clearanceLevel === null && robNow.clearanceStatus === "requested" && request.kind === "person" && request.holderId === rob.id && /Secret/.test(request.note) && /Bob Fielding/.test(request.note));
  const bobNow = visitors.get(bob.id);
  check("merge: the visitor's record is the person's now, with who moved it, and no clearance of its own", bobNow.personId === rob.id && bobNow.movedBy === "manny" && bobNow.clearanceValidatedAt === null && bobNow.clearanceLevel === null);
  check("merge: their badge is released and the event has them no more", bobNow.reservedBadges.length === 0 && events.get(soon.id).guests.length === 0);
  check("merge: their visit is still in the log, under their name", visitors.listVisits({}).visits.some((v) => v.id === visit.id && v.visitor.lastName === "Fielding"));

  // --- a visitor no more --------------------------------------------------------------------------
  check("moved: not listed, searched or found by name", !visitors.list({}).records.some((v) => v.id === bob.id) && visitors.list({ q: "bob" }).total === 0 && !visitors.findByName("Bob Fielding").includes(bob.id));
  check("moved: not offered as a duplicate, nor matched by an import", !dup.find().pairs.some((p) => p.visitor.id === bob.id) && visitors.findMatch({ firstName: "Bob", lastName: "Fielding" }) === null);
  check("moved: can't be checked in, changed, linked, merged, or moved again", throwsStatus(() => visitors.checkIn({ visitorId: bob.id, siteId: site, companyId: acme.id }), 409, /People/) && throwsStatus(() => visitors.update(bob.id, { notes: "x" }), 409)
    && throwsStatus(() => visitors.setLink(bob.id, { companyId: labs.id }), 409) && throwsStatus(() => visitors.merge(typo.id, bob.id), 409) && throwsStatus(() => visitors.merge(bob.id, typo.id), 409) && throwsStatus(() => dup.move(bob.id, one.id), 409, /already/));
  check("moved: no badge, reserved badge, event or clearance either", throwsStatus(() => badges.assign(vb.id, { kind: "visitor", holderId: bob.id }), 409, /People/) && throwsStatus(() => visitors.reserveBadge(bob.id, vb2.id), 409)
    && throwsStatus(() => events.addGuest(soon.id, bob.id), 409) && throwsStatus(() => clearance.validate({ kind: "visitor", id: bob.id, levelId: L.TS.id }), 409) && throwsStatus(() => clearance.requestValidation({ kind: "visitor", id: bob.id }), 409));
  visitors.applyRetention(t + DAY, { now: t + DAY });
  check("moved: the record outlives its visits", visitors.get(bob.id) !== null);
  check("moved: the person's page finds the record", dup.recordsOf(rob.id).map((v) => v.id).join() === String(bob.id));

  // Put back.
  const back = dup.separate(bob.id, { by: "manny" });
  check("separate: a visitor again, and not offered as the same person", back.visitor.personId === null && visitors.findByName("Bob Fielding").includes(bob.id) && visitors.list({ q: "bob" }).total === 1 && !signs(bob, rob));
  check("separate: the person stays; a visitor who wasn't moved is refused", directory.getPerson(rob.id) !== null && throwsStatus(() => dup.separate(bob.id), 409));

  // By Security: the clearance goes along, only while it counts and only to someone undecided.
  clearance.validate({ kind: "person", id: rob.id, levelId: L.TS.id, by: "sec" });
  const cleo = visitor("Cleo", "Cleared");
  clearance.validate({ kind: "visitor", id: cleo.id, levelId: L.Secret.id, granted: "2025-01-02", by: "sec" });
  check("security: never over what Security decided about the person", dup.plan(cleo.id, { personId: rob.id, security: true }).clearance === "ask");
  t += 91 * DAY;
  check("security: nor one that is due its re-check, as a person's has none", dup.plan(cleo.id, { security: true }).clearance === "ask");
  clearance.validate({ kind: "visitor", id: cleo.id, levelId: L.Secret.id, granted: "2025-01-02", by: "sec" });
  const cleoPerson = person("Cleo", "Cleared");
  const carried = dup.move(cleo.id, cleoPerson.id, { by: "sec", security: true, created: true });
  check("security: a clearance that counts goes with them, as it was validated", carried.asked === false && carried.person.clearanceLevel === L.Secret.id && carried.person.clearanceGranted === "2025-01-02" && carried.person.clearanceValidatedBy === "sec" && carried.person.clearanceValidatedAt === t);
  const deb = visitor("Dee", "Briefed");
  clearance.validate({ kind: "visitor", id: deb.id, levelId: L.TS.id, by: "sec" });
  clearance.debrief({ kind: "visitor", id: deb.id, levelId: L.Secret.id, by: "sec" });
  const debPerson = person("Dee", "Briefed");
  dup.move(deb.id, debPerson.id, { by: "sec", security: true });
  check("security: a debrief isn't lost: Security is asked, told of it", directory.getPerson(debPerson.id).clearanceLevel === null && clearance.openRequests().some((r) => r.holderId === debPerson.id && /debriefed on/.test(r.note)));

  // A request already waiting, with its digits.
  const wait = visitor("Wes", "Waiting");
  const asked = clearance.requestValidation({ kind: "visitor", id: wait.id, last4: DIGITS, by: "desk" });
  const wes = person("Wes", "Waiting");
  dup.move(wait.id, wes.id);
  check("request: goes on waiting, for the person, digits and all", clearance.digitsOf(asked.id)?.toString() === DIGITS && clearance.hasOpen("person", wes.id) && !clearance.hasOpen("visitor", wait.id));
  const wait2 = visitor("Wes", "Waiting");
  const second = clearance.requestValidation({ kind: "visitor", id: wait2.id, last4: OTHER });
  dup.move(wait2.id, wes.id);
  check("request: one is enough: the person's own stays, and the other's digits are wiped", clearance.digitsOf(asked.id)?.toString() === DIGITS && clearance.digitsOf(second.id) === null && clearance.openRequests().filter((r) => r.holderId === wes.id).length === 1);
  check("records: a person can have been several visitors", dup.recordsOf(wes.id).length === 2);
  directory.deletePerson(wes.id);
  check("person deleted: their visitor records are ordinary visitors again, visits and all", visitors.get(wait.id).personId === null && visitors.findByName("Wes Waiting").length === 2);

  clearance.stop();
  db.raw.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

// --- over HTTP: who may, what they see, all or nothing -----------------------------------------------

const PORT = Number(process.env.TEST_DUPLICATES_PORT) || 3969;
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
async function overHttp() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ivm-duplicates-http-"));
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
  const harbor = (await admin.get("/api/config")).data.sites[0];
  const river = (await admin.post("/api/sites", { name: "Riverside", timeZone: "UTC" })).data.site;
  const acme = (await admin.post("/api/companies", { name: "Acme Corp", sites: [{ siteId: harbor.id }] })).data.company;
  const riverCo = (await admin.post("/api/companies", { name: "River Co", sites: [{ siteId: river.id }] })).data.company;
  const pw = {};
  for (const [username, extra] of [["manny", { role: "manager" }], ["desk", { role: "frontdesk" }], ["vic", { role: "viewer" }], ["sec", { role: "security" }], ["harborManager", { role: "manager", sites: [harbor.id] }], ["secmanager", { roles: ["security", "manager"] }]]) {
    pw[username] = password();
    await admin.post("/api/users", { username, password: pw[username], ...extra });
  }
  const as = async (u) => { const c = client(); await c.post("/api/auth/login", { username: u, password: pw[u] }); return c; };
  const [manager, desk, viewer, security, harborManager, secmanager] = [await as("manny"), await as("desk"), await as("vic"), await as("sec"), await as("harborManager"), await as("secmanager")];
  const newPerson = async (firstName, lastName, more = {}) => (await admin.post("/api/people", { firstName, lastName, companyId: acme.id, ...more })).data.person;
  const newVisitor = async (firstName, lastName, more = {}) => (await admin.post("/api/visitors", { firstName, lastName, links: [{ companyId: acme.id }], ...more })).data.visitor;
  const L = Object.fromEntries((await admin.get("/api/clearance")).data.levels.map((l) => [l.name, l]));

  const pat = await newPerson("Patricia", "Lane", { email: "pat@acme.example" });
  const patV = await newVisitor("Pat", "Lane", { email: "pat@acme.example", phone: "703-555-0111", notes: "Uses the side door", organization: "Acme Corp" });

  let r = await manager.get("/api/duplicates");
  check("http: a manager and an administrator see the duplicates, with why", r.status === 200 && r.data.pairs.length === 1 && r.data.pairs[0].visitor.id === patV.id && r.data.pairs[0].person.id === pat.id && r.data.pairs[0].signs.includes("email") && (await admin.get("/api/duplicates")).data.pairs.length === 1);
  const refused = async (c) => (await c.get("/api/duplicates")).status === 403 && (await c.post("/api/duplicates/different", { visitorId: patV.id, personId: pat.id })).status === 403 && (await c.get(`/api/visitors/${patV.id}/to-person`)).status === 403
    && (await c.post(`/api/visitors/${patV.id}/to-person`, { personId: pat.id })).status === 403 && (await c.post(`/api/visitors/${patV.id}/separate`)).status === 403 && (await c.get("/api/duplicates/different")).status === 403;
  check("http: the front desk, viewers and Security alone don't, and can't merge or move", (await refused(desk)) && (await refused(viewer)) && (await refused(security)));

  await manager.post("/api/duplicates/different", { visitorId: patV.id, personId: pat.id });
  r = await manager.get("/api/duplicates");
  check("http: different people: gone from the list, counted", r.data.pairs.length === 0 && r.data.different === 1 && (await manager.get("/api/duplicates/different")).data.pairs[0].by === "manny");
  check("http: and undone", (await manager.del(`/api/duplicates/different/${patV.id}/${pat.id}`)).status === 200 && (await manager.get("/api/duplicates")).data.pairs.length === 1);

  // Merging fills in only what is asked, and never the name or a clearance.
  await security.post("/api/clearance/validate", { kind: "visitor", id: patV.id, levelId: L["TS//SCI"].id });
  r = await manager.get(`/api/visitors/${patV.id}/to-person?personId=${pat.id}`);
  check("http: the plan names no level to a manager", r.status === 200 && r.data.plan.clearance === "ask" && !/TS/.test(JSON.stringify(r.data)));
  r = await manager.post(`/api/visitors/${patV.id}/to-person`, { personId: pat.id, person: { mobile: "703-555-0111", notes: "Uses the side door", firstName: "Changed", clearanceLevel: L.TS.id } });
  const patNow = (await admin.get(`/api/people/${pat.id}`)).data.person;
  check("http: merged, with the details chosen; not the name, not the clearance", r.status === 200 && r.data.personId === pat.id && r.data.requested === true && patNow.mobile === "703-555-0111" && patNow.notes === "Uses the side door" && patNow.firstName === "Patricia" && patNow.clearanceLevel === null && patNow.clearanceStatus === "requested");
  r = await manager.get(`/api/visitors/${patV.id}`);
  check("http: the visitor's page says who they are now", r.data.moved.person.id === pat.id && r.data.moved.by === "manny" && r.data.moved.person.companyName === "Acme Corp");
  const audit = (await admin.get("/api/audit?action=visitor.merge_person")).data.entries;
  check("http: in the audit log, without a level", audit.length === 1 && /Patricia Lane/.test(audit[0].detail) && !/TS|SCI/.test(audit[0].detail));

  // Moving to People: all or nothing.
  const host = await newPerson("Hana", "Host");
  const nadia = await newVisitor("Nadia", "Newhire", { phone: "703-555-0122", organization: "Acme Corp", citizenship: "US" });
  r = await desk.post("/api/checkins", { visitorId: nadia.id, siteId: harbor.id, hostId: host.id, purpose: "Interview", idType: "Passport" });
  const checkedIn = (await admin.get(`/api/visitors/${nadia.id}`)).data.visits[0];
  r = await manager.post(`/api/visitors/${nadia.id}/to-person`, { person: { firstName: "Nadia", lastName: "Newhire", companyId: acme.id } });
  check("http: not while they are checked in", checkedIn && r.status === 409 && /Check them out first/.test(r.data.error) && (await admin.get("/api/people?q=Newhire")).data.total === 0);
  await desk.post(`/api/visits/${checkedIn.id}/checkout`);
  r = await manager.post(`/api/visitors/${nadia.id}/to-person`, { person: { firstName: "Nadia", lastName: "Newhire" } });
  check("http: someone new needs a company; nothing is left behind by a refusal", r.status === 400 && (await admin.get("/api/people?q=Newhire")).data.total === 0 && (await admin.get(`/api/visitors/${nadia.id}`)).data.moved === undefined);
  check("http: a clearance can't be slipped in", (await manager.post(`/api/visitors/${nadia.id}/to-person`, { person: { firstName: "Nadia", lastName: "Newhire", companyId: acme.id, clearanceLevel: L.TS.id } })).status === 403);
  r = await manager.post(`/api/visitors/${nadia.id}/to-person`, { person: { firstName: "Nadia", lastName: "Newhire", companyId: acme.id, mobile: "703-555-0122", jobTitle: "Engineer" } });
  const nadiaId = r.data.personId;
  check("http: moved to People as someone new", r.status === 200 && (await admin.get(`/api/people/${nadiaId}`)).data.person.jobTitle === "Engineer" && r.data.requested === false);
  const badge = (await security.post("/api/badges", { number: "T-1", type: "tenant" })).data.badge;
  check("http: and can be given a tenant badge", (await manager.post(`/api/badges/${badge.id}/assign`, { kind: "person", holderId: nadiaId })).status === 200);
  check("http: gone from Visitors, their visit still in the log", !(await admin.get("/api/visitors?q=Newhire")).data.total && (await admin.get("/api/visits?q=Newhire")).data.total === 1);
  r = await desk.get(`/api/people/${nadiaId}/visits`);
  check("http: their page in People shows the visit from before", r.status === 200 && r.data.records[0].id === nadia.id && r.data.visits.length === 1 && r.data.visitCount === 1);
  check("http: someone never a visitor has none", (await desk.get(`/api/people/${host.id}/visits`)).data.records.length === 0);
  r = await manager.post(`/api/visitors/${nadia.id}/separate`);
  check("http: put back in Visitors; the person stays", r.status === 200 && (await admin.get("/api/visitors?q=Newhire")).data.total === 1 && (await admin.get(`/api/people/${nadiaId}`)).status === 200);

  // Someone who is both Security and a manager carries the clearance.
  const cal = await newVisitor("Cal", "Cleared");
  await security.post("/api/clearance/validate", { kind: "visitor", id: cal.id, levelId: L.Secret.id });
  r = await secmanager.post(`/api/visitors/${cal.id}/to-person`, { person: { firstName: "Cal", lastName: "Cleared", companyId: acme.id } });
  check("http: moved by Security, a validated clearance goes along", r.data.clearance === "carry" && r.data.requested === false && (await security.get(`/api/people/${r.data.personId}`)).data.person.clearanceLevel === L.Secret.id);

  // Site limits.
  const far = (await admin.post("/api/people", { firstName: "Faye", lastName: "Away", companyId: riverCo.id })).data.person;
  const fayeV = await newVisitor("Faye", "Away");
  const farV = (await admin.post("/api/visitors", { firstName: "Hana", lastName: "Host", links: [{ companyId: riverCo.id }] })).data.visitor;
  check("sites: an account limited to a site compares only whom it sees", (await admin.get("/api/duplicates")).data.pairs.length === 2 && (await harborManager.get("/api/duplicates")).data.pairs.length === 0);
  check("sites: and can't merge with, or mark, anyone elsewhere", (await harborManager.post(`/api/visitors/${fayeV.id}/to-person`, { personId: far.id })).status === 404 && (await harborManager.post(`/api/visitors/${farV.id}/to-person`, { personId: host.id })).status === 404
    && (await harborManager.post("/api/duplicates/different", { visitorId: fayeV.id, personId: far.id })).status === 404 && (await harborManager.get(`/api/people/${far.id}/visits`)).status === 404);
  // Every id given wrong is refused, not taken as someone new.
  check("http: a bad person to merge into isn't taken as someone new", (await manager.post(`/api/visitors/${fayeV.id}/to-person`, { personId: "x", person: { firstName: "Faye", lastName: "Away", companyId: acme.id } })).status === 400);

  server.kill();
  await new Promise((r2) => setTimeout(r2, 300));
  fs.rmSync(dataDir, { recursive: true, force: true });
}

async function main() {
  inProcess();
  await overHttp();
}

main().catch((error) => {
  check("ran without throwing", false, error.stack || error.message);
}).finally(() => {
  if (server && server.exitCode === null) server.kill();
  process.exit(report() ? 0 : 1);
});

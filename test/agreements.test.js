/**
 * Agreements other than leases, over HTTP: a facilities use agreement for a room rented by the
 * hour (its hours and amount, one company in a room at a time, the charge it is billed by and
 * how that follows it until invoiced), any other agreement and its dates, the documents kept
 * with either, who sees and keeps them, and that each follows the caller's sites.
 */
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createChecker } = require("./helpers/assert");
const { timeWords } = require("../agreements");

const { check, report } = createChecker("Agreements and room rentals");
const PORT = Number(process.env.TEST_AGREEMENTS_PORT) || 3975;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ivm-agreements-"));
const password = () => crypto.randomBytes(12).toString("base64url");
const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

function client() {
  const jar = {};
  let csrf = null;
  const cookies = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
  async function call(method, url, body, { raw = false } = {}) {
    const h = {};
    if (body !== undefined) h["content-type"] = "application/json";
    if (csrf && method !== "GET") h["x-csrf-token"] = csrf;
    if (cookies()) h.cookie = cookies();
    const res = await fetch(BASE + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const i = pair.indexOf("=");
      jar[pair.slice(0, i)] = pair.slice(i + 1);
    }
    if (raw) return { status: res.status, text: await res.text(), headers: res.headers };
    const data = await res.json().catch(() => ({}));
    if (data.csrfToken) csrf = data.csrfToken;
    return { status: res.status, data };
  }
  return {
    get: (u) => call("GET", u), post: (u, b = {}) => call("POST", u, b), put: (u, b = {}) => call("PUT", u, b), del: (u) => call("DELETE", u),
    raw: (u) => call("GET", u, undefined, { raw: true }),
    upload: async (u, bytes) => {
      const res = await fetch(BASE + u, { method: "POST", headers: { "content-type": "application/octet-stream", ...(csrf ? { "x-csrf-token": csrf } : {}), cookie: cookies() }, body: bytes });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    }
  };
}

async function waitFor(fn) {
  for (let i = 0; i < 80; i += 1) {
    try { if (await fn()) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

let server;

async function main() {
  check("times: in words", timeWords("09:00") === "9:00 am" && timeWords("13:30") === "1:30 pm" && timeWords("00:05") === "12:05 am" && timeWords("12:00") === "12:00 pm" && timeWords("25:00") === "");

  server = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), KIOSK_PORT: "", DATA_DIR, DB_KEY: crypto.randomBytes(32).toString("hex"), DB_KEY_FILE: "", LOGIN_RATE_LIMIT: "0", ENTRA_TENANT_ID: "", ENTRA_CLIENT_ID: "", TZ: "UTC" },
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
  await admin.put(`/api/sites/${harbor.id}`, { timeZone: "UTC" });
  const river = (await admin.post("/api/sites", { name: "River Works" })).data.site;
  const mk = async (name, site = harbor) => (await admin.post("/api/companies", { name, sites: [{ siteId: site.id }] })).data.company;
  const northwind = await mk("Northwind Labs");
  const contoso = await mk("Contoso Legal");
  const tailspin = await mk("Tailspin", river);
  const pw = { mel: password(), cora: password(), fin: password(), vic: password(), desk: password(), harborMel: password() };
  for (const [username, roles] of [["mel", ["manager"]], ["cora", ["contracts"]], ["fin", ["finance"]], ["vic", ["viewer"]], ["desk", ["frontdesk"]]]) await admin.post("/api/users", { username, password: pw[username], roles });
  await admin.post("/api/users", { username: "harborMel", password: pw.harborMel, role: "manager", sites: [harbor.id] });
  const as = async (u) => { const c = client(); await c.post("/api/auth/login", { username: u, password: pw[u] }); return c; };
  const mel = await as("mel");
  const cora = await as("cora");
  const fin = await as("fin");
  const vic = await as("vic");
  const desk = await as("desk");
  const harborMel = await as("harborMel");

  const kinds = (await mel.get("/api/facilities/room-kinds")).data;
  const shared = (await mel.post("/api/facilities/room-types", { name: "Meeting space", color: "#336699", assignable: false })).data;
  const sharedTypeId = (shared.roomType || shared.type || (await mel.get("/api/facilities/room-kinds")).data.types.find((t) => t.name === "Meeting space")).id;
  const floor = (await mel.post("/api/floors", { siteId: harbor.id, name: "Level 2" })).data.floor;
  const riverFloor = (await mel.post("/api/floors", { siteId: river.id, name: "Level 1" })).data.floor;
  const room = async (name, f = floor, extra = {}) => (await mel.post("/api/offices", { floorId: f.id, name, sqft: 300, ...extra })).data.office;
  const confA = await room("Conference A", floor, { roomTypeId: sharedTypeId });
  const confB = await room("Annex Room", floor, { roomTypeId: sharedTypeId });
  const suite = await room("Suite 210");
  const riverRoom = await room("River Boardroom", riverFloor, { roomTypeId: sharedTypeId });
  check("setup: rooms and a type that isn't assigned to companies", Boolean(kinds) && confA?.id && confB?.id && suite?.id && riverRoom?.id && confA.assignable === false, JSON.stringify(shared));

  // --- who reaches them --------------------------------------------------------------------------------
  const access = async (c) => (await c.get("/api/config")).data.access;
  check("access: those who change leases, and Contracts, keep agreements", (await access(mel)).editAgreements === true && (await access(cora)).editAgreements === true
    && (await access(fin)).editAgreements === false && (await access(vic)).editAgreements === false && (await access(desk)).editAgreements === false);
  check("access: front desk sees none of it", (await desk.get("/api/agreements")).status === 403 && (await desk.get("/api/agreements/rooms")).status === 403);
  check("access: Finance sees them, a viewer who doesn't see leases doesn't", (await fin.get("/api/agreements")).status === 200 && (await vic.get("/api/agreements")).status === 403);
  const day = inDays(10);
  const rental = { kind: "rental", companyId: northwind.id, officeId: confA.id, date: day, startTime: "09:00", endTime: "11:30", hourlyRate: 80, reference: "FUA-1" };
  check("access: but don't add one", (await fin.post("/api/agreements", rental)).status === 403 && (await vic.post("/api/agreements", rental)).status === 403);

  // --- the rooms to choose from ------------------------------------------------------------------------
  let r = await cora.get("/api/agreements/rooms");
  check("rooms: every room at the caller's sites, the shared ones first", r.status === 200 && r.data.rooms.length === 4 && r.data.rooms.slice(0, 3).every((x) => x.shared) && r.data.rooms[3].name === "Suite 210" && r.data.rooms[3].shared === false, JSON.stringify(r.data.rooms));
  check("rooms: no more than says which is which", Object.keys(r.data.rooms[0]).sort().join() === "floorName,id,name,shared,siteId,siteName,type");
  check("rooms: only those at a limited account's sites", (await harborMel.get("/api/agreements/rooms")).data.rooms.map((x) => x.name).join() === "Annex Room,Conference A,Suite 210");

  // --- a room rented by the hour -----------------------------------------------------------------------
  r = await cora.post("/api/agreements", rental);
  let fua = r.data.agreement;
  check("rental: Contracts adds one", r.status === 200 && fua.kind === "rental" && fua.title === "Facilities Use Agreement" && fua.reference === "FUA-1" && fua.companyName === "Northwind Labs" && fua.room.name === "Conference A" && fua.room.siteId === harbor.id, JSON.stringify(r.data));
  check("rental: its hours and amount", fua.hours === 2.5 && fua.hourlyRate === 80 && fua.amount === 200 && fua.startDate === day && fua.endDate === day && fua.startTime === "09:00" && fua.endTime === "11:30");
  check("rental: not signed until it has a signed date", fua.status === "unsigned" && fua.signedDate === null && fua.charge === null);
  check("rental: the audit log says what was rented", (await admin.get("/api/audit?action=agreement.add")).data.entries.some((e) => /Conference A on .*9:00 am to 11:30 am, 2.5 hours at \$80 = \$200; not signed/.test(e.detail || "")));
  r = await cora.put(`/api/agreements/${fua.id}`, { signedDate: inDays(-1) });
  check("rental: signed, it is upcoming", r.status === 200 && r.data.agreement.status === "upcoming" && r.data.agreement.signedDate === inDays(-1) && r.data.agreement.hours === 2.5);
  check("rental: needs its room, day, times and rate", (await mel.post("/api/agreements", { ...rental, officeId: null })).status === 400 && (await mel.post("/api/agreements", { ...rental, date: "" })).status === 400
    && (await mel.post("/api/agreements", { ...rental, startTime: "9am" })).status === 400 && (await mel.post("/api/agreements", { ...rental, hourlyRate: "" })).status === 400 && (await mel.post("/api/agreements", { ...rental, hourlyRate: -5 })).status === 400);
  check("rental: ends after it starts", (await mel.post("/api/agreements", { ...rental, officeId: confB.id, startTime: "11:00", endTime: "11:00" })).status === 400);
  check("rental: a company is chosen, and a kind", (await mel.post("/api/agreements", { ...rental, companyId: "" })).status === 400 && (await mel.post("/api/agreements", { ...rental, kind: "sublease", officeId: confB.id })).status === 400);

  // One company in a room at a time.
  r = await mel.post("/api/agreements", { ...rental, companyId: contoso.id, startTime: "11:00", endTime: "12:00" });
  check("clash: the same room at an overlapping time is refused, and says who has it", r.status === 409 && /Conference A is already rented then: 9:00 am to 11:30 am, by Northwind Labs/.test(r.data.error || ""), JSON.stringify(r.data));
  r = await mel.post("/api/agreements", { ...rental, companyId: contoso.id, startTime: "11:30", endTime: "13:00", hourlyRate: 0, signedDate: inDays(0) });
  const after = r.data.agreement;
  check("clash: straight after is fine", r.status === 200 && after.hours === 1.5 && after.amount === 0);
  check("clash: so is another room at the same time, or another day", (await mel.post("/api/agreements", { ...rental, companyId: contoso.id, officeId: confB.id })).status === 200
    && (await mel.post("/api/agreements", { ...rental, companyId: contoso.id, date: inDays(11) })).status === 200);
  check("clash: moving one onto another is refused too", (await mel.put(`/api/agreements/${after.id}`, { startTime: "10:00" })).status === 409 && (await mel.put(`/api/agreements/${after.id}`, { endTime: "14:00" })).status === 200);

  // --- its charge --------------------------------------------------------------------------------------
  check("charge: logged by those who log charges, not by Contracts or a viewer", (await cora.post(`/api/agreements/${fua.id}/charge`)).status === 403 && (await vic.post(`/api/agreements/${fua.id}/charge`)).status === 403);
  check("charge: nothing to bill at $0 an hour", (await mel.post(`/api/agreements/${after.id}/charge`)).status === 400);
  r = await mel.post(`/api/agreements/${fua.id}/charge`);
  fua = r.data.agreement;
  check("charge: a manager logs it", r.status === 200 && fua.charge && fua.charge.amount === 200 && fua.charge.billed === false);
  let charge = (await fin.get(`/api/charges?companyId=${northwind.id}`)).data.charges.find((c) => c.id === fua.charge.id);
  check("charge: on the Charges page, hours at the hourly rate on the day", charge && charge.quantity === 2.5 && charge.unit === "hour" && charge.rate === 80 && charge.amount === 200 && charge.date === day
    && charge.description === "Conference A, 9:00 am to 11:30 am (Facilities Use Agreement FUA-1)", JSON.stringify(charge));
  check("charge: only once", (await mel.post(`/api/agreements/${fua.id}/charge`)).status === 409);
  r = await cora.put(`/api/agreements/${fua.id}`, { endTime: "12:00", hourlyRate: 90 });
  check("charge: it follows the agreement while it isn't invoiced", r.status === 409, JSON.stringify(r.data));
  // The 11:30 to 14:00 rental is in the way of a later end; an earlier start isn't.
  r = await cora.put(`/api/agreements/${fua.id}`, { startTime: "08:30", hourlyRate: 90 });
  charge = (await fin.get(`/api/charges?companyId=${northwind.id}`)).data.charges.find((c) => c.id === fua.charge.id);
  check("charge: hours and rate changed, the charge with them", r.status === 200 && r.data.agreement.hours === 3 && r.data.agreement.amount === 270 && r.data.agreement.charge.amount === 270 && charge.quantity === 3 && charge.rate === 90 && charge.amount === 270
    && /8:30 am to 11:30 am/.test(charge.description));
  r = await fin.del(`/api/agreements/${fua.id}/charge`);
  check("charge: Finance takes it away again", r.status === 200 && r.data.agreement.charge === null && !(await fin.get(`/api/charges?companyId=${northwind.id}`)).data.charges.length);
  fua = (await fin.post(`/api/agreements/${fua.id}/charge`)).data.agreement;
  await fin.del(`/api/charges/${fua.charge.id}`);
  check("charge: deleted on the Charges page, the rental is not billed again", (await mel.get(`/api/agreements/${fua.id}`)).data.agreement.charge === null);
  fua = (await fin.post(`/api/agreements/${fua.id}/charge`)).data.agreement;
  const invoice = (await fin.post("/api/invoices", { companyId: northwind.id })).data.invoice;
  r = await fin.post(`/api/invoices/${invoice.id}/lines`, { chargeId: fua.charge.id });
  fua = (await mel.get(`/api/agreements/${fua.id}`)).data.agreement;
  check("invoiced: the agreement says so", r.status === 200 && fua.charge.billed === true && fua.charge.invoiceId === invoice.id);
  r = await mel.put(`/api/agreements/${fua.id}`, { hourlyRate: 100 });
  check("invoiced: what was rented stays as billed", r.status === 409 && /on invoice/.test(r.data.error || "") && (await mel.put(`/api/agreements/${fua.id}`, { date: inDays(12) })).status === 409);
  check("invoiced: its notes, reference and signed date still change", (await mel.put(`/api/agreements/${fua.id}`, { notes: "Paid at the desk.", reference: "FUA-1A" })).data.agreement.notes === "Paid at the desk.");
  check("invoiced: nor is it deleted, or its charge taken away", (await mel.del(`/api/agreements/${fua.id}`)).status === 409 && (await fin.del(`/api/agreements/${fua.id}/charge`)).status === 409);

  // --- a minimum number of hours charged ---------------------------------------------------------------
  r = await mel.post("/api/agreements", { ...rental, companyId: contoso.id, date: inDays(30), startTime: "14:00", endTime: "15:00", minHours: 2, reference: "FUA-MIN" });
  let least = r.data.agreement;
  check("minimum: a shorter rental is still made, and charged for the minimum", r.status === 200 && least.hours === 1 && least.minHours === 2 && least.billedHours === 2 && least.amount === 160, JSON.stringify(r.data));
  check("minimum: the audit log says so", (await admin.get("/api/audit?action=agreement.add")).data.entries.some((e) => /, 1 hour charged as the 2-hour minimum at \$80 = \$160/.test(e.detail || "")));
  least = (await mel.post(`/api/agreements/${least.id}/charge`)).data.agreement;
  let leastCharge = (await fin.get(`/api/charges?companyId=${contoso.id}`)).data.charges.find((c) => c.id === least.charge.id);
  check("minimum: its charge is for the minimum, and says so", leastCharge.quantity === 2 && leastCharge.rate === 80 && leastCharge.amount === 160 && leastCharge.description === "Conference A, 2:00 pm to 3:00 pm (Facilities Use Agreement FUA-MIN, 2-hour minimum)", JSON.stringify(leastCharge));
  r = await cora.put(`/api/agreements/${least.id}`, { endTime: "17:30" });
  leastCharge = (await fin.get(`/api/charges?companyId=${contoso.id}`)).data.charges.find((c) => c.id === least.charge.id);
  check("minimum: a longer rental is charged for its own hours", r.data.agreement.hours === 3.5 && r.data.agreement.billedHours === 3.5 && r.data.agreement.amount === 280 && leastCharge.quantity === 3.5 && !/minimum/.test(leastCharge.description));
  r = await cora.put(`/api/agreements/${least.id}`, { minHours: 4.5 });
  leastCharge = (await fin.get(`/api/charges?companyId=${contoso.id}`)).data.charges.find((c) => c.id === least.charge.id);
  check("minimum: changed, the charge follows it", r.status === 200 && r.data.agreement.billedHours === 4.5 && r.data.agreement.amount === 360 && leastCharge.quantity === 4.5 && leastCharge.amount === 360 && /4\.5-hour minimum/.test(leastCharge.description));
  r = await cora.put(`/api/agreements/${least.id}`, { minHours: null });
  check("minimum: taken away, it is charged for its hours again", r.data.agreement.minHours === null && r.data.agreement.billedHours === 3.5 && r.data.agreement.charge.amount === 280);
  check("minimum: above 0 and no more than a day", (await cora.put(`/api/agreements/${least.id}`, { minHours: 0 })).status === 400 && (await cora.put(`/api/agreements/${least.id}`, { minHours: -1 })).status === 400
    && (await cora.put(`/api/agreements/${least.id}`, { minHours: 25 })).status === 400 && (await cora.put(`/api/agreements/${least.id}`, { minHours: "two" })).status === 400);
  check("minimum: an agreement without one has none", fua.minHours === null && fua.billedHours === fua.hours);
  check("minimum: fixed once invoiced, like the rest of what was rented", (await mel.put(`/api/agreements/${fua.id}`, { minHours: 8 })).status === 409);
  await mel.del(`/api/agreements/${least.id}`);

  // --- any other agreement -----------------------------------------------------------------------------
  r = await mel.post("/api/agreements", { kind: "other", companyId: contoso.id, title: "Parking Agreement", startDate: inDays(-30), endDate: inDays(300), signedDate: inDays(-32) });
  const parking = r.data.agreement;
  check("other: with its title and dates, in force", r.status === 200 && parking.kind === "other" && parking.status === "active" && parking.room === null && parking.hours === null && parking.amount === null && parking.endDate === inDays(300));
  check("other: needs a title and a start", (await mel.post("/api/agreements", { kind: "other", companyId: contoso.id, startDate: inDays(1) })).status === 400 && (await mel.post("/api/agreements", { kind: "other", companyId: contoso.id, title: "NDA" })).status === 400);
  check("other: doesn't end before it starts", (await mel.put(`/api/agreements/${parking.id}`, { endDate: inDays(-40) })).status === 400);
  check("other: with no end date it runs on", (await mel.put(`/api/agreements/${parking.id}`, { endDate: null })).data.agreement.endDate === null && (await mel.get(`/api/agreements/${parking.id}`)).data.agreement.status === "active");
  check("other: ended once its last day has passed", (await mel.put(`/api/agreements/${parking.id}`, { endDate: inDays(-1) })).data.agreement.status === "ended");
  check("other: isn't billed by the hour", (await mel.post(`/api/agreements/${parking.id}/charge`)).status === 400);
  await mel.put(`/api/agreements/${parking.id}`, { endDate: inDays(300) });

  // --- listing -----------------------------------------------------------------------------------------
  const ids = async (c, query = "") => (await c.get(`/api/agreements${query}`)).data.agreements.map((a) => a.id);
  const all = (await mel.get("/api/agreements")).data.agreements;
  check("list: all of them, those to come soonest first", all.length === 5 && all[0].id === fua.id && all[all.length - 1].id === parking.id, all.map((a) => `${a.id}:${a.startDate}`).join());
  check("list: by kind", (await ids(mel, "?kind=rental")).length === 4 && (await ids(mel, "?kind=other")).join() === String(parking.id));
  check("list: by company", (await ids(mel, `?companyId=${northwind.id}`)).join() === String(fua.id));
  check("list: by words in the company, title, reference or room", (await ids(mel, "?q=fua-1a")).join() === String(fua.id) && (await ids(mel, "?q=parking")).join() === String(parking.id) && (await ids(mel, "?q=annex")).length === 1);
  check("list: those not signed, and rentals not billed", (await ids(mel, "?status=unsigned")).length === 2 && (await ids(mel, "?status=unbilled")).length === 2);

  // --- Home: the rentals coming up ---------------------------------------------------------------------
  const soon = (await mel.post("/api/agreements", { ...rental, companyId: contoso.id, date: inDays(0), startTime: "15:00", endTime: "16:00", reference: "FUA-TODAY" })).data.agreement;
  const far = (await mel.post("/api/agreements", { ...rental, companyId: contoso.id, date: inDays(31), reference: "FUA-FAR" })).data.agreement;
  const gone = (await mel.post("/api/agreements", { ...rental, companyId: contoso.id, date: inDays(-1), reference: "FUA-GONE" })).data.agreement;
  r = await cora.get("/api/agreements/upcoming");
  const upcoming = r.data.agreements;
  check("home: rentals today and in the next 30 days, soonest first", r.status === 200 && upcoming[0].id === soon.id && upcoming.every((a, i) => a.kind === "rental" && (i === 0 || `${upcoming[i - 1].startDate} ${upcoming[i - 1].startTime}` <= `${a.startDate} ${a.startTime}`))
    && upcoming.some((a) => a.id === fua.id) && !upcoming.some((a) => a.id === far.id || a.id === gone.id || a.id === parking.id), upcoming.map((a) => `${a.id}:${a.startDate}`).join());
  check("home: for those who see leases only", (await fin.get("/api/agreements/upcoming")).status === 200 && (await vic.get("/api/agreements/upcoming")).status === 403 && (await desk.get("/api/agreements/upcoming")).status === 403);
  check("home: at the site chosen", (await mel.get(`/api/agreements/upcoming?site=${harbor.id}`)).data.agreements.length === upcoming.length && (await mel.get(`/api/agreements/upcoming?site=${river.id}`)).data.agreements.length === 0
    && (await harborMel.get(`/api/agreements/upcoming?site=${river.id}`)).status === 403);
  const prefsOf = async (c) => (await c.get("/api/me/prefs")).data;
  check("home: Managers and Contracts start with the panel; Finance can add it; a viewer and front desk aren't offered it", (await prefsOf(mel)).dashboard.includes("roomRentals") && (await prefsOf(cora)).dashboard.includes("roomRentals")
    && (await prefsOf(fin)).available.includes("roomRentals") && !(await prefsOf(fin)).dashboard.includes("roomRentals") && !(await prefsOf(vic)).available.includes("roomRentals") && !(await prefsOf(desk)).available.includes("roomRentals"));
  for (const a of [soon, far, gone]) await mel.del(`/api/agreements/${a.id}`);

  // --- its documents -----------------------------------------------------------------------------------
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n", "latin1");
  check("documents: not added by Finance or a viewer", (await fin.upload(`/api/agreements/${fua.id}/documents?name=signed.pdf`, pdf)).status === 403 && (await vic.upload(`/api/agreements/${fua.id}/documents?name=signed.pdf`, pdf)).status === 403);
  r = await cora.upload(`/api/agreements/${fua.id}/documents?name=signed.pdf&description=Signed+copy`, pdf);
  const doc = r.data.document;
  check("documents: Contracts adds the signed copy", r.status === 200 && doc.name === "signed.pdf" && doc.type === "application/pdf" && doc.description === "Signed copy" && doc.size === pdf.length);
  check("documents: only the kinds of file taken", (await cora.upload(`/api/agreements/${fua.id}/documents?name=page.html`, Buffer.from("<html></html>"))).status === 400 && (await cora.upload(`/api/agreements/${fua.id}/documents?name=empty.pdf`, Buffer.alloc(0))).status === 400);
  check("documents: listed with the agreement", (await fin.get(`/api/agreements/${fua.id}`)).data.agreement.documents.map((d) => d.name).join() === "signed.pdf");
  r = await fin.raw(`/api/agreement-documents/${doc.ref}`);
  check("documents: it comes back as it went in, and as nothing else", r.status === 200 && r.headers.get("content-type") === "application/pdf" && r.text.startsWith("%PDF-") && r.headers.get("x-content-type-options") === "nosniff" && /no-store/.test(r.headers.get("cache-control")));
  check("documents: opening one is in the audit log", (await admin.get("/api/audit?action=agreement.document_open")).data.entries.some((e) => /signed\.pdf/.test(e.detail || "")));
  check("documents: not for front desk, nor by a made-up address", (await desk.raw(`/api/agreement-documents/${doc.ref}`)).status === 403 && (await vic.raw(`/api/agreement-documents/${doc.ref}`)).status === 403 && (await fin.raw("/api/agreement-documents/nosuchref")).status === 404);
  check("documents: removed by those who keep agreements only", (await fin.del(`/api/agreement-documents/${doc.id}`)).status === 403 && (await cora.del(`/api/agreement-documents/${doc.id}`)).status === 200
    && (await fin.raw(`/api/agreement-documents/${doc.ref}`)).status === 404 && (await fin.get(`/api/agreements/${fua.id}`)).data.agreement.documents.length === 0);

  // --- sites -------------------------------------------------------------------------------------------
  r = await mel.post("/api/agreements", { ...rental, companyId: tailspin.id, officeId: riverRoom.id, signedDate: inDays(0) });
  const riverRental = r.data.agreement;
  check("sites: a rental at another site", r.status === 200 && riverRental.room.siteName === "River Works");
  check("sites: not seen by an account limited to its own", !(await ids(harborMel)).includes(riverRental.id) && (await harborMel.get(`/api/agreements/${riverRental.id}`)).status === 404 && (await harborMel.put(`/api/agreements/${riverRental.id}`, { notes: "x" })).status === 404);
  check("sites: nor made for a company or a room elsewhere", (await harborMel.post("/api/agreements", { ...rental, companyId: tailspin.id, officeId: confB.id, date: inDays(20) })).status === 404
    && (await harborMel.post("/api/agreements", { ...rental, officeId: riverRoom.id, date: inDays(20) })).status === 400);
  const riverDoc = (await mel.upload(`/api/agreements/${riverRental.id}/documents?name=river.pdf`, pdf)).data.document;
  check("sites: nor its documents opened", (await harborMel.raw(`/api/agreement-documents/${riverDoc.ref}`)).status === 404 && (await harborMel.del(`/api/agreement-documents/${riverDoc.id}`)).status === 404);

  // --- deleting ----------------------------------------------------------------------------------------
  check("delete: not by Finance", (await fin.del(`/api/agreements/${riverRental.id}`)).status === 403);
  const billed = (await mel.post(`/api/agreements/${riverRental.id}/charge`)).data.agreement;
  r = await mel.del(`/api/agreements/${riverRental.id}`);
  check("delete: with its documents, and its charge when no invoice holds it", r.status === 200 && (await mel.get(`/api/agreements/${riverRental.id}`)).status === 404 && (await mel.raw(`/api/agreement-documents/${riverDoc.ref}`)).status === 404
    && !(await fin.get(`/api/charges?companyId=${tailspin.id}`)).data.charges.some((c) => c.id === billed.charge.id));
  check("delete: the audit log says the charge went with it", (await admin.get("/api/audit?action=agreement.remove")).data.entries.some((e) => /its charge deleted with it/.test(e.detail || "")));

  // A room taken off the plan, or a company marked inactive: the agreement stays.
  await mel.del(`/api/offices/${confB.id}`);
  const orphan = (await mel.get("/api/agreements?q=annex")).data.agreements[0];
  check("kept: a rental keeps the name of a room no longer on the plan", orphan && orphan.room.id === null && orphan.room.name === "Annex Room");
  await admin.put(`/api/companies/${contoso.id}`, { active: false });
  check("kept: and stays when its company is marked inactive", (await mel.get(`/api/agreements/${parking.id}`)).data.agreement.companyActive === false);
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

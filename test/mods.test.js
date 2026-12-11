/**
 * MODs: the section templates; a draft built from sections and a pricing block, and what it
 * says against its lease (the wording, the rent before and after, what it covers); its number;
 * sending it for review, each party's approval, a change during review, and sending it back;
 * its PDF from the document template; its signing (sent, the signed copies) and applying it to
 * its lease, with the rent before and after to the cent; and who may do what.
 */
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createChecker } = require("./helpers/assert");
const zlib = require("zlib");
const { fill, DEFAULT_TEMPLATES } = require("../mods");
const { buildModPdf, readLogo, wrap, widthOf, DEFAULT_DOCUMENT } = require("../mod-pdf");
const { pdfText } = require("../pdf-text");
const { roundMoney } = require("../rent-terms");

const { check, report } = createChecker("MODs");
const PORT = Number(process.env.TEST_MODS_PORT) || 3978;
const BASE = `http://127.0.0.1:${PORT}`;
const password = () => crypto.randomBytes(12).toString("base64url");
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const day = (date, n) => iso(Date.parse(`${date}T00:00:00Z`) + n * 86400000);
const long = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

function wordingTests() {
  const known = ["room", "from date", "company"];
  check("wording: places are filled in", fill("Add Office {room} for {company}.", { room: "204", company: "Acme" }, known).text === "Add Office 204 for Acme.");
  check("wording: one with nothing yet shows as its name", fill("Add Office {room} from { From Date }.", { room: "204" }, known).text === "Add Office 204 from (from date).");
  const odd = fill("Add {suite} and {room}.", { room: "204" }, known);
  check("wording: a place this kind doesn't have is left, and named", odd.text === "Add {suite} and 204." && odd.unknown.join() === "suite");
  check("wording: the ones the app starts with name only places their kind has", DEFAULT_TEMPLATES.length === 7 && DEFAULT_TEMPLATES.filter((t) => t.kind === "rent").length === 2);
}

/** A small PNG: `color` 6 is colour with transparency, 2 colour alone. */
function png(color = 6, size = 4) {
  const chunk = (type, body) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, "latin1"), body])) >>> 0);
    return Buffer.concat([head, Buffer.from(type, "latin1"), body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = color;
  const channels = color === 6 ? 4 : 3;
  const rows = Buffer.alloc(size * (1 + size * channels));
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size * channels; x += 1) rows[y * (1 + size * channels) + 1 + x] = (x * 37 + y * 11) & 255;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

function pdfTests() {
  const document = { landlord: "Harbor Point Properties, LLC", agreement: "Office Lease Agreement", signerName: "Pat Example", signerTitle: "Director of Contracts", footer: "1 Harbor Way, Port City" };
  const language = ["Update Clause 2. Term (A) expiration date from December 31, 2026 to December 31, 2027.", "Update Clause 1. Demised Premises (A) to add Office 305."];
  const made = buildModPdf({ document, number: "2", tenant: "Acme", lease: "L-100", language });
  const raw = made.toString("latin1");
  const texts = pdfText(made)[0].items.map((i) => i.text);
  check("pdf: the heading, the MOD's lines numbered, and the lines around them", ["MODIFICATION 2", "TO", "Office Lease Agreement", "BETWEEN", "Harbor Point Properties, LLC", "AND", "Acme", "The purpose of this modification is to:", "1.", language[1], "2.",
    "All other terms and conditions will remain the same.", "1 Harbor Way, Port City"].every((t) => texts.includes(t)) && texts.some((t) => t.startsWith("IN WITNESS WHEREOF, the parties have executed Modification 2")), JSON.stringify(texts));
  check("pdf: a signature block for each party, the landlord's signer printed", texts.filter((t) => t === "By:").length === 2 && texts.filter((t) => t === "Date:").length === 2 && texts.includes("Pat Example") && texts.includes("Director of Contracts"));
  const names = [...raw.matchAll(/\/T \(([^)]*)\)/g)].map((x) => x[1]);
  check("pdf: fields to sign and fill in: a signature each, the tenant's name and title, and the dates", (raw.match(/\/FT \/Sig/g) || []).length === 2 && names.join() === "Landlord signature,Landlord date,Tenant signature,Tenant name,Tenant title,Tenant date" && raw.includes("/AcroForm"), names.join());
  const xref = Number(/startxref\n(\d+)/.exec(raw)[1]);
  const offsets = [...raw.slice(xref).matchAll(/(\d{10}) 00000 n /g)].map((x) => Number(x[1]));
  check("pdf: every object is where the file's table says", raw.startsWith("%PDF-1.7") && raw.slice(xref, xref + 4) === "xref" && offsets.length > 8 && offsets.every((o, i) => raw.slice(o, o + `${i + 1} 0 obj`.length) === `${i + 1} 0 obj`));
  const draft = buildModPdf({ document, number: "2", tenant: "Acme", language, draft: true }).toString("latin1");
  check("pdf: a draft is marked, and has no fields", draft.includes("(DRAFT)") && !draft.includes("/AcroForm") && !raw.includes("(DRAFT)"));
  const long = buildModPdf({ document: { ...document, listStyle: "bullets", typeface: "sans" }, number: "9", tenant: "Acme", language: Array.from({ length: 40 }, (_, i) => `Section ${i + 1} changes a clause of the agreement, in words long enough to run on to a second line of the page when they are set.`) });
  const pages = pdfText(long);
  check("pdf: a long MOD runs on to more pages, numbered, its signatures kept together", pages.length >= 2 && pages[0].items.some((i) => i.text === `Page 1 of ${pages.length}`) && pages.at(-1).items.filter((i) => i.text === "By:").length === 2 && long.toString("latin1").includes("/BaseFont /Helvetica-Bold"));
  check("pdf: lines are wrapped to the width, and a word too long for a line is broken", wrap("one two three four five six seven", "Helvetica", 10, 60).every((l) => widthOf(l, "Helvetica", 10) <= 60) && wrap("x".repeat(200), "Times-Roman", 11, 100).length > 5
    && Math.abs(widthOf("MODIFICATION", "Times-Bold", 12) - 12 * (944 + 778 + 722 + 389 + 611 + 389 + 722 + 722 + 667 + 389 + 778 + 722) / 1000) < 0.001);
  check("pdf: names beyond plain letters keep theirs, or a question mark", pdfText(buildModPdf({ number: "1", tenant: "Café Zoë – “Søren” 中", language: ["x"] }))[0].items.some((i) => /Caf. Zo. . .S.ren. \?/.test(i.text)));
  const clear = readLogo({ type: "image/png", data: png(6) });
  const solid = readLogo({ type: "image/png", data: png(2) });
  check("logo: a PNG as it is, or with its transparency apart", solid.mask === null && /Predictor 15/.test(solid.dict) && clear.mask && clear.width === 4 && zlib.inflateSync(clear.data).length === 48 && zlib.inflateSync(clear.mask.data).length === 16);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x40, 0x03]), Buffer.alloc(12), Buffer.from([0xff, 0xd9])]);
  const photo = readLogo({ type: "image/jpeg", data: jpeg });
  check("logo: a JPEG as it is", photo.width === 64 && photo.height === 32 && /DCTDecode/.test(photo.dict) && /DeviceRGB/.test(photo.dict));
  let refused = null;
  try { readLogo({ type: "image/png", data: Buffer.concat([png(2).subarray(0, 40), Buffer.alloc(8)]) }); } catch (error) { refused = error; }
  check("logo: one that can't be read is refused, saying so", refused?.status === 400 && /can't be read/.test(refused.message));
  // A bit depth PNG doesn't have (0 here): working through its pixels used never to end.
  const depthless = png(6);
  depthless[24] = 0;
  let noDepth = null;
  try { readLogo({ type: "image/png", data: depthless }); } catch (error) { noDepth = error; }
  check("logo: a PNG with a bit depth the format doesn't have is refused", noDepth?.status === 400 && /can't be read/.test(noDepth.message));
  check("pdf: one very long unbroken word is wrapped without delay", (() => { const t = Date.now(); const out = wrap("W".repeat(4000), "Times-Roman", 11, 468); return Date.now() - t < 1500 && out.length > 50 && out.every((l) => widthOf(l, "Times-Roman", 11) <= 468) && out.join("") === "W".repeat(4000); })());
  const withLogo = buildModPdf({ document, logo: { type: "image/png", data: png(6) }, number: "2", tenant: "Acme", language }).toString("latin1");
  check("pdf: with the logo at the top", withLogo.includes("/Logo Do") && withLogo.includes("/SMask") && DEFAULT_DOCUMENT.landlord === "" && buildModPdf({ number: "1", tenant: "Acme", language }).toString("latin1").includes("(Landlord)"));
}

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
  /** The answer's bytes, for a file; `body` (bytes) is sent as a file. */
  async function raw(method, url, body) {
    const h = {};
    if (body) h["content-type"] = "application/octet-stream";
    if (csrf && method !== "GET") h["x-csrf-token"] = csrf;
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) h.cookie = cookie;
    const res = await fetch(BASE + url, { method, headers: h, body });
    const bytes = Buffer.from(await res.arrayBuffer());
    let data = {};
    try { data = JSON.parse(bytes.toString("utf8")); } catch { /* a file */ }
    return { status: res.status, type: res.headers.get("content-type"), disposition: res.headers.get("content-disposition") || "", bytes, data };
  }
  return { get: (u) => call("GET", u), post: (u, b = {}) => call("POST", u, b), put: (u, b = {}) => call("PUT", u, b), del: (u) => call("DELETE", u), raw };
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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ivm-mods-"));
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
  const pw = { cora: password(), mel: password(), vic: password(), fin: password(), dee: password() };
  // vic only reads the rooms and so the leases; dee, at the front desk, sees neither.
  const reader = (await admin.post("/api/roles", { name: "Leasing reader", facilities: "read" })).data.role;
  for (const [username, roles] of [["cora", ["contracts"]], ["mel", ["manager"]], ["vic", [reader.id]],["fin", ["finance"]], ["dee", ["frontdesk"]]]) await admin.post("/api/users", { username, password: pw[username], roles });
  const as = async (u) => { const c = client(); await c.post("/api/auth/login", { username: u, password: pw[u] }); return c; };
  const cora = await as("cora");
  const mel = await as("mel");
  const vic = await as("vic");
  const fin = await as("fin");
  const dee = await as("dee");
  let r;

  // A lease that began on the first of the month ten months ago, for a year, up 3% a year: its
  // anniversary, and the day a renewal's rent takes effect, is the first of the month in two months.
  const now = new Date();
  const first = (months, years = 0) => iso(Date.UTC(now.getUTCFullYear() + years, now.getUTCMonth() + months, 1));
  const start = first(-10);
  const anniversary = first(2);
  const end = day(anniversary, -1);
  const nextEnd = day(first(2, 1), -1);
  const today = iso(Date.now());
  const company = async (name) => (await admin.post("/api/companies", { name, sites: [{ siteId: site.id }] })).data.company;
  const acme = await company("Acme");
  const globex = await company("Globex");
  const floor = (await mel.post("/api/floors", { siteId: site.id, name: "Level 2" })).data.floor;
  const office = async (name, sqft, i) => (await mel.post("/api/offices", { floorId: floor.id, name, sqft, x: 0.05 + i * 0.1, y: 0.1, w: 0.08, h: 0.1 })).data.office;
  const [o201, o202, o203, o204, o205] = [await office("201", 1000, 0), await office("202", 500, 1), await office("203", 400, 2), await office("204", 600, 3), await office("205", 300, 4)];
  await mel.put(`/api/facilities/site-rates/${site.id}`, { rate: 2 });
  const lease = (await mel.post("/api/leases", { companyId: acme.id, officeIds: [o201.id, o202.id], startDate: start, endDate: end, reference: "L-100", escalationPct: 3 })).data.lease;
  check("setting up: the lease is $3,000 a month", lease.currentMonthly === 3000 && lease.endDate === end, JSON.stringify(lease).slice(0, 200));
  await mel.post(`/api/offices/${o204.id}/assignments`, { companyId: globex.id, startDate: start });

  // --- section templates ----------------------------------------------------------------------------
  r = await vic.get("/api/mod-templates");
  const templates = r.data.templates;
  const tpl = (name) => templates.find((t) => t.name === name);
  check("templates: the app starts with seven, sections first and the rent lines last, for anyone who sees leases", r.status === 200 && templates.length === 7
    && templates.map((t) => t.kind).join() === "term,add_room,remove_room,commencement,text,rent,rent" && (await fin.get("/api/mod-templates")).status === 200, JSON.stringify(templates.map((t) => t.kind)));
  check("templates: each says the places its wording can have", tpl("Extend the term").places.join() === "old end date,new end date,company,lease" && tpl("Rent, at a new rate").places.includes("effective date") && tpl("Other").wording === "");
  check("templates: not for those who don't see leases", (await dee.get("/api/mod-templates")).status === 403);
  const custom = { name: "Add a storage room", kind: "add_room", wording: "Update Clause 1. Demised Premises (A) to add Storage Room {room} on {floor}, from {from date}." };
  check("templates: only those who change leases, and Contracts, make them", (await vic.post("/api/mod-templates", custom)).status === 403 && (await fin.post("/api/mod-templates", custom)).status === 403);
  r = await cora.post("/api/mod-templates", custom);
  let storage = r.data.template;
  check("templates: Contracts makes one", r.status === 200 && storage.kind === "add_room" && storage.kindName === "Adds a room", JSON.stringify(r.data));
  check("templates: a name is used once", (await mel.post("/api/mod-templates", { ...custom, wording: "x" })).status === 409);
  r = await mel.post("/api/mod-templates", { name: "Odd", kind: "term", wording: "Ends {last day}." });
  check("templates: wording can't name a place its kind doesn't have", r.status === 400 && /no \{last day\}/.test(r.data.error) && /\{new end date\}/.test(r.data.error), JSON.stringify(r.data));
  check("templates: wording is needed, but for Other; and a kind", (await mel.post("/api/mod-templates", { name: "Empty", kind: "term", wording: " " })).status === 400
    && (await mel.post("/api/mod-templates", { name: "Notes", kind: "text", wording: "" })).status === 200 && (await mel.post("/api/mod-templates", { name: "No kind", wording: "x" })).status === 400);
  r = await mel.put(`/api/mod-templates/${storage.id}`, { wording: "Update Clause 1. Demised Premises (A) to add Storage Room {room}." });
  storage = r.data.template || storage;
  check("templates: a manager changes one", r.status === 200 && r.data.template.wording.endsWith("Storage Room {room}.") && r.data.template.name === "Add a storage room");
  const notes = (await mel.get("/api/mod-templates")).data.templates.find((t) => t.name === "Notes");
  check("templates: and removes one", (await mel.del(`/api/mod-templates/${notes.id}`)).status === 200 && (await mel.get("/api/mod-templates")).data.templates.length === 8 && (await vic.del(`/api/mod-templates/${storage.id}`)).status === 403);

  // --- a draft ---------------------------------------------------------------------------------------
  const section = (name, fields, extra = {}) => { const t = tpl(name) || storage; return { templateId: t.id, kind: t.kind, name: t.name, wording: t.wording, fields, ...extra }; };
  const rentLine = (name, extra = {}) => { const t = tpl(name); return { templateId: t.id, name: t.name, wording: t.wording, ...extra }; };
  const preview = async (body, c = mel) => (await c.post(`/api/leases/${lease.id}/mods/preview`, body)).data;
  check("draft: only those who write MODs see what one would say", (await vic.post(`/api/leases/${lease.id}/mods/preview`, {})).status === 403 && (await fin.post(`/api/leases/${lease.id}/mods`, {})).status === 403
    && (await mel.post("/api/leases/99999/mods/preview", {})).status === 404);
  r = await preview({});
  check("draft: an empty one isn't ready, and the lease's first MOD is number 1", r.nextNumber === "1" && r.preview.ready === false && r.preview.problems[0].message === "Add at least one section." && r.preview.tags.join() === "other"
    && r.preview.rooms.map((x) => x.name).join() === "201,202", JSON.stringify(r));
  r = await mel.post(`/api/leases/${lease.id}/mods`, {});
  const mod = r.data.mod;
  check("draft: Create MOD starts blank, as a draft with the next number", r.status === 200 && mod.number === "1" && mod.status === "draft" && mod.sections.length === 0 && mod.pricing === null && mod.companyName === "Acme" && mod.leaseReference === "L-100" && mod.createdBy === "mel", JSON.stringify(mod).slice(0, 300));

  // An annual renewal: the term a year on, and the rent with the yearly increase from the anniversary.
  const renewal = { sections: [section("Extend the term", { endDate: nextEnd })], pricing: { effectiveDate: anniversary, mode: "rooms", rooms: {}, ...rentLine("Rent, with the annual escalation") } };
  r = await mel.put(`/api/mods/${mod.id}`, renewal);
  let m = r.data.mod;
  check("renewal: the term section says the old and new end dates", r.status === 200 && m.sections[0].text === `Update Clause 2. Term (A) expiration date from ${long(end)} to ${long(nextEnd)}.` && m.sections[0].issues.length === 0, m.sections[0]?.text);
  check("renewal: the rent line has the rent before and after the yearly increase, its rate, and the day", m.pricing.before === 3000 && m.pricing.after === 3090 && m.pricing.difference === 90
    && m.pricing.text === `Update Clause 3. Payments (B) from $3,000.00/month to $3,090.00/month to reflect the addition of the Annual Escalation Rate of 3.000%. This rate will be effective as of ${long(anniversary)}.`, m.pricing.text);
  check("renewal: each room priced as the lease has it", m.pricing.rooms.map((x) => `${x.name}:${x.basis}:${x.monthly}:${x.counted}`).join() === "201:lease:2060:true,202:lease:1030:true", JSON.stringify(m.pricing.rooms));
  check("renewal: it covers a renewal and a rate change, in a line, from the anniversary, and is ready", m.tags.join() === "renewal,rate" && m.effectiveDate === anniversary && m.ready === true && m.language.length === 2
    && /^Term to .+; Rent \$3,000\.00 to \$3,090\.00 a month$/.test(m.summary), JSON.stringify({ tags: m.tags, summary: m.summary, problems: m.problems }));
  r = await preview({ sections: [section("Extend the term", { endDate: end })] });
  check("renewal: a new end date must be after the old one", r.preview.sections[0].issues.some((x) => /must be after the lease's end/.test(x)) && r.preview.ready === false && /\(new end date\)|to /.test(r.preview.sections[0].text));
  r = await preview({ sections: [section("Extend the term", {}), section("Extend the term", { endDate: nextEnd })] });
  check("renewal: a missing date is asked for, and the term is extended once", r.preview.sections[0].issues[0] === "Give the new end date." && r.preview.sections[0].text.endsWith("to (new end date).") && r.preview.sections[1].issues.some((x) => /once/.test(x)));
  r = await preview({ sections: [section("Extend the term", { endDate: day(nextEnd, 60) })] });
  check("renewal: a short one with no rent line covers a renewal only", r.preview.tags.join() === "renewal" && r.preview.pricing === null && r.preview.ready === true && r.preview.effectiveDate === anniversary);

  // --- the number ------------------------------------------------------------------------------------
  r = await cora.put(`/api/mods/${mod.id}`, { number: "3A" });
  check("number: Contracts gives it another, and what it holds stays", r.status === 200 && r.data.mod.number === "3A" && r.data.mod.sections.length === 1 && r.data.mod.updatedBy === "cora");
  check("number: the next suggestion follows the highest", (await preview({})).nextNumber === "4");
  check("number: used once on a lease, and needed", (await mel.post(`/api/leases/${lease.id}/mods`, { number: "3a" })).status === 409 && (await mel.put(`/api/mods/${mod.id}`, { number: " " })).status === 400);

  // --- rooms -----------------------------------------------------------------------------------------
  const joins = day(today, 10);
  r = await preview({ sections: [section("Add a storage room", { officeId: o203.id, from: joins })], pricing: { effectiveDate: joins, mode: "rooms", rooms: { [o203.id]: { basis: "standard" } }, ...rentLine("Rent, at a new rate") } });
  let p = r.preview;
  check("add a room: its own template's wording, and the room among the lease's", p.sections[0].text === "Update Clause 1. Demised Premises (A) to add Storage Room 203." && p.sections[0].brief === "Adds 203" && p.sections[0].date === joins
    && p.rooms.map((x) => `${x.name}:${x.existing}`).join() === "201:true,202:true,203:false", JSON.stringify(p.sections[0]));
  check("add a room: at the rate table's rate, the rent goes up by its rent from that day", p.pricing.before === 3000 && p.pricing.after === 3800 && p.pricing.rooms[2].rate === 2 && p.pricing.rooms[2].monthly === 800
    && p.pricing.text === `Update Clause 3. Payments (B) from $3,000.00/month to $3,800.00/month. This rate will be effective as of ${long(joins)}.` && p.tags.join() === "rate,rooms" && p.ready, JSON.stringify(p.pricing).slice(0, 400));
  const priced = async (choice) => (await preview({ sections: [section("Add a room", { officeId: o203.id, from: joins })], pricing: { effectiveDate: joins, mode: "rooms", rooms: { [o203.id]: choice }, ...rentLine("Rent, at a new rate") } })).preview.pricing;
  check("pricing: a rate for this tenant", (await priced({ basis: "tenant", rate: 3 })).after === 4200);
  check("pricing: a rate for this room, or its monthly rent", (await priced({ basis: "room", rate: 2.5 })).after === 4000 && (await priced({ basis: "room", monthly: 950 })).after === 3950);
  check("pricing: as the lease gives it is the choice unless another is made", (await priced(undefined)).rooms[2].basis === "lease" && (await priced(undefined)).after === 3800);
  p = await priced({ basis: "tenant" });
  check("pricing: a rate that is missing is asked for", p.after === null && p.issues.some((x) => /^203: Give this tenant's rate/.test(x)));
  r = await mel.post(`/api/leases/${lease.id}/mods/preview`, { pricing: { effectiveDate: joins, rooms: { [o201.id]: { basis: "room", rate: -1 } } } });
  check("pricing: a rate must be a number from 0", r.status === 400);
  // With the renewal: from the anniversary, the rooms it has go up, and the new one is at its own rate.
  r = await preview({ sections: [section("Extend the term", { endDate: nextEnd }), section("Add a room", { officeId: o203.id, from: joins })], pricing: { effectiveDate: anniversary, mode: "rooms", rooms: { [o203.id]: { basis: "room", rate: 2.5 } }, ...rentLine("Rent, with the annual escalation") } });
  check("a renewal that also adds a room: one MOD, two sections, one rent line", r.preview.ready && r.preview.tags.join() === "renewal,rate,rooms" && r.preview.pricing.after === 4090 && r.preview.language.length === 3 && r.preview.effectiveDate === joins, JSON.stringify(r.preview.pricing?.rooms));
  r = await preview({ sections: [section("Add a room", { officeId: o203.id, from: day(anniversary, 5) })], pricing: { effectiveDate: joins, mode: "rooms", rooms: {}, ...rentLine("Rent, at a new rate") } });
  check("add a room: one that joins after the lease ends is refused; one joining after the rent's day isn't counted in it", r.preview.sections[0].issues.some((x) => /after the lease ends/.test(x)) && r.preview.pricing.rooms[2].counted === false && r.preview.pricing.after === 3000);
  r = await preview({ sections: [section("Add a room", { officeId: o201.id, from: joins }), section("Add a room", { officeId: o204.id, from: joins }), section("Add a room", { from: day(start, -1) }), section("Add a room", { officeId: o205.id, from: joins }), section("Add a room", { officeId: o205.id, from: joins })] });
  check("add a room: not one in the lease, one let to someone else, one not chosen, a day before the lease starts, or the same room twice", /in the lease already/.test(r.preview.sections[0].issues[0]) && /is let to Globex/.test(r.preview.sections[1].issues[0])
    && r.preview.sections[2].issues.join(" ").includes("Choose the room.") && r.preview.sections[2].issues.some((x) => /before the lease starts/.test(x)) && r.preview.sections[3].issues.length === 0 && /another section/.test(r.preview.sections[4].issues[0]), JSON.stringify(r.preview.sections.map((s) => s.issues)));
  const lastDay = day(today, 20);
  r = await preview({ sections: [section("Remove a room", { officeId: o202.id, lastDay })], pricing: { effectiveDate: day(lastDay, 1), mode: "rooms", rooms: {}, ...rentLine("Rent, at a new rate") } });
  p = r.preview;
  check("remove a room: the wording, and the rent without it from the next day", p.sections[0].text === "Update Clause 1. Demised Premises (A) to remove Office 202." && p.sections[0].date === day(lastDay, 1) && p.pricing.before === 3000 && p.pricing.after === 2000
    && p.pricing.rooms.find((x) => x.name === "202").counted === false && p.rooms.find((x) => x.name === "202").removed === true && p.tags.join() === "rate,rooms" && p.ready, JSON.stringify(p.pricing).slice(0, 300));
  r = await preview({ sections: [section("Remove a room", { officeId: o203.id, lastDay }), section("Remove a room", { officeId: o201.id }), section("Remove a room", { officeId: o202.id, lastDay }), section("Remove a room", { officeId: o201.id, lastDay })] });
  check("remove a room: not one that isn't in the lease, without a last day, or every room", /isn't in the lease/.test(r.preview.sections[0].issues[0]) && r.preview.sections[1].issues.includes("Give the room's last day in the lease.")
    && r.preview.sections[3].issues.some((x) => /another section/.test(x)) && r.preview.sections.some((s) => s.issues.some((x) => /no rooms/.test(x))), JSON.stringify(r.preview.sections.map((s) => s.issues)));

  // --- the commencement date, wording of one's own, a flat rent ------------------------------------------
  r = await preview({ sections: [section("Change the commencement date", { date: anniversary }), section("Other", { text: "Tenant may use the loading dock on weekends." }), section("Other", {})] });
  p = r.preview;
  check("commencement: the old and new dates, as a section to choose", p.sections[0].text === `Update the Commencement Date from ${long(start)} to ${long(anniversary)}.` && p.sections[0].issues.length === 0 && p.sections[0].date === anniversary);
  check("other: says what is written, and must say something", p.sections[1].text === "Tenant may use the loading dock on weekends." && p.sections[1].issues.length === 0 && p.sections[2].issues[0] === "Write what this section says." && p.tags.join() === "other");
  r = await preview({ sections: [section("Change the commencement date", { date: start })] });
  check("commencement: not to the date it has", /already/.test(r.preview.sections[0].issues[0]));
  r = await preview({ sections: [section("Change the commencement date", { date: anniversary })], pricing: { effectiveDate: anniversary, mode: "rooms", rooms: {}, ...rentLine("Rent, at a new rate") } });
  check("commencement: a new one starts the yearly increases over from the rent as it is", r.preview.pricing.before === 3000 && r.preview.pricing.after === 3000 && !r.preview.tags.includes("rate"), JSON.stringify(r.preview.pricing).slice(0, 200));
  r = await preview({ sections: [section("Extend the term", { endDate: nextEnd }, { custom: "The Term is extended by twelve months." })] });
  check("wording: written by hand for one MOD, with what the template would say kept beside it", r.preview.sections[0].text === "The Term is extended by twelve months." && r.preview.sections[0].generated.startsWith("Update Clause 2.") && r.preview.language[0] === "The Term is extended by twelve months.");
  r = await preview({ pricing: { effectiveDate: joins, mode: "flat", flatMonthly: 5000, ...rentLine("Rent, at a new rate") } });
  check("pricing: one flat rent for the lease", r.preview.pricing.after === 5000 && r.preview.pricing.before === 3000 && r.preview.ready && r.preview.tags.join() === "rate" && /to \$5,000\.00\/month/.test(r.preview.pricing.text));
  r = await preview({ pricing: { effectiveDate: joins, mode: "flat", ...rentLine("Rent, at a new rate") } });
  check("pricing: a flat rent is asked for; so are the day and the wording", r.preview.pricing.issues.includes("Give the flat monthly rent.") && (await preview({ pricing: { mode: "rooms", rooms: {} } })).preview.pricing.issues.join(" ").includes("Give the day the rent takes effect.")
    && (await preview({ pricing: { effectiveDate: joins } })).preview.pricing.issues.includes("Choose the wording for the rent line."));
  const flat = (await mel.post("/api/leases", { companyId: globex.id, rentMode: "fixed", monthlyRent: 1500, startDate: start, reference: "G-1" })).data.lease;
  r = (await mel.post(`/api/leases/${flat.id}/mods/preview`, { pricing: { effectiveDate: joins, mode: "flat", ...rentLine("Rent, with the annual escalation") } })).data.preview;
  check("pricing: a lease with a flat rent keeps it unless another is given; wording that gives an escalation rate needs a lease with one", r.pricing.after === 1500 && r.pricing.before === 1500 && r.pricing.issues.some((x) => /this lease has none/.test(x)) && !r.tags.includes("rate"), JSON.stringify(r.pricing).slice(0, 300));

  // --- sending it to Contracts ---------------------------------------------------------------------------
  const blank = (await mel.post(`/api/leases/${lease.id}/mods`, { sections: [section("Extend the term", {})] })).data.mod;
  r = await mel.post(`/api/mods/${blank.id}/submit`);
  check("send: not while something is missing, and the answer says what", r.status === 409 && /isn't ready to send\. Extend the term: Give the new end date\./.test(r.data.error) && blank.number === "4", JSON.stringify(r.data));
  check("send: only those who write MODs", (await vic.post(`/api/mods/${mod.id}/submit`)).status === 403 && (await fin.post(`/api/mods/${mod.id}/submit`)).status === 403);
  await mel.put(`/api/mods/${mod.id}`, { ...renewal, notes: "Per the tenant's email" });
  r = await mel.post(`/api/mods/${mod.id}/submit`);
  check("send: a ready draft goes for review", r.status === 200 && r.data.mod.status === "review" && r.data.mod.submittedBy === "mel" && r.data.mod.submittedAt > 0 && r.data.mod.notes === "Per the tenant's email", JSON.stringify(r.data).slice(0, 200));
  check("send: once sent it isn't deleted or sent again, and only its reviewers change it", (await vic.put(`/api/mods/${mod.id}`, { notes: "x" })).status === 403 && (await cora.del(`/api/mods/${mod.id}`)).status === 409 && (await mel.post(`/api/mods/${mod.id}/submit`)).status === 409);
  // The lease's yearly increase is changed afterwards: what was sent still says what it said.
  await mel.put(`/api/leases/${lease.id}`, { escalationPct: 5 });
  m = (await vic.get(`/api/mods/${mod.id}`)).data.mod;
  check("send: what it said when it was sent is kept, whatever the lease does next", m.pricing.after === 3090 && /3\.000%/.test(m.pricing.text) && m.status === "review");
  check("send: a draft follows its lease", (await preview(renewal)).preview.pricing.after === 3150);
  r = await cora.post(`/api/mods/${mod.id}/withdraw`);
  check("take back: to draft, where it follows the lease again and can be changed", r.status === 200 && r.data.mod.status === "draft" && r.data.mod.pricing.after === 3150 && r.data.mod.submittedAt === null
    && (await cora.post(`/api/mods/${mod.id}/withdraw`)).status === 409 && (await vic.post(`/api/mods/${mod.id}/withdraw`)).status === 403);
  await mel.put(`/api/leases/${lease.id}`, { escalationPct: 3 });
  await mel.post(`/api/mods/${mod.id}/submit`);

  // --- the review ----------------------------------------------------------------------------------------
  const parties = async (c) => (await c.get("/api/config")).data.access.modParties.join();
  check("review: the parties an account answers for", await parties(mel) === "operations" && await parties(cora) === "contracts" && await parties(fin) === "finance" && await parties(admin) === "operations,contracts,finance"
    && await parties(vic) === "" && await parties(dee) === "");
  m = (await vic.get(`/api/mods/${mod.id}`)).data.mod;
  check("review: Operations and Contracts review every MOD, and Finance one that changes the rent", m.review.needed.join() === "operations,contracts,finance" && m.review.signed.length === 0 && m.review.missing.length === 3
    && (await vic.get(`/api/mods/${blank.id}`)).data.mod.review.needed.join() === "operations,contracts" && m.events.map((e) => e.kind).join() === "sent,returned,sent", JSON.stringify([m.review, m.events]));
  const approve = (c, party, id = mod.id) => c.post(`/api/mods/${id}/approve`, { party });
  check("review: an approval is its own party's to give", (await approve(vic, "operations")).status === 403 && (await approve(fin, "operations")).status === 403 && (await approve(mel, "contracts")).status === 403 && (await approve(mel, "legal")).status === 400);
  check("review: not on a draft", (await approve(mel, "operations", blank.id)).status === 409);
  r = await vic.get("/api/mods?awaiting=me");
  check("review: what waits for me", r.data.mods.length === 0 && r.data.mine === 0 && (await fin.get("/api/mods?awaiting=me")).data.mods.map((x) => x.number).join() === "3A" && (await fin.get("/api/mods")).data.mine === 1);
  r = await approve(fin, "finance");
  check("review: Finance approves", r.status === 200 && r.data.mod.status === "review" && r.data.mod.review.signed.map((s) => `${s.party}:${s.by}`).join() === "finance:fin" && r.data.mod.review.missing.join() === "operations,contracts"
    && (await fin.get("/api/mods")).data.mine === 0 && (await approve(fin, "finance")).status === 409, JSON.stringify(r.data).slice(0, 300));
  await approve(mel, "operations");
  // Contracts changes it during the review: the others review it again.
  const longer = { ...renewal, sections: [section("Extend the term", { endDate: day(nextEnd, 30) })] };
  check("review: not changed by someone who doesn't review it; nor left unfinished", (await vic.put(`/api/mods/${mod.id}`, longer)).status === 403 && (await cora.put(`/api/mods/${mod.id}`, { sections: [section("Extend the term", {})] })).status === 409);
  r = await cora.put(`/api/mods/${mod.id}`, longer);
  m = r.data.mod;
  check("review: a change by one party clears the others' approvals, and what it says is kept anew", r.status === 200 && m.status === "review" && m.review.signed.length === 0 && m.sections[0].text.endsWith(`to ${long(day(nextEnd, 30))}.`)
    && m.events.at(-1).kind === "changed" && m.events.at(-1).note === "Operations and Finance review it again." && m.events.at(-1).by === "cora", JSON.stringify([m.review, m.events?.at(-1)]));
  await approve(mel, "operations");
  r = await fin.put(`/api/mods/${mod.id}`, { notes: "Checked against the rate table" });
  check("review: its notes alone clear nothing", r.status === 200 && r.data.mod.review.signed.map((s) => s.party).join() === "operations" && r.data.mod.notes === "Checked against the rate table");
  r = await mel.put(`/api/mods/${mod.id}`, renewal);
  check("review: the one who makes a change keeps their own approval", r.status === 200 && r.data.mod.review.signed.map((s) => s.party).join() === "operations" && r.data.mod.events.at(-1).kind === "changed" && r.data.mod.events.at(-1).note === null);
  await approve(cora, "contracts");
  r = await approve(fin, "finance");
  m = r.data.mod;
  check("review: with every approval it needs, the MOD is approved", m.status === "approved" && m.approvedAt > 0 && m.review.missing.length === 0 && (await vic.get("/api/mods?status=approved")).data.mods.length === 1, JSON.stringify(m.review));
  check("review: an approved MOD isn't changed or deleted", (await cora.put(`/api/mods/${mod.id}`, longer)).status === 409 && (await cora.del(`/api/mods/${mod.id}`)).status === 409);
  r = await fin.post(`/api/mods/${mod.id}/unapprove`, { party: "finance" });
  check("review: an approval taken back puts it in review again", r.status === 200 && r.data.mod.status === "review" && r.data.mod.approvedAt === null && r.data.mod.review.missing.join() === "finance"
    && (await fin.post(`/api/mods/${mod.id}/unapprove`, { party: "finance" })).status === 409 && (await mel.post(`/api/mods/${mod.id}/unapprove`, { party: "contracts" })).status === 403);
  // A change that takes the rent out of it: Finance no longer reviews it, and Contracts does again.
  r = await mel.put(`/api/mods/${mod.id}`, { sections: renewal.sections, pricing: null });
  m = r.data.mod;
  check("review: a MOD that no longer changes the rent isn't Finance's to review", r.status === 200 && m.review.needed.join() === "operations,contracts" && m.review.signed.map((s) => s.party).join() === "operations" && m.events.at(-1).note === "Contracts reviews it again."
    && (await approve(fin, "finance")).status === 409 && (await fin.put(`/api/mods/${mod.id}`, { notes: "x" })).status === 403 && (await fin.post(`/api/mods/${mod.id}/withdraw`, { note: "x" })).status === 403, JSON.stringify([m.review, m.events?.at(-1)]));
  r = await approve(cora, "contracts");
  check("review: approved without Finance", r.data.mod.status === "approved" && r.data.mod.review.needed.length === 2);
  r = await cora.post(`/api/mods/${mod.id}/withdraw`, { note: "The tenant asked for eighteen months" });
  m = r.data.mod;
  check("review: sent back to draft with the reason, its approvals cleared", r.status === 200 && m.status === "draft" && m.review.signed.length === 0 && m.approvedAt === null && m.events.at(-1).kind === "returned" && m.events.at(-1).note === "The tenant asked for eighteen months");
  await mel.put(`/api/mods/${mod.id}`, renewal);
  r = await mel.post(`/api/mods/${mod.id}/submit`);
  check("review: sent again, it starts with no approvals", r.data.mod.status === "review" && r.data.mod.review.signed.length === 0 && r.data.mod.review.needed.length === 3);

  // Finance's review can be turned off (Settings > MOD review).
  check("settings: administrators only, and Finance's review is on to begin with", (await mel.get("/api/settings/mods")).status === 403 && (await mel.put("/api/settings/mods", { financeReview: false })).status === 403
    && (await admin.get("/api/settings/mods")).data.settings.financeReview === true);
  await approve(mel, "operations");
  await approve(cora, "contracts");
  const second = (await mel.post(`/api/leases/${lease.id}/mods`, renewal)).data.mod;
  r = await admin.put("/api/settings/mods", { financeReview: false });
  m = (await vic.get(`/api/mods/${mod.id}`)).data.mod;
  check("settings: with Finance's review off, a MOD that waited only for Finance is approved", r.status === 200 && r.data.settings.financeReview === false && r.data.approved === 1 && m.status === "approved" && m.approvedAt > 0
    && m.review.needed.join() === "operations,contracts" && m.events.at(-1).kind === "released" && m.events.at(-1).by === "admin", JSON.stringify([r.data, m.status, m.review]));
  check("settings: and no MOD asks for Finance", (await approve(fin, "finance")).status === 409 && (await fin.get("/api/mods")).data.mine === 0 && (await vic.get(`/api/mods/${second.id}`)).data.mod.review.needed.join() === "operations,contracts"
    && (await mel.post(`/api/mods/${second.id}/submit`)).data.mod.review.needed.join() === "operations,contracts" && (await approve(fin, "finance", second.id)).status === 409);
  r = await admin.put("/api/settings/mods", { financeReview: true });
  check("settings: on again, one still in review that changes the rent waits for Finance; one already approved stays approved", r.data.approved === 0 && (await vic.get(`/api/mods/${second.id}`)).data.mod.review.missing.join() === "operations,contracts,finance"
    && (await fin.get("/api/mods")).data.mine === 1 && (await vic.get(`/api/mods/${mod.id}`)).data.mod.status === "approved" && (await vic.get(`/api/mods/${mod.id}`)).data.mod.review.missing.length === 0);
  r = await cora.post(`/api/mods/${mod.id}/unapprove`, { party: "contracts" });
  check("settings: in review again, it follows the setting as it is now", r.data.mod.status === "review" && r.data.mod.review.missing.join() === "contracts,finance");
  await mel.post(`/api/mods/${second.id}/withdraw`, { note: "Made for a test" });
  await mel.del(`/api/mods/${second.id}`);
  await cora.post(`/api/mods/${mod.id}/withdraw`, { note: "Sent again from the start" });
  await mel.post(`/api/mods/${mod.id}/submit`);

  // --- the overview --------------------------------------------------------------------------------------
  const rooms = (await cora.post(`/api/leases/${lease.id}/mods`, { sections: [section("Add a room", { officeId: o203.id, from: joins })] })).data.mod;
  const other = (await cora.post(`/api/leases/${flat.id}/mods`, { number: "7", sections: [section("Other", { text: "Parking space 12 is added." })] })).data.mod;
  r = await vic.get("/api/mods");
  check("overview: everyone who sees leases sees them all, with what each covers and how many are in review", r.status === 200 && r.data.mods.length === 4 && r.data.waiting === 1 && (await fin.get("/api/mods")).status === 200 && (await dee.get("/api/mods")).status === 403
    && r.data.mods.find((x) => x.id === other.id).tags.join() === "other" && r.data.mods.find((x) => x.id === rooms.id).summary === "Adds 203", JSON.stringify(r.data.mods.map((x) => [x.number, x.tags, x.summary])));
  const numbers = async (query) => (await vic.get(`/api/mods?${query}`)).data.mods.map((x) => x.number).sort().join();
  check("overview: by status", await numbers("status=review") === "3A" && await numbers("status=draft") === "4,5,7");
  check("overview: by what they cover", await numbers("tag=renewal") === "3A,4" && await numbers("tag=rate") === "3A" && await numbers("tag=rooms") === "5" && await numbers("tag=other") === "7");
  check("overview: by lease, company, or words", await numbers(`leaseId=${flat.id}`) === "7" && await numbers(`companyId=${acme.id}`) === "3A,4,5" && await numbers("q=parking") === "7" && await numbers("q=globex") === "7" && await numbers("q=mod%203a") === "3A");
  check("overview: one that doesn't exist", (await vic.get("/api/mods/99999")).status === 404);
  check("delete: a draft, by those who write MODs", (await vic.del(`/api/mods/${blank.id}`)).status === 403 && (await mel.del(`/api/mods/${blank.id}`)).status === 200 && (await vic.get(`/api/mods/${blank.id}`)).status === 404);
  check("lease: one with MODs isn't deleted", (await mel.del(`/api/leases/${flat.id}`)).status === 409 && (await mel.del(`/api/mods/${other.id}`)).status === 200 && (await mel.del(`/api/leases/${flat.id}`)).status === 200);
  check("lease: a MOD changes nothing on it yet", (await mel.get(`/api/leases/${lease.id}`)).data.lease.endDate === end && (await mel.get(`/api/leases/${lease.id}`)).data.lease.offices.length === 2);
  check("access: the page is told who writes MODs", (await mel.get("/api/config")).data.access.draftMods === true && (await cora.get("/api/config")).data.access.draftMods === true && (await vic.get("/api/config")).data.access.draftMods === false && (await fin.get("/api/config")).data.access.draftMods === false);
  r = (await admin.get("/api/audit?limit=200")).data.entries.filter((e) => e.action.startsWith("mod."));
  check("audit: making, changing, sending, approving, sending back and deleting a MOD, and its templates", ["mod.create", "mod.update", "mod.submit", "mod.approve", "mod.unapprove", "mod.withdraw", "mod.remove", "mod.settings", "mod.template_create", "mod.template_update", "mod.template_remove"].every((a) => r.some((e) => e.action === a))
    && r.some((e) => e.action === "mod.submit" && e.target === "Acme, MOD 3A" && /lease L-100; sent for review by Operations, Contracts, Finance: Term to /.test(e.detail)) && r.some((e) => e.action === "mod.update" && /changed in review; .*approvals cleared: Operations, Finance/.test(e.detail)), JSON.stringify(r.map((e) => e.action)));

  // --- the document template -------------------------------------------------------------------------
  r = await vic.get("/api/mod-document");
  check("document: the template the app starts with, for anyone who sees leases", r.status === 200 && r.data.document.heading.startsWith("MODIFICATION {number}") && r.data.document.logo === null && r.data.document.places.includes("tenant")
    && r.data.document.opening === "The purpose of this modification is to:" && (await dee.get("/api/mod-document")).status === 403, JSON.stringify(r.data).slice(0, 300));
  const letterhead = { landlord: "Harbor Point Properties, LLC", agreement: "Office Lease Agreement", signerName: "Pat Example", signerTitle: "Director of Contracts", footer: "1 Harbor Way, Port City" };
  check("document: kept by those who write MODs", (await vic.put("/api/mod-document", letterhead)).status === 403 && (await fin.put("/api/mod-document", letterhead)).status === 403);
  r = await cora.put("/api/mod-document", letterhead);
  check("document: Contracts sets the landlord, the agreement, who signs and the footer; the rest stays", r.status === 200 && r.data.document.landlord === letterhead.landlord && r.data.document.signerTitle === "Director of Contracts"
    && r.data.document.closing === "All other terms and conditions will remain the same." && r.data.document.typeface === "serif", JSON.stringify(r.data).slice(0, 300));
  r = await mel.put("/api/mod-document", { closing: "See {clause}." });
  check("document: its wording has only the places a document has; and a type size within reason", r.status === 400 && /no \{clause\}/.test(r.data.error) && /\{tenant\}/.test(r.data.error) && (await mel.put("/api/mod-document", { fontSize: 30 })).status === 400
    && (await mel.put("/api/mod-document", { heading: " " })).status === 400 && (await mel.put("/api/mod-document", { fontSize: 10.5, listStyle: "bullets" })).data.document.fontSize === 10.5, JSON.stringify(r.data));
  await mel.put("/api/mod-document", { fontSize: 11, listStyle: "numbers" });
  const dataUrl = (bytes, type = "image/png") => `data:${type};base64,${bytes.toString("base64")}`;
  check("logo: a picture only, and one that can be read", (await vic.put("/api/mod-document/logo", { data: dataUrl(png()), name: "logo.png" })).status === 403 && (await mel.put("/api/mod-document/logo", { data: "data:text/plain;base64,aGk=", name: "logo.txt" })).status === 400
    && (await mel.put("/api/mod-document/logo", { data: dataUrl(Buffer.concat([png().subarray(0, 40), Buffer.alloc(8)])), name: "broken.png" })).status === 400);
  r = await mel.put("/api/mod-document/logo", { data: dataUrl(png()), name: "logo.png" });
  const logoRef = r.data.document?.logo?.ref;
  let file = await vic.raw("GET", `/api/mod-document/logo/${logoRef}`);
  check("logo: kept, and shown to those who see leases", r.status === 200 && r.data.document.logo.name === "logo.png" && file.status === 200 && file.type === "image/png" && file.bytes.equals(png()) && (await dee.raw("GET", `/api/mod-document/logo/${logoRef}`)).status === 403
    && (await vic.raw("GET", "/api/mod-document/logo/nothing")).status === 404, JSON.stringify(r.data).slice(0, 200));
  file = await vic.raw("GET", "/api/mod-document/sample.pdf");
  check("document: tried out on a made-up MOD", file.status === 200 && file.type === "application/pdf" && file.bytes.toString("latin1").includes("/Logo Do") && pdfText(file.bytes)[0].items.some((i) => i.text === "Sample Tenant, Inc."));
  r = await mel.put("/api/mod-document/logo", { data: dataUrl(png(2)), name: "second.png" });
  check("logo: another takes its place, and it can be taken away", r.data.document.logo.name === "second.png" && (await vic.raw("GET", `/api/mod-document/logo/${logoRef}`)).status === 404
    && (await mel.del("/api/mod-document/logo")).data.document.logo === null && !(await vic.raw("GET", "/api/mod-document/sample.pdf")).bytes.toString("latin1").includes("/Logo Do"));

  // --- the PDF ---------------------------------------------------------------------------------------
  file = await vic.raw("GET", `/api/mods/${mod.id}/pdf`);
  check("pdf: before it is approved, a draft to read", file.status === 200 && file.type === "application/pdf" && file.bytes.toString("latin1").includes("(DRAFT)") && !file.bytes.toString("latin1").includes("/AcroForm") && /draft/.test(decodeURIComponent(file.disposition))
    && (await dee.raw("GET", `/api/mods/${mod.id}/pdf`)).status === 403 && (await vic.raw("GET", "/api/mods/99999/pdf")).status === 404, file.disposition);
  check("signing: nothing before it is approved", (await mel.post(`/api/mods/${mod.id}/sent`)).status === 409 && (await mel.raw("POST", `/api/mods/${mod.id}/copies?stage=executed&name=signed.pdf`, file.bytes)).status === 409 && (await mel.post(`/api/mods/${mod.id}/apply`)).status === 409);
  await approve(mel, "operations");
  await approve(cora, "contracts");
  m = (await approve(fin, "finance")).data.mod;
  file = await vic.raw("GET", `/api/mods/${mod.id}/pdf`);
  let words = pdfText(file.bytes)[0].items.map((i) => i.text);
  check("pdf: approved, the MOD as it goes to the client, with its fields to sign", m.status === "approved" && m.stage === "approved" && file.bytes.toString("latin1").includes("/AcroForm") && !file.bytes.toString("latin1").includes("(DRAFT)")
    && decodeURIComponent(file.disposition).includes("MOD 3A - Acme.pdf") && ["MODIFICATION 3A", "Office Lease Agreement", "Harbor Point Properties, LLC", "Acme", "1.", "2.", "Pat Example"].every((t) => words.includes(t))
    && words.includes(`Update Clause 2. Term (A) expiration date from ${long(end)} to ${long(nextEnd)}.`), JSON.stringify(words));
  check("pdf: what it does to the lease is said in words", m.effects.length === 2 && m.effects[0] === `The lease's term runs to ${long(nextEnd)}.` && m.effects[1].startsWith(`From ${long(anniversary)} the rent is $3,090.00 a month: 201 $2,060.00, 202 $1,030.00.`), JSON.stringify(m.effects));

  // --- signing ----------------------------------------------------------------------------------------
  check("signing: followed by those who write MODs", (await vic.post(`/api/mods/${mod.id}/sent`)).status === 403 && (await fin.post(`/api/mods/${mod.id}/sent`)).status === 403 && (await vic.raw("POST", `/api/mods/${mod.id}/copies?stage=partial&name=a.pdf`, file.bytes)).status === 403
    && (await vic.post(`/api/mods/${mod.id}/apply`)).status === 403);
  r = await cora.post(`/api/mods/${mod.id}/sent`, { note: "Emailed to their office manager" });
  check("signing: sent to the client", r.status === 200 && r.data.mod.stage === "sent" && r.data.mod.status === "approved" && r.data.mod.sentBy === "cora" && r.data.mod.events.at(-1).kind === "sent_client" && r.data.mod.events.at(-1).note === "Emailed to their office manager"
    && (await cora.post(`/api/mods/${mod.id}/sent`)).status === 409, JSON.stringify(r.data).slice(0, 300));
  r = await cora.post(`/api/mods/${mod.id}/unapprove`, { party: "contracts" });
  check("signing: once it has gone, an approval isn't taken back", r.status === 409 && /gone to the client/.test(r.data.error) && await numbers("status=sent") === "3A" && await numbers("status=approved") === "");
  check("signing: marked by mistake, that is taken back", (await mel.post(`/api/mods/${mod.id}/sent`, { sent: false })).data.mod.stage === "approved" && (await mel.post(`/api/mods/${mod.id}/sent`, { sent: false })).status === 409 && (await mel.post(`/api/mods/${mod.id}/sent`)).data.mod.stage === "sent");
  check("signing: a signed copy is a PDF or a scan", (await mel.raw("POST", `/api/mods/${mod.id}/copies?stage=partial&name=notes.txt`, Buffer.from("signed"))).status === 400 && (await mel.raw("POST", `/api/mods/${mod.id}/copies?stage=signed&name=a.pdf`, file.bytes)).status === 400);
  r = await cora.raw("POST", `/api/mods/${mod.id}/copies?stage=partial&name=${encodeURIComponent("MOD 3A signed by Acme.pdf")}`, file.bytes);
  let papers = (await mel.get(`/api/leases/${lease.id}`)).data.lease.documents;
  check("signing: the client's signed copy is kept, with the lease's documents", r.status === 200 && r.data.mod.stage === "partial" && r.data.mod.copies.length === 1 && r.data.mod.copies[0].stage === "partial" && r.data.mod.copies[0].name === "MOD 3A signed by Acme.pdf"
    && papers.length === 1 && papers[0].kind === "amendment" && papers[0].description === "MOD 3A, signed by Acme" && papers[0].modId === mod.id && (await vic.raw("GET", `/api/lease-documents/${papers[0].ref}`)).bytes.equals(file.bytes), JSON.stringify([r.data, papers]).slice(0, 400));
  r = await mel.post(`/api/mods/${mod.id}/withdraw`, { note: "The client asked for another end date" });
  check("signing: sent back to draft from there, it starts over; the copy stays with the lease", r.data.mod.status === "draft" && r.data.mod.stage === "draft" && r.data.mod.sentAt === null && r.data.mod.partialAt === null
    && (await mel.get(`/api/leases/${lease.id}`)).data.lease.documents.length === 1);
  await mel.post(`/api/mods/${mod.id}/submit`);
  await approve(mel, "operations");
  await approve(cora, "contracts");
  await approve(fin, "finance");
  r = await cora.raw("POST", `/api/mods/${mod.id}/copies?stage=executed&name=executed.pdf`, file.bytes);
  let after = (await mel.get(`/api/leases/${lease.id}`)).data.lease;
  check("signing: fully executed, straight from approved; the lease is as it was until the MOD is applied", r.status === 200 && r.data.mod.stage === "executed" && r.data.mod.executedBy === "cora" && r.data.mod.appliedAt === null && r.data.notApplied === null
    && after.endDate === end && after.rentSteps.length === 0 && after.documents.some((d) => d.description === "MOD 3A, fully executed" && d.modStage === "executed") && await numbers("status=executed") === "3A", JSON.stringify(r.data).slice(0, 300));
  check("signing: a fully executed MOD is not changed, sent back or signed again", (await mel.post(`/api/mods/${mod.id}/withdraw`, { note: "x" })).status === 409 && (await mel.put(`/api/mods/${mod.id}`, { notes: "x", sections: [] })).status === 409
    && (await cora.post(`/api/mods/${mod.id}/unapprove`, { party: "contracts" })).status === 409 && (await cora.raw("POST", `/api/mods/${mod.id}/copies?stage=executed&name=again.pdf`, file.bytes)).status === 409 && (await mel.del(`/api/mods/${mod.id}`)).status === 409);
  const executedCopy = after.documents.find((d) => d.modStage === "executed");
  const partialCopy = after.documents.find((d) => d.modStage === "partial");
  r = await mel.del(`/api/lease-documents/${executedCopy.id}`);
  check("signing: its fully executed copy stays with the lease; the client's copy can go", r.status === 409 && /fully executed copy of MOD 3A/.test(r.data.error) && (await mel.del(`/api/lease-documents/${partialCopy.id}`)).status === 200);

  // --- applying it to the lease --------------------------------------------------------------------------
  const rent = async (id, date) => (await mel.get(`/api/leases/${id}/rent?period=${date.slice(0, 7)}`)).data.rent;
  const daysIn = (date) => new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate();
  r = await cora.post(`/api/mods/${mod.id}/apply`);
  after = (await mel.get(`/api/leases/${lease.id}`)).data.lease;
  check("apply: the term, and the rent from its day; today's rent is as it was", r.status === 200 && r.data.mod.appliedAt > 0 && r.data.mod.appliedBy === "cora" && r.data.mod.events.at(-1).kind === "applied" && after.endDate === nextEnd && after.currentMonthly === 3000
    && after.rentSteps.length === 1 && after.rentSteps[0].effectiveDate === anniversary && after.rentSteps[0].mode === "rooms" && after.rentSteps[0].modNumber === "3A" && after.rentStep === null && after.rentModeNow === "rates", JSON.stringify([r.data.mod?.appliedAt, after.endDate, after.rentSteps]));
  check("apply: only once", (await cora.post(`/api/mods/${mod.id}/apply`)).status === 409);
  check("apply: the month before is billed as it was, the month it takes effect as the MOD says", (await rent(lease.id, day(anniversary, -1))).amount === 3000 && (await rent(lease.id, anniversary)).amount === 3090 && (await rent(lease.id, anniversary)).monthly === 3090);
  check("apply: the lease's rent by date shows the MOD's day, and the increase after it", JSON.stringify(after.schedule.map((y) => [y.from, y.monthly, y.when, y.mod])) === JSON.stringify([[start, 3000, "now", null], [anniversary, 3090, "next", "3A"], [first(2, 1), 3182.7, "after", null]]), JSON.stringify(after.schedule));
  check("apply: kept among the lease's changes under the MOD's number", after.changes.filter((c) => c.note === "MOD 3A").map((c) => c.kind).join() === "edited,rent" && after.changes.at(-1).effectiveDate === anniversary && after.changes.at(-1).monthlyBefore === 3090
    && /^Rent from .*: 201 \$2,060\.00, 202 \$1,030\.00 a month$/.test(after.changes.at(-1).summary) && /^Term: /.test(after.changes.at(-2).summary), JSON.stringify(after.changes.slice(-2)));

  // A room leaves part-way through the month the MOD's rent begins: each room for its days, at the MOD's figures.
  const leavesOn = day(anniversary, 14);
  let next = (await mel.post(`/api/leases/${lease.id}/mods`, { number: "6", sections: [section("Remove a room", { officeId: o202.id, lastDay: leavesOn })] })).data.mod;
  const through = async (id, { finance = true, apply = true } = {}) => {
    await mel.post(`/api/mods/${id}/submit`);
    await approve(mel, "operations", id);
    await approve(cora, "contracts", id);
    if (finance) await approve(fin, "finance", id);
    return mel.raw("POST", `/api/mods/${id}/copies?stage=executed&name=executed.pdf${apply ? "&apply=1" : ""}`, file.bytes);
  };
  r = await through(next.id, { finance: false });
  after = (await mel.get(`/api/leases/${lease.id}`)).data.lease;
  const month = await rent(lease.id, anniversary);
  check("apply: with its fully executed copy, in one step: a room leaves after its last day", r.status === 200 && r.data.mod.stage === "executed" && r.data.mod.appliedAt > 0 && r.data.notApplied === null && after.offices.find((o) => o.officeId === o202.id).leaves === leavesOn
    && after.changes.at(-1).kind === "room_removed" && after.changes.at(-1).note === "MOD 6", JSON.stringify([r.data, after.changes.at(-1)]).slice(0, 400));
  check("apply: the month is each room for its days, at the rent the MOD gave", month.amount === roundMoney(2060 + (1030 * 15) / daysIn(anniversary)) && month.monthly === 2060 && (await rent(lease.id, first(3))).amount === 2060, JSON.stringify(month));

  // A lease in its second year: $600 a month at the start, $618 now.
  const initech = await company("Initech");
  const start2 = first(-14);
  const lease2 = (await mel.post("/api/leases", { companyId: initech.id, officeIds: [o205.id], startDate: start2, endDate: day(first(4, 2), -1), reference: "L-200", escalationPct: 3 })).data.lease;
  const mid = day(first(1), 15);
  next = (await cora.post(`/api/leases/${lease2.id}/mods`, { pricing: { effectiveDate: mid, mode: "flat", flatMonthly: 900, ...rentLine("Rent, at a new rate") } })).data.mod;
  r = await through(next.id);
  after = (await mel.get(`/api/leases/${lease2.id}`)).data.lease;
  const n1 = daysIn(mid);
  const part = await rent(lease2.id, mid);
  check("flat rent: applied with its copy; the lease reads as it is today, and as it will be", lease2.currentMonthly === 618 && r.data.mod.appliedAt > 0 && after.currentMonthly === 618 && after.rentModeNow === "rates" && after.rentModeLatest === "fixed"
    && after.rentSteps[0].flatMonthly === 900 && after.rentSteps[0].modNumber === "1" && after.schedule.find((y) => y.mod === "1").monthly === 900, JSON.stringify([r.data, after.rentSteps, after.schedule]).slice(0, 500));
  check("flat rent: from the middle of a month, each part of it at its own rent", part.amount === roundMoney((618 * 15) / n1 + (900 * (n1 - 15)) / n1) && part.monthly === 900 && /new rent from /.test(part.description)
    && (await rent(lease2.id, today)).amount === 618 && (await rent(lease2.id, first(2))).amount === 900, JSON.stringify(part));
  check("flat rent: the next yearly increase is on top of the MOD's figure, and only that one", (await rent(lease2.id, first(9))).amount === 900 && (await rent(lease2.id, first(10))).amount === 927);

  // A second MOD: a room joins, each room is priced, and the commencement date moves to that day.
  const fourth = first(4);
  next = (await mel.post(`/api/leases/${lease2.id}/mods`, {
    sections: [section("Add a room", { officeId: o203.id, from: fourth }), section("Change the commencement date", { date: fourth })],
    pricing: { effectiveDate: fourth, mode: "rooms", rooms: { [o205.id]: { basis: "room", rate: 3.5 }, [o203.id]: { basis: "standard" } }, ...rentLine("Rent, at a new rate") }
  })).data.mod;
  check("rooms and commencement: the MOD says $900.00 to $1,850.00", next.pricing.before === 900 && next.pricing.after === 1850 && next.number === "2" && next.ready === true, JSON.stringify(next.pricing).slice(0, 300));
  r = await through(next.id);
  after = (await mel.get(`/api/leases/${lease2.id}`)).data.lease;
  check("rooms and commencement: applied: the room joins, the commencement date moves, each room has the MOD's rent", r.data.mod.appliedAt > 0 && after.commencementDate === fourth && after.offices.length === 2 && after.offices.find((o) => o.officeId === o203.id).joins === fourth
    && after.rentSteps.length === 2 && after.rentSteps[1].commencementDate === fourth && after.rentSteps[1].rooms === 2 && after.rentModeLatest === "rates"
    && after.changes.filter((c) => c.note === "MOD 2").map((c) => c.kind).join() === "room_added,rent" && /Commences: /.test(after.changes.at(-1).summary), JSON.stringify([r.data.notApplied, after.rentSteps, after.changes.slice(-2)]).slice(0, 600));
  const [joined, repriced] = after.changes.slice(-2);
  check("rooms and commencement: one rent line among the lease's changes, from the rent before the MOD to the rent it set", joined.kind === "room_added" && joined.monthlyBefore === null && joined.monthlyAfter === null
    && repriced.kind === "rent" && repriced.monthlyBefore === 900 && repriced.monthlyAfter === 1850 && repriced.difference === 950, JSON.stringify([joined, repriced]));
  check("rooms and commencement: the rent by date counts the room from the day it joins", after.schedule.find((y) => y.when === "now").monthly === 618 && after.schedule.find((y) => y.mod === "1").monthly === 900
    && after.schedule.find((y) => y.mod === "2").monthly === 1850 && after.schedule.at(-1).from === first(4, 1) && after.schedule.at(-1).monthly === 1905.5, JSON.stringify(after.schedule));
  check("rooms and commencement: the rent before, from that day, and no increase on the old anniversary", (await rent(lease2.id, first(3))).amount === 900 && (await rent(lease2.id, fourth)).amount === 1850 && (await rent(lease2.id, first(10))).amount === 1850
    && (await rent(lease2.id, today)).amount === 618);
  check("rooms and commencement: the increases follow the new date, from the MOD's figures", (await rent(lease2.id, first(3, 1))).amount === 1850 && (await rent(lease2.id, first(4, 1))).amount === 1905.5);
  r = (await mel.post(`/api/leases/${lease2.id}/mods/preview`, { pricing: { effectiveDate: first(6), mode: "rooms", rooms: {}, ...rentLine("Rent, at a new rate") } })).data.preview;
  check("rooms and commencement: a later MOD starts from the rent as this one left it", r.pricing.before === 1850 && r.pricing.after === 1850 && r.pricing.rooms.find((x) => x.officeId === o205.id).monthly === 1050, JSON.stringify(r.pricing).slice(0, 300));
  r = await mel.put(`/api/leases/${lease2.id}`, { commencementDate: first(5) });
  check("rooms and commencement: the date edited on the lease is followed from the MOD's day", r.status === 200 && r.data.lease.commencementDate === first(5) && (await rent(lease2.id, first(4, 1))).amount === 1850 && (await rent(lease2.id, first(5, 1))).amount === 1905.5
    && (await rent(lease2.id, first(10))).amount === 1850 && (await rent(lease2.id, today)).amount === 618, JSON.stringify(r.data).slice(0, 200));

  // One whose rent would take effect before the last one's can't be applied; its copy is kept all the same.
  next = (await mel.post(`/api/leases/${lease2.id}/mods`, { pricing: { effectiveDate: first(3), mode: "flat", flatMonthly: 1000, ...rentLine("Rent, at a new rate") } })).data.mod;
  r = await through(next.id);
  check("apply: when the lease can't take it, the copy is kept and the answer says why", r.status === 200 && r.data.mod.stage === "executed" && r.data.mod.appliedAt === null && /can't be applied to the lease as it stands\. MOD 2 set this lease's rent from /.test(r.data.notApplied)
    && (await mel.post(`/api/mods/${next.id}/apply`)).status === 409 && (await mel.get(`/api/leases/${lease2.id}`)).data.lease.rentSteps.length === 2 && (await rent(lease2.id, first(3))).amount === 900, JSON.stringify(r.data).slice(0, 400));
  check("apply: a room's rent on the rooms page follows the lease as it is today", (await mel.get(`/api/offices/${o205.id}`)).data.office.monthly === 618, JSON.stringify((await mel.get(`/api/offices/${o205.id}`)).data).slice(0, 300));
  r = (await admin.get("/api/audit?limit=300")).data.entries.filter((e) => e.action.startsWith("mod."));
  check("audit: the document, each PDF, and each step of the signing", ["mod.document", "mod.pdf", "mod.sent", "mod.copy", "mod.apply"].every((a) => r.some((e) => e.action === a))
    && r.some((e) => e.action === "mod.apply" && e.target === "Acme, MOD 3A" && /The lease's term runs to /.test(e.detail)) && r.some((e) => e.action === "mod.copy" && /fully executed: executed\.pdf/.test(e.detail)), JSON.stringify(r.map((e) => e.action)));
}

async function main() {
  wordingTests();
  pdfTests();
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

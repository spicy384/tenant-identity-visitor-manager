/**
 * Facilities: floors with plans, offices drawn on them, assigning offices to companies over
 * time (one at a time, with history), rates per square foot per month (company over office
 * over site), what a company pays, and who may see and change any of it.
 */
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { createChecker } = require("./helpers/assert");
const { buildFloorPdf, floorScene, placeWords, rectInside } = require("../floor-pdf");
const { tenantColors, PALETTE } = require("../tenant-colors");

const { check, report } = createChecker("Facilities");
const PORT = Number(process.env.TEST_FACILITIES_PORT) || 3992;
const BASE = `http://127.0.0.1:${PORT}`;
const password = () => crypto.randomBytes(12).toString("base64url");
// A 1x1 PNG.
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** A PNG of one color, `width` by `height` pixels: `color` 6 is color with transparency (all solid), 2 color alone. */
function plainPng(width, height, color = 6) {
  const chunk = (type, body) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, "latin1"), body])) >>> 0);
    return Buffer.concat([head, Buffer.from(type, "latin1"), body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = color;
  const channels = color === 6 ? 4 : 3;
  const rows = Buffer.alloc(height * (1 + width * channels), 255);
  for (let y = 0; y < height; y += 1) rows[y * (1 + width * channels)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** The layout's PDF on its own: the page, the rooms' outlines and words, the key. */
function layoutPdfTests() {
  const square = [[0.1, 0.1], [0.4, 0.1], [0.4, 0.6], [0.1, 0.6]];
  const ell = [[0.5, 0.1], [0.9, 0.1], [0.9, 0.3], [0.7, 0.3], [0.7, 0.8], [0.5, 0.8]];
  const offices = [
    { id: 1, name: "201", points: square, status: "occupied", holders: [{ companyName: "Northwind Labs" }], roomTypeId: 1, roomType: { color: "#ff0000" }, classId: null },
    { id: 2, name: "202", points: ell, status: "occupied", holders: [{ companyName: "Contoso Legal" }, { companyName: "Fabrikam (Design)" }], roomTypeId: 1, roomType: { color: "#ff0000" }, classId: 3, classification: { color: "#00ff00" } },
    { id: 3, name: "203", points: [[0.1, 0.7], [0.3, 0.7], [0.3, 0.9], [0.1, 0.9]], status: "upcoming", holders: [], next: { companyName: "Tailspin", startDate: "2027-03-01" }, roomTypeId: null, classId: null },
    { id: 4, name: "204", points: [[0.32, 0.7], [0.45, 0.7], [0.45, 0.9], [0.32, 0.9]], status: "available", holders: [], roomTypeId: null, classId: null },
    { id: 5, name: "299", points: null, status: "occupied", holders: [{ companyName: "Adatum" }], roomTypeId: null, classId: null }
  ];
  const floor = { name: "Level 2", siteName: "Harbor Point" };
  const kinds = { types: [{ id: 1, name: "Office", color: "#ff0000" }, { id: 2, name: "Lab", color: "#0000ff" }], classes: [{ id: 3, name: "Secure", color: "#00ff00" }], unclassified: { color: "#16a34a" } };
  const wide = { type: "image/png", data: plainPng(60, 30) };
  const make = (more = {}) => buildFloorPdf({ floor, plan: wide, offices, kinds, asOf: "2026-12-07", at: Date.UTC(2026, 11, 7), ...more });
  const pdf = make().toString("latin1");
  check("layout: a PDF of one page, turned the way the plan lies", pdf.startsWith("%PDF-1.7") && /\/Count 1 /.test(pdf) && /\/MediaBox \[0 0 792 612\]/.test(pdf) && /startxref\n\d+\n%%EOF\n$/.test(pdf));
  check("layout: a tall plan turns it the other way, and the paper sets its size", /\/MediaBox \[0 0 612 792\]/.test(buildFloorPdf({ floor, plan: { type: "image/png", data: plainPng(30, 60) }, offices }).toString("latin1"))
    && /\/MediaBox \[0 0 1224 792\]/.test(make({ paper: "tabloid" }).toString("latin1")) && /\/MediaBox \[0 0 2592 1728\]/.test(make({ paper: "large" }).toString("latin1")));
  check("layout: the plan goes in as it was uploaded, a solid one without a second image", /\/Subtype \/Image \/Width 60 \/Height 30/.test(pdf) && !/\/SMask/.test(pdf) && /\/Plan Do/.test(pdf)
    && /Predictor 15/.test(buildFloorPdf({ floor, plan: { type: "image/png", data: plainPng(60, 30, 2) }, offices }).toString("latin1")));
  check("layout: the floor, its site and the day above the plan", pdf.includes("(Level 2) Tj") && pdf.includes("Tenants as of Dec 7, 2026) Tj") && pdf.includes("/Title (Level 2, Harbor Point: layout)"));
  check("layout: each room's name and its companies over it", ["(201) Tj", "(Northwind Labs) Tj", "(Contoso Legal) Tj", "(Fabrikam \\(Design\\)) Tj", "(204) Tj"].every((s) => pdf.includes(s)));
  check("layout: a room let from a later day says who and when", pdf.includes("(Tailspin) Tj") && pdf.includes("(from Mar 1, 2027) Tj"));
  check("layout: every drawn room outlined, tinted by its availability", (pdf.match(/ h f Q/g) || []).length === 4 && (pdf.match(/ h S Q/g) || []).length === 4 && pdf.includes("0.15 0.39 0.92 rg") && /\/Tint << \/ca 0\.24 >>/.test(pdf));
  check("layout: the key counts the rooms drawn", pdf.includes("(Occupied \\(2\\)) Tj") && pdf.includes("(Upcoming \\(1\\)) Tj") && pdf.includes("(Available \\(1\\)) Tj") && !pdf.includes("(Shared"));
  check("layout: a tenant whose room isn't drawn is named under the plan", /\(Not drawn on the plan: 299 \\\(Adatum\\\)\.\) Tj/.test(pdf));
  const byType = make({ colorBy: "type" }).toString("latin1");
  const byClass = make({ colorBy: "classification" }).toString("latin1");
  const bare = make({ colorBy: "none", roomNames: false }).toString("latin1");
  check("layout: colored by room type or classification, with that key", byType.includes("1 0 0 rg") && byType.includes("(Office \\(2\\)) Tj") && byType.includes("(No type \\(2\\)) Tj") && !byType.includes("(Lab")
    && byClass.includes("0 1 0 rg") && byClass.includes("(Classified: Secure \\(1\\)) Tj") && byClass.includes("(Unclassified \\(3\\)) Tj"));
  check("layout: or outlines only, and without the rooms' own names", !/ h f Q/.test(bare) && (bare.match(/ h S Q/g) || []).length === 4 && !bare.includes("(Occupied") && !bare.includes("(201) Tj") && bare.includes("(Northwind Labs) Tj") && !bare.includes("(204) Tj"));
  const byTenant = make({ colorBy: "tenant" }).toString("latin1");
  check("layout: colored by tenant, each company's rooms in its own color", (byTenant.match(/ h f Q/g) || []).length === 2 && (byTenant.match(/ h S Q/g) || []).length === 4
    && byTenant.includes("(Northwind Labs \\(1\\)) Tj") && byTenant.includes("(Several tenants \\(1\\)) Tj") && byTenant.includes("(No tenant \\(2\\)) Tj") && !byTenant.includes("(Adatum \\(") && !byTenant.includes("(Occupied"));

  // The scene the PDF is written from, which the browser draws a PNG from.
  const scene = floorScene({ floor, size: { width: 60, height: 30 }, offices, kinds, asOf: "2026-12-07", colorBy: "tenant" });
  const onPlan = ([x, y]) => x >= scene.plan.x - 0.01 && x <= scene.plan.x + scene.plan.width + 0.01 && y >= scene.plan.y - 0.01 && y <= scene.plan.y + scene.plan.height + 0.01;
  const onPage = (t) => t.x >= 0 && t.x <= scene.width && t.y >= 0 && t.y <= scene.height;
  check("scene: the page, with the plan and every drawn room on it", scene.width === 792 && scene.height === 612 && Math.abs(scene.plan.width / scene.plan.height - 2) < 0.001 && scene.rooms.length === 4 && scene.rooms.every((r) => r.points.every(onPlan)));
  check("scene: rooms carry their color, and a room nobody has is an outline only", scene.rooms.filter((r) => r.fill).length === 2 && scene.rooms.every((r) => /^#[0-9a-f]{6}$/.test(r.stroke) && r.alpha === 0.36 && r.line > 0));
  check("scene: the words over the rooms, and the texts and key around the plan", scene.words.some((w) => w.text === "Northwind Labs" && w.bold && w.width > 0 && onPlan([w.x, w.y])) && scene.texts[0].text === "Level 2" && scene.texts[0].bold
    && scene.texts.some((t) => t.text === "No tenant (2)") && scene.swatches.some((s) => s.alpha === 0) && scene.swatches.some((s) => s.alpha === 0.36) && [...scene.words, ...scene.texts, ...scene.swatches].every(onPage));
  let sizeless = null;
  try { floorScene({ floor, size: null, offices }); } catch (error) { sizeless = error; }
  check("scene: needs the plan's size", sizeless?.status === 400 && /Upload the floor's plan first/.test(sizeless.message));

  // A company's color: its own on every floor, and no two on a floor alike while there are colors left.
  const held = (id, ...companies) => ({ id, holders: companies.map(([companyId, companyName, companyColor]) => ({ companyId, companyName, companyColor })) });
  const n = PALETTE.length;
  const up = tenantColors([held(1, [3, "Contoso Legal"]), held(2, [4, "Northwind Labs"]), held(3, [4, "Northwind Labs"]), held(4, [3, "Contoso Legal"], [4, "Northwind Labs"]), held(5)]);
  const down = tenantColors([held(9, [4, "Northwind Labs"]), held(10, [20, "Fabrikam"])]);
  check("tenant colors: one for each company, the same on every floor", up.tenants.map((t) => t.name).join() === "Contoso Legal,Northwind Labs" && up.tenants[0].color !== up.tenants[1].color
    && up.rooms[2] === up.rooms[3] && up.rooms[2] === down.rooms[9] && up.tenants[1].rooms === 2);
  check("tenant colors: a room several companies have, and one nobody has, are apart", up.several.rooms === 1 && up.rooms[4] === up.several.color && !PALETTE.includes(up.rooms[4]) && up.none.rooms === 1 && !(5 in up.rooms));
  const clash = tenantColors([held(1, [2, "Adatum"]), held(2, [2 + n, "Tailspin"]), held(3, [3, "Contoso Legal"])]);
  check("tenant colors: two that ask for the same color get different ones", new Set(Object.values(clash.rooms)).size === 3 && clash.rooms[1] === PALETTE[2] && clash.rooms[3] === PALETTE[3]);
  const whole = [held(1, [2, "Adatum"]), held(2, [2 + n, "Tailspin"])];
  check("tenant colors: part of a floor is colored as the whole floor is", tenantColors([whole[1]], whole).rooms[2] === tenantColors(whole).rooms[2] && tenantColors([whole[1]], whole).tenants.length === 1);
  const crowd = tenantColors(Array.from({ length: n + 3 }, (_, i) => held(i + 1, [i + 1, `Company ${i + 1}`])));
  check("tenant colors: more companies than colors still get one each", crowd.tenants.length === n + 3 && crowd.tenants.every((t) => PALETTE.includes(t.color)) && new Set(crowd.tenants.map((t) => t.color)).size === n);
  const picked = tenantColors([held(1, [2, "Adatum", "#ABCDEF"]), held(2, [3, "Contoso Legal"]), held(3, [4, "Northwind Labs", PALETTE[3]])]);
  check("tenant colors: a color chosen for a company is its color, and nobody else's on the floor", picked.rooms[1] === "#abcdef" && picked.rooms[3] === PALETTE[3] && picked.rooms[2] === PALETTE[4]
    && picked.tenants.map((t) => t.chosen).join() === "true,false,true");

  let refused = [];
  for (const more of [{ plan: null }, { paper: "a0" }, { colorBy: "mood" }, { plan: { type: "image/png", data: Buffer.concat([plainPng(4, 4).subarray(0, 40), Buffer.alloc(8)]) } }]) {
    try { make(more); refused.push(null); } catch (error) { refused.push(error); }
  }
  check("layout: needs a plan it can read, and a paper and coloring it knows", refused.every((e) => e?.status === 400) && /Upload the floor's plan first/.test(refused[0].message) && /floor plan's PNG can't be read/.test(refused[3].message));

  // Words go inside the outline: in an L-shaped room they keep to one of its arms.
  const room = [[0, 0], [200, 0], [200, 60], [80, 60], [80, 220], [0, 220]];
  const placed = placeWords(room, [{ text: "210", scale: 0.8 }, { text: "Northwind Labs", bold: true }], { max: 12, min: 3 });
  check("layout: words are set inside the room's outline, as large as fits", placed.size > 6 && rectInside(room, placed.x - placed.width / 2, placed.y - placed.height / 2, placed.width, placed.height));
  const narrow = placeWords([[0, 0], [70, 0], [70, 300], [0, 300]], [{ text: "Harbor Point Properties", bold: true }], { max: 12, min: 3 });
  check("layout: a long name wraps before it shrinks", narrow.lines.length === 3 && narrow.size > 8 && narrow.width <= 70);
  const tiny = placeWords([[0, 0], [6, 0], [6, 6], [0, 6]], [{ text: "Northwind", bold: true }], { max: 12, min: 3 });
  check("layout: a room too small for its words has them at the smallest size", tiny.size === 3 && tiny.lines.length >= 1);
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
    const type = res.headers.get("content-type") || "";
    let data;
    if (type.includes("json")) data = await res.json().catch(() => ({}));
    else {
      const body = Buffer.from(await res.arrayBuffer());
      data = { bytes: body.length, type, body, disposition: res.headers.get("content-disposition") || "" };
    }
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
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ivm-facilities-"));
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
  const mk = async (name, sites) => (await admin.post("/api/companies", { name, sites })).data.company;
  const acme = await mk("Acme", [{ siteId: harbor.id }]);
  const globex = await mk("Globex", [{ siteId: harbor.id }]);
  const initech = await mk("Initech", [{ siteId: river.id }]);

  // A custom role that only looks at facilities.
  const leasing = (await admin.post("/api/roles", { name: "Leasing", directory: "read", visitors: "none", badges: "none", facilities: "read" })).data.role;
  const pw = { manny: password(), desk: password(), harborManager: password(), lee: password() };
  await admin.post("/api/users", { username: "manny", password: pw.manny, role: "manager" });
  await admin.post("/api/users", { username: "desk", password: pw.desk, role: "frontdesk" });
  await admin.post("/api/users", { username: "harborManager", password: pw.harborManager, role: "manager", sites: [harbor.id] });
  await admin.post("/api/users", { username: "lee", password: pw.lee, role: leasing.id });
  const as = async (u) => { const c = client(); await c.post("/api/auth/login", { username: u, password: pw[u] }); return c; };
  const manager = await as("manny");
  const desk = await as("desk");
  const harborManager = await as("harborManager");
  const lee = await as("lee");

  // --- who reaches facilities -----------------------------------------------------------------------
  check("access: managers change facilities", (await manager.get("/api/config")).data.access.facilities === "edit");
  check("access: front desk doesn't see them", (await desk.get("/api/config")).data.access.facilities === "none" && (await desk.get("/api/floors")).status === 403);
  check("access: a custom role can be given read", leasing.facilities === "read" && (await lee.get("/api/floors")).status === 200);
  check("access: which can't change anything", (await lee.post("/api/floors", { siteId: harbor.id, name: "Ground" })).status === 403);
  const roles = (await admin.get("/api/roles")).data.roles;
  check("access: Administrator and Manager have it by default, the others don't", roles.filter((r) => r.facilities === "edit").map((r) => r.id).sort().join() === "admin,manager"
    && roles.find((r) => r.id === "security").facilities === "none");
  check("access: a role's facilities level is checked", (await admin.put(`/api/roles/${leasing.id}`, { facilities: "manage" })).status === 400);
  check("access: kiosk and API roles can't have it", (await admin.put("/api/roles/kiosk", { facilities: "read" })).status === 400);
  check("access: the dashboard offers occupancy to those who see facilities", (await manager.get("/api/me/prefs")).data.available.includes("occupancy")
    && !(await desk.get("/api/me/prefs")).data.available.includes("occupancy"));

  // --- floors and plans ------------------------------------------------------------------------------
  let r = await manager.post("/api/floors", { siteId: harbor.id, name: "Level 1" });
  const level1 = r.data.floor;
  check("floors: added", r.status === 200 && level1.siteId === harbor.id && level1.planRef === null);
  check("floors: one name per site", (await manager.post("/api/floors", { siteId: harbor.id, name: "level 1" })).status === 409);
  const riverFloor = (await manager.post("/api/floors", { siteId: river.id, name: "Level 1" })).data.floor;
  check("floors: the same name at another site is fine", Boolean(riverFloor));
  check("floors: not at a site the account can't see", (await harborManager.post("/api/floors", { siteId: river.id, name: "Level 2" })).status === 403
    && (await harborManager.get(`/api/floors/${riverFloor.id}`)).status === 404
    && (await harborManager.get("/api/floors")).data.floors.every((f) => f.siteId === harbor.id));
  check("plans: only PNG or JPEG", (await manager.put(`/api/floors/${level1.id}/plan`, { dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" })).status === 400);
  check("plans: whose contents match", (await manager.put(`/api/floors/${level1.id}/plan`, { dataUrl: "data:image/png;base64,aGVsbG8gd29ybGQ=" })).status === 400);
  r = await manager.put(`/api/floors/${level1.id}/plan`, { dataUrl: PNG });
  const ref = r.data.floor?.planRef;
  check("plans: uploaded", r.status === 200 && /^[A-Za-z0-9_-]{16}$/.test(ref));
  r = await lee.get(`/api/floor-plans/${ref}`);
  check("plans: shown to those who see facilities", r.status === 200 && r.data.type === "image/png" && r.data.bytes > 0);
  check("plans: not to others", (await desk.get(`/api/floor-plans/${ref}`)).status === 403);
  const riverPlan = (await manager.put(`/api/floors/${riverFloor.id}/plan`, { dataUrl: PNG })).data.floor.planRef;
  check("plans: nor at sites the account can't see", (await harborManager.get(`/api/floor-plans/${riverPlan}`)).status === 404);
  check("plans: a new upload gets a new address", (await manager.put(`/api/floors/${level1.id}/plan`, { dataUrl: PNG })).data.floor.planRef !== ref
    && (await manager.get(`/api/floor-plans/${ref}`)).status === 404);

  // --- offices ---------------------------------------------------------------------------------------
  r = await manager.post("/api/offices", { floorId: level1.id, name: "101", sqft: 1200, x: 0.1, y: 0.1, w: 0.2, h: 0.15 });
  const o101 = r.data.office;
  check("offices: drawn on a floor", r.status === 200 && o101.status === "available" && o101.x === 0.1 && o101.w === 0.2);
  check("offices: one name per floor", (await manager.post("/api/offices", { floorId: level1.id, name: "101" })).status === 409);
  r = await manager.post("/api/offices", { floorId: level1.id, name: "102", sqft: 800, x: 0.9, y: 0.5, w: 0.5, h: 0.2 });
  const o102 = r.data.office;
  check("offices: kept on the plan", o102.w === 0.1 && o102.x === 0.9);
  check("offices: too small to see is refused", (await manager.post("/api/offices", { floorId: level1.id, name: "103", x: 0.5, y: 0.5, w: 0, h: 0.1 })).status === 400);
  check("offices: square feet must be a number", (await manager.post("/api/offices", { floorId: level1.id, name: "104", sqft: "big" })).status === 400);
  const o105 = (await manager.post("/api/offices", { floorId: level1.id, name: "105", sqft: 500 })).data.office;
  check("offices: needn't be drawn", o105.x === null && o105.status === "available");
  check("offices: no rate, no cost", o101.effectiveRate === null && o101.monthly === null);

  // --- outlines and scale ------------------------------------------------------------------------------
  // A plan 200 by 100 pixels (the header is all the server reads for its size).
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write("IHDR", 4, "latin1");
  ihdr.writeUInt32BE(200, 8);
  ihdr.writeUInt32BE(100, 12);
  ihdr[16] = 8;
  ihdr[17] = 2;
  const widePng = `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, Buffer.from("0000000049454e44ae426082", "hex")]).toString("base64")}`;
  const level2 = (await manager.post("/api/floors", { siteId: harbor.id, name: "Level 2" })).data.floor;
  check("scale: needs a plan first", (await manager.put(`/api/floors/${level2.id}/scale`, { from: [0, 0], to: [1, 0], feet: 100 })).status === 400);
  r = await manager.put(`/api/floors/${level2.id}/plan`, { dataUrl: widePng });
  check("plans: their size is kept", r.data.floor.planWidth === 200 && r.data.floor.planHeight === 100 && r.data.floor.scale === null);
  const ell = [[0, 0], [0.4, 0], [0.4, 0.2], [0.2, 0.2], [0.2, 0.4], [0, 0.4]];
  r = await manager.post("/api/offices", { floorId: level2.id, name: "L", points: ell });
  const lOffice = r.data.office;
  check("outlines: an office of any shape", r.status === 200 && lOffice.points.length === 6 && lOffice.x === 0 && lOffice.w === 0.4 && lOffice.h === 0.4);
  check("outlines: no size measured without a scale", lOffice.measuredSqft === null && lOffice.sqft === null);
  check("outlines: at least 3 points", (await manager.post("/api/offices", { floorId: level2.id, name: "Line", points: [[0, 0], [1, 1]] })).status === 400);
  check("outlines: points are [x, y]", (await manager.post("/api/offices", { floorId: level2.id, name: "Bad", points: [[0, 0], [1, "a"], [1, 1]] })).status === 400);
  check("outlines: kept on the plan", (await manager.post("/api/offices", { floorId: level2.id, name: "Edge", points: [[0.9, 0.9], [1.5, 0.9], [1.5, 1.5]] })).data.office.points.every((p) => p[0] <= 1 && p[1] <= 1));
  check("outlines: a rectangle becomes its corners", JSON.stringify((await manager.get(`/api/offices/${o101.id}`)).data.office.points) === "[[0.1,0.1],[0.3,0.1],[0.3,0.25],[0.1,0.25]]");
  check("scale: needs a longer line", (await manager.put(`/api/floors/${level2.id}/scale`, { from: [0, 0], to: [0.001, 0], feet: 10 })).status === 400);
  check("scale: read-only roles can't set it", (await lee.put(`/api/floors/${level2.id}/scale`, { from: [0, 0], to: [1, 0], feet: 100 })).status === 403);
  // A diagonal line: 0.3 of the width across and 0.8 of the height down, which is 0.4 widths
  // on a plan half as tall as it is wide: 0.5 widths long. 50 feet, so the plan is 100 ft by 50.
  r = await manager.put(`/api/floors/${level2.id}/scale`, { from: [0, 0], to: [0.3, 0.8], feet: 50 });
  check("scale: set from a line of known length", r.status === 200 && r.data.floor.scale.feet === 100 && r.data.floor.scale.line.feet === 50);
  r = (await manager.get(`/api/offices/${lOffice.id}`)).data.office;
  check("scale: an outline's area is measured", r.measuredSqft === 600);
  check("scale: but the size stays what was entered", r.sqft === null && (await manager.put(`/api/offices/${lOffice.id}`, { sqft: 640 })).data.office.sqft === 640);
  r = (await manager.put(`/api/offices/${lOffice.id}`, { points: [[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]] })).data.office;
  check("outlines: reshaped", r.points.length === 4 && r.measuredSqft === 1250 && r.sqft === 640);
  check("scale: kept when the plan is replaced by one of the same shape", (await manager.put(`/api/floors/${level2.id}/plan`, { dataUrl: widePng })).data.floor.scale?.feet === 100);
  check("scale: cleared when the new plan's shape differs", (await manager.put(`/api/floors/${level2.id}/plan`, { dataUrl: PNG })).data.floor.scale === null);
  await manager.put(`/api/floors/${level2.id}/scale`, { from: [0, 0], to: [1, 0], feet: 80 });
  check("scale: cleared on request", (await manager.put(`/api/floors/${level2.id}/scale`, { feet: null })).data.floor.scale === null);
  await manager.del(`/api/floors/${level2.id}`);

  // --- room types and classifications ------------------------------------------------------------------
  let kinds = (await lee.get("/api/facilities/room-kinds")).data;
  check("kinds: the room types to start with, with colors", kinds.types.map((t) => t.name).join() === "Office,Conference Room,Meeting Room,Storage,IT Room"
    && kinds.types.every((t) => /^#[0-9a-f]{6}$/.test(t.color)));
  check("kinds: offices and storage are assigned to companies, the rest are shared", kinds.types.filter((t) => t.assignable).map((t) => t.name).join() === "Office,Storage");
  check("kinds: classified as SCAR or SCIF, or unclassified", kinds.classes.map((c) => c.name).join() === "SCAR,SCIF" && kinds.unclassified.name === "Unclassified" && /^#/.test(kinds.unclassified.color));
  const typeId = (name) => kinds.types.find((t) => t.name === name).id;
  const classId = (name) => kinds.classes.find((c) => c.name === name).id;
  check("kinds: a new room is an office, unclassified", o101.roomType?.name === "Office" && o101.classification === null && o101.assignable);
  r = await manager.post("/api/offices", { floorId: level1.id, name: "Boardroom", sqft: 600, roomTypeId: typeId("Conference Room"), classId: classId("SCIF") });
  const boardroom = r.data.office;
  check("kinds: a conference room, classified SCIF", r.status === 200 && boardroom.roomType.name === "Conference Room" && boardroom.classification.name === "SCIF" && boardroom.classification.color === kinds.classes.find((c) => c.name === "SCIF").color);
  check("kinds: a type that isn't assigned is shared, with no rent", boardroom.status === "shared" && !boardroom.assignable && boardroom.monthly === null);
  check("kinds: and can't be assigned", (await manager.post(`/api/offices/${boardroom.id}/assignments`, { companyId: acme.id, startDate: "2020-01-01" })).status === 409);
  check("kinds: an unknown type or classification is refused", (await manager.put(`/api/offices/${boardroom.id}`, { roomTypeId: 9999 })).status === 400
    && (await manager.put(`/api/offices/${boardroom.id}`, { classId: 9999 })).status === 400);
  check("kinds: made unclassified again", (await manager.put(`/api/offices/${boardroom.id}`, { classId: null })).data.office.classification === null);
  check("kinds: read-only roles can't change the lists", (await lee.post("/api/facilities/room-types", { name: "Lab", color: "#123456" })).status === 403);
  r = await manager.post("/api/facilities/room-types", { name: "Lab", color: "#12AB56", assignable: false });
  const lab = r.data.type;
  check("kinds: a room type added, color kept in lower case", r.status === 200 && lab.color === "#12ab56" && !lab.assignable);
  check("kinds: colors must be #RRGGBB", (await manager.post("/api/facilities/room-types", { name: "Bad", color: "red" })).status === 400);
  check("kinds: names are unique", (await manager.post("/api/facilities/room-types", { name: "office", color: "#000000" })).status === 409);
  check("kinds: recolored and renamed", (await manager.put(`/api/facilities/room-types/${typeId("Meeting Room")}`, { name: "Huddle Room", color: "#0f766e" })).data.type.name === "Huddle Room");
  r = await manager.post("/api/facilities/room-classes", { name: "SAPF", color: "#9333ea" });
  check("kinds: a classified subcategory added", r.status === 200 && r.data.classification.name === "SAPF");
  check("kinds: Unclassified isn't a subcategory", (await manager.post("/api/facilities/room-classes", { name: "unclassified", color: "#000000" })).status === 400);
  check("kinds: the unclassified color is set", (await manager.put("/api/facilities/unclassified-color", { color: "#22C55E" })).data.color === "#22c55e");
  await manager.put(`/api/offices/${boardroom.id}`, { classId: classId("SCAR") });
  check("kinds: one in use can't be removed", (await manager.del(`/api/facilities/room-classes/${classId("SCAR")}`)).status === 409
    && (await manager.del(`/api/facilities/room-types/${typeId("Conference Room")}`)).status === 409);
  check("kinds: an unused one can", (await manager.del(`/api/facilities/room-types/${lab.id}`)).status === 200 && (await manager.del(`/api/facilities/room-classes/${r.data.classification.id}`)).status === 200);
  kinds = (await lee.get("/api/facilities/room-kinds")).data;
  check("kinds: counted", kinds.types.find((t) => t.name === "Conference Room").rooms === 1 && kinds.classes.find((c) => c.name === "SCAR").rooms === 1);
  check("kinds: the rooms list by type", (await manager.get(`/api/offices?roomTypeId=${typeId("Conference Room")}`)).data.offices.map((o) => o.name).join() === "Boardroom");
  // A type stays assignable while one of its rooms is assigned.
  const storeroom = (await manager.post("/api/offices", { floorId: level1.id, name: "Store 1", roomTypeId: typeId("Storage") })).data.office;
  await manager.post(`/api/offices/${storeroom.id}/assignments`, { companyId: acme.id, startDate: "2099-01-01" });
  check("kinds: a type stays assignable while one of its rooms is assigned", (await manager.put(`/api/facilities/room-types/${typeId("Storage")}`, { assignable: false })).status === 409);
  check("kinds: nor can such a room become a shared type", (await manager.put(`/api/offices/${storeroom.id}`, { roomTypeId: typeId("IT Room") })).status === 409);
  check("kinds: shared rooms aren't offered as free", !(await manager.get(`/api/offices?site=${harbor.id}&freeFrom=2030-01-01`)).data.offices.some((o) => o.name === "Boardroom"));
  // Several rooms at once.
  const spare = [];
  for (const name of ["S1", "S2"]) spare.push((await manager.post("/api/offices", { floorId: level1.id, name, sqft: 100 })).data.office);
  const bulkIds = [boardroom.id, ...spare.map((o) => o.id)];
  check("bulk: read-only roles can't", (await lee.post("/api/offices/bulk", { ids: bulkIds, patch: { classId: classId("SCIF") } })).status === 403);
  check("bulk: only some things change together", (await manager.post("/api/offices/bulk", { ids: bulkIds, patch: { name: "Same" } })).status === 400
    && (await manager.post("/api/offices/bulk", { ids: bulkIds, patch: {} })).status === 400);
  r = await manager.post("/api/offices/bulk", { ids: bulkIds, patch: { classId: classId("SCIF"), rate: 4.5, notes: "Secure wing" } });
  check("bulk: classification, rate and notes set on every room", r.status === 200 && r.data.updated === 3
    && (await manager.get(`/api/offices/${spare[1].id}`)).data.office.classification.name === "SCIF"
    && (await manager.get(`/api/offices/${spare[0].id}`)).data.office.rate === 4.5);
  r = await manager.post("/api/offices/bulk", { ids: [spare[0].id, storeroom.id], patch: { roomTypeId: typeId("IT Room") } });
  check("bulk: all or none, naming the room that can't", r.status === 409 && /^Store 1/.test(r.data.error)
    && (await manager.get(`/api/offices/${spare[0].id}`)).data.office.roomType.name === "Office", JSON.stringify(r.data));
  r = await manager.post("/api/offices/bulk", { ids: spare.map((o) => o.id), patch: { roomTypeId: typeId("IT Room"), classId: null, unavailable: true } });
  check("bulk: type made shared, unclassified, unavailable", r.status === 200 && (await manager.get(`/api/offices/${spare[0].id}`)).data.office.status === "unavailable");
  check("bulk delete: refused while one is assigned", (await manager.post("/api/offices/bulk-delete", { ids: [spare[0].id, storeroom.id] })).status === 409
    && (await manager.get(`/api/offices/${spare[0].id}`)).status === 200);
  check("bulk delete: deleted together", (await manager.post("/api/offices/bulk-delete", { ids: spare.map((o) => o.id) })).data.deleted === 2
    && (await manager.get(`/api/offices/${spare[1].id}`)).status === 404);
  for (const a of (await manager.get(`/api/offices/${storeroom.id}`)).data.office.assignments) await manager.del(`/api/office-assignments/${a.id}`);
  await manager.del(`/api/offices/${storeroom.id}`);
  await manager.del(`/api/offices/${boardroom.id}`);

  // --- rates -------------------------------------------------------------------------------------------
  check("rates: front desk can't set them", (await desk.put(`/api/facilities/site-rates/${harbor.id}`, { rate: 3 })).status === 403);
  check("rates: nor can read-only roles", (await lee.put(`/api/facilities/site-rates/${harbor.id}`, { rate: 3 })).status === 403);
  check("rates: a site's, for every classification at once", Object.values((await manager.put(`/api/facilities/site-rates/${harbor.id}`, { rate: 3 })).data.rates).join() === "3,3,3");
  r = (await manager.get(`/api/offices/${o101.id}`)).data.office;
  check("rates: an office without its own uses the site's", r.effectiveRate === 3 && r.rateSource === "site" && r.monthly === 3600);
  r = (await manager.put(`/api/offices/${o101.id}`, { rate: 2.5 })).data.office;
  check("rates: an office's own wins over the site's", r.effectiveRate === 2.5 && r.rateSource === "office" && r.monthly === 3000);
  check("rates: a negative one is refused", (await manager.put(`/api/offices/${o101.id}`, { rate: -1 })).status === 400);
  check("rates: a company's", (await manager.put(`/api/facilities/company-rates/${acme.id}`, { rate: 2 })).data.rates[0] === 2);
  check("rates: not for a company at sites the account can't see", (await harborManager.put(`/api/facilities/company-rates/${initech.id}`, { rate: 2 })).status === 404);
  r = (await lee.get("/api/facilities/rates")).data;
  check("rates: listed", r.classes[0].name === "Unclassified" && r.sites.find((s) => s.siteId === harbor.id).rates[0] === 3 && r.companies.some((c) => c.companyId === acme.id && c.rates[0] === 2));
  await manager.put(`/api/facilities/company-rates/${initech.id}`, { rate: 4 });
  check("rates: a company's own rates aren't listed for an account that can't see the company", (await manager.get("/api/facilities/rates")).data.companies.some((c) => c.companyId === initech.id)
    && !(await harborManager.get("/api/facilities/rates")).data.companies.some((c) => c.companyId === initech.id) && (await harborManager.get("/api/facilities/rates")).data.companies.some((c) => c.companyId === acme.id));
  check("assigning: not to a company at sites the account can't see", (await harborManager.post(`/api/offices/${o101.id}/assignments`, { companyId: initech.id, startDate: "2031-01-01" })).status === 400);

  // --- assigning --------------------------------------------------------------------------------------
  check("assign: front desk can't", (await desk.post(`/api/offices/${o101.id}/assignments`, { companyId: acme.id, startDate: "2020-01-01" })).status === 403);
  check("assign: needs a real date", (await manager.post(`/api/offices/${o101.id}/assignments`, { companyId: acme.id, startDate: "2020-02-30" })).status === 400);
  check("assign: ending after it starts", (await manager.post(`/api/offices/${o101.id}/assignments`, { companyId: acme.id, startDate: "2020-02-01", endDate: "2020-01-01" })).status === 400);
  check("assign: needs a company", (await manager.post(`/api/offices/${o101.id}/assignments`, { companyId: 9999, startDate: "2020-02-01" })).status === 400);
  r = await manager.post(`/api/offices/${o101.id}/assignments`, { companyId: acme.id, startDate: "2020-01-01", notes: "Lease 44" });
  const lease = r.data.assignment;
  check("assign: an office to a company", r.status === 200 && r.data.office.status === "occupied" && r.data.office.current.companyName === "Acme" && lease.createdBy === "manny");
  check("assign: the company's rate wins", r.data.office.effectiveRate === 2 && r.data.office.rateSource === "company" && r.data.office.monthly === 2400);
  r = await manager.post(`/api/offices/${o101.id}/assignments`, { companyId: globex.id, startDate: "2030-01-01" });
  check("assign: a room let whole can't take another company", r.status === 409 && /overlaps Acme/.test(r.data.error) && /fully let/.test(r.data.error));
  r = await manager.post(`/api/offices/${o102.id}/assignments`, { companyId: globex.id, startDate: "2099-01-01", endDate: "2099-12-31" });
  check("assign: from a later date shows as upcoming", r.status === 200 && r.data.office.status === "upcoming" && r.data.office.next.companyName === "Globex" && r.data.office.current === null);
  check("assign: before it, someone else may have it", (await manager.post(`/api/offices/${o102.id}/assignments`, { companyId: acme.id, startDate: "2098-01-01", endDate: "2098-12-31" })).status === 200);
  check("assign: but not across it", (await manager.post(`/api/offices/${o102.id}/assignments`, { companyId: acme.id, startDate: "2099-12-01" })).status === 409);
  check("unavailable: not while assigned", (await manager.put(`/api/offices/${o102.id}`, { unavailable: true })).status === 409);
  r = await manager.put(`/api/offices/${o105.id}`, { unavailable: true });
  check("unavailable: marked", r.status === 200 && r.data.office.status === "unavailable");
  check("unavailable: can't be assigned", (await manager.post(`/api/offices/${o105.id}/assignments`, { companyId: acme.id, startDate: "2020-01-01" })).status === 409);

  // --- several at once, from the company --------------------------------------------------------------
  const extra = [];
  for (const name of ["106", "107"]) extra.push((await manager.post("/api/offices", { floorId: level1.id, name, sqft: 300 })).data.office);
  r = (await manager.get(`/api/offices?site=${harbor.id}&freeFrom=2099-06-01`)).data.offices.map((o) => o.name).sort();
  check("free: only offices that can be assigned for the dates", r.join() === "106,107", r.join());
  r = (await manager.get(`/api/offices?site=${harbor.id}&freeFrom=2097-01-01&freeTo=2097-12-31`)).data.offices.map((o) => o.name).sort();
  check("free: an office assigned only later is free before then", r.join() === "102,106,107", r.join());
  check("free: dates are checked", (await manager.get("/api/offices?freeFrom=2099-13-01")).status === 400);
  check("several: front desk can't", (await desk.post(`/api/companies/${globex.id}/offices`, { officeIds: extra.map((o) => o.id), startDate: "2030-01-01" })).status === 403);
  r = await manager.post(`/api/companies/${globex.id}/offices`, { officeIds: [...extra.map((o) => o.id), o101.id], startDate: "2030-01-01" });
  check("several: all or none, naming the office that can't", r.status === 409 && /^Office 101/.test(r.data.error)
    && (await manager.get(`/api/offices/${extra[0].id}`)).data.office.assignments.length === 0, JSON.stringify(r.data));
  r = await manager.post(`/api/companies/${globex.id}/offices`, { officeIds: extra.map((o) => o.id), startDate: "2030-01-01", endDate: "2030-12-31", notes: "Swing space" });
  check("several: assigned to the company together", r.status === 200 && r.data.assigned === 2
    && (await manager.get(`/api/offices/${extra[1].id}`)).data.office.assignments[0].companyName === "Globex");
  for (const o of extra) {
    for (const a of (await manager.get(`/api/offices/${o.id}`)).data.office.assignments) await manager.del(`/api/office-assignments/${a.id}`);
    await manager.del(`/api/offices/${o.id}`);
  }

  // --- what a company has ----------------------------------------------------------------------------
  r = (await lee.get(`/api/companies/${acme.id}/facilities`)).data;
  check("company: its offices now and later", r.offices.length === 2 && r.offices[0].when === "current" && r.offices[0].officeName === "101" && r.offices[1].when === "upcoming");
  check("company: with its rates and what it pays now", r.rates[0] === 2 && r.totals.offices === 1 && r.totals.sqft === 1200 && r.totals.monthly === 2400);
  r = (await manager.get(`/api/facilities/summary?siteId=${harbor.id}`)).data.summary;
  check("summary: offices by status", r.offices === 3 && r.occupied === 1 && r.upcoming === 1 && r.unavailable === 1 && r.available === 0);
  check("summary: square feet and rent", r.sqft.total === 2500 && r.sqft.occupied === 1200 && r.sqft.available === 800 && r.monthly === 2400 && r.asking === 2400);
  check("summary: by status in the list too", (await manager.get("/api/offices?status=upcoming")).data.offices.map((o) => o.name).join() === "102");

  // --- deleting, merging and ending -------------------------------------------------------------------
  r = await admin.del(`/api/companies/${acme.id}`);
  check("company: not deleted while it has offices", r.status === 409 && /101/.test(r.data.error));
  check("offices: not deleted while assigned", (await manager.del(`/api/offices/${o101.id}`)).status === 409);
  check("floors: nor their floor", (await manager.del(`/api/floors/${level1.id}`)).status === 409);
  r = await manager.post("/api/companies/merge", { intoId: acme.id, fromIds: [globex.id] });
  check("merge: offices follow the company", r.status === 200 && (await manager.get(`/api/offices/${o102.id}`)).data.office.assignments.every((a) => a.companyId === acme.id));
  r = await manager.put(`/api/office-assignments/${lease.id}`, { endDate: "2020-12-31" });
  check("end: an assignment ended frees the office", r.status === 200 && r.data.office.status === "available" && r.data.assignment.endDate === "2020-12-31");
  r = (await manager.get(`/api/offices/${o101.id}`)).data.office;
  check("end: and stays as its history", r.assignments.length === 1 && r.assignments[0].companyName === "Acme" && r.assignments[0].notes === "Lease 44");
  check("end: the office's own rate applies again", r.effectiveRate === 2.5 && r.monthly === 3000);
  check("history: the company keeps it too", (await manager.get(`/api/companies/${acme.id}/facilities`)).data.offices.some((o) => o.when === "ended" && o.officeName === "101"));
  for (const a of (await manager.get(`/api/offices/${o102.id}`)).data.office.assignments) await manager.del(`/api/office-assignments/${a.id}`);
  check("remove: an assignment made by mistake", (await manager.get(`/api/offices/${o102.id}`)).data.office.assignments.length === 0);
  check("company: deleted once it has no offices", (await admin.del(`/api/companies/${acme.id}`)).status === 200);
  check("history: names the company it was", (await manager.get(`/api/offices/${o101.id}`)).data.office.assignments[0].companyName === "Acme");
  check("site: can't be removed while it has floors", (await admin.del(`/api/sites/${river.id}`)).status === 409);
  // --- rates for each classification ---------------------------------------------------------------------
  const { classes: roomClasses } = (await manager.get("/api/facilities/room-kinds")).data;
  const scif = roomClasses.find((c) => c.name === "SCIF");
  const scar = roomClasses.find((c) => c.name === "SCAR");
  const level9 = (await manager.post("/api/floors", { siteId: harbor.id, name: "Level 9" })).data.floor;
  const room = async (name, extra = {}) => (await manager.post("/api/offices", { floorId: level9.id, name, sqft: 100, ...extra })).data.office;
  r = await manager.put(`/api/facilities/site-rates/${harbor.id}`, { rates: { 0: 3, [scif.id]: 9, [scar.id]: 6 } });
  check("class rates: a site has one for each", r.status === 200 && r.data.rates[scif.id] === 9 && r.data.rates[scar.id] === 6 && r.data.rates[0] === 3, JSON.stringify(r.data));
  const plainRoom = await room("901");
  const scifRoom = await room("902", { classId: scif.id });
  const scarRoom = await room("903", { classId: scar.id });
  check("class rates: a room is offered at its classification's", plainRoom.askingRate === 3 && scifRoom.askingRate === 9 && scarRoom.askingRate === 6 && scifRoom.askingMonthly === 900, JSON.stringify([plainRoom.askingRate, scifRoom.askingRate, scarRoom.askingRate]));
  r = (await manager.put(`/api/offices/${plainRoom.id}`, { classId: scif.id })).data.office;
  check("class rates: changing a room's classification changes its rate", r.askingRate === 9);
  await manager.put(`/api/offices/${plainRoom.id}`, { classId: null });
  check("class rates: a classification that isn't one is refused", (await manager.put(`/api/facilities/site-rates/${harbor.id}`, { rates: { 99999: 3 } })).status === 400);
  check("class rates: nor a negative rate, and none are saved", (await manager.put(`/api/facilities/site-rates/${harbor.id}`, { rates: { 0: 8, [scif.id]: -1 } })).status === 400
    && (await manager.get("/api/facilities/rates")).data.sites.find((s) => s.siteId === harbor.id).rates[0] === 3);
  const tenantCo = await mk("Rated Tenant", [{ siteId: harbor.id }]);
  r = await manager.put(`/api/facilities/company-rates/${tenantCo.id}`, { rates: { [scif.id]: 7 } });
  check("class rates: a tenant has its own for one classification", r.status === 200 && Object.keys(r.data.rates).join() === String(scif.id));
  await manager.post(`/api/offices/${scifRoom.id}/assignments`, { companyId: tenantCo.id, startDate: "2020-01-01" });
  await manager.post(`/api/offices/${scarRoom.id}/assignments`, { companyId: tenantCo.id, startDate: "2020-01-01" });
  r = (await manager.get(`/api/offices/${scifRoom.id}`)).data.office;
  check("class rates: the tenant's wins for that classification", r.effectiveRate === 7 && r.rateSource === "company" && r.monthly === 700 && r.askingRate === 9);
  r = (await manager.get(`/api/offices/${scarRoom.id}`)).data.office;
  check("class rates: and the site's applies to the others", r.effectiveRate === 6 && r.rateSource === "site" && r.monthly === 600);
  r = (await manager.put(`/api/offices/${scifRoom.id}`, { rate: 8 })).data.office;
  check("class rates: an office's own beats the site's, not the tenant's", r.effectiveRate === 7 && r.askingRate === 8);
  r = (await manager.get(`/api/companies/${tenantCo.id}/facilities`)).data;
  check("class rates: on the company's page", r.rates[scif.id] === 7 && r.classes.length === 3 && r.totals.monthly === 1300, JSON.stringify(r).slice(0, 300));
  r = await manager.put(`/api/facilities/site-rates/${harbor.id}`, { rates: { [scar.id]: null } });
  check("class rates: empty clears one", r.data.rates[scar.id] === undefined && (await manager.get(`/api/offices/${scarRoom.id}`)).data.office.effectiveRate === null);
  const tempClass = (await manager.post("/api/facilities/room-classes", { name: "Temp class" })).data;
  const tempId = (await manager.get("/api/facilities/room-kinds")).data.classes.find((c) => c.name === "Temp class").id;
  r = await manager.put(`/api/facilities/site-rates/${harbor.id}`, { rates: { [tempId]: 5 } });
  await manager.del(`/api/facilities/room-classes/${tempId}`);
  check("class rates: a removed classification's go with it", r.data.rates[tempId] === 5 && (await manager.get("/api/facilities/rates")).data.sites.find((s) => s.siteId === harbor.id).rates[tempId] === undefined, JSON.stringify(tempClass).slice(0, 100));
  check("class rates: changes are audited with the classification", (await admin.get("/api/audit?action=facilities.company_rate")).data.entries.some((e) => e.target === "Rated Tenant" && /SCIF \$7/.test(e.detail)));

  // --- when a let room comes free ---------------------------------------------------------------------------
  const letRoom = await room("910");
  const letTo = (office, startDate, endDate = null) => manager.post(`/api/offices/${office.id}/assignments`, { companyId: tenantCo.id, startDate, endDate });
  const freeInfo = async (id) => (await manager.get("/api/offices?status=")).data.offices.find((o) => o.id === id);
  r = await freeInfo(letRoom.id);
  check("available: a free room has no date", r.availableFrom === null && r.openEnded === false && r.status === "available");
  await letTo(letRoom, "2020-01-01", "2099-06-30");
  r = await freeInfo(letRoom.id);
  check("available: the day after its lease ends", r.availableFrom === "2099-07-01" && r.availableUntil === null && r.status === "occupied", JSON.stringify(r).slice(0, 200));
  await letTo(letRoom, "2099-07-01", "2099-12-31");
  check("available: past a lease that follows straight on", (await freeInfo(letRoom.id)).availableFrom === "2100-01-01");
  await letTo(letRoom, "2100-03-01");
  r = await freeInfo(letRoom.id);
  check("available: with the day a later lease starts", r.availableFrom === "2100-01-01" && r.availableUntil === "2100-03-01");
  const runsOn = await room("911");
  await letTo(runsOn, "2020-01-01");
  r = await freeInfo(runsOn.id);
  check("available: no date for a lease with no end", r.availableFrom === null && r.openEnded === true);
  const comingUp = await room("912");
  await letTo(comingUp, "2098-01-01", "2098-12-31");
  r = await freeInfo(comingUp.id);
  check("available: for a room let later, after that lease", r.status === "upcoming" && r.availableFrom === "2099-01-01");

  // --- the layout as a PDF ---------------------------------------------------------------------------------
  layoutPdfTests();
  const sheet = (await manager.post("/api/floors", { siteId: harbor.id, name: "Mezzanine" })).data.floor;
  check("layout PDF: needs the floor's plan", (await manager.get(`/api/floors/${sheet.id}/layout.pdf`)).status === 400);
  await manager.put(`/api/floors/${sheet.id}/plan`, { dataUrl: `data:image/png;base64,${plainPng(80, 40).toString("base64")}` });
  const suite = (await manager.post("/api/offices", { floorId: sheet.id, name: "S-1", sqft: 100, points: [[0.1, 0.1], [0.6, 0.1], [0.6, 0.8], [0.1, 0.8]] })).data.office;
  await manager.post("/api/offices", { floorId: sheet.id, name: "S-2", sqft: 100, points: [[0.65, 0.1], [0.9, 0.1], [0.9, 0.8], [0.65, 0.8]] });
  await manager.post(`/api/offices/${suite.id}/assignments`, { companyId: tenantCo.id, startDate: "2020-01-01" });
  r = await lee.get(`/api/floors/${sheet.id}/layout.pdf`);
  const sheetText = r.data.body ? r.data.body.toString("latin1") : "";
  check("layout PDF: for anyone who sees facilities, with the tenants over their rooms", r.status === 200 && r.data.type === "application/pdf" && sheetText.startsWith("%PDF-") && sheetText.includes("(Rated Tenant) Tj") && sheetText.includes("(S-2) Tj") && sheetText.includes("(Mezzanine) Tj"),
    `${r.status} ${(sheetText.match(/\([^)]*\) Tj/g) || []).join(" ")}`);
  check("layout PDF: saved under the site, the floor and the day", /^attachment; filename="Harbor Point Mezzanine layout \d{4}-\d\d-\d\d\.pdf"/.test(r.data.disposition));
  check("layout PDF: on the paper and with the coloring asked for", /\/MediaBox \[0 0 1224 792\]/.test((await manager.get(`/api/floors/${sheet.id}/layout.pdf?paper=tabloid&color=none&names=0`)).data.body.toString("latin1"))
    && (await manager.get(`/api/floors/${sheet.id}/layout.pdf?paper=a0`)).status === 400 && (await manager.get(`/api/floors/${sheet.id}/layout.pdf?color=mood`)).status === 400);
  r = await lee.get(`/api/floors/${sheet.id}`);
  const tint = r.data.tenantColors;
  check("floor plan: a color for each company with a room on the floor", tint.tenants.length === 1 && tint.tenants[0].name === "Rated Tenant" && tint.tenants[0].rooms === 1 && PALETTE.includes(tint.tenants[0].color)
    && tint.rooms[suite.id] === tint.tenants[0].color && Object.keys(tint.rooms).length === 1 && tint.none.rooms === 1 && tint.several.rooms === 0, JSON.stringify(tint));
  const tinted = (await lee.get(`/api/floors/${sheet.id}/layout.pdf?color=tenant`)).data.body.toString("latin1");
  check("layout PDF: colored by tenant", tinted.includes("(Rated Tenant \\(1\\)) Tj") && tinted.includes("(No tenant \\(1\\)) Tj") && (tinted.match(/ h f Q/g) || []).length === 1);
  r = await manager.put(`/api/facilities/company-colors/${tenantCo.id}`, { color: "#FF0000" });
  const red = (await lee.get(`/api/floors/${sheet.id}`)).data.tenantColors;
  check("company color: chosen by those who edit facilities, and used on the plan and in the PDF", r.status === 200 && r.data.color === "#ff0000" && red.tenants[0].color === "#ff0000" && red.tenants[0].chosen === true && red.rooms[suite.id] === "#ff0000"
    && (await lee.get(`/api/floors/${sheet.id}/layout.pdf?color=tenant`)).data.body.toString("latin1").includes("/Deep gs 1 0 0 rg"), JSON.stringify(red));
  check("company color: #RRGGBB only, not for those who only read, nor a company at sites the account can't see", (await manager.put(`/api/facilities/company-colors/${tenantCo.id}`, { color: "red" })).status === 400
    && (await lee.put(`/api/facilities/company-colors/${tenantCo.id}`, { color: "#00ff00" })).status === 403 && (await harborManager.put(`/api/facilities/company-colors/${initech.id}`, { color: "#00ff00" })).status === 404);
  r = await manager.put(`/api/facilities/company-colors/${tenantCo.id}`, { color: null });
  const back = (await lee.get(`/api/floors/${sheet.id}`)).data.tenantColors;
  check("company color: cleared, the company has the one given out again", r.status === 200 && r.data.color === null && back.tenants[0].color === tint.tenants[0].color && back.tenants[0].chosen === false);
  check("company color: changes are logged", (await admin.get("/api/audit?action=facilities.company_color")).data.entries.some((e) => /Rated Tenant/.test(JSON.stringify(e)) && /#ff0000/.test(JSON.stringify(e))));
  r = await lee.get(`/api/floors/${sheet.id}/layout.json?paper=tabloid&color=tenant`);
  check("layout PNG: the same layout for the browser to draw, and where the plan's picture is", r.status === 200 && r.data.scene.width === 1224 && r.data.scene.height === 792 && r.data.scene.rooms.length === 2
    && r.data.scene.words.some((w) => w.text === "Rated Tenant") && r.data.scene.halo.alpha > 0 && /^Harbor Point Mezzanine layout \d{4}-\d\d-\d\d$/.test(r.data.name) && (await lee.get(r.data.plan)).status === 200, JSON.stringify(r.data).slice(0, 300));
  const loft = (await manager.post("/api/floors", { siteId: harbor.id, name: "Loft" })).data.floor;
  check("layout PNG: needs the floor's plan, and a paper and coloring it knows", (await manager.get(`/api/floors/${loft.id}/layout.json`)).status === 400
    && (await manager.get(`/api/floors/${sheet.id}/layout.json?paper=a0`)).status === 400 && (await manager.get(`/api/floors/${sheet.id}/layout.json?color=mood`)).status === 400);
  await manager.del(`/api/floors/${loft.id}`);
  check("layout PNG: not for the front desk, nor a floor at a site the account can't see", (await desk.get(`/api/floors/${sheet.id}/layout.json`)).status === 403 && (await harborManager.get(`/api/floors/${riverFloor.id}/layout.json`)).status === 404);
  check("layout PNG: downloads are logged", (await admin.get("/api/audit?action=floor.layout_png")).data.entries.some((e) => /Harbor Point: Mezzanine/.test(JSON.stringify(e))));
  check("layout PDF: not for the front desk, nor a floor at a site the account can't see", (await desk.get(`/api/floors/${sheet.id}/layout.pdf`)).status === 403 && (await harborManager.get(`/api/floors/${riverFloor.id}/layout.pdf`)).status === 404);
  check("layout PDF: downloads are logged", (await admin.get("/api/audit?action=floor.layout_pdf")).data.entries.some((e) => /Harbor Point: Mezzanine/.test(JSON.stringify(e))));

  check("floors: deleted with their offices", (await manager.del(`/api/floors/${level1.id}`)).status === 200 && (await manager.get(`/api/offices/${o101.id}`)).status === 404);
  check("audit: assignments are logged", (await admin.get("/api/audit?action=office.assign")).data.entries.some((e) => /Acme from 2020-01-01/.test(e.detail)));

  server.kill();
  await new Promise((r2) => setTimeout(r2, 300));
  fs.rmSync(dataDir, { recursive: true, force: true });
}

main().catch((error) => {
  check("ran without throwing", false, error.stack || error.message);
}).finally(() => {
  if (server && server.exitCode === null) server.kill();
  process.exit(report() ? 0 : 1);
});

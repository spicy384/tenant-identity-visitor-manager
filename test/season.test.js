/**
 * The seasonal look: the days it shows on (over a new year), what an administrator may set and
 * that it is logged, who is told of it (the sign-in page, the staff pages, a paired kiosk only
 * when kiosks are on), each person's own switch, the kiosk port serving what the kiosk needs
 * for it and nothing more, and that none of it prints.
 */
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createChecker } = require("./helpers/assert");
const { createSeason, SEASON } = require("../season");
const { inSeason } = require("../public/season.js");

const PROJECT = path.join(__dirname, "..");
const PORT = Number(process.env.TEST_PORT) || 3979;
const KIOSK_PORT = Number(process.env.TEST_KIOSK_PORT) || 3980;
const BASE = `http://127.0.0.1:${PORT}`;
const KBASE = `http://127.0.0.1:${KIOSK_PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ivm-season-"));
const { check, report } = createChecker("Seasonal look");
const password = () => crypto.randomBytes(18).toString("base64url");
const read = (file) => fs.readFileSync(path.join(PROJECT, file), "utf8");

// --- the days ------------------------------------------------------------------------------------
const dates = { ...SEASON, when: "dates" };
const on = (y, m, d, h = 12, s = dates) => inSeason(s, new Date(y, m - 1, d, h));
check("days: December 1 to January 2, both included", on(2026, 12, 1, 0) && on(2026, 12, 25) && on(2026, 12, 31, 23) && on(2027, 1, 1, 0) && on(2027, 1, 2, 23));
check("days: not the day before, nor the day after", !on(2026, 11, 30, 23) && !on(2027, 1, 3, 0) && !on(2026, 7, 4));
check("days: every year", on(2031, 12, 12) && !on(2031, 2, 1));
check("days: a season inside one year too", on(2027, 3, 5, 12, { when: "dates", from: "03-01", to: "03-31" }) && !on(2027, 12, 25, 12, { when: "dates", from: "03-01", to: "03-31" }));
check("days: on now is any day, off is none", on(2026, 7, 4, 12, { ...SEASON, when: "on" }) && !on(2026, 12, 25, 12, { ...SEASON, when: "off" }));
check("days: nothing known is off", !inSeason(null) && !inSeason(undefined) && !inSeason({}));

// --- what is kept --------------------------------------------------------------------------------
{
  let doc;
  const season = createSeason({ db: { readDoc: (name, fallback) => doc ?? fallback, writeDoc: (name, value) => { doc = value; } } });
  const s = season.get();
  check("kept: on in its season, for everyone, kiosks too, until something is set", s.when === "dates" && s.from === "12-01" && s.to === "01-02" && s.snow === "light" && s.characters && s.lights && s.kiosks && s.moving);
  doc = { when: "always", snow: 7, kiosks: "no", lights: false, from: "01-01" };
  const odd = season.get();
  check("kept: something unreadable is the default, the rest stays", odd.when === "dates" && odd.snow === "light" && odd.kiosks === true && odd.lights === false && odd.from === "12-01");
  doc = null;
  check("kiosks: none when it is off, or off for kiosks", season.forKiosk().id === "christmas" && season.save({ kiosks: false }) && season.forKiosk() === null && season.save({ kiosks: true, when: "off" }) && season.forKiosk() === null);
}

// --- over HTTP -----------------------------------------------------------------------------------

function client(base = BASE) {
  const jar = {};
  let csrf = null;
  async function call(method, url, body) {
    const headers = base === KBASE ? { "x-kiosk-request": "1" } : {};
    if (body !== undefined) headers["content-type"] = "application/json";
    if (csrf && method !== "GET") headers["x-csrf-token"] = csrf;
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.cookie = cookie;
    const res = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const at = pair.indexOf("=");
      jar[pair.slice(0, at)] = pair.slice(at + 1);
    }
    const data = await res.json().catch(() => ({}));
    if (data.csrfToken) csrf = data.csrfToken;
    return { status: res.status, data };
  }
  return { get: (u) => call("GET", u), post: (u, b = {}) => call("POST", u, b), put: (u, b = {}) => call("PUT", u, b) };
}

async function up(url) {
  for (let i = 0; i < 80; i += 1) {
    try {
      if ((await fetch(url)).ok) return true;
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
    env: { ...process.env, PORT: String(PORT), KIOSK_PORT: String(KIOSK_PORT), DATA_DIR, DB_KEY: crypto.randomBytes(32).toString("hex"), DB_KEY_FILE: "" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let log = "";
  server.stdout.on("data", (d) => { log += d; });
  server.stderr.on("data", (d) => { log += d; });
  if (!(await up(`${BASE}/api/auth/me`)) || !(await up(`${KBASE}/kiosk/`))) {
    console.error(log);
    throw new Error("server did not start");
  }

  const admin = client();
  let r = await admin.get("/api/auth/me");
  check("sign-in page: told before anyone has an account", r.data.setupRequired && r.data.season?.when === "dates");
  await admin.post("/api/auth/setup", { username: "admin", password: password(), siteName: "Harbor Point" });
  const pw = password();
  await admin.post("/api/users", { username: "vic", password: pw, role: "viewer" });
  const viewer = client();
  r = await viewer.get("/api/auth/me");
  check("sign-in page: and once there are accounts", !r.data.authenticated && r.data.season?.from === "12-01" && r.data.season?.to === "01-02");
  await viewer.post("/api/auth/login", { username: "vic", password: pw });
  r = await viewer.get("/api/config");
  check("staff pages: everyone signed in gets it with the configuration", r.status === 200 && r.data.season.id === "christmas" && r.data.season.when === "dates");

  // --- each person's own switch ---
  check("own switch: on until they turn it off", (await viewer.get("/api/me/prefs")).data.season === true);
  r = await viewer.put("/api/me/prefs", { season: false });
  check("own switch: off is kept with the account", r.status === 200 && r.data.season === false && (await viewer.get("/api/me/prefs")).data.season === false);
  check("own switch: for them only", (await admin.get("/api/me/prefs")).data.season === true && (await viewer.get("/api/config")).data.season.when === "dates");
  check("own switch: another choice leaves it alone", (await viewer.put("/api/me/prefs", { appearance: "dark" })).data.season === false);
  check("own switch: on or off, nothing else", (await viewer.put("/api/me/prefs", { season: "no" })).status === 400 && (await viewer.put("/api/me/prefs", { season: null })).status === 400);
  check("own switch: and on again", (await viewer.put("/api/me/prefs", { season: true })).data.season === true);

  // --- Settings > Seasonal look ---
  check("settings: administrators only", (await viewer.get("/api/settings/season")).status === 403 && (await viewer.put("/api/settings/season", { when: "off" })).status === 403
    && (await client().get("/api/settings/season")).status === 401 && (await admin.get("/api/settings/season")).data.when === "dates");
  check("settings: only what there is to choose", (await admin.put("/api/settings/season", { when: "always" })).status === 400 && (await admin.put("/api/settings/season", { snow: "blizzard" })).status === 400
    && (await admin.put("/api/settings/season", { lights: "yes" })).status === 400);
  r = await admin.put("/api/settings/season", { when: "on", snow: "nope" });
  check("settings: one wrong refuses the lot", r.status === 400 && (await admin.get("/api/settings/season")).data.when === "dates");
  r = await admin.put("/api/settings/season", { when: "on", snow: "heavy", moving: false });
  check("settings: saved, the rest left as it was", r.status === 200 && r.data.when === "on" && r.data.snow === "heavy" && r.data.moving === false && r.data.characters === true);
  check("settings: at the next look", (await viewer.get("/api/config")).data.season.when === "on" && (await client().get("/api/auth/me")).data.season.snow === "heavy");
  check("settings: the season's days aren't for changing", (await admin.put("/api/settings/season", { from: "01-01", id: "x" })).data.from === "12-01");
  r = await admin.get("/api/audit?limit=50");
  const logged = JSON.stringify(r.data).match(/settings\.season/g) || [];
  check("settings: logged, once for one change and not for none", logged.length === 1 && /shown now, whatever the date; heavy snow; movement off/.test(JSON.stringify(r.data)), JSON.stringify(r.data).slice(0, 400));

  // --- the kiosk ---
  const site = (await admin.get("/api/config")).data.sites[0];
  const kiosk = client(KBASE);
  r = await kiosk.get("/kiosk/api/config");
  check("kiosk: an unpaired one is told nothing of it", r.status === 401 && r.data.season === undefined);
  const { code } = (await admin.post("/api/kiosks", { name: "Lobby iPad", siteId: site.id })).data;
  await kiosk.post("/kiosk/api/pair", { code });
  check("kiosk: a paired one is", (await kiosk.get("/kiosk/api/config")).data.season?.when === "on");
  await admin.put("/api/settings/season", { kiosks: false });
  check("kiosk: not with kiosks off; the staff pages go on", (await kiosk.get("/kiosk/api/config")).data.season === null && (await viewer.get("/api/config")).data.season.when === "on");
  await admin.put("/api/settings/season", { kiosks: true, when: "off" });
  check("kiosk: nor with it off", (await kiosk.get("/kiosk/api/config")).data.season === null);

  // --- the files ---
  const drawings = await fetch(`${KBASE}/season.js`);
  check("kiosk port: serves the drawings", drawings.ok && /javascript/.test(drawings.headers.get("content-type")) && (await (await fetch(`${KBASE}/kiosk/`)).text()).includes("/season.js"));
  check("kiosk port: and nothing more of the staff pages", (await fetch(`${KBASE}/season.css`)).status === 404 && (await fetch(`${KBASE}/js/31-season.js`)).status === 404);
  const page = await (await fetch(`${BASE}/`)).text();
  check("staff page: the drawings before the look is put back, the colors after the themes", page.indexOf("/season.js") > 0 && page.indexOf("/season.js") < page.indexOf("/js/00-theme.js") && page.indexOf("/themes.css") < page.indexOf("/season.css"));
  check("staff page: each with the version on it, so an upgrade is seen", /\/season\.js\?v=/.test(page) && /\/season\.css\?v=/.test(page));
}

// --- what the files keep to ------------------------------------------------------------------------
{
  const engine = read("public/season.js");
  const staff = read("public/js/31-season.js");
  const css = read("public/season.css");
  check("files: nothing is loaded from anywhere", !/https?:|url\(|fetch\(|new Image|@import/.test(engine + css) && !/https?:/.test(staff));
  check("print: the scene and everything hung on the page stay off paper", engine.includes('c.className = "no-print"') && /class: `\$\{className\} no-print`/.test(staff) && staff.includes('cap.className = "season-cap no-print"') && staff.includes("season-lights no-print"));
  check("colors: only while the season is on the page", css.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => /--(bg|surface|text|primary)\b.*:/.test(l)).length > 0
    && !/(^|\n)\s*(:root|html|body)\s*\{/.test(css));
  check("alarms and clearances: the pages that are kept plain exist", ["alarms", "guard-reports", "clearance", "clearances"].every((v) => staff.includes(`"${v}"`) && read("public/index.html").includes(`id="view-${v}"`)));
}

main()
  .catch((error) => {
    console.error(error);
    check("ran to the end", false, error.message);
  })
  .finally(() => {
    if (server) server.kill();
    setTimeout(() => {
      try {
        fs.rmSync(DATA_DIR, { recursive: true, force: true });
      } catch {
        // still closing
      }
      process.exit(report() ? 0 : 1);
    }, 400);
  });

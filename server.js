const fs = require("fs");
const os = require("os");
const path = require("path");
const express = require("express");

const { loadKey } = require("./db-key");
const { openDatabase } = require("./db");
const { createFields, normalizeValue: normalizeFieldValue, TYPES: FIELD_TYPES, TYPE_LABELS: FIELD_TYPE_LABELS } = require("./fields");
const { createAccess, AREA_LEVELS, BADGE_LEVELS, NEW_FIELD_VISIBILITY } = require("./access");
const { createSites } = require("./sites");
const { createDirectory } = require("./directory");
const { createVisitors } = require("./visitors");
const { createKiosks } = require("./kiosks");
const { createVisitClock } = require("./visit-clock");
const { createLogRetention } = require("./log-retention");
const { createKioskRoutes } = require("./kiosk-routes");
const { createVisitorRoutes } = require("./visitor-routes");
const { createDuplicates } = require("./duplicates");
const { createDuplicateRoutes } = require("./duplicate-routes");
const { COUNTRIES } = require("./countries");
const { ID_TYPES, OTHER_ID } = require("./visitors");
const { createApiClients } = require("./api-clients");
const { createApiV1 } = require("./api-v1");
const { createClearance, DEFAULT_DIGITS_HOURS, MAX_DIGITS_HOURS, UNCLEARED, isUnclearedName, today: clearanceToday } = require("./clearance");
const { createBadges } = require("./badges");
const { createEvents } = require("./events");
const { createSecurityReports } = require("./security-reports");
const { createSecurityMailbox } = require("./security-mailbox");
const { createMailReader } = require("./mail-reader");
const { createSecurityMailRoutes } = require("./security-mail-routes");
const { createMailer } = require("./mailer");
const { createLeaseNotices } = require("./lease-notices");
const { createNoticeRoutes } = require("./notice-routes");
const { createMods } = require("./mods");
const { createModRoutes } = require("./mod-routes");
const { createBadgeRoutes } = require("./badge-routes");
const { createFacilities } = require("./facilities");
const { createFacilityRoutes } = require("./facility-routes");
const { createLeases } = require("./leases");
const { createBilling } = require("./billing");
const { createAllotments } = require("./badge-allotments");
const { createStoredFiles } = require("./stored-files");
const { createInsurance } = require("./insurance");
const { createInsuranceRoutes } = require("./insurance-routes");
const { createAgreements } = require("./agreements");
const { createAgreementRoutes } = require("./agreement-routes");
const { createQuickBooks } = require("./quickbooks");
const { createFinanceRoutes } = require("./finance-routes");
const { createClearanceRoutes } = require("./clearance-routes");
const { createBadgeTemplates } = require("./badge-templates");
const { createPrefs } = require("./prefs");
const { createBranding, DEFAULT_APP_NAME } = require("./branding");
const { createSeason } = require("./season");
const { loadThemes } = require("./themes");
const { createImportRoutes } = require("./import-routes");
const { createTenantBadgeImport } = require("./tenant-badge-import");
const { nameWords } = require("./name-match");
const { createAuth } = require("./auth-routes");
const { createEntra } = require("./entra");
const { resolveTlsOptions } = require("./tls-setup");
const { parseCsvObjects, toCsv } = require("./csv");
const { identityChanges, chunks, PERSON_IDENTITY, COMPANY_IDENTITY } = require("./audit-detail");
const { ENTITIES } = require("./catalog");
const pkg = require("./package.json");

const app = express();
// The kiosk's own listener, when KIOSK_PORT is set (see below).
const kioskApp = express();
// Which proxies may set X-Forwarded-For (and so what req.ip means for the sign-in
// throttle, the sessions list and the audit log). The default trusts a proxy on this
// host or on a private network, which covers Nginx Proxy Manager on another LAN host;
// TRUST_PROXY takes Express's forms: "false", a hop count, or a comma-separated list
// of addresses/CIDRs/"loopback"/"uniquelocal".
const TRUST_PROXY = process.env.TRUST_PROXY === undefined || process.env.TRUST_PROXY === "" ? "loopback, uniquelocal" : process.env.TRUST_PROXY;
const TRUST_PROXY_SETTING = /^\d+$/.test(TRUST_PROXY) ? Number(TRUST_PROXY) : TRUST_PROXY === "false" ? false : TRUST_PROXY === "true" ? true : TRUST_PROXY;
app.set("trust proxy", TRUST_PROXY_SETTING);
kioskApp.set("trust proxy", TRUST_PROXY_SETTING);

const PORT = process.env.PORT || 3000;
// Override with DATA_DIR when running in a container so the database lives on a volume.
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, "data");
// The public address people use (https://directory.example.com). Used for the Entra
// redirect URI; without it the address is taken from each request's Host header.
const APP_URL = String(process.env.APP_URL || "").trim().replace(/\/+$/, "");
// KIOSK_PORT puts the lobby kiosks on a port of their own, serving the kiosk page and its
// API and nothing else; the main port then has no /kiosk at all. The kiosk and the staff
// pages can then have separate hostnames in the proxy, and the staff port can be closed
// to the lobby network. Unset, the kiosk lives at /kiosk/ on the main port.
const KIOSK_PORT = (() => {
  const raw = String(process.env.KIOSK_PORT || "").trim();
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535 || String(n) === String(PORT)) {
    console.error(`\n  !! KIOSK_PORT must be a port number different from PORT (${PORT}); got "${raw}".\n`);
    process.exit(1);
  }
  return n;
})();
// How long the SSN digits given with a clearance validation request are held in memory
// before they are wiped, if Security hasn't validated or canceled by then.
const CLEARANCE_DIGITS_HOURS = (() => {
  const raw = String(process.env.CLEARANCE_DIGITS_HOURS || "").trim();
  if (!raw) return DEFAULT_DIGITS_HOURS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_DIGITS_HOURS) {
    console.error(`\n  !! CLEARANCE_DIGITS_HOURS must be a number of hours above 0 and at most ${MAX_DIGITS_HOURS}; got "${raw}".\n`);
    process.exit(1);
  }
  return n;
})();
// The kiosk's public address (https://visitors.example.com), shown on Settings > Kiosks.
const KIOSK_URL = String(process.env.KIOSK_URL || "").trim().replace(/\/+$/, "");

/** One string out of a query value (Express 5 may hand over an array for a repeated key). */
function str(value, max = 200) {
  const v = Array.isArray(value) ? value[0] : value;
  return v === undefined || v === null || v === "" ? undefined : String(v).slice(0, max);
}

function positiveInt(value, fallback = null) {
  const n = Number(str(value));
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

// Security headers. The page loads only its own scripts and styles; inline styles are
// allowed because dialogs set element styles from JavaScript, and data: and blob:
// images carry logos being resized before upload.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'"
].join("; ");
function securityHeaders(req, res, next) {
  res.setHeader("Content-Security-Policy", CSP);
  // Over HTTPS (as the trusted proxy says), browsers are told to keep to it.
  if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000");
  // API answers (codes, keys, the CSRF token) are never kept in a browser or proxy cache;
  // a route serving an image sets its own.
  if (req.path.startsWith("/api/") || req.path.startsWith("/kiosk/api/")) res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  next();
}
app.disable("x-powered-by");
kioskApp.disable("x-powered-by");
app.use(securityHeaders);
kioskApp.use(securityHeaders);

/** Not found, as JSON under an API path and plain text elsewhere. */
function notFound(req, res) {
  if (req.path.startsWith("/kiosk/api") || req.path.startsWith("/api")) return res.status(404).json({ error: "Not found." });
  return res.status(404).type("text/plain").send("Not found.");
}

// With a kiosk port, the main port has no kiosk: not its page, not its API.
if (KIOSK_PORT) app.use("/kiosk", notFound);

// A clearance validation request may carry the last four of an SSN. Its body stays bytes,
// never a string, so clearance-routes.js can take the digits out and wipe them; every other
// body is JSON as usual. (The route refuses a body that arrives parsed, so a path spelled
// differently can't slip past this.)
const rawClearanceRequest = express.raw({ type: () => true, limit: "8kb" });
app.use((req, res, next) => {
  if (req.method !== "POST" || req.path !== "/api/clearance/requests") return next();
  // Wiped however the request ends: refused at sign-in, failed, or answered.
  const wipe = () => { if (Buffer.isBuffer(req.body)) req.body.fill(0); };
  res.once("finish", wipe);
  res.once("close", wipe);
  return rawClearanceRequest(req, res, next);
});
// 4 MB: a CSV import of a large directory, or a logo as a data: URL.
app.use(express.json({ limit: "4mb" }));

// The staff page and the kiosk page, with their scripts and styles addressed by version
// (/js/01-core.js?v=0.6.2), so neither a browser nor a proxy in between ever hands out one
// version's scripts with another's server; and the version each was served by, which the page
// compares with what the API says (X-App-Version) to reload after an upgrade.
function versionedPage(file) {
  return fs.readFileSync(file, "utf8")
    .replace(/(src|href)="(\/(?:kiosk\/)?(?:js\/)?[\w.-]+\.(?:js|css))"/g, (m, attr, url) => `${attr}="${url}?v=${encodeURIComponent(pkg.version)}"`)
    .replace("<head>", () => `<head>\n  <meta name="app-version" content="${pkg.version.replace(/[^\w.+-]/g, "")}" />`);
}
const INDEX_HTML = versionedPage(path.join(__dirname, "public", "index.html"));
const KIOSK_HTML = versionedPage(path.join(__dirname, "public", "kiosk", "index.html"));
const sendPage = (html) => (req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.send(html);
};
app.get(["/", "/index.html"], sendPage(INDEX_HTML));
for (const a of [app, kioskApp]) a.get(["/kiosk/", "/kiosk/index.html"], sendPage(KIOSK_HTML));
const sayVersion = (req, res, next) => {
  res.setHeader("X-App-Version", pkg.version);
  next();
};
app.use("/api", sayVersion);
app.use("/kiosk/api", sayVersion);
kioskApp.use("/kiosk/api", sayVersion);
// Themes: the files in public/themes, and this installation's own in its data folder
// (themes.js), read once at start. All of them are one stylesheet, which the sign-in page
// needs too.
const themes = loadThemes([path.join(__dirname, "public", "themes"), path.join(DATA_DIR, "themes")]);
for (const p of themes.problems) console.error(`themes: ${p.file} was left out: ${p.reason}.`);
app.get("/themes.css", (req, res) => {
  res.setHeader("Content-Type", "text/css; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.send(themes.css);
});
// Directory pages (the kiosk at /kiosk/) still come from here; the main page from the route above.
app.use(express.static(path.join(__dirname, "public"), { index: "index.html" }));

// The kiosk port: the kiosk page (at /kiosk/, where its files expect to be), its icon, and
// its API. Nothing of the staff pages, the staff API or /api/v1 is reachable here.
kioskApp.use(express.json({ limit: "64kb" }));
kioskApp.get("/", (req, res) => res.redirect(302, "/kiosk/"));
kioskApp.get("/icon.svg", (req, res) => res.sendFile(path.join(__dirname, "public", "icon.svg")));
// The seasonal look's drawings, which the kiosk shares with the staff pages.
kioskApp.get("/season.js", (req, res) => res.sendFile(path.join(__dirname, "public", "season.js")));
kioskApp.use("/kiosk", express.static(path.join(__dirname, "public", "kiosk"), { index: "index.html" }));

// --- the database and everything built on it ------------------------------------------

fs.mkdirSync(DATA_DIR, { recursive: true });
let keyInfo;
try {
  keyInfo = loadKey({ dataDir: DATA_DIR });
} catch (error) {
  if (require.main === module) {
    console.error(`\n  !! ${error.message}\n`);
    process.exit(1);
  }
  throw error;
}
const db = openDatabase({ dataDir: DATA_DIR, key: keyInfo.key });
if (keyInfo.created && require.main === module) {
  // Never the key itself: logs are kept on disk.
  console.log(`\n  ** A new database key was made in ${keyInfo.source}. Copy it into your password manager now;`);
  console.log("     without it the data can't be read. In Docker: docker compose exec identity cat /keys/db_key\n");
}
const fields = createFields({ db });
const access = createAccess({ db, fields });
const sites = createSites({ db });
sites.ensureDefault();
const directory = createDirectory({ db, fields });
const facilities = createFacilities({ db, sites, directory });
const storedFiles = createStoredFiles({ db });
const leases = createLeases({ db, facilities, directory, files: storedFiles });
const mods = createMods({ db, leases, facilities, files: storedFiles });
const billing = createBilling({ db, leases, directory });
const allotments = createAllotments({ db, billing, today: leases.today });
const insurance = createInsurance({ db, files: storedFiles, today: leases.today });
const agreements = createAgreements({ db, facilities, directory, files: storedFiles, billing, today: leases.today });
const quickbooks = createQuickBooks({ db, billing });
const visitors = createVisitors({ db, fields });
const kiosks = createKiosks({ db });
const clock = createVisitClock({ db, visitors, log: (message) => console.error(message) });
const logRetention = createLogRetention({ db });
const apiClients = createApiClients({ db, access, sites });
const clearance = createClearance({ db, digitsHours: CLEARANCE_DIGITS_HOURS });
const badges = createBadges({ db, clearance });
const templates = createBadgeTemplates({ db, clearance });
const prefs = createPrefs({ db, access, themes });
const events = createEvents({ db });
const store = { read: db.readDoc, write: db.writeDoc };
const entra = createEntra({ store, roles: () => access.listRoles({ kind: "user" }) });
// Security's mail: alarm notices and guard reports, from the shared mailbox or dropped in.
const securityReports = createSecurityReports({ db });
// Security's mail is read on a thread of its own, with a time and memory limit (mail-reader.js).
const mailReader = createMailReader();
const securityMailbox = createSecurityMailbox({ store, reports: securityReports, reader: mailReader, token: () => entra.appToken(), graphBase: () => entra.graphBase() });
// Mail the app sends (its notices to staff), and the lease notices that go by it.
const mailer = createMailer({ store, token: () => entra.appToken(), graphBase: () => entra.graphBase() });
const leaseNotices = createLeaseNotices({ store, leases, directory, mailer, appUrl: APP_URL });
// The name in the header, on the sign-in page and in the browser's tab, the line under it
// (shown when no one site is chosen), and a logo in place of the standard mark. Settings >
// General (branding.js).
const brand = createBranding({ db });
const branding = () => brand.get();
// The seasonal look: when it shows and what is in it. Settings > Seasonal look (season.js).
const season = createSeason({ db });

const authGuard = createAuth({
  store,
  branding,
  season: season.get,
  roles: access,
  sites: { exists: (id) => Boolean(sites.get(id)) },
  audit: (entry) => db.audit(entry),
  entra,
  appUrl: APP_URL,
  // The setup form asks for the building's name; it becomes the first site's.
  onSetup: ({ siteName }) => {
    const [only] = sites.list();
    if (siteName && only && sites.count() === 1) sites.update(only.id, { name: siteName });
  }
});

/** Writes an audit entry attributed to the signed-in user. */
function auditFrom(req, action, target, detail = null) {
  try {
    db.audit({ username: req.user?.username || null, ip: req.ip || null, action, target, detail });
  } catch (error) {
    console.error(`audit: could not record ${action}: ${error.message}`);
  }
}

// Other systems (Equipment Checkout) sign in with an API key, not a session.
app.use("/api/v1", createApiV1({ db, access, directory, sites, apiClients }));

// The kiosk signs in as a device, not a person, so its API sits outside /api: on the
// kiosk port when there is one, else on the main port.
const kioskRoutes = createKioskRoutes({ db, kiosks, visitors, events, sites, clock, season: season.forKiosk, cookieSecure: authGuard.cookieSecure });
(KIOSK_PORT ? kioskApp : app).use("/kiosk/api", kioskRoutes.router);
kioskApp.use(notFound);

// The logo goes out before sign-in, as the name does: the sign-in page shows it. Its address
// says when it was last changed, so a browser may keep it for good.
app.get("/branding/logo/:slot", (req, res) => {
  const logo = brand.getLogo(req.params.slot);
  if (!logo) return notFound(req, res);
  res.setHeader("Content-Type", logo.type);
  res.setHeader("Cache-Control", str(req.query.v) === String(logo.updatedAt) ? "public, max-age=31536000, immutable" : "no-cache");
  return res.send(logo.data);
});

app.use(authGuard.router);
app.use("/api", authGuard.requireAuth, (req, res, next) => {
  req.ctx = access.contextFor(req.user);
  next();
});
const admin = authGuard.requireAdmin;
const duplicates = createDuplicates({ db, directory, visitors, clearance, badges });
const clearanceRoutes = createClearanceRoutes({ access, clearance, directory, visitors, badges, admin, auditFrom });

/** Requires at least `level` ("read" or "edit") on the directory. */
function directoryAccess(level) {
  return (req, res, next) => {
    const ok = level === "edit" ? access.canEditDirectory(req.ctx) : access.canReadDirectory(req.ctx);
    if (!ok) return res.status(403).json({ error: level === "edit" ? "This account can't change the directory." : "This account can't see the directory." });
    return next();
  };
}
const readDir = directoryAccess("read");
const editDir = directoryAccess("edit");

// --- what leaves the server ------------------------------------------------------------

/** Fields the caller sees, in the shape the pages build forms and columns from. */
function publicFields(list) {
  return list.map((f) => ({
    key: f.builtIn ? f.key : f.apiKey,
    id: f.id ?? null,
    label: f.label,
    type: f.type,
    builtIn: f.builtIn,
    locked: f.locked,
    required: f.required,
    choices: f.choices,
    recordOnly: f.recordId !== null,
    access: f.access
  }));
}

function companiesOut(ctx, records) {
  const list = access.fieldsFor(ctx, "company");
  return records.map((r) => ({ ...access.project(ctx, "company", r, list), peopleCount: r.people }));
}

function peopleOut(ctx, records) {
  const list = access.fieldsFor(ctx, "person");
  return records.map((r) => access.project(ctx, "person", r, list));
}

/** Held badges (heldByPeople) with each one's template image, as the caller may see it: never the level it stands for. */
function heldWithImages(held) {
  const kinds = badges.kindsOf([...new Set([...held.values()].flat().map((b) => b.id))]);
  const image = (id) => { const k = kinds.get(id); return k ? templates.refFor(k.type, k.levelId) : null; };
  return new Map([...held].map(([holder, list]) => [holder, list.map((b) => ({ ...b, template: image(b.id) }))]));
}

/** People with the badges each holds now (heldBadges), for those who may see badges. */
function withHeldBadges(ctx, people) {
  if (!access.canReadBadges(ctx)) return people;
  const held = heldWithImages(badges.heldByPeople(people.map((p) => p.id)));
  return people.map((p) => ({ ...p, heldBadges: held.get(p.id) || [] }));
}

/** One record with its own one-record fields too, as a detail page or a save answers. */
function recordOut(ctx, entity, record) {
  const out = access.project(ctx, entity, record, access.fieldsFor(ctx, entity, { recordId: record.id }));
  return entity === "company" ? { ...out, peopleCount: record.people } : out;
}

/** The sites the caller can see, in the short form lists and pickers use. */
function visibleSites(ctx, { includeInactive = true } = {}) {
  return sites.list({ includeInactive }).filter((s) => access.siteVisible(ctx, s.id));
}

/** A site filter from the query string, refused when it is outside the caller's sites. */
function siteFilter(req) {
  const siteId = positiveInt(req.query.site);
  if (siteId && !access.siteVisible(req.ctx, siteId)) throw fail(403, "This account can't see that site.");
  return siteId;
}

// --- configuration ---------------------------------------------------------------------

app.get("/api/config", (req, res) => {
  const ctx = req.ctx;
  res.json({
    version: pkg.version,
    access: { role: ctx.role?.id || null, roles: ctx.roles.map((r) => r.id), roleName: ctx.roles.map((r) => r.name).join(", ") || null, isAdmin: ctx.isAdmin, directory: ctx.directory, visitors: ctx.visitors, badges: ctx.badges, clearances: access.canSeeClearances(ctx), facilities: ctx.facilities, finance: ctx.finance, fieldEntities: access.fieldEntitiesFor(ctx), alarms: access.canReadAlarms(ctx), contracts: access.canDoContracts(ctx), recordNotice: access.canRecordNotice(ctx), draftMods: access.canDraftMods(ctx), editAgreements: access.canEditAgreements(ctx), modParties: access.modParties(ctx), correctVisits: access.canCorrectVisits(ctx), sitesLimited: Boolean(ctx.sites) },
    branding: branding(),
    visits: access.canReadVisitors(ctx) ? { here: visitors.hereNow(ctx.sites), review: visitors.reviewCount(ctx.sites), expected: events.expectedCount(ctx.sites), badgesLeft: access.canReadBadges(ctx) ? badges.leftCount(ctx.sites) : 0, tempOverdue: access.canReadBadges(ctx) ? badges.overdueCount(ctx.sites) : 0 } : null,
    // Level names only for roles that see them; the rest see badge template images.
    clearanceLevels: access.canSeeClearances(ctx) ? clearance.levels().map((l) => ({ id: l.id, name: l.name, rank: l.rank })) : [],
    clearance: { security: access.isSecurity(ctx), queue: clearanceRoutes.queueCount(req), digitsHeldHours: clearance.DIGITS_TTL_HOURS, ...clearance.settings() },
    // Security's mail: how many alarms and guard reports no one has opened, and whether the mailbox is checked.
    securityMail: access.canReadAlarms(ctx) ? { ...securityReports.unread({ sites: ctx.sites }), mailbox: Boolean(securityMailbox.settings().enabled && securityMailbox.settings().mailbox) } : null,
    sites: visibleSites(ctx).map((s) => ({ id: s.id, name: s.name, active: s.active, hasLogo: s.hasLogo, logoUpdatedAt: s.logoUpdatedAt })),
    siteCount: sites.count(),
    // The looks a person may pick on their Account page (themes.js); the first is the standard one.
    themes: themes.list(),
    season: season.get(),
    // For a visitor's citizenship, and the IDs the desk checks at check-in.
    checkin: access.canReadVisitors(ctx) ? { countries: COUNTRIES, idTypes: ID_TYPES, otherId: OTHER_ID } : null
  });
});

/** The fields the caller sees for each record type, with whether each is editable. */
// --- the signed-in person's own preferences (site, dashboard) -----------------------------------

app.get("/api/me/prefs", (req, res) => {
  res.json(prefs.get(req.user, req.ctx));
});

app.put("/api/me/prefs", (req, res) => {
  res.json(prefs.save(req.user, req.ctx, req.body || {}, { siteExists: (id) => Boolean(sites.get(id)) }));
});

app.get("/api/schema", (req, res) => {
  res.json(Object.fromEntries(ENTITIES.map((e) => [e, publicFields(access.fieldsFor(req.ctx, e))])));
});

// --- sites -------------------------------------------------------------------------------

app.get("/api/sites", (req, res) => {
  res.json({ sites: visibleSites(req.ctx), timeZones: req.ctx.isAdmin ? Intl.supportedValuesOf("timeZone") : undefined });
});

app.get("/api/sites/:id/logo", (req, res) => {
  const id = positiveInt(req.params.id);
  if (!id || !access.siteVisible(req.ctx, id)) throw fail(404, "No such site.");
  const logo = sites.getLogo(id);
  if (!logo) throw fail(404, "This site has no logo.");
  res.setHeader("Content-Type", logo.type);
  res.setHeader("Cache-Control", "private, max-age=300");
  res.send(logo.data);
});

app.post("/api/sites", admin, (req, res) => {
  const site = sites.create(req.body || {});
  auditFrom(req, "site.add", site.name, site.timeZone);
  res.json({ ok: true, site });
});

app.put("/api/sites/:id", admin, (req, res) => {
  const site = sites.update(positiveInt(req.params.id), req.body || {});
  auditFrom(req, "site.update", site.name, `${site.timeZone}; end of day ${site.endOfDay || "off"}${site.active ? "" : "; inactive"}`);
  res.json({ ok: true, site });
});

app.delete("/api/sites/:id", admin, (req, res) => {
  // An API key limited to this site alone would be left limited to nothing, which a key can't
  // be: it is never widened to every site instead. Remove it, or give it another site, first.
  const only = apiClients.list().filter((c) => c.sites && c.sites.length === 1 && c.sites[0] === positiveInt(req.params.id));
  if (only.length) throw fail(409, `${only.map((c) => c.name).join(", ")}: ${only.length === 1 ? "this API client is" : "these API clients are"} limited to this site alone. Remove ${only.length === 1 ? "it" : "them"}, or choose other sites for ${only.length === 1 ? "it" : "them"}, before removing the site.`);
  const site = sites.remove(positiveInt(req.params.id));
  // Accounts limited to it lose it; one left with no site at all is limited to nothing.
  const users = authGuard.loadUsers();
  for (const u of users) {
    if (Array.isArray(u.sites) && u.sites.includes(site.id)) u.sites = u.sites.filter((s) => s !== site.id);
  }
  store.write("users", users);
  // API clients limited to it lose it too.
  for (const c of apiClients.list()) {
    if (c.sites && c.sites.includes(site.id)) apiClients.update(c.id, { sites: c.sites.filter((x) => x !== site.id) });
  }
  auditFrom(req, "site.remove", site.name);
  res.json({ ok: true });
});

app.put("/api/sites/:id/logo", admin, (req, res) => {
  const site = sites.setLogo(positiveInt(req.params.id), req.body?.dataUrl);
  auditFrom(req, "site.logo", site.name, "logo changed");
  res.json({ ok: true, site });
});

app.delete("/api/sites/:id/logo", admin, (req, res) => {
  const site = sites.clearLogo(positiveInt(req.params.id));
  auditFrom(req, "site.logo", site.name, "logo removed");
  res.json({ ok: true, site });
});

// --- companies ---------------------------------------------------------------------------

app.get("/api/companies", readDir, (req, res) => {
  const { records, total } = directory.listCompanies({
    q: str(req.query.q),
    search: access.searchable(req.ctx, "company"),
    sites: req.ctx.sites,
    siteId: siteFilter(req),
    includeInactive: str(req.query.all) === "1",
    limit: Math.min(positiveInt(req.query.limit, 500), 2000),
    offset: Math.max(0, Number(str(req.query.offset)) || 0)
  });
  res.json({ companies: companiesOut(req.ctx, records), total });
});

app.get("/api/companies/:id", readDir, (req, res) => {
  const record = directory.getCompany(positiveInt(req.params.id), { sites: req.ctx.sites });
  if (!record) throw fail(404, "No such company.");
  const list = access.fieldsFor(req.ctx, "company", { recordId: record.id });
  const people = directory.listPeople({ companyId: record.id, sites: req.ctx.sites, includeInactive: true, limit: 5000 });
  res.json({
    company: { ...access.project(req.ctx, "company", record, list), peopleCount: record.people },
    fields: publicFields(list),
    people: withHeldBadges(req.ctx, peopleOut(req.ctx, people.records)),
    contacts: directory.listContacts(record.id)
  });
});

// A company's points of contact (PoCs): who to reach there and what for. Free text, any number;
// read with the directory, and changed by those who change it.
function companyOfContacts(req) {
  const company = directory.getCompany(positiveInt(req.params.id), { sites: req.ctx.sites });
  if (!company) throw fail(404, "No such company.");
  return company;
}

/** A PoC in a few words, for the audit log: "Billing: Jane Doe". */
const pocWords = (c) => [c.role, c.name || c.email || c.phone].filter(Boolean).join(": ");

app.get("/api/companies/:id/contacts", readDir, (req, res) => {
  res.json({ contacts: directory.listContacts(companyOfContacts(req).id) });
});

// Every company's PoCs in one list (Tenants > PoCs), for those who change the directory.
app.get("/api/pocs", editDir, (req, res) => {
  const list = directory.companiesWithContacts({ sites: req.ctx.sites, siteId: siteFilter(req) })
    // The building's own staff aren't a tenant missing one.
    .filter((x) => x.contacts.length || !x.company.buildingStaff);
  const shown = companiesOut(req.ctx, list.map((x) => x.company));
  res.json({ companies: shown.map((c, i) => ({ id: c.id, name: c.name, sites: c.sites || [], contacts: list[i].contacts })) });
});

app.post("/api/companies/:id/contacts", editDir, (req, res) => {
  const company = companyOfContacts(req);
  const contact = directory.addContact(company.id, req.body || {});
  auditFrom(req, "company.poc_add", company.name, pocWords(contact));
  res.json({ ok: true, contact, contacts: directory.listContacts(company.id) });
});

app.put("/api/companies/:id/contacts/:contactId", editDir, (req, res) => {
  const company = companyOfContacts(req);
  const { before, contact } = directory.updateContact(company.id, positiveInt(req.params.contactId), req.body || {});
  const changed = ["role", "name", "email", "phone"].filter((k) => before[k] !== contact[k]);
  const what = [
    changed.length ? `${changed.join(", ")} changed${pocWords(before) !== pocWords(contact) ? ` (was ${pocWords(before)})` : ""}` : null,
    before.groupEmail !== contact.groupEmail ? (contact.groupEmail ? "included in the email to all PoCs again" : "left out of the email to all PoCs") : null
  ].filter(Boolean);
  if (what.length) auditFrom(req, "company.poc_update", company.name, `${pocWords(contact)}; ${what.join("; ")}`);
  res.json({ ok: true, contact, contacts: directory.listContacts(company.id) });
});

app.delete("/api/companies/:id/contacts/:contactId", editDir, (req, res) => {
  const company = companyOfContacts(req);
  const removed = directory.removeContact(company.id, positiveInt(req.params.contactId));
  auditFrom(req, "company.poc_remove", company.name, pocWords(removed));
  res.json({ ok: true, contacts: directory.listContacts(company.id) });
});

/** The pieces a write needs: which custom values it sets, and which fields the caller edits. */
function writePlan(ctx, entity, body, recordId = null) {
  const list = access.fieldsFor(ctx, entity, { recordId });
  const custom = access.checkWrite(ctx, entity, body || {}, list);
  // Renamed by the Security role, a validated clearance stays validated: they are who validates it.
  return { custom, editable: list.filter((f) => f.access === "edit"), callerSites: ctx.sites, keepValidation: access.isSecurity(ctx) };
}

app.post("/api/companies", editDir, (req, res) => {
  const body = { ...(req.body || {}) };
  // With a single site there is nothing to choose: the company is there.
  if (body.sites === undefined && sites.count() === 1) body.sites = [{ siteId: sites.list()[0].id }];
  const record = directory.createCompany(body, writePlan(req.ctx, "company", body));
  auditFrom(req, "company.add", record.name, record.sites.map((s) => s.siteName).join(", ") || "no site");
  res.json({ ok: true, company: recordOut(req.ctx, "company", record) });
});

app.put("/api/companies/:id", editDir, (req, res) => {
  const id = positiveInt(req.params.id);
  const before = directory.getCompany(id, { sites: req.ctx.sites });
  if (!before) throw fail(404, "No such company.");
  const record = directory.updateCompany(id, req.body || {}, writePlan(req.ctx, "company", req.body, id));
  auditFrom(req, "company.update", record.name, changeWords(req.body, before, record, COMPANY_IDENTITY));
  res.json({ ok: true, company: recordOut(req.ctx, "company", record) });
});

/** Refuses to delete someone who still holds a badge: it has to come back (or be marked lost) first. */
function noBadgesOut(kind, ids, who) {
  const out = ids.flatMap((id) => badges.openForHolder(kind, id));
  if (out.length) throw fail(409, `${who} still ${out.length === 1 ? "holds badge" : "hold badges"} ${out.join(", ")}. Take ${out.length === 1 ? "it" : "them"} back first.`);
}

/** Refuses to delete a company that has an office now or later: end those assignments first. */
function noOfficesHeld(company) {
  const held = facilities.heldBy(company.id);
  if (held.length) throw fail(409, `${company.name} ${held.length === 1 ? "has office" : "has offices"} ${held.join(", ")} now or later. End ${held.length === 1 ? "that assignment" : "those assignments"} under Facilities first.`);
}

app.delete("/api/companies/:id", admin, (req, res) => {
  const target = directory.getCompany(positiveInt(req.params.id));
  if (target) noBadgesOut("person", directory.listPeople({ companyId: target.id, includeInactive: true, limit: 100000 }).records.map((p) => p.id), `People at ${target.name}`);
  if (target) noOfficesHeld(target);
  const record = directory.deleteCompany(positiveInt(req.params.id));
  clearance.sweepDigits();
  auditFrom(req, "company.remove", record.name, `${record.peopleRemoved} people removed with it`);
  res.json({ ok: true });
});

/** Which fields a change named, for the audit log (never their values). */
function changedKeys(body) {
  const keys = Object.keys(body || {}).filter((k) => k !== "custom");
  const custom = Object.keys(body?.custom || {}).map((k) => `custom.${k}`);
  return [...keys, ...custom].join(", ") || null;
}

/** The fields a change touched and, when it changed who the record is, who it was and now is. */
const changeWords = (body, before, after, identity) => [changedKeys(body), identityChanges(before, after, identity)].filter(Boolean).join("; ") || null;

// --- people --------------------------------------------------------------------------------

app.get("/api/people", readDir, (req, res) => {
  const { records, total } = directory.listPeople({
    q: str(req.query.q),
    search: access.searchable(req.ctx, "person"),
    sites: req.ctx.sites,
    siteId: siteFilter(req),
    companyId: positiveInt(req.query.companyId),
    includeInactive: str(req.query.all) === "1",
    limit: Math.min(positiveInt(req.query.limit, 500), 5000),
    offset: Math.max(0, Number(str(req.query.offset)) || 0)
  });
  res.json({ people: withHeldBadges(req.ctx, peopleOut(req.ctx, records)), total });
});

app.get("/api/people/:id", readDir, (req, res) => {
  const record = directory.getPerson(positiveInt(req.params.id), { sites: req.ctx.sites });
  if (!record) throw fail(404, "No such person.");
  const list = access.fieldsFor(req.ctx, "person", { recordId: record.id });
  res.json({ person: access.project(req.ctx, "person", record, list), fields: publicFields(list) });
});

app.post("/api/people", editDir, (req, res) => {
  const record = directory.createPerson(req.body || {}, writePlan(req.ctx, "person", req.body));
  auditFrom(req, "person.add", `${record.firstName} ${record.lastName}`, record.companyName);
  res.json({ ok: true, person: recordOut(req.ctx, "person", record) });
});

app.put("/api/people/:id", editDir, (req, res) => {
  const id = positiveInt(req.params.id);
  const before = directory.getPerson(id, { sites: req.ctx.sites });
  if (!before) throw fail(404, "No such person.");
  const record = directory.updatePerson(id, req.body || {}, writePlan(req.ctx, "person", req.body, id));
  auditFrom(req, "person.update", `${record.firstName} ${record.lastName}`, changeWords(req.body, before, record, PERSON_IDENTITY));
  // Renamed, a validated clearance is no longer validated: Security checks it under the new name.
  const validationCleared = clearance.noteRename(req, auditFrom, "person", record) || undefined;
  res.json({ ok: true, person: recordOut(req.ctx, "person", validationCleared ? directory.getPerson(id) : record), validationCleared });
});

app.delete("/api/people/:id", admin, (req, res) => {
  const target = directory.getPerson(positiveInt(req.params.id));
  if (target) noBadgesOut("person", [target.id], `${target.firstName} ${target.lastName}`);
  const record = directory.deletePerson(positiveInt(req.params.id));
  clearance.sweepDigits();
  auditFrom(req, "person.remove", `${record.firstName} ${record.lastName}`, record.companyName);
  res.json({ ok: true });
});

// --- several at once: merging companies, bulk changes and deletes ----------------------------------

/** Up to 1,000 record ids from a request body, each once. */
function idsFrom(body) {
  const ids = [...new Set((Array.isArray(body?.ids) ? body.ids : []).map(Number))].filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) throw fail(400, "Choose at least one.");
  if (ids.length > 1000) throw fail(400, "At most 1,000 at once.");
  return ids;
}

/** The change to make to each: no names (each keeps its own), nothing that isn't a plain field. */
function bulkPatch(body, refusedKeys) {
  const patch = body?.patch && typeof body.patch === "object" ? { ...body.patch } : null;
  if (!patch || !Object.keys(patch).length) throw fail(400, "Choose what to change.");
  const refused = refusedKeys.filter((k) => patch[k] !== undefined);
  if (refused.length) throw fail(400, "Each keeps its own name: change names one at a time.");
  return patch;
}

const personName = (p) => `${p.firstName} ${p.lastName}`;

app.post("/api/companies/merge", editDir, (req, res) => {
  const body = req.body || {};
  const intoId = positiveInt(body.intoId);
  if (!intoId || !directory.getCompany(intoId, { sites: req.ctx.sites })) throw fail(404, "No such company to merge into.");
  const input = body.company && typeof body.company === "object" ? body.company : {};
  const result = directory.mergeCompanies(intoId, body.fromIds, input, writePlan(req.ctx, "company", input, intoId));
  auditFrom(req, "company.merge", result.company.name, `merged in ${result.merged.join(", ")}; ${result.peopleMoved} people moved`);
  res.json({ ok: true, company: recordOut(req.ctx, "company", result.company), merged: result.merged, peopleMoved: result.peopleMoved });
});

app.post("/api/companies/bulk", editDir, (req, res) => {
  const ids = idsFrom(req.body);
  const patch = bulkPatch(req.body, ["name"]);
  const names = ids.map((id) => directory.getCompany(id, { sites: req.ctx.sites })?.name || `Company ${id}`);
  const counts = importRows(ids, (id) => {
    if (!directory.getCompany(id, { sites: req.ctx.sites })) throw fail(404, "No such company, or it is at a site this account can't see.");
    directory.updateCompany(id, patch, writePlan(req.ctx, "company", patch, id));
    return "updated";
  }, (i) => names[i], "changed");
  auditFrom(req, "company.bulk_update", `${counts.updated} companies`, changedKeys(patch));
  res.json({ ok: true, updated: counts.updated });
});

app.post("/api/companies/bulk-delete", admin, (req, res) => {
  const ids = idsFrom(req.body);
  const found = ids.map((id) => directory.getCompany(id));
  if (found.some((c) => !c)) throw fail(404, "One of those companies doesn't exist.");
  for (const c of found) noBadgesOut("person", directory.listPeople({ companyId: c.id, includeInactive: true, limit: 100000 }).records.map((p) => p.id), `People at ${c.name}`);
  for (const c of found) noOfficesHeld(c);
  let peopleRemoved = 0;
  db.transaction(() => { for (const c of found) peopleRemoved += directory.deleteCompany(c.id).peopleRemoved; });
  clearance.sweepDigits();
  auditFrom(req, "company.remove", `${found.length} companies`, `${found.map((c) => c.name).join(", ")}; ${peopleRemoved} people removed with them`);
  res.json({ ok: true, deleted: found.length, peopleRemoved });
});

app.post("/api/people/bulk", editDir, (req, res) => {
  const ids = idsFrom(req.body);
  const patch = bulkPatch(req.body, ["firstName", "lastName", "preferredName"]);
  const names = ids.map((id) => { const p = directory.getPerson(id, { sites: req.ctx.sites }); return p ? personName(p) : `Person ${id}`; });
  // Whose company or email it changed, each named: all or none are changed, so these all happened.
  const moved = [];
  const counts = importRows(ids, (id) => {
    const before = directory.getPerson(id, { sites: req.ctx.sites });
    if (!before) throw fail(404, "No such person, or at a site this account can't see.");
    const after = directory.updatePerson(id, patch, writePlan(req.ctx, "person", patch, id));
    const words = identityChanges(before, after, PERSON_IDENTITY);
    if (words) moved.push(`${personName(before)}: ${words}`);
    return "updated";
  }, (i) => names[i], "changed");
  auditFrom(req, "person.bulk_update", `${counts.updated} people`, changedKeys(patch));
  chunks(moved).forEach((detail, i, all) => auditFrom(req, "person.bulk_update", `${counts.updated} people: who changed${all.length > 1 ? ` (part ${i + 1} of ${all.length})` : ""}`, detail));
  res.json({ ok: true, updated: counts.updated });
});

app.post("/api/people/bulk-delete", admin, (req, res) => {
  const ids = idsFrom(req.body);
  const found = ids.map((id) => directory.getPerson(id));
  if (found.some((p) => !p)) throw fail(404, "One of those people doesn't exist.");
  noBadgesOut("person", found.map((p) => p.id), found.length === 1 ? personName(found[0]) : "Some of them");
  db.transaction(() => { for (const p of found) directory.deletePerson(p.id); });
  clearance.sweepDigits();
  auditFrom(req, "person.remove", `${found.length} people`, found.map(personName).slice(0, 50).join(", "));
  res.json({ ok: true, deleted: found.length });
});

// --- CSV export and import ------------------------------------------------------------------

const yesNo = (v) => (v === true ? "yes" : v === false ? "no" : "");
const sitesCell = (list) => (list || []).map((s) => (s.suite ? `${s.siteName}: ${s.suite}` : s.siteName)).join("; ");

function customColumns(entity) {
  return fields.list(entity).filter((d) => d.recordId === null);
}

function sendCsv(res, name, csv) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
}

// Exports are plain text by nature, so they are for administrators and always audited.
app.get("/api/companies.csv", admin, (req, res) => {
  const { records } = directory.listCompanies({ includeInactive: true, limit: 100000, siteId: siteFilter(req) });
  const extra = customColumns("company");
  const rows = companiesOut(req.ctx, records).map((c) => [c.id, c.name, sitesCell(c.sites), c.phone, c.email, c.website, c.address, c.notes, yesNo(c.active), ...extra.map((d) => (typeof c.custom[d.key] === "boolean" ? yesNo(c.custom[d.key]) : c.custom[d.key]))]);
  auditFrom(req, "export.companies", `${rows.length} companies`);
  sendCsv(res, "companies", toCsv(["id", "name", "sites", "phone", "email", "website", "address", "notes", "active", ...extra.map((d) => d.key)], rows));
});

app.get("/api/people.csv", admin, (req, res) => {
  const { records } = directory.listPeople({ includeInactive: true, limit: 1000000, siteId: siteFilter(req), companyId: positiveInt(req.query.companyId) });
  const extra = customColumns("person");
  const rows = peopleOut(req.ctx, records).map((p) => [p.id, p.firstName, p.lastName, p.preferredName, p.companyName, p.jobTitle, p.email, p.workPhone, p.mobile, p.siteName, yesNo(p.canHost), p.notes, yesNo(p.active), ...extra.map((d) => (typeof p.custom[d.key] === "boolean" ? yesNo(p.custom[d.key]) : p.custom[d.key]))]);
  auditFrom(req, "export.people", `${rows.length} people`);
  sendCsv(res, "people", toCsv(["id", "first_name", "last_name", "preferred_name", "company", "job_title", "email", "work_phone", "mobile", "site", "can_host", "notes", "active", ...extra.map((d) => d.key)], rows));
});

const COMPANY_COLUMNS = { name: "name", phone: "phone", email: "email", website: "website", address: "address", notes: "notes", active: "active" };
const PERSON_COLUMNS = { first_name: "firstName", last_name: "lastName", preferred_name: "preferredName", job_title: "jobTitle", email: "email", work_phone: "workPhone", mobile: "mobile", can_host: "canHost", notes: "notes", active: "active" };
// A file's "organisation" column (the British spelling) counts as organization.
const VISITOR_COLUMNS = { first_name: "firstName", last_name: "lastName", organization: "organization", organisation: "organization", visitor_type: "visitorType", citizenship: "citizenship", email: "email", phone: "phone", notes: "notes", blocked: "blocked" };
const BOOLEAN_KEYS = new Set(["active", "canHost", "blocked"]);

function parseYesNo(value, label) {
  const s = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "y"].includes(s)) return true;
  if (["0", "false", "no", "n"].includes(s)) return false;
  throw fail(400, `${label} must be yes or no.`);
}

/** A date from an import as YYYY-MM-DD: given so (as Access dates arrive), or M/D/YYYY (or M/D/YY) as US spreadsheets write it. */
function importDate(value, label) {
  const s = String(value).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/.exec(s);
  let y;
  let mo;
  let d;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})$/.exec(s))) [mo, d, y] = [Number(m[1]), Number(m[2]), Number(m[3]) + (m[3].length === 2 ? 2000 : 0)];
  const real = m && new Date(Date.UTC(y, mo - 1, d));
  if (!real || real.getUTCMonth() !== mo - 1 || real.getUTCDate() !== d) throw fail(400, `"${s}" isn't a date for ${label}: write it as YYYY-MM-DD or M/D/YYYY.`);
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** A site by name among those the caller may use. */
function siteByName(ctx, name) {
  const site = sites.list().find((s) => s.name.toLowerCase() === String(name).trim().toLowerCase());
  if (!site) throw fail(400, `There is no site called "${name}".`);
  if (!access.siteVisible(ctx, site.id)) throw fail(403, `This account can't use the site "${name}".`);
  return site;
}

/** "Site A: Suite 100; Site B" -> [{ siteId, suite }]. */
function parseSitesCell(ctx, cell) {
  return String(cell).split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
    const idx = part.indexOf(":");
    const name = idx >= 0 ? part.slice(0, idx) : part;
    return { siteId: siteByName(ctx, name).id, suite: idx >= 0 ? part.slice(idx + 1).trim() : null };
  });
}

/**
 * What an import may write for this caller: the built-in keys and custom field keys
 * they can edit. Columns for anything else are skipped and reported, never written.
 */
function writableColumns(ctx, entity) {
  const list = access.fieldsFor(ctx, entity).filter((f) => f.access === "edit");
  return { builtIn: new Set(list.filter((f) => f.builtIn).map((f) => f.key)), custom: new Set(list.filter((f) => !f.builtIn && f.recordId === null).map((f) => f.apiKey)) };
}

/** Builds a patch from a CSV row: built-in columns, then custom columns by field key. */
function rowPatch(row, columns, writable) {
  const patch = {};
  const custom = {};
  for (const [col, value] of Object.entries(row)) {
    if (value === "") continue;
    if (columns[col] && writable.builtIn.has(columns[col])) {
      patch[columns[col]] = BOOLEAN_KEYS.has(columns[col]) ? parseYesNo(value, col) : value;
    } else if (writable.custom.has(col)) {
      custom[col] = value;
    }
  }
  if (Object.keys(custom).length) patch.custom = custom;
  return patch;
}

/**
 * Runs `fn(row)` for every row in one transaction; any failure undoes the lot. `where(i)`
 * names a row in the problems listed: a CSV line by default (the header is line 1).
 */
// At most this many skipped rows are sent back with their values (all are counted).
const MAX_SKIPPED_SHOWN = 5000;

/** A row of an import with nothing in any of its cells (the tail of many exports). */
const isBlankRow = (row) => Boolean(row) && typeof row === "object" && Object.values(row).every((v) => v === undefined || v === null || String(v).trim() === "");

/**
 * Applies fn to each row in one transaction, each row in a savepoint of its own so a row that
 * fails part-way leaves nothing behind. By default all or nothing: if any row has a problem,
 * nothing is kept and the problems are listed. With skipProblems, the rows with problems are
 * left out and the rest kept: { added, updated, blank, skipped: [{ where, reason, row }],
 * skippedCount }. Rows with nothing in them are passed over either way (counted as blank).
 */
function importRows(rows, fn, where = (i) => `Line ${i + 2}`, verb = "imported", { skipProblems = false } = {}) {
  const errors = [];
  // unchanged: rows that matched a record and left it as it was.
  const counts = { added: 0, updated: 0, unchanged: 0, blank: 0 };
  const skipped = [];
  let skippedCount = 0;
  try {
    db.transaction(() => {
      rows.forEach((row, i) => {
        if (isBlankRow(row)) {
          counts.blank += 1;
          return;
        }
        try {
          let outcome;
          db.transaction(() => { outcome = fn(row, i); });
          counts[outcome] += 1;
        } catch (error) {
          if (skipProblems) {
            skippedCount += 1;
            if (skipped.length < MAX_SKIPPED_SHOWN) skipped.push({ where: where(i), reason: error.message, row });
          } else {
            errors.push(`${where(i)}: ${error.message}`);
          }
        }
      });
      if (errors.length) throw fail(400, "rollback");
    });
  } catch (error) {
    if (!errors.length) throw error;
    const shown = errors.slice(0, 10).join("\n");
    throw fail(400, `Nothing was ${verb}. ${errors.length} ${verb === "imported" ? "row" : "of them"}${errors.length === 1 ? (verb === "imported" ? " has" : " has") : (verb === "imported" ? "s have" : " have")} a problem:\n${shown}${errors.length > 10 ? `\n...and ${errors.length - 10} more.` : ""}`);
  }
  return { ...counts, skipped, skippedCount };
}

/** What an import did, for the audit log. */
const importSummary = (counts) => `${counts.added} added, ${counts.updated} updated${counts.unchanged ? `, ${counts.unchanged} unchanged` : ""}${counts.skippedCount ? `, ${counts.skippedCount} skipped` : ""}`;

function checkImport(rows, required) {
  if (!rows.length) throw fail(400, "The file has no rows under its header.");
  if (rows.length > 20000) throw fail(400, "Import at most 20,000 rows at a time.");
  const missing = required.filter((c) => !Object.prototype.hasOwnProperty.call(rows[0], c));
  if (missing.length) throw fail(400, `The first row must be a header with the column${missing.length === 1 ? "" : "s"} ${missing.join(", ")}.`);
}

/** A company's sites from its row: a "sites" cell, or a site (and suite) of its own. */
function companySitesOf(ctx, row) {
  if (row.sites) return parseSitesCell(ctx, row.sites);
  if (row.site) return [{ siteId: siteByName(ctx, row.site).id, suite: row.suite || null }];
  return null;
}

function ignoredColumns(rows, columns, writable) {
  return Object.keys(rows[0]).filter((c) => !["id", "sites", "site", "company"].includes(c) && !(columns[c] && writable.builtIn.has(columns[c])) && !writable.custom.has(c));
}

/** The sites a new company gets when the file does not say: the only site, or the caller's only one. */
function defaultSitesFor(ctx) {
  const usable = visibleSites(ctx, { includeInactive: false });
  if (usable.length === 1) return [{ siteId: usable[0].id }];
  throw fail(400, "Add a \"sites\" column: there is more than one site to choose from.");
}

/**
 * Imports companies from rows keyed by column (name, sites or site and suite, phone, ...,
 * custom field keys), from a CSV file or a matched table. `from` goes in the audit log.
 */
function importCompanies(req, rows, { where, from = "CSV", skipProblems = false } = {}) {
  checkImport(rows, ["name"]);
  const writable = writableColumns(req.ctx, "company");
  const counts = importRows(rows, (row) => {
    const patch = rowPatch(row, COMPANY_COLUMNS, writable);
    const sitesOfRow = companySitesOf(req.ctx, row);
    if (sitesOfRow) patch.sites = sitesOfRow;
    const existing = directory.findCompanyByName(row.name);
    if (existing && directory.getCompany(existing.id, { sites: req.ctx.sites })) {
      delete patch.name;
      directory.updateCompany(existing.id, patch, writePlan(req.ctx, "company", patch, existing.id));
      return "updated";
    }
    if (existing) throw fail(403, `${row.name} exists at a site this account can't see.`);
    if (!patch.sites) patch.sites = defaultSitesFor(req.ctx);
    directory.createCompany(patch, writePlan(req.ctx, "company", patch));
    return "added";
  }, where, "imported", { skipProblems });
  const ignored = ignoredColumns(rows, COMPANY_COLUMNS, writable).filter((c) => c !== "suite");
  auditFrom(req, "import.companies", importSummary(counts), `from ${from}`);
  return { ...counts, ignored };
}

app.post("/api/companies/import", editDir, (req, res) => {
  res.json({ ok: true, ...importCompanies(req, parseCsvObjects(req.body?.csv), { skipProblems: req.body?.skipProblems === true }) });
});

/** Imports people from rows keyed by column (first_name, last_name, company, ..., custom field keys). */
function importPeople(req, rows, { createCompanies = false, where, from = "CSV", skipProblems = false } = {}) {
  checkImport(rows, ["first_name", "last_name", "company"]);
  const writable = writableColumns(req.ctx, "person");
  const counts = importRows(rows, (row) => {
    const patch = rowPatch(row, PERSON_COLUMNS, writable);
    let company = row.company ? directory.findCompanyByName(row.company) : null;
    if (!row.company) throw fail(400, "Company is empty.");
    if (company && !directory.getCompany(company.id, { sites: req.ctx.sites })) throw fail(403, `${row.company} is at a site this account can't see.`);
    if (!company) {
      if (!createCompanies) throw fail(400, `There is no company called "${row.company}". Add it first, or tick "Add companies that don't exist yet".`);
      const cpatch = { name: row.company, sites: row.site ? [{ siteId: siteByName(req.ctx, row.site).id }] : defaultSitesFor(req.ctx) };
      company = directory.createCompany(cpatch, writePlan(req.ctx, "company", cpatch));
    }
    patch.companyId = company.id;
    if (row.site) patch.siteId = siteByName(req.ctx, row.site).id;
    const existingId = directory.findPersonMatch(company.id, { email: row.email, firstName: row.first_name, lastName: row.last_name });
    if (existingId) {
      clearance.noteRename(req, auditFrom, "person", directory.updatePerson(existingId, patch, writePlan(req.ctx, "person", patch, existingId)));
      return "updated";
    }
    directory.createPerson(patch, writePlan(req.ctx, "person", patch));
    return "added";
  }, where, "imported", { skipProblems });
  const ignored = ignoredColumns(rows, PERSON_COLUMNS, writable);
  auditFrom(req, "import.people", importSummary(counts), `from ${from}`);
  return { ...counts, ignored };
}

app.post("/api/people/import", editDir, (req, res) => {
  res.json({ ok: true, ...importPeople(req, parseCsvObjects(req.body?.csv), { createCompanies: Boolean(req.body?.createCompanies), skipProblems: req.body?.skipProblems === true }) });
});

/** Someone in a company, by the name they go by ("Bobby Host" or "Robert Host"), or null. */
function personInCompanyByName(companyId, name) {
  const n = String(name || "").trim().replace(/\s+/g, " ");
  if (!n) return null;
  return db.raw.prepare(`SELECT id FROM people WHERE company_id = ? AND active = 1
    AND (lower(first_name || ' ' || last_name) = lower(?) OR lower(coalesce(preferred_name, first_name) || ' ' || last_name) = lower(?))`).get(companyId, n, n)?.id ?? null;
}

/** The clearance columns an import may carry: the level, and when it was validated and granted. */
const CLEARANCE_ROW_COLUMNS = ["level", "validated", "granted"];

/**
 * A row's clearance, checked: { level (null for Uncleared), validated, granted }, or
 * null when the row gives no level. A date without a level is a problem.
 */
function clearanceOfRow(row, levels, todayStr) {
  if (!row.level || !String(row.level).trim()) {
    if (row.validated || row.granted) throw fail(400, "Give the clearance level too (or Uncleared) with its dates.");
    return null;
  }
  let level = null;
  if (!isUnclearedName(row.level)) {
    level = levels.find((l) => l.name.toLowerCase() === String(row.level).trim().toLowerCase());
    if (!level) throw fail(400, `There is no clearance level called "${row.level}" (${[...levels.map((l) => l.name), UNCLEARED].join(", ")}).`);
  }
  const validated = row.validated ? importDate(row.validated, "the date validated") : todayStr;
  if (validated > todayStr) throw fail(400, `The date validated, ${validated}, is still to come.`);
  return { level, validated, granted: row.granted ? importDate(row.granted, "granted") : null };
}

/**
 * Validates a person's or visitor's clearance as an import row says (`c` from clearanceOfRow),
 * on the day it gives, by the person importing, unless it was validated more recently here.
 * Returns true when it was validated.
 */
function validateFromImport(req, { kind, id, name, validatedAt }, c, from, todayStr) {
  if (validatedAt && clearanceToday(undefined, validatedAt) > c.validated) return false;
  const [y, m, d] = c.validated.split("-").map(Number);
  // Midday on the day validated, so the day reads the same in every time zone nearby.
  const at = c.validated === todayStr ? Date.now() : new Date(y, m - 1, d, 12).getTime();
  clearance.validate({ kind, id, levelId: c.level?.id ?? null, granted: c.granted, by: req.user?.displayName || req.user?.username || "import", validatedAt: at });
  auditFrom(req, "clearance.validate", name, `${kind}; ${c.level ? c.level.name : UNCLEARED}; validated ${c.validated}, imported from ${from}`);
  return true;
}

/**
 * Imports visitors from rows keyed by column (first_name, last_name, organization,
 * visitor_type, citizenship, email, phone, notes, blocked, company and host they visit,
 * custom field keys). A visitor with the
 * same email, else exactly the same name, is updated, or with existing: "skip" left exactly as
 * they are (counted as unchanged), whatever their row says. Imported visitors count as checked by
 * staff. Clearances (level, validated, granted) only from the Security role: each
 * visitor is validated on the date given, unless validated more recently here.
 */
function importVisitors(req, rows, { where, from = "CSV", skipProblems = false, existing = "update" } = {}) {
  checkImport(rows, ["first_name", "last_name"]);
  const skipExisting = existing === "skip";
  const withClearance = rows.some((r) => CLEARANCE_ROW_COLUMNS.some((c) => r[c] && String(r[c]).trim()));
  if (withClearance && !(access.isSecurity(req.ctx) && access.canSeeClearances(req.ctx))) throw fail(403, "Only Security imports clearances; leave the clearance columns out, or ask Security.");
  const levels = clearance.levels();
  const todayStr = clearanceToday();
  const writable = writableColumns(req.ctx, "visitor");
  const list = access.fieldsFor(req.ctx, "visitor");
  const linksWritable = list.some((f) => f.key === "companies" && f.access === "edit");
  const plan = (patch, id = null) => {
    const fieldList = access.fieldsFor(req.ctx, "visitor", { recordId: id });
    return { custom: access.checkWrite(req.ctx, "visitor", patch, fieldList), editable: fieldList.filter((f) => f.access === "edit"), sites: req.ctx.sites, keepValidation: access.isSecurity(req.ctx) };
  };
  const counts = importRows(rows, (row) => {
    // Already on record, and those are to be skipped: nothing of the row is used, so nothing in
    // it can be a problem either.
    if (skipExisting && visitors.findMatch({ email: row.email, firstName: row.first_name, lastName: row.last_name })) return "unchanged";
    const patch = rowPatch(row, VISITOR_COLUMNS, writable);
    const c = withClearance ? clearanceOfRow(row, levels, todayStr) : null;
    const name = `${String(row.first_name || "").trim()} ${String(row.last_name || "").trim()}`;
    let link = null;
    if (row.company && linksWritable) {
      const company = directory.findCompanyByName(row.company);
      if (!company || !directory.getCompany(company.id, { sites: req.ctx.sites })) throw fail(400, `There is no company called "${row.company}" at your sites.`);
      const hostId = row.host ? personInCompanyByName(company.id, row.host) : null;
      if (row.host && !hostId) throw fail(400, `Nobody at ${company.name} is called "${row.host}".`);
      link = { companyId: company.id, hostId };
    } else if (row.host && linksWritable) {
      throw fail(400, "A host needs the company they work for.");
    }
    const existingId = visitors.findMatch({ email: row.email, firstName: row.first_name, lastName: row.last_name });
    if (existingId) {
      if (!visitors.get(existingId, { sites: req.ctx.sites })) throw fail(403, `${row.first_name} ${row.last_name} is on record at a site this account can't see.`);
      const before = visitors.get(existingId, { sites: req.ctx.sites });
      clearance.noteRename(req, auditFrom, "visitor", visitors.update(existingId, patch, plan(patch, existingId)));
      if (link) visitors.setLink(existingId, link, { sites: req.ctx.sites });
      if (c) validateFromImport(req, { kind: "visitor", id: existingId, name, validatedAt: before.clearanceValidatedAt }, c, from, todayStr);
      return "updated";
    }
    const made = visitors.create({ ...patch, links: link ? [link] : [] }, { ...plan(patch), source: "import" });
    if (c) validateFromImport(req, { kind: "visitor", id: made.id, name, validatedAt: null }, c, from, todayStr);
    return "added";
  }, where, "imported", { skipProblems });
  const ignored = ignoredColumns(rows, VISITOR_COLUMNS, writable).filter((c) => (linksWritable ? !["host"].includes(c) : true) && !CLEARANCE_ROW_COLUMNS.includes(c));
  auditFrom(req, "import.visitors", importSummary(counts), `from ${from}${skipExisting ? "; visitors already on record were skipped" : ""}`);
  return { ...counts, ignored };
}

const BADGE_COLUMNS = ["number", "facility_code", "type", "level", "expires", "sites", "temporary", "status", "notes"];
const BADGE_TYPE_NAMES = { personnel: "personnel", staff: "personnel", building: "personnel", tenant: "tenant", visitor: "visitor", guest: "visitor" };

/**
 * Imports badges from rows keyed by column (number, type, level, sites, temporary, status,
 * notes). The level is a level's name or Uncleared; empty is Uncleared for a new badge and
 * leaves an existing one's as it is. A badge with the same number is updated (one that is out
 * can't change its type, level or temporary flag). Level names other than Uncleared only for
 * roles that see clearance levels.
 */
function importBadges(req, rows, { where, from = "CSV", skipProblems = false } = {}) {
  checkImport(rows, ["number", "type"]);
  const seesLevels = access.canSeeClearances(req.ctx);
  if (!seesLevels && rows.some((r) => r.level && !isUnclearedName(r.level))) throw fail(403, "This account doesn't see clearance levels, so it can't import them; leave the level out, or ask Security.");
  const levels = clearance.levels();
  // Custom badge fields the caller may change, by their key.
  const customDefs = new Map(access.fieldsFor(req.ctx, "badge").filter((f) => !f.builtIn && f.access === "edit" && f.recordId === null).map((f) => [f.apiKey, f]));
  // Where each badge (facility code and number) first comes in the file: a file that gives the
  // same badge twice has a mistake in it (most often a facility code column left out, or
  // numbers a spreadsheet shortened), and would otherwise quietly update the one it added.
  const seen = new Map();
  const counts = importRows(rows, (row, i) => {
    const number = String(row.number || "").trim();
    if (/^\d+(\.\d+)?e\+?\d+$/i.test(number)) {
      throw fail(400, `"${number}" is a number a spreadsheet shortened to scientific notation, so the badge's real number is lost. Format the column as Text in the spreadsheet, put the full numbers back, and save the CSV again.`);
    }
    const code = String(row.facility_code || "").trim();
    const key = `${code}|${number.toLowerCase()}`;
    if (number && seen.has(key)) throw fail(400, `Badge ${code ? `${code}-` : ""}${number} is in the file already, on ${seen.get(key).toLowerCase()}${code ? "" : " (if the same number is under several facility codes, import the facility code column too)"}.`);
    if (number) seen.set(key, where(i));
    const input = { number: row.number, facilityCode: row.facility_code || null };
    const values = new Map();
    for (const [key, def] of customDefs) if (row[key] !== undefined && row[key] !== "") values.set(def.id, normalizeFieldValue(def, row[key]));
    const type = BADGE_TYPE_NAMES[String(row.type || "").trim().toLowerCase()];
    if (!type) throw fail(400, `"${row.type}" isn't a badge type: personnel, tenant or visitor.`);
    input.type = type;
    if (isUnclearedName(row.level)) {
      input.clearanceLevelId = null;
    } else if (row.level) {
      const level = levels.find((l) => l.name.toLowerCase() === String(row.level).trim().toLowerCase());
      if (!level) throw fail(400, `There is no clearance level called "${row.level}" (${[...levels.map((l) => l.name), UNCLEARED].join(", ")}).`);
      input.clearanceLevelId = level.id;
    }
    if (row.sites) input.siteIds = String(row.sites).split(";").map((s) => s.trim()).filter(Boolean).map((s) => siteByName(req.ctx, s).id);
    if (row.temporary) input.temporary = parseYesNo(row.temporary, "temporary");
    if (row.expires) input.expiresOn = importDate(row.expires, "expires");
    if (row.status) {
      const status = String(row.status).trim().toLowerCase();
      if (!["active", "lost", "retired"].includes(status)) throw fail(400, `"${row.status}" isn't a badge status: active, lost or retired.`);
      input.status = status;
    }
    if (row.notes) input.notes = row.notes;
    const existingId = badges.findExact(row.number, row.facility_code || null);
    if (existingId) {
      if (!badges.get(existingId, { sites: req.ctx.sites })) throw fail(403, `Badge ${row.facility_code ? `${row.facility_code}-` : ""}${row.number} is valid only at sites this account can't see.`);
      badges.update(existingId, input, { sites: req.ctx.sites });
      fields.writeValues(existingId, values);
      return "updated";
    }
    const status = input.status;
    delete input.status;
    const made = badges.create(input, { sites: req.ctx.sites });
    fields.writeValues(made.id, values);
    if (status && status !== "active") badges.update(made.id, { status }, { sites: req.ctx.sites });
    return "added";
  }, where, "imported", { skipProblems });
  const ignored = Object.keys(rows[0]).filter((c) => !BADGE_COLUMNS.includes(c) && !customDefs.has(c));
  auditFrom(req, "import.badges", importSummary(counts), `from ${from}`);
  return { ...counts, ignored };
}

const CLEARANCE_COLUMNS = ["name", "first_name", "last_name", "kind", "company", "email", "level", "validated", "granted", "visiting", "phone", "citizenship", "visitor_type", "notes"];
// What the "Person or visitor" column may say.
const HOLDER_KINDS = { person: "person", people: "person", tenant: "person", staff: "person", employee: "person", directory: "person", visitor: "visitor", visitors: "visitor", guest: "visitor" };

/**
 * Imports clearances validated outside this system, onto people and visitors already on record
 * (it adds nobody): who (a name column, "First Last" or "Last, First" or in any order, or first
 * and last name columns; whether a person or a visitor, a company or an email to tell apart two
 * with the same name), the clearance level (a level's name, or Uncleared), the date validated
 * (empty: today), and when it was granted. Each is validated as Security would, on
 * that date, by the person importing; one validated more recently in the app is left as it is.
 * With `addVisitors`, a name on record nowhere is added as a visitor (the company their own,
 * `visiting` the tenant they visit, which an account limited to some sites must give), with
 * their email, phone, citizenship, visitor type and notes, and validated. Security only.
 */
function importClearances(req, rows, { where, from = "CSV", skipProblems = false, addVisitors = false } = {}) {
  checkImport(rows, ["level"]);
  const levels = clearance.levels();
  const todayStr = clearanceToday();
  const lower = (v) => String(v ?? "").trim().toLowerCase();
  // Everyone on record: people (by first and last name, and preferred and last) and visitors.
  // company: a person's company, a visitor's own organization; tenants: the companies a
  // visitor visits, by name, which a Company column may name too.
  const linked = new Map();
  for (const l of db.raw.prepare("SELECT l.visitor_id, c.name FROM visitor_links l JOIN companies c ON c.id = l.company_id").all()) linked.set(l.visitor_id, [...(linked.get(l.visitor_id) || []), lower(l.name)]);
  const everyone = [
    ...db.raw.prepare(`SELECT p.id, p.first_name, p.last_name, p.preferred_name, p.email, p.active, c.name AS company, p.clearance_validated_at
      FROM people p JOIN companies c ON c.id = p.company_id`).all().map((r) => ({ ...r, kind: "person", tenants: [] })),
    ...db.raw.prepare("SELECT id, first_name, last_name, NULL AS preferred_name, email, 1 AS active, organization AS company, clearance_validated_at FROM visitors WHERE person_id IS NULL").all()
      .map((r) => ({ ...r, kind: "visitor", tenants: linked.get(r.id) || [] }))
  ];
  const byWord = new Map();
  const remember = (r) => {
    for (const first of new Set([r.first_name, r.preferred_name].filter(Boolean))) {
      const entry = { r, words: new Set(nameWords(`${first} ${r.last_name}`)) };
      for (const w of entry.words) byWord.set(w, [...(byWord.get(w) || []), entry]);
    }
  };
  everyone.forEach(remember);
  /**
   * Adds the row's visitor: first and last name from those columns, else from the name ("Last,
   * First", or the last word as the last name), linked to the tenant they visit.
   */
  function addVisitor(row) {
    let first = String(row.first_name || "").trim();
    let last = String(row.last_name || "").trim();
    if (!first || !last) {
      const n = String(row.name || "").trim();
      if (n.includes(",")) [last, first] = [n.slice(0, n.indexOf(",")).trim(), n.slice(n.indexOf(",") + 1).trim()];
      else { const w = n.split(/\s+/); last = w.pop() || ""; first = w.join(" "); }
    }
    if (!first || !last) throw fail(400, `"${row.name || last || first}" needs a first and a last name to be added as a visitor.`);
    let link = null;
    if (row.visiting) {
      const tenant = directory.findCompanyByName(row.visiting);
      if (!tenant || !directory.getCompany(tenant.id, { sites: req.ctx.sites })) throw fail(400, `There is no company called "${row.visiting}" at your sites for them to visit.`);
      link = { companyId: tenant.id, hostId: null };
    } else if (req.ctx.sites) {
      throw fail(400, `Give the company ${first} ${last} visits (a tenant at your sites) to add them.`);
    }
    const made = visitors.create({ firstName: first, lastName: last, organization: row.company || null, email: row.email || null, phone: row.phone || null,
      citizenship: row.citizenship || null, ...(row.visitor_type ? { visitorType: row.visitor_type } : {}), notes: row.notes || null, links: link ? [link] : [] },
    { sites: req.ctx.sites, source: "import" });
    const r = { id: made.id, first_name: made.firstName, last_name: made.lastName, preferred_name: null, email: made.email, active: 1, company: made.organization, clearance_validated_at: null, kind: "visitor", tenants: link ? [lower(row.visiting)] : [] };
    everyone.push(r);
    remember(r);
    return r;
  }
  const visible = (r) => Boolean(r.kind === "person" ? directory.getPerson(r.id, { sites: req.ctx.sites }) : visitors.get(r.id, { sites: req.ctx.sites }));
  const unique = (list) => [...new Map(list.map((r) => [`${r.kind}:${r.id}`, r])).values()];
  const has = (set, words) => words.every((w) => set.has(w));
  /**
   * Who a name in the file is: the same words in any order ("Smith John", "Smith, John"); else
   * everyone whose name is all in it (it has a rank, or a middle name they don't go by); else,
   * for two words or more, everyone it is all in (their record has a middle name). Also the
   * names nearest it, for saying who was meant when nobody is.
   */
  function called(words, fits) {
    const pool = [...new Set(words.flatMap((w) => byWord.get(w) || []))].filter((e) => fits(e.r));
    const file = new Set(words);
    for (const test of [
      (e) => e.words.size === file.size && has(e.words, words),
      (e) => e.words.size >= 2 && has(file, [...e.words]),
      (e) => words.length >= 2 && has(e.words, words)
    ]) {
      const found = unique(pool.filter(test).map((e) => e.r));
      if (found.length) return { found, near: [] };
    }
    // Nearest: sharing the most words, at least one of them not a short one.
    const shared = (e) => [...e.words].filter((w) => file.has(w) && w.length > 2).length;
    const most = Math.max(0, ...pool.map(shared));
    return { found: [], near: most ? unique(pool.filter((e) => shared(e) === most).map((e) => e.r)) : [] };
  }
  const nameOf = (r) => `${r.first_name} ${r.last_name}`;
  const nameAt = (r) => `${nameOf(r)} (${r.kind === "visitor" ? `visitor${r.company ? `, ${r.company}` : ""}` : r.company})`;
  const seen = new Map();
  const counts = importRows(rows, (row, i) => {
    const shown = String(row.name || [row.first_name, row.last_name].filter(Boolean).join(" ")).trim();
    if (!shown) throw fail(400, "The name is empty.");
    // "Last, First M." is turned round; middle names and initials don't have to be on record.
    const written = row.name ? (String(row.name).includes(",") ? String(row.name).split(",").reverse().join(" ") : row.name) : `${row.first_name || ""} ${row.last_name || ""}`;
    const words = nameWords(written);
    const c = clearanceOfRow(row, levels, todayStr);
    if (!c) throw fail(400, `No clearance level for ${shown}.`);
    const kind = row.kind ? HOLDER_KINDS[lower(row.kind)] : null;
    if (row.kind && !kind) throw fail(400, `"${row.kind}" isn't person or visitor.`);

    const company = lower(row.company);
    const fits = (r) => (!kind || r.kind === kind) && (!company || lower(r.company) === company || r.tenants.includes(company)) && visible(r);
    let found = row.email ? everyone.filter((r) => r.email && lower(r.email) === lower(row.email)).filter(fits) : [];
    let near = [];
    if (!found.length) ({ found, near } = called(words, fits));
    // People who have left only when nobody current has the name.
    if (found.some((r) => r.active)) found = found.filter((r) => r.active);
    const place = kind === "visitor" ? "among the visitors" : kind === "person" ? "in the directory" : "among the people or visitors";
    const at = row.company ? ` at ${String(row.company).trim()}` : "";
    // Nobody: added as a visitor, when asked to (and the name isn't someone else's the columns rule out).
    let added = false;
    if (!found.length && addVisitors && kind !== "person" && !(company && called(words, (r) => visible(r) && r.kind === "person").found.length)) {
      found = [addVisitor(row)];
      added = true;
    }
    if (!found.length) {
      // Someone else the other columns rule out: say so, rather than validate someone the file may not mean.
      const elsewhere = kind || company ? called(words, visible).found : [];
      if (elsewhere.length) throw fail(400, `Nobody called "${shown}"${at} is ${place}; on record: ${elsewhere.slice(0, 3).map(nameAt).join(", ")}. Check the ${[kind ? "Person or visitor" : null, company ? "Company" : null].filter(Boolean).join(" and ")} column, or leave it out.`);
      const nearest = near.length && near.length <= 3 ? ` The nearest: ${near.map(nameAt).join(", ")}.` : "";
      throw fail(400, `Nobody called "${shown}"${at} is ${place}.${nearest} Add them first, or check how the name is written.`);
    }
    if (found.length > 1) throw fail(400, `${found.length} are called "${shown}"${at}: ${found.slice(0, 4).map(nameAt).join(", ")}${found.length > 4 ? ", ..." : ""}. Add a Person or visitor, Company or Email column to tell them apart.`);
    const holder = found[0];
    const name = nameOf(holder);
    const key = `${holder.kind}:${holder.id}`;
    if (seen.has(key)) throw fail(400, `${name}${lower(shown) === lower(name) ? "" : ` ("${shown}")`} is in the file already, on ${seen.get(key).toLowerCase()}.`);
    seen.set(key, where(i));
    // Validated more recently here than the file says: left as it is.
    const done = validateFromImport(req, { kind: holder.kind, id: holder.id, name, validatedAt: holder.clearance_validated_at }, c, from, todayStr);
    if (added) {
      auditFrom(req, "visitor.add", name, `with their clearance, imported from ${from}`);
      return "added";
    }
    return done ? "updated" : "unchanged";
  }, where, "imported", { skipProblems });
  const ignored = Object.keys(rows[0]).filter((c) => !CLEARANCE_COLUMNS.includes(c));
  auditFrom(req, "import.clearances", importSummary(counts), `from ${from}`);
  return { ...counts, ignored };
}

// Importing from an Access database or a CSV file, with its columns matched to fields.
const tenantBadges = createTenantBadgeImport({ db, badges, allotments, clearance, directory, access, importRows, isBlankRow, auditFrom });
app.use(createImportRoutes({ access, importCompanies, importPeople, importVisitors, importBadges, importClearances, tenantBadges, auditFrom }));

// --- custom fields (administrators) ------------------------------------------------------------

function fieldOut(d) {
  let recordName = null;
  if (d.recordId !== null) {
    const rec = d.entity === "company" ? directory.getCompany(d.recordId) : d.entity === "visitor" ? visitors.get(d.recordId) : d.entity === "badge" ? badges.get(d.recordId) : directory.getPerson(d.recordId);
    recordName = rec ? (d.entity === "company" ? rec.name : d.entity === "badge" ? `Badge ${rec.label}` : `${rec.firstName} ${rec.lastName}`) : "(removed)";
  }
  return { ...d, recordName };
}

// Custom fields: administrators, and roles that manage custom fields (Settings > Roles) for the
// records they can change. Deleting a field (and every value in it) stays with administrators.
const fieldManager = (req, res, next) => (access.canManageFields(req.ctx) ? next() : res.status(403).json({ error: "This account can't add custom fields." }));

/** Refuses a field for a kind of record the caller doesn't manage fields for. */
function checkFieldEntity(req, entity) {
  if (!access.fieldEntitiesFor(req.ctx).includes(entity)) {
    throw fail(403, `This account can't add or change ${({ company: "company", person: "people", visitor: "visitor", badge: "badge" })[entity] || "those"} fields.`);
  }
}

/** A field for one record: only for a record the caller can see. */
function checkFieldRecord(req, entity, recordId) {
  if (req.ctx.isAdmin) return;
  const sitesLimit = { sites: req.ctx.sites };
  const rec = entity === "company" ? directory.getCompany(recordId, sitesLimit) : entity === "person" ? directory.getPerson(recordId, sitesLimit) : entity === "visitor" ? visitors.get(recordId, sitesLimit) : badges.get(recordId, sitesLimit);
  if (!rec) throw fail(404, "No such record, or not at your sites.");
}

app.get("/api/fields", fieldManager, (req, res) => {
  const mine = new Set(access.fieldEntitiesFor(req.ctx));
  res.json({
    // Every kind of record is listed; those the caller doesn't manage are empty.
    fields: Object.fromEntries(ENTITIES.map((e) => [e, mine.has(e) ? fields.list(e, { allRecords: true }).map(fieldOut) : []])),
    entities: [...mine],
    canDelete: req.ctx.isAdmin,
    types: FIELD_TYPES.map((t) => ({ value: t, label: FIELD_TYPE_LABELS[t] })),
    visibility: NEW_FIELD_VISIBILITY
  });
});

app.post("/api/fields", fieldManager, (req, res) => {
  const body = req.body || {};
  checkFieldEntity(req, body.entity);
  if (body.recordId) checkFieldRecord(req, body.entity, positiveInt(body.recordId));
  let def;
  db.transaction(() => {
    def = fields.create({ entity: body.entity, label: body.label, type: body.type, choices: body.choices, required: body.required, recordId: body.recordId ? positiveInt(body.recordId) : null });
    access.initCustomField(def, body.visibility || "all");
  });
  auditFrom(req, "field.add", `${def.entity}.${def.key}`, `${def.type}${def.recordId ? ` on record ${def.recordId} only` : ""}; visible to ${body.visibility || "all"}`);
  res.json({ ok: true, field: fieldOut(def) });
});

app.put("/api/fields/:id", fieldManager, (req, res) => {
  const before = fields.get(positiveInt(req.params.id));
  if (!before) throw fail(404, "No such field.");
  checkFieldEntity(req, before.entity);
  if (before.recordId !== null) checkFieldRecord(req, before.entity, before.recordId);
  const def = fields.update(positiveInt(req.params.id), req.body || {});
  auditFrom(req, "field.update", `${def.entity}.${def.key}`, before && before.recordId !== null && def.recordId === null ? "made database-wide" : changedKeys(req.body));
  res.json({ ok: true, field: fieldOut(def) });
});

app.delete("/api/fields/:id", admin, (req, res) => {
  let def;
  db.transaction(() => {
    def = fields.remove(positiveInt(req.params.id));
    access.forgetCustomField(def);
  });
  auditFrom(req, "field.remove", `${def.entity}.${def.key}`, "and every value in it");
  res.json({ ok: true });
});

// --- roles and the field access grid (administrators) -------------------------------------------

function rolesOut() {
  const users = authGuard.loadUsers();
  return access.listRoles().map((r) => ({ ...r, accounts: users.filter((u) => authGuard.rolesOf(u).includes(r.id)).length }));
}

app.get("/api/roles", admin, (req, res) => {
  res.json({ roles: rolesOut(), levels: AREA_LEVELS, badgeLevels: BADGE_LEVELS });
});

app.post("/api/roles", admin, (req, res) => {
  const role = access.createRole(req.body || {});
  auditFrom(req, "role.add", role.name, `directory ${role.directory}, visitors ${role.visitors}, badges ${role.badges}, facilities ${role.facilities}, finance ${role.finance}${role.clearances ? ", sees clearance levels" : ""}${role.fields ? ", manages custom fields" : ""}${role.alarms ? ", reads alarms and guard reports" : ""}${role.contracts ? ", does Contracts' work" : ""}; fields copied from ${req.body?.copyFrom || "viewer"}`);
  res.json({ ok: true, role });
});

app.put("/api/roles/:id", admin, (req, res) => {
  const role = access.updateRole(String(req.params.id), req.body || {});
  auditFrom(req, "role.update", role.name, `directory ${role.directory}, visitors ${role.visitors}, badges ${role.badges}, facilities ${role.facilities}, finance ${role.finance}${role.clearances ? ", sees clearance levels" : ""}${role.fields ? ", manages custom fields" : ""}${role.alarms ? ", reads alarms and guard reports" : ""}${role.contracts ? ", does Contracts' work" : ""}`);
  res.json({ ok: true, role });
});

app.delete("/api/roles/:id", admin, (req, res) => {
  const id = String(req.params.id);
  const users = authGuard.loadUsers();
  // Refused while it is someone's only role; accounts with other roles just lose it.
  const role = access.deleteRole(id, users.filter((u) => authGuard.rolesOf(u).length === 1 && authGuard.rolesOf(u)[0] === id).length);
  const losing = users.filter((u) => authGuard.rolesOf(u).includes(id));
  for (const u of losing) {
    u.roles = authGuard.rolesOf(u).filter((r) => r !== id);
    u.role = u.roles[0];
  }
  if (losing.length) store.write("users", users);
  auditFrom(req, "role.remove", role.name, losing.length ? `taken from ${losing.map((u) => u.username).join(", ")}` : null);
  res.json({ ok: true });
});

// --- API clients (administrators) ----------------------------------------------------------------

/** A client with the fields it receives: { company: [keys], person: [keys] }. */
function apiClientOut(client) {
  const ctx = access.contextFor({ role: client.roleId });
  const keys = (entity) => access.fieldsFor(ctx, entity).filter((f) => f.recordId === null).map((f) => (f.builtIn ? f.key : f.apiKey));
  return { ...client, fields: { company: keys("company"), person: keys("person") } };
}

/** Every field a client could be given, database-wide ones only. */
function apiFieldChoices() {
  // Clearance details are never given to API clients.
  const choices = (entity) => access.allFields(entity).filter((f) => !f.sensitive).map((f) => ({ key: f.builtIn ? f.key : f.apiKey, label: f.label, locked: f.locked, builtIn: f.builtIn }));
  return { company: choices("company"), person: choices("person") };
}

app.get("/api/api-clients", admin, (req, res) => {
  res.json({ clients: apiClients.list().map(apiClientOut), fields: apiFieldChoices() });
});

app.post("/api/api-clients", admin, (req, res) => {
  const body = req.body || {};
  let result;
  db.transaction(() => {
    result = apiClients.create({ name: body.name, sites: body.sites ?? null, canWrite: body.canWrite });
    if (body.fields) access.setApiFields(result.client.roleId, body.fields);
  });
  const out = apiClientOut(result.client);
  auditFrom(req, "api_client.add", out.name, `${out.canWrite ? "may add people" : "read only"}; sites ${out.sites ? out.sites.join(", ") : "all"}; fields ${[...out.fields.company.map((k) => `company.${k}`), ...out.fields.person.map((k) => `person.${k}`)].join(", ")}`);
  res.json({ ok: true, client: out, key: result.key });
});

app.put("/api/api-clients/:id", admin, (req, res) => {
  const id = positiveInt(req.params.id);
  const body = req.body || {};
  let client;
  db.transaction(() => {
    client = apiClients.update(id, { name: body.name, sites: body.sites, canWrite: body.canWrite });
    if (body.fields) access.setApiFields(client.roleId, body.fields);
  });
  const out = apiClientOut(client);
  auditFrom(req, "api_client.update", out.name, `${out.canWrite ? "may add people" : "read only"}; sites ${out.sites ? out.sites.join(", ") : "all"}; fields ${[...out.fields.company.map((k) => `company.${k}`), ...out.fields.person.map((k) => `person.${k}`)].join(", ")}`);
  res.json({ ok: true, client: out });
});

app.post("/api/api-clients/:id/key", admin, (req, res) => {
  const { client, key } = apiClients.newKey(positiveInt(req.params.id));
  auditFrom(req, "api_client.key", client.name, "new key; the old one stopped working");
  res.json({ ok: true, client: apiClientOut(client), key });
});

app.delete("/api/api-clients/:id", admin, (req, res) => {
  const client = apiClients.remove(positiveInt(req.params.id));
  auditFrom(req, "api_client.remove", client.name);
  res.json({ ok: true });
});

app.get("/api/field-access", admin, (req, res) => {
  res.json(access.grid());
});

app.put("/api/field-access", admin, (req, res) => {
  const changes = req.body?.changes;
  const count = access.setPolicies(changes);
  // Every change is logged, over as many entries as they take.
  chunks(changes.map((c) => `${c.roleId} ${c.entity}.${c.field}=${c.access}`)).forEach((detail, i, all) =>
    auditFrom(req, "field_access.update", `${count} cell${count === 1 ? "" : "s"}${all.length > 1 ? ` (part ${i + 1} of ${all.length})` : ""}`, detail));
  res.json({ ok: true, ...access.grid() });
});

// --- backup (administrators) ---------------------------------------------------------------------

/**
 * A copy of the database, still encrypted with the same key: useless without it, and
 * the key is not in it. Restore by stopping the app and putting the file in place.
 */
app.get("/api/backup", admin, (req, res) => {
  const tmp = path.join(os.tmpdir(), `ivm-backup-${process.pid}-${Date.now()}.db`);
  db.backupTo(tmp);
  auditFrom(req, "backup.download", path.basename(db.file), `${fs.statSync(tmp).size} bytes`);
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("Content-Disposition", `attachment; filename="identity-${new Date().toISOString().slice(0, 10)}.db"`);
  res.sendFile(tmp, (error) => {
    fs.rm(tmp, { force: true }, () => {});
    if (error && !res.headersSent) res.status(500).json({ error: "The backup could not be sent." });
  });
});

// --- the name in the header, and the logo (administrators) ---------------------------------------

app.get("/api/branding", admin, (req, res) => {
  res.json({ ...branding(), defaultName: DEFAULT_APP_NAME });
});

/** Saves what is given of name, subtitle and showName (whether the header shows the name beside a logo). */
app.put("/api/branding", admin, (req, res) => {
  const before = branding();
  const now = brand.save({ name: req.body?.name, subtitle: req.body?.subtitle, showName: typeof req.body?.showName === "boolean" ? req.body.showName : undefined });
  auditFrom(req, "branding.update", now.name, `${now.subtitle ? `subtitle "${now.subtitle}"` : "no subtitle"}${now.showName === before.showName ? "" : `; the name is ${now.showName ? "shown" : "not shown"} beside the logo`}`);
  res.json({ ok: true, ...now });
});

const LOGO_WORDS = { light: "logo", dark: "logo for dark pages" };

app.put("/api/branding/logo/:slot", admin, (req, res) => {
  const now = brand.setLogo(req.params.slot, req.body?.dataUrl);
  auditFrom(req, "branding.logo", now.name, `${LOGO_WORDS[req.params.slot]} changed`);
  res.json({ ok: true, ...now });
});

app.delete("/api/branding/logo/:slot", admin, (req, res) => {
  if (brand.clearLogo(req.params.slot)) auditFrom(req, "branding.logo", branding().name, `${LOGO_WORDS[req.params.slot]} removed`);
  res.json({ ok: true, ...branding() });
});

// --- Microsoft Entra ID and the audit log (administrators) -------------------------------------------

app.get("/api/entra", admin, (req, res) => {
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "http").split(",")[0].trim();
  const base = APP_URL || `${proto}://${req.headers["x-forwarded-host"] || req.headers.host}`;
  res.json({ entra: entra.publicConfig(), redirectUri: `${base}/api/auth/entra/callback`, appUrlSet: Boolean(APP_URL), roles: access.listRoles({ kind: "user" }) });
});

app.put("/api/entra", admin, (req, res) => {
  const saved = entra.save(req.body || {});
  auditFrom(req, "entra.update", saved.tenantId || "(none)", `${saved.enabled ? "on" : "off"}; ${saved.credential === "certificate" ? "certificate" : "client secret"}; default role ${saved.defaultRole}${req.body?.clientSecret ? "; secret changed" : ""}`);
  res.json({ ok: true, entra: saved });
});

// Certificates instead of a client secret. Private keys and PFX passwords never leave the
// server or reach the audit log; only thumbprints do.
app.post("/api/entra/certificates/generate", admin, (req, res) => {
  const certificate = entra.newCertificate(req.body || {});
  auditFrom(req, "entra.certificate_add", certificate.thumbprint, `made here, valid to ${new Date(certificate.notAfter).toISOString().slice(0, 10)}`);
  res.json({ ok: true, certificate });
});

app.post("/api/entra/certificates/upload", admin, (req, res) => {
  const certificate = entra.uploadCertificate(req.body || {});
  auditFrom(req, "entra.certificate_add", certificate.thumbprint, `uploaded, valid to ${new Date(certificate.notAfter).toISOString().slice(0, 10)}`);
  res.json({ ok: true, certificate });
});

app.post("/api/entra/certificates/:id/use", admin, (req, res) => {
  const certificate = entra.useCertificate(req.params.id);
  auditFrom(req, "entra.certificate_use", certificate.thumbprint);
  res.json({ ok: true, certificate });
});

app.delete("/api/entra/certificates/:id", admin, (req, res) => {
  const certificate = entra.removeCertificate(req.params.id);
  auditFrom(req, "entra.certificate_remove", certificate.thumbprint);
  res.json({ ok: true });
});

app.get("/api/entra/certificates/:id/cer", admin, (req, res) => {
  const file = entra.certificateFile(req.params.id);
  res.setHeader("Content-Type", "application/pkix-cert");
  res.setHeader("Content-Disposition", `attachment; filename="${file.name}"`);
  res.send(file.der);
});

app.post("/api/entra/test", admin, async (req, res) => {
  const result = await entra.testCredential({ certificateId: req.body?.certificateId ? String(req.body.certificateId) : null });
  auditFrom(req, "entra.test", result.ok ? "accepted" : "refused", result.message.slice(0, 300));
  res.json(result);
});

/** A YYYY-MM-DD day's start in the server's time (with `next`, the start of the day after), or null. */
function dayStart(value, next = false) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(value) || "");
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + (next ? 1 : 0)).getTime() : null;
}

app.get("/api/audit", admin, (req, res) => {
  const signins = ["only", "hide"].includes(str(req.query.signins)) ? str(req.query.signins) : null;
  res.json(db.auditLog({ limit: Math.min(positiveInt(req.query.limit, 100), 500), before: positiveInt(req.query.before), action: str(req.query.action), username: str(req.query.username),
    ip: str(req.query.ip), signins, from: dayStart(req.query.from), to: dayStart(req.query.to, true) }));
});

/** The accounts and actions recorded, for the audit log's filters. */
app.get("/api/audit/facets", admin, (req, res) => {
  res.json(db.auditFacets());
});

// --- Settings > Seasonal look (administrators) -----------------------------------------------------

app.get("/api/settings/season", admin, (req, res) => {
  res.json(season.get());
});

app.put("/api/settings/season", admin, (req, res) => {
  const before = season.get();
  const now = season.save(req.body || {});
  const said = { when: { off: "never", dates: "in its season", on: "now, whatever the date" }, snow: { off: "no snow", light: "light snow", heavy: "heavy snow" } };
  const onOff = (key, label) => (before[key] === now[key] ? null : `${label} ${now[key] ? "on" : "off"}`);
  const changes = [
    before.when === now.when ? null : `shown ${said.when[now.when]}`,
    before.snow === now.snow ? null : said.snow[now.snow],
    onOff("characters", "characters"), onOff("lights", "lights"), onOff("moving", "movement"), onOff("kiosks", "kiosks")
  ].filter(Boolean);
  if (changes.length) auditFrom(req, "settings.season", `Seasonal look: ${now.name}`, changes.join("; "));
  res.json({ ok: true, ...now });
});

// --- Settings > Logs and retention (administrators) ------------------------------------------------

function retentionOut() {
  const log = logRetention.settings();
  return {
    audit: { auditDays: log.auditDays, signinDays: log.signinDays, lastRun: log.lastRun || null, least: logRetention.LEAST, most: logRetention.MOST, wouldDelete: logRetention.preview() },
    visits: { retentionMonths: clock.settings().retentionMonths, wouldDelete: clock.retentionCutoff() ? visitors.retentionPreview(clock.retentionCutoff()) : null },
    securityMail: { keepDays: securityMailbox.settings().keepDays },
    clearance: { digitsHours: clearance.settings().digitsHours, maxDigitsHours: MAX_DIGITS_HOURS }
  };
}

app.get("/api/settings/retention", admin, (req, res) => {
  res.json(retentionOut());
});

/** What the audit log's parts would lose with these days, before they are saved. */
app.get("/api/settings/retention/preview", admin, (req, res) => {
  const n = (v) => (Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
  res.json(logRetention.preview({ auditDays: n(req.query.auditDays), signinDays: n(req.query.signinDays) }));
});

/**
 * Saves how long each log is kept: { auditDays, signinDays, visitsMonths, securityMailDays,
 * digitsHours }, any of them. Everything is checked before anything is saved.
 */
app.put("/api/settings/retention", admin, (req, res) => {
  const b = req.body || {};
  // A blank isn't 0 (for ever): each part given must be a number, typed on purpose.
  const given = (v) => typeof v === "number" || (typeof v === "string" && v.trim() !== "");
  for (const [key, label] of [["auditDays", "the audit log"], ["signinDays", "sign-ins"], ["visitsMonths", "visits"], ["securityMailDays", "alarms and guard reports"], ["digitsHours", "the SSN digits"]]) {
    if (b[key] !== undefined && !given(b[key])) throw fail(400, `Enter how long to keep ${label}.`);
  }
  const before = retentionOut();
  const checkOnly = { ...logRetention.settings(), auditDays: b.auditDays ?? before.audit.auditDays, signinDays: b.signinDays ?? before.audit.signinDays };
  // Every value checked first: a bad one refuses the lot.
  for (const [key, label] of [["auditDays", "the audit log"], ["signinDays", "sign-ins"]]) {
    const v = Number(checkOnly[key]);
    if (!Number.isInteger(v) || (v !== 0 && (v < logRetention.LEAST[key] || v > logRetention.MOST))) throw fail(400, `Keep ${label} for 0 (for ever) or ${logRetention.LEAST[key]} to ${logRetention.MOST.toLocaleString("en-US")} days.`);
  }
  if (b.visitsMonths !== undefined && (!Number.isInteger(Number(b.visitsMonths)) || Number(b.visitsMonths) < 0 || Number(b.visitsMonths) > 240)) throw fail(400, "Keep visits for 0 (for ever) to 240 months.");
  if (b.securityMailDays !== undefined && (!Number.isInteger(Number(b.securityMailDays)) || Number(b.securityMailDays) < 30 || Number(b.securityMailDays) > 3650)) throw fail(400, "Keep alarms and guard reports for 30 to 3,650 days.");
  if (b.digitsHours !== undefined && (!Number.isInteger(Number(b.digitsHours)) || Number(b.digitsHours) < 1 || Number(b.digitsHours) > MAX_DIGITS_HOURS)) throw fail(400, `Hold the digits for 1 to ${MAX_DIGITS_HOURS} hours.`);
  db.transaction(() => {
    logRetention.save({ auditDays: checkOnly.auditDays, signinDays: checkOnly.signinDays });
    if (b.visitsMonths !== undefined) clock.saveSettings({ retentionMonths: Number(b.visitsMonths) });
    if (b.securityMailDays !== undefined) securityMailbox.save({ keepDays: Number(b.securityMailDays) });
    if (b.digitsHours !== undefined) clearance.saveSettings({ digitsHours: Number(b.digitsHours) });
  });
  const after = retentionOut();
  const kept = (n, unit) => (n ? `${n} ${unit}` : "for ever");
  const changes = [
    before.audit.auditDays !== after.audit.auditDays ? `audit log ${kept(after.audit.auditDays, "days")}` : null,
    before.audit.signinDays !== after.audit.signinDays ? `sign-ins ${kept(after.audit.signinDays, "days")}` : null,
    before.visits.retentionMonths !== after.visits.retentionMonths ? `visits ${kept(after.visits.retentionMonths, "months")}` : null,
    before.securityMail.keepDays !== after.securityMail.keepDays ? `alarms and guard reports ${after.securityMail.keepDays} days` : null,
    before.clearance.digitsHours !== after.clearance.digitsHours ? `SSN digits held ${after.clearance.digitsHours} hours` : null
  ].filter(Boolean);
  if (changes.length) auditFrom(req, "settings.retention", "Logs and retention", changes.join("; "));
  res.json({ ok: true, ...after });
});

/** Where an iPad opens the kiosk, for Settings > Kiosks. */
function kioskAddress(req) {
  if (KIOSK_URL) return `${KIOSK_URL}/kiosk/`;
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "http").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost");
  if (!KIOSK_PORT) return `${APP_URL || `${proto}://${host}`}/kiosk/`;
  // Its own port on this host; through a proxy, set KIOSK_URL to the kiosk's hostname.
  const hostname = host.replace(/:\d+$/, "");
  return `${proto}://${hostname}:${KIOSK_PORT}/kiosk/`;
}

app.use(createVisitorRoutes({ access, visitors, directory, kiosks, clock, admin, auditFrom, publicFields, kioskAddress, kioskPort: KIOSK_PORT, badges, heldWithImages, events, clearance, duplicates, transaction: (fn) => db.transaction(fn) }));
app.use(createDuplicateRoutes({ access, duplicates, directory, visitors, clearance, badges, writePlan, auditFrom, transaction: (fn) => db.transaction(fn) }));
// The clearance routes first: they mark everything under /api/clearance no-store, the
// level list the badge routes answer included.
app.use(clearanceRoutes.router);
app.use(createFacilityRoutes({ access, facilities, leases, directory, sites, auditFrom }));
app.use(createFinanceRoutes({ access, leases, billing, allotments, quickbooks, directory, auditFrom, appUrl: APP_URL, branding }));
app.use(createInsuranceRoutes({ access, insurance, directory, auditFrom }));
app.use(createAgreementRoutes({ access, agreements, directory, auditFrom }));
app.use(createBadgeRoutes({ access, badges, allotments, clearance, templates, events, visitors, directory, fields, admin, auditFrom, transaction: (fn) => db.transaction(fn) }));
app.use(createSecurityMailRoutes({ access, reports: securityReports, mailbox: securityMailbox, mailReader, admin, auditFrom,
  // The app registration the mailbox is read with: its client ID for the setup steps, and whether it is set up.
  appInfo: () => { const c = entra.config(); return { clientId: c.clientId || null, ready: Boolean(c.tenantId && c.clientId && (c.clientSecret || entra.activeCertificate())) }; } }));

app.use(createModRoutes({ access, mods, auditFrom, admin }));
app.use(createNoticeRoutes({ mailer, notices: leaseNotices, admin, auditFrom,
  appInfo: () => { const c = entra.config(); return { clientId: c.clientId || null, ready: Boolean(c.tenantId && c.clientId && (c.clientSecret || entra.activeCertificate())) }; } }));

app.use("/api", (req, res) => {
  res.status(404).json({ error: "Not found." });
});

// Anything thrown in a route (Express 5 passes rejected promises here too) answers as
// JSON with its status instead of an HTML page.
function jsonErrors(error, req, res, next) { // eslint-disable-line no-unused-vars
  const status = Number(error.status) || (error.type === "entity.too.large" ? 413 : 500);
  if (status >= 500 && !error.status) console.error(`request failed: ${error.stack || error.message}`);
  if (res.headersSent) return;
  // A refusal the page can offer a way past says which it is: { code, ... } beside the words.
  res.status(status).json({ error: status >= 500 && !error.status ? "Internal error." : error.message, ...(error.status && error.extra ? error.extra : {}) });
}
app.use(jsonErrors);
kioskApp.use(jsonErrors);

// --- boot ------------------------------------------------------------------

// Only boot when run directly, so tests (and the image build's smoke check) can
// require this file without starting a listener.
if (require.main === module) {
  let tlsOptions = null;
  try {
    tlsOptions = resolveTlsOptions({ dataDir: DATA_DIR });
  } catch (error) {
    // Failing loudly beats silently falling back to plain HTTP when TLS was asked for.
    console.error(`\n  !! TLS could not be configured: ${error.message}\n`);
    process.exit(1);
  }

  const scheme = tlsOptions ? "https" : "http";
  const listen = (handler) => (tlsOptions
    ? require("https").createServer({ key: tlsOptions.key, cert: tlsOptions.cert }, handler)
    : require("http").createServer(handler));
  const server = listen(app);
  // The kiosk port uses the same certificate as the main one.
  const kioskServer = KIOSK_PORT ? listen(kioskApp) : null;
  if (kioskServer) {
    kioskServer.on("error", (error) => {
      console.error(`\n  !! The kiosk port ${KIOSK_PORT} could not be opened: ${error.message}\n`);
      process.exit(1);
    });
    kioskServer.listen(KIOSK_PORT, () => console.log(`Kiosk: its own port, ${scheme}://localhost:${KIOSK_PORT}/kiosk/ (the main port has no /kiosk)`));
  }

  server.listen(PORT, () => {
    console.log(`Identity and Visitor Manager ${pkg.version} running at ${scheme}://localhost:${PORT}`);
    console.log(`Database: ${db.file} (encrypted; key from ${keyInfo.source})`);
    if (tlsOptions) {
      console.log(`TLS: on (${tlsOptions.mode}) - ${tlsOptions.detail}`);
      if (tlsOptions.mode === "self-signed") {
        console.log("     Self-signed: fine for a reverse proxy upstream, but browsers connecting directly will warn.");
      }
    } else {
      console.log("TLS: off (plain HTTP)");
    }
    console.log(`Sites: ${sites.list().map((s) => s.name).join(", ")}`);
    console.log(authGuard.hasUsers() ? `Accounts: ${authGuard.loadUsers().length} user(s) configured.` : "Accounts: none yet - open the app to create the first administrator.");
    console.log(`Kiosks: ${kiosks.list().length} (${KIOSK_PORT ? `on port ${KIOSK_PORT}` : "pages at /kiosk/ on this port"})`);
    console.log(`API clients: ${apiClients.list().length} (API at /api/v1)`);
    clock.start();
    logRetention.start();
    securityMailbox.start();
    leaseNotices.start();
    console.log(`Outgoing mail: ${mailer.ready() ? `on, from ${mailer.settings().from}` : "off"}; lease notices: ${leaseNotices.settings().enabled ? "on" : "off"}`);
    const mail = securityMailbox.settings();
    console.log(`Security mail: ${mail.enabled && mail.mailbox ? `checking ${mail.mailbox} every ${mail.pollMinutes} min` : "mailbox off (files can still be dropped in)"}`);
    console.log(`Entra ID sign-in: ${entra.isReady() ? `on (tenant ${entra.config().tenantId}, ${entra.config().credential === "certificate" ? "certificate" : "client secret"}${entra.config().source === "env" ? ", from environment" : ""})` : "off"}`);
    const entraCert = entra.config().credential === "certificate" ? entra.activeCertificate() : null;
    if (entraCert && entraCert.notAfter - Date.now() < 30 * 24 * 60 * 60 * 1000) {
      console.warn(`Entra ID: the sign-in certificate ${entraCert.thumbprint} ${entraCert.notAfter <= Date.now() ? "has expired" : `expires on ${new Date(entraCert.notAfter).toISOString().slice(0, 10)}`}; make a new one under Settings > Microsoft Entra ID.`);
    }
    if (entra.publicConfig().certificateError) console.warn(`Entra ID: ${entra.publicConfig().certificateError}`);
    if (authGuard.cookieSecure) {
      console.log("Session cookie: Secure (requires HTTPS end to end - sign-in fails over plain HTTP)");
    } else {
      console.log("Session cookie: not Secure (fine on loopback; set COOKIE_SECURE=true behind HTTPS)");
    }
  });

  const shutdown = () => {
    clock.stop();
    logRetention.stop();
    clearance.stop();
    if (kioskServer) kioskServer.close();
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

module.exports = { app, kioskApp };

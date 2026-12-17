// The visitor kiosk. One screen at a time; every path ends back at the welcome screen,
// on its own after a short idle time. It talks only to /kiosk/api, as a paired device.

const $ = (id) => document.getElementById(id);
const DONE_SECONDS = 8;

const k = {
  config: null,
  configAt: 0,
  companies: null,     // this site's tenants, fetched when needed
  companiesAt: 0,
  mode: null,          // "in" or "out" on the screen that asks who they are visiting
  asking: false,       // a lookup is under way
  match: null,         // the visitor found by name at the company they chose: { ref, firstName, needs, companyId, companyName, hostId, hostName }
  flow: null,          // "new" or "change" on the details screen
  company: null,       // { id, name } chosen on the details screen
  hostId: null,        // chosen host, or null for "not sure"
  visitorType: "Guest", // a new visitor: visiting someone, or a service technician
  pending: null,       // the check-in waiting on the visit screen: { body, needs }
  citizen: null,       // "yes" or "no" (a U.S. citizen) on the visit screen
  country: null,       // { code, name } chosen for "no"
  outMatch: null,      // the visit found for check-out
  idleTimer: null,
  doneTimer: null
};

// --- plumbing -------------------------------------------------------------------------

class KioskError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// The version this page was served by. After an upgrade the server answers with another
// (X-App-Version), and the kiosk reloads the next time it is back at the start, unattended.
const PAGE_VERSION = document.querySelector('meta[name="app-version"]')?.content || null;
let updateWaiting = false;

async function api(path, body) {
  let res;
  try {
    res = await fetch(`/kiosk/api${path}`, body === undefined
      ? { credentials: "same-origin" }
      : { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-kiosk-request": "1" }, body: JSON.stringify(body) });
  } catch {
    $("offline").hidden = false;
    throw new KioskError("We couldn't reach the server. Please try again in a moment.", 0);
  }
  $("offline").hidden = true;
  const running = res.headers.get("x-app-version");
  if (PAGE_VERSION && running && running !== PAGE_VERSION) updateWaiting = true;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.paired === false) {
    showPair();
    throw new KioskError("", 401);
  }
  if (!res.ok) throw new KioskError(data.error || "Something went wrong. Please try again.", res.status);
  return data;
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}

// How far along a visit each screen is, so the next one comes in from the side it's going:
// onward from the right, back from the left, and a fresh start just fades in (kiosk.css).
const SCREEN_ORDER = { pair: 0, welcome: 0, who: 1, confirm: 2, "out-confirm": 2, details: 3, "visit-info": 4, done: 5, reception: 5 };

function show(id) {
  const current = [...document.querySelectorAll(".screen")].find((s) => !s.hidden);
  const by = current ? (SCREEN_ORDER[id] ?? 0) - (SCREEN_ORDER[current.id] ?? 0) : 0;
  document.body.dataset.go = id === "welcome" || !by ? "fade" : by > 0 ? "on" : "back";
  for (const s of document.querySelectorAll(".screen")) s.hidden = s.id !== id;
  applySeason();
  clearTimeout(k.doneTimer);
  armIdle();
  const first = document.querySelector(`#${id} input:not([hidden])`);
  // Focus the first box so the iPad's keyboard is ready, except on the done screens.
  if (first && !["done", "reception"].includes(id)) setTimeout(() => first.focus(), 60);
}

function setError(id, message) {
  $(id).textContent = message || "";
}

/** Busy state for a button while a request runs; returns a function to restore it. */
function busy(button) {
  button.disabled = true;
  return () => { button.disabled = false; };
}

// --- idle reset ----------------------------------------------------------------------------

function armIdle() {
  clearTimeout(k.idleTimer);
  const seconds = k.config?.idleSeconds || 45;
  k.idleTimer = setTimeout(() => {
    const onWelcome = !$("welcome").hidden;
    if (!$("pair").hidden) return;
    if (onWelcome && !$("name-input").value) return armIdle();
    home();
  }, seconds * 1000);
}

for (const evt of ["pointerdown", "keydown", "input"]) document.addEventListener(evt, armIdle, { passive: true });

// --- pairing ---------------------------------------------------------------------------------

function showPair() {
  for (const s of document.querySelectorAll(".screen")) s.hidden = s.id !== "pair";
  applySeason();
  setTimeout(() => $("pair-code").focus(), 60);
}

$("pair-code").addEventListener("input", (e) => {
  const raw = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  e.target.value = raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
});

$("pair-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  setError("pair-error", "");
  const done = busy(e.submitter || $("pair-form").querySelector("button"));
  try {
    await api("/pair", { code: $("pair-code").value });
    $("pair-code").value = "";
    await loadConfig(true);
    home();
  } catch (error) {
    setError("pair-error", error.message);
  } finally {
    done();
  }
});

// --- welcome ---------------------------------------------------------------------------------

async function loadConfig(force = false) {
  if (!force && k.config && Date.now() - k.configAt < 60 * 1000) return;
  k.config = await api("/config");
  k.configAt = Date.now();
  const site = k.config.site;
  $("site-name").textContent = site.name;
  $("site-welcome").textContent = site.welcome || "Welcome. Please check in.";
  const logo = $("logo");
  if (site.hasLogo) {
    const src = `/kiosk/api/logo?v=${site.logoVersion || 0}`;
    if (logo.getAttribute("src") !== src) logo.src = src;
    logo.alt = site.name;
    logo.hidden = false;
  } else {
    logo.hidden = true;
  }
  document.title = `${site.name}: visitor check-in`;
  applySeason();
}

// --- the seasonal look --------------------------------------------------------------------------
//
// Settings > Seasonal look (Christmas, December 1 to January 2). The scene is drawn behind the
// screens by /season.js. The village shows where there is little to do; the screens with
// questions keep the sky and the snow, so nothing walks about behind what is being typed.

const SEASON_VILLAGE = ["welcome", "confirm", "out-confirm", "done", "reception"];
let scene = null;
let sceneIs = "";

function applySeason() {
  // Only decoration: whatever goes wrong with it, checking in goes on.
  try {
    const s = k.config?.season;
    const screen = [...document.querySelectorAll(".screen")].find((x) => !x.hidden);
    const on = Boolean(screen) && screen.id !== "pair" && Season.inSeason(s);
    if (on) document.documentElement.dataset.season = s.id;
    else delete document.documentElement.dataset.season;
    if (!on) {
      scene?.hide();
      sceneIs = "";
      return;
    }
    scene = scene || Season.createScene({
      kiosk: true,
      open: "html, body, .stage, .screen, .brand",
      words: ".screen:not([hidden]) :is(h1, .lead, .muted, .error, .picker-label, .btn.link)"
    });
    const next = { ...s, night: false, village: SEASON_VILLAGE.includes(screen.id) };
    if (JSON.stringify(next) === sceneIs) return;
    sceneIs = JSON.stringify(next);
    scene.show(next);
  } catch (error) {
    console.error(error);
  }
}

/** Checked in: a present opens and Santa says so. Checked out: they hop. */
function celebrate(arriving) {
  if (!scene?.showing) return;
  if (arriving) scene.gift();
  scene.hop(arriving ? "HO HO HO!" : null);
}

/** Back to the start, with everything typed forgotten (and, after an upgrade, the new version loaded). */
function home() {
  if (updateWaiting) {
    location.reload();
    return;
  }
  k.match = null;
  k.mode = null;
  k.asking = false;
  k.flow = null;
  k.company = null;
  k.hostId = null;
  k.outMatch = null;
  k.pending = null;
  for (const input of document.querySelectorAll("input")) if (input.id !== "pair-code") input.value = "";
  for (const id of ["name-error", "who-error", "details-error", "info-error"]) setError(id, "");
  show("welcome");
  loadConfig().catch(() => {});
}

for (const b of document.querySelectorAll("[data-action=home]")) b.addEventListener("click", home);

function typedName() {
  return $("name-input").value.trim().replace(/\s+/g, " ");
}

function needsFullName() {
  const words = typedName().split(" ").filter((w) => w.replace(/[^\p{L}\p{N}]/gu, "").length >= 2);
  if (words.length < 2) {
    setError("name-error", "Please enter your first and last name.");
    $("name-input").focus();
    return true;
  }
  return false;
}

// Checking in or out starts the same way: their name, then who they are visiting (or visited).
// The kiosk asks that; it never shows it, so a name alone tells nobody where someone goes.
$("name-form").addEventListener("submit", (e) => {
  e.preventDefault();
  setError("name-error", "");
  if (!needsFullName()) openWho("in");
});

$("checkout-btn").addEventListener("click", () => {
  setError("name-error", "");
  if (!needsFullName()) openWho("out");
});

async function openWho(mode) {
  k.mode = mode;
  k.asking = false;
  $("who-title").textContent = mode === "in" ? "Who are you visiting?" : "Who did you visit?";
  $("who-search").value = "";
  $("who-list").replaceChildren();
  setError("who-error", "");
  show("who");
  setTimeout(() => $("who-search").focus(), 60);
  try {
    await loadCompanies();
    renderCompanyList($("who-search"), $("who-list"), chooseWho);
  } catch (error) {
    if (error.status !== 401) setError("who-error", error.message);
  }
}

$("who-search").addEventListener("input", () => renderCompanyList($("who-search"), $("who-list"), chooseWho));

async function chooseWho(company) {
  if (k.asking) return;
  k.asking = true;
  setError("who-error", "");
  try {
    if (k.mode === "out") {
      const { matches } = await api("/checkout/lookup", { name: typedName(), companyId: company.id });
      // One answer whether the name, the company or both are wrong.
      if (!matches.length) return showReception("We couldn't find that visit", "Please see reception and they'll check you out.");
      return confirmCheckout({ ...matches[0], companyName: company.name });
    }
    const { matches } = await api("/lookup", { name: typedName(), companyId: company.id });
    if (!matches.length) return openDetails("new", company);
    k.match = matches[0];
    return showConfirm(k.match);
  } catch (error) {
    if (error.status !== 401) setError("who-error", error.message);
    return null;
  } finally {
    k.asking = false;
  }
}

// --- returning visitors ---------------------------------------------------------------------

function showConfirm(link) {
  $("confirm-title").textContent = `Welcome back, ${k.match.firstName}`;
  $("confirm-company").textContent = link.companyName;
  $("confirm-host").textContent = link.hostName || "Not given";
  $("confirm-yes").onclick = () => askVisitInfo({ ref: k.match.ref, companyId: link.companyId, hostId: link.hostId }, k.match.needs);
  show("confirm");
}

$("confirm-change").addEventListener("click", () => openDetails("change", { id: k.match.companyId, name: k.match.companyName }));

// --- the details screen: new visitors, and returning ones seeing someone else -----------------

async function loadCompanies() {
  if (k.companies && Date.now() - k.companiesAt < 5 * 60 * 1000) return k.companies;
  k.companies = (await api("/companies")).companies;
  k.companiesAt = Date.now();
  return k.companies;
}

const fold = (s) => String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** This site's companies matching what is typed in `search`, as buttons in `list`. */
function renderCompanyList(search, list, choose) {
  const q = fold(search.value.trim());
  const all = k.companies || [];
  let shown = q ? all.filter((c) => fold(c.name).split(/\s+/).some((w) => w.startsWith(q)) || fold(c.name).includes(q)) : all;
  if (!q && all.length > 12) {
    list.replaceChildren(el("p", { class: "empty", text: "Type a few letters of the company's name." }));
    return;
  }
  shown = shown.slice(0, 24);
  list.replaceChildren(...(shown.length
    ? shown.map((c) => el("button", { type: "button", class: "choice", onclick: () => choose(c) }, el("strong", { text: c.name })))
    : [el("p", { class: "empty", text: "No company here by that name. Please check the spelling, or see reception." })]));
}

const renderCompanies = () => renderCompanyList($("company-search"), $("company-list"), chooseCompany);

$("company-search").addEventListener("input", renderCompanies);

async function chooseCompany(company) {
  k.company = company;
  k.hostId = null;
  $("company-chosen-name").textContent = company.name;
  $("company-chosen").hidden = false;
  $("company-search").hidden = true;
  $("company-list").hidden = true;
  setError("details-error", "");
  const list = $("host-list");
  list.replaceChildren();
  $("host-picker").hidden = false;
  try {
    const { hosts } = await api(`/companies/${company.id}/hosts`);
    const buttons = [];
    const pick = (id, button) => {
      k.hostId = id;
      for (const b of buttons) b.classList.toggle("selected", b === button);
    };
    for (const h of hosts) {
      const b = el("button", { type: "button", class: "choice" }, el("strong", { text: h.name }));
      b.addEventListener("click", () => pick(h.id, b));
      buttons.push(b);
    }
    const unsure = el("button", { type: "button", class: "choice selected" }, el("strong", { text: "I'm not sure" }));
    unsure.addEventListener("click", () => pick(null, unsure));
    buttons.push(unsure);
    list.replaceChildren(...buttons);
  } catch (error) {
    if (error.status !== 401) setError("details-error", error.message);
  }
}

$("company-clear").addEventListener("click", () => {
  k.company = null;
  k.hostId = null;
  $("company-chosen").hidden = true;
  $("company-search").hidden = false;
  $("company-list").hidden = false;
  $("host-picker").hidden = true;
  $("company-search").value = "";
  renderCompanies();
  $("company-search").focus();
});

/** `company`: the one they have chosen already, to start from (they can change it). */
async function openDetails(flow, company = null) {
  k.flow = flow;
  k.company = null;
  k.hostId = null;
  const isNew = flow === "new";
  $("about-you").hidden = !isNew;
  $("details-title").textContent = isNew ? "A few details" : `Who are you seeing, ${k.match.firstName}?`;
  if (isNew) {
    const words = typedName().split(" ");
    $("first-name").value = words[0] || "";
    $("last-name").value = words.slice(1).join(" ");
    $("organization").value = "";
    $("contact").value = "";
    pickType("Guest");
  }
  $("company-chosen").hidden = true;
  $("company-search").hidden = false;
  $("company-list").hidden = false;
  $("company-search").value = "";
  $("host-picker").hidden = true;
  setError("details-error", "");
  show("details");
  if (company) chooseCompany(company);
  else if (!isNew) setTimeout(() => $("company-search").focus(), 60);
  try {
    await loadCompanies();
    renderCompanies();
  } catch (error) {
    if (error.status !== 401) setError("details-error", error.message);
  }
}

function pickType(type) {
  k.visitorType = type;
  for (const b of $("type-list").querySelectorAll("button")) b.classList.toggle("selected", b.dataset.type === type);
}

for (const b of $("type-list").querySelectorAll("button")) b.addEventListener("click", () => pickType(b.dataset.type));

$("details-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  setError("details-error", "");
  if (k.flow === "new" && (!$("first-name").value.trim() || !$("last-name").value.trim())) {
    setError("details-error", "Please enter your first and last name.");
    return;
  }
  if (k.flow === "new" && !$("organization").value.trim()) {
    setError("details-error", "Please enter your company.");
    $("organization").focus();
    return;
  }
  if (!k.company) {
    setError("details-error", "Please choose the company you're visiting.");
    $("company-search").focus();
    return;
  }
  const body = { companyId: k.company.id, hostId: k.hostId };
  if (k.flow === "new") {
    body.visitor = { firstName: $("first-name").value.trim(), lastName: $("last-name").value.trim(), organization: $("organization").value.trim(), contact: $("contact").value.trim(), visitorType: k.visitorType };
    askVisitInfo(body, { organization: false, citizenship: true });
  } else {
    body.ref = k.match.ref;
    askVisitInfo(body, k.match.needs);
  }
});

// --- the visit screen: what it's for, and their company and citizenship if we don't have them ---

function askVisitInfo(body, needs = {}) {
  k.pending = { body, needs: { organization: Boolean(needs.organization), citizenship: Boolean(needs.citizenship) } };
  k.citizen = null;
  k.country = null;
  $("purpose").value = "";
  $("info-organization").value = "";
  $("info-org").hidden = !k.pending.needs.organization;
  $("info-citizen").hidden = !k.pending.needs.citizenship;
  pickCitizen(null);
  setError("info-error", "");
  show("visit-info");
}

function pickCitizen(answer) {
  k.citizen = answer;
  for (const b of $("citizen-list").querySelectorAll("button")) b.classList.toggle("selected", b.dataset.citizen === answer);
  $("country-picker").hidden = answer !== "no";
  if (answer === "no" && !k.country) {
    clearCountry();
    setTimeout(() => $("country-search").focus(), 60);
  }
}

for (const b of $("citizen-list").querySelectorAll("button")) b.addEventListener("click", () => pickCitizen(b.dataset.citizen));

function renderCountries() {
  const q = fold($("country-search").value.trim());
  const list = $("country-list");
  if (!q) {
    list.replaceChildren(el("p", { class: "empty", text: "Type a few letters of the country's name." }));
    return;
  }
  const all = (k.config?.countries || []).filter((c) => c.code !== "US");
  const shown = all.filter((c) => fold(c.name).split(/[\s,()-]+/).some((w) => w.startsWith(q)) || fold(c.name).includes(q)).slice(0, 12);
  list.replaceChildren(...(shown.length
    ? shown.map((c) => el("button", { type: "button", class: "choice", onclick: () => chooseCountry(c) }, el("strong", { text: c.name })))
    : [el("p", { class: "empty", text: "No country by that name. Please check the spelling." })]));
}

$("country-search").addEventListener("input", renderCountries);

function chooseCountry(country) {
  k.country = country;
  $("country-chosen-name").textContent = country.name;
  $("country-chosen").hidden = false;
  $("country-search").hidden = true;
  $("country-list").hidden = true;
  setError("info-error", "");
}

function clearCountry() {
  k.country = null;
  $("country-chosen").hidden = true;
  $("country-search").hidden = false;
  $("country-list").hidden = false;
  $("country-search").value = "";
  renderCountries();
}

$("country-clear").addEventListener("click", () => {
  clearCountry();
  $("country-search").focus();
});

$("info-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  setError("info-error", "");
  const { body, needs } = k.pending || {};
  if (!body) return home();
  const purpose = $("purpose").value.trim();
  if (!purpose) {
    setError("info-error", "Please tell us what brings you in today.");
    $("purpose").focus();
    return;
  }
  const organization = $("info-organization").value.trim();
  if (needs.organization && !organization) {
    setError("info-error", "Please enter your company.");
    $("info-organization").focus();
    return;
  }
  let citizenship = null;
  if (needs.citizenship) {
    if (!k.citizen) return setError("info-error", "Please tell us whether you're a U.S. citizen.");
    if (k.citizen === "no" && !k.country) {
      setError("info-error", "Please choose your country of citizenship.");
      $("country-search").focus();
      return;
    }
    citizenship = k.citizen === "yes" ? "US" : k.country.code;
  }
  const send = { ...body, purpose };
  if (send.visitor) send.visitor = { ...send.visitor, citizenship };
  else send.details = { ...(needs.organization ? { organization } : {}), ...(citizenship ? { citizenship } : {}) };
  await checkIn(send, null, $("info-submit"));
});

// --- checking in and out ---------------------------------------------------------------------

async function checkIn(body, link, button = null) {
  const done = button ? busy(button) : () => {};
  try {
    const result = await api("/checkin", body);
    if (!result.ok && result.seeReception) {
      showReception("Please see reception", "They'll finish checking you in.");
      return;
    }
    const host = result.hostName;
    showDone(
      result.already ? `You're already checked in, ${result.firstName}` : `You're checked in, ${result.firstName}`,
      result.noBadge
        ? `Please show your photo ID to the front desk${host ? `, and they'll let ${host} know you're here` : ""}.`
        : `Please show your photo ID to the front desk, and they'll give you your visitor badge${host ? ` and let ${host} know you're here` : ""}.`
    );
    if (!result.already) celebrate(true);
  } catch (error) {
    if (error.status === 401) return;
    if (error.status === 409) {
      showReception("Let's try that again", error.message);
      return;
    }
    if (!$("visit-info").hidden) setError("info-error", error.message);
    else if (!$("details").hidden) setError("details-error", error.message);
    else showReception("Something went wrong", error.message);
  } finally {
    done();
  }
}

function confirmCheckout(match) {
  k.outMatch = match;
  $("out-title").textContent = `Checking out, ${match.firstName}?`;
  $("out-text").textContent = `Visiting ${match.companyName}`;
  show("out-confirm");
}

$("out-yes").addEventListener("click", async () => {
  const done = busy($("out-yes"));
  try {
    const result = await api("/checkout", { ref: k.outMatch.ref });
    showDone(`Goodbye, ${result.firstName}`, "You're checked out. Thanks for visiting.");
    celebrate(false);
  } catch (error) {
    if (error.status !== 401) showReception("Something went wrong", error.message);
  } finally {
    done();
  }
});

function showDone(title, text) {
  $("done-title").textContent = title;
  $("done-text").textContent = text;
  show("done");
  let left = DONE_SECONDS;
  const tickDown = () => {
    $("done-countdown").textContent = `Back to the start in ${left} second${left === 1 ? "" : "s"}`;
    if (left <= 0) return home();
    left -= 1;
    k.doneTimer = setTimeout(tickDown, 1000);
  };
  tickDown();
}

function showReception(title, text) {
  $("reception-title").textContent = title;
  $("reception-text").textContent = text;
  show("reception");
  k.doneTimer = setTimeout(home, DONE_SECONDS * 2 * 1000);
}

// --- start ---------------------------------------------------------------------------------------

(async () => {
  try {
    await loadConfig(true);
    home();
  } catch (error) {
    if (error.status === 401) return;
    showReception("This kiosk is resting", error.message || "Please see reception.");
    setTimeout(() => location.reload(), 30 * 1000);
  }
})();

// Every 10 minutes at the start screen, nobody typing: ask the server, so an upgrade is picked up.
setInterval(() => {
  if ($("welcome").hidden || $("name-input").value) return;
  if (updateWaiting) return location.reload();
  return loadConfig(true).catch(() => {});
}, 10 * 60 * 1000);

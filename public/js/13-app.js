// 13-app.js: page routing (the part of the address after #), the sections and their pages,
// the site switcher and start-up.
//
//   #home  #companies  #company/3  #people  #person/7  #pocs  #here  #visitors  #visitor/5  #visits
//   #duplicates  #expected  #badges(/tenants|/visitors)  #temporary  #badge/4  #clearance  #clearances  #alarms  #alarm/6
//   #guard-reports  #guard-report/2  #floors(/3)  #offices  #rates
//   #leases  #lease/2  #mods  #mod/5  #insurance  #charges  #invoices  #invoice/9  #balances  #payments  #finance-settings
//   #settings  #settings/fields  #account

const VIEWS = {
  home: showHome,
  companies: showCompanies,
  people: showPeople,
  pocs: showPocs,
  here: showHere,
  visitors: showVisitors,
  visits: showVisits,
  duplicates: showDuplicates,
  expected: showExpected,
  badges: showBadges,
  temporary: showTemporary,
  clearance: showClearance,
  clearances: showClearances,
  alarms: showAlarms,
  "guard-reports": showGuardReports,
  floors: showFloors,
  offices: showOffices,
  roomtypes: showRoomTypes,
  rates: showRates,
  leases: showLeases,
  mods: showMods,
  insurance: showInsurance,
  charges: showCharges,
  invoices: showInvoices,
  balances: showBalances,
  payments: showPayments,
  "finance-settings": showFinanceSettings,
  settings: showSettings,
  account: showAccount
};

const SITE_KEY = "ivm-site";
// The site this tab is on since signing in, so reloading the page doesn't put it back at the start.
const SESSION_SITE_KEY = "ivm-session-site";
const seesSecurity = () => isSecurity() || (isAdmin() && canSeeClearances());

/**
 * The sections in the header and the pages in each (the bar below it). A page is listed
 * only where the account may open it; a section with no pages it may open isn't shown.
 * Badges appear in three sections, each showing its own kind of badge. Leases and Charges are
 * under Facilities (what is let) and under Finance (what is billed): the same pages in both.
 */
const SECTIONS = [
  { id: "home", label: "Home", href: "#home", pages: [] },
  { id: "tenants", label: "Tenants", pages: [
    { view: "companies", href: "#companies", label: "Companies", show: canReadDirectory },
    { view: "people", href: "#people", label: "People", show: canReadDirectory },
    { view: "pocs", href: "#pocs", label: "PoCs", title: "Every company's points of contact", show: canEditDirectory },
    { view: "badges", sub: "tenants", href: "#badges/tenants", label: "Tenant badges", show: canReadBadges },
    { view: "temporary", href: "#temporary", label: "Temporary badges", pill: "nav-temporary", title: "Temporary badges not back by the end of their day", show: canReadBadges }
  ] },
  { id: "visitors", label: "Visitors", pill: "nav-visitors", pages: [
    { view: "here", href: "#here", label: "In the building", pill: "nav-here", show: canReadVisitors },
    { view: "expected", href: "#expected", label: "Expected", pill: "nav-expected", title: "Expected today, not yet arrived", show: canReadVisitors },
    { view: "visitors", href: "#visitors", label: "Visitors", pill: "nav-review", title: "Registered at a kiosk, not yet checked", show: canReadVisitors },
    { view: "visits", href: "#visits", label: "Visit log", show: canReadVisitors },
    { view: "duplicates", href: "#duplicates", label: "Duplicates", title: "Visitors who look like someone in People", show: canMergePeople },
    { view: "badges", sub: "visitors", href: "#badges/visitors", label: "Visitor badges", pill: "nav-badges", title: "Badges out past their time: visitor badges with visitors who have left, and temporary badges not back by the end of their day", show: canReadBadges }
  ] },
  { id: "facilities", label: "Facilities", show: canSeeLeases, pages: [
    { view: "floors", href: "#floors", label: "Floor plans", show: canReadFacilities },
    { view: "offices", href: "#offices", label: "Rooms", show: canReadFacilities },
    { view: "roomtypes", href: "#roomtypes", label: "Room types", show: canReadFacilities },
    { view: "rates", href: "#rates", label: "Rates", show: canReadFacilities },
    { view: "leases", href: "#leases", label: "Leases & Agreements", show: canSeeLeases },
    { view: "mods", href: "#mods", label: "MODs", show: canSeeLeases },
    { view: "insurance", href: "#insurance", label: "Insurance", show: canSeeLeases },
    { view: "charges", href: "#charges", label: "Charges", show: canSeeLeases }
  ] },
  { id: "finance", label: "Finance", show: canReadFinance, pages: [
    { view: "invoices", href: "#invoices", label: "Invoices", show: canReadFinance },
    { view: "balances", href: "#balances", label: "Balances", show: canReadFinance },
    { view: "payments", href: "#payments", label: "Payments", show: canReadFinance },
    { view: "leases", href: "#leases", label: "Leases & Agreements", show: canSeeLeases },
    { view: "mods", href: "#mods", label: "MODs", show: canSeeLeases },
    { view: "charges", href: "#charges", label: "Charges", show: canSeeLeases },
    { view: "finance-settings", href: "#finance-settings", label: "Billing settings", show: canEditFinance }
  ] },
  { id: "security", label: "Security", pill: "nav-security", show: () => seesSecurity() || canReadAlarms(), pages: [
    { view: "clearance", href: "#clearance", label: "Clearance queue", pill: "nav-clearance", title: "Clearances waiting to be validated", show: isSecurity },
    { view: "clearances", href: "#clearances", label: "Re-checks and expiry", show: seesSecurity },
    { view: "alarms", href: "#alarms", label: "Alarms", pill: "nav-alarms", title: "Alarms no one has opened yet", show: canReadAlarms },
    { view: "guard-reports", href: "#guard-reports", label: "Guard reports", pill: "nav-guard", title: "Guard reports no one has opened yet", show: canReadAlarms },
    { view: "badges", sub: "all", href: "#badges", label: "All badges", show: canReadBadges }
  ] },
  // Roles that manage custom fields (not administrators) see Settings with Fields only.
  { id: "settings", label: "Settings", href: "#settings", show: () => isAdmin() || canManageFields(), pages: [] }
];

const pagesOf = (section) => section.pages.filter((p) => p.show());
const sectionShown = (section) => (section.show ? section.show() : true) && (section.href || pagesOf(section).length > 0);

/**
 * Which section a page belongs to (badges: by the part of the address after it). A page in
 * two sections stays in the one they are in; arrived at from elsewhere, it is under Facilities
 * for those who see the building's rooms, and under Finance for those who only keep the books.
 */
function sectionOf(view, sub) {
  if (view === "badges") return sub === "tenants" ? "tenants" : sub === "visitors" ? "visitors" : seesSecurity() ? "security" : "visitors";
  const listing = SECTIONS.filter((s) => s.pages.some((p) => p.view === view));
  if (listing.length > 1) {
    const open = listing.filter((s) => sectionShown(s) && pagesOf(s).some((p) => p.view === view));
    const here = open.find((s) => s.id === state.section);
    if (here) return here.id;
    if (open.length) return (canReadFacilities() ? open[0] : open[open.length - 1]).id;
  }
  return (listing[0] || SECTIONS.find((s) => s.id === view))?.id || null;
}

function renderNav() {
  $("nav").replaceChildren(...SECTIONS.filter(sectionShown).map((s) => {
    const first = pagesOf(s)[0];
    return h("a", { href: s.href || first.href, dataset: { section: s.id } }, s.label, s.pill ? h("span", { id: s.pill, class: "pill attention", hidden: true }) : null);
  }));
}

function renderSubnav() {
  const section = SECTIONS.find((s) => s.id === state.section);
  const pages = section ? pagesOf(section) : [];
  $("subnav").hidden = pages.length < 2;
  $("subnav").replaceChildren(...pages.map((p) => h("a", {
    href: p.href,
    class: p.view === state.view && (!p.sub || p.sub === (state.badgesScope || "all")) ? "is-active" : null
  }, p.label, p.pill ? h("span", { id: p.pill, class: "pill", hidden: true, title: p.title || null }) : null)));
  for (const a of $("nav").querySelectorAll("a")) a.classList.toggle("is-active", a.dataset.section === state.section);
  showCounts();
  revealActive($("nav"));
  revealActive($("subnav"));
}

/**
 * On a narrow screen the bars scroll sideways: the current tab is brought into view, and an
 * edge fades while more lies beyond it (styles.css).
 */
function revealActive(bar) {
  const active = bar.querySelector(".is-active");
  if (active && bar.scrollWidth > bar.clientWidth) {
    const a = active.getBoundingClientRect();
    const b = bar.getBoundingClientRect();
    const left = bar.scrollLeft + (a.left - b.left) - (b.width - a.width) / 2;
    bar.scrollTo({ left: Math.max(0, left), behavior: reducedMotion() ? "instant" : "smooth" });
  }
  markOverflow(bar);
}

function markOverflow(bar) {
  const max = bar.scrollWidth - bar.clientWidth;
  bar.classList.toggle("more-before", max > 2 && bar.scrollLeft > 2);
  bar.classList.toggle("more-after", max > 2 && bar.scrollLeft < max - 2);
}
for (const id of ["nav", "subnav"]) $(id).addEventListener("scroll", () => markOverflow($(id)), { passive: true });
window.addEventListener("resize", debounce(() => { markOverflow($("nav")); markOverflow($("subnav")); }, 100));

// --- sites ---------------------------------------------------------------------------------------

const activeSites = () => state.config.sites.filter((s) => s.active);
const siteName = (id) => activeSites().find((s) => String(s.id) === String(id))?.name || null;
const allSitesLabel = () => (state.config.access.sitesLimited ? "All my sites" : "All sites");

/** "Dana Reyes" -> "DR"; "Reyes, Dana" too. For the round button to the account on a phone. */
function initialsOf(name) {
  const text = String(name || "").trim();
  const [last, first] = text.includes(",") ? text.split(",") : [];
  const words = (first ? `${first} ${last}` : text).split(/[\s._-]+/).filter((w) => /^[\p{L}\p{N}]/u.test(w));
  return (words.length > 1 ? words[0][0] + words[words.length - 1][0] : (words[0] || "?").slice(0, 2)).toUpperCase();
}

function applyConfig() {
  const c = state.config;
  $("version").textContent = `Identity and Visitor Manager ${c.version}`;
  const who = state.me.displayName || state.me.username;
  $("current-user").replaceChildren(h("span", { class: "user-initials", "aria-hidden": "true", text: initialsOf(who) }), h("span", { class: "user-name", text: who }));
  $("current-user").setAttribute("aria-label", `Your account: ${who}`);
  for (const el of document.querySelectorAll("[data-admin]")) el.hidden = !isAdmin();
  for (const el of document.querySelectorAll("[data-editor]")) el.hidden = !canEditDirectory();
  for (const el of document.querySelectorAll("[data-visitors]")) el.hidden = !canReadVisitors();
  for (const el of document.querySelectorAll("[data-visitor-editor]")) el.hidden = !canEditVisitors();
  for (const el of document.querySelectorAll("[data-merger]")) el.hidden = !canMergePeople();
  for (const el of document.querySelectorAll("[data-badges]")) el.hidden = !canReadBadges();
  for (const el of document.querySelectorAll("[data-badge-manager]")) el.hidden = !canManageBadges();
  for (const el of document.querySelectorAll("[data-badge-lender]")) el.hidden = !canLendBadges();
  renderNav();

  // The site switcher: only when there is more than one site to choose from.
  const sites = activeSites();
  $("site-picker").hidden = sites.length < 2;
  if (!sites.some((s) => String(s.id) === String(state.site))) state.site = "";
  $("site-current").textContent = siteName(state.site) || allSitesLabel();
  applyBranding(c.branding);
  // The line under the name: the site chosen; else the text set under Settings > General; else the only site.
  $("brand-sub").textContent = siteName(state.site) || c.branding?.subtitle || (sites.length === 1 ? sites[0].name : "Tenant directory");
  renderSubnav();
}

/** Switches site everywhere: the pages, the counts, the banner, and their saved choice. */
function setSite(id) {
  state.site = id ? String(id) : "";
  try {
    localStorage.setItem(SITE_KEY, state.site);
    sessionStorage.setItem(SESSION_SITE_KEY, state.site);
  } catch { /* storage blocked */ }
  api("/api/me/prefs", { method: "PUT", body: { site: state.site ? Number(state.site) : null } }).catch(() => {});
  applyConfig();
  refreshCurrentView();
  refreshCounts();
  toast(state.site ? `Now at ${siteName(state.site)}.` : `Showing ${allSitesLabel().toLowerCase()}.`);
}

function closeSiteMenu() {
  $("site-menu").hidden = true;
  $("site-button").setAttribute("aria-expanded", "false");
}

$("site-button").addEventListener("click", () => {
  const menu = $("site-menu");
  if (!menu.hidden) return closeSiteMenu();
  const choice = (id, label) => h("button", { type: "button", class: `site-option${String(id) === String(state.site) ? " is-current" : ""}`, onclick: () => { closeSiteMenu(); setSite(id); } }, label);
  menu.replaceChildren(choice("", allSitesLabel()), ...activeSites().map((s) => choice(s.id, s.name)));
  menu.hidden = false;
  $("site-button").setAttribute("aria-expanded", "true");
  menu.querySelector(".is-current")?.focus();
  return null;
});
document.addEventListener("click", (e) => { if (!e.target.closest("#site-picker")) closeSiteMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("site-menu").hidden) { closeSiteMenu(); $("site-button").focus(); } });

// --- light or dark, and the theme ----------------------------------------------------------------

/** The header button shows what a click switches to. */
function showThemeButton() {
  const dark = currentAppearance() === "dark";
  const label = dark ? "Switch to light" : "Switch to dark";
  $("theme-button").title = label;
  $("theme-button").setAttribute("aria-label", label);
  $("theme-button").classList.toggle("is-dark", dark);
}

/** "light", "dark" or "auto": shown at once, kept in this browser and with the account. */
function setAppearance(appearance) {
  softly(() => applyAppearance(appearance));
  if (state.me) api("/api/me/prefs", { method: "PUT", body: { appearance } }).catch(() => {});
}

/** A theme's id ("standard" for the standard look): shown at once, and kept the same way. */
function setTheme(theme) {
  softly(() => applyTheme(theme));
  if (state.me) api("/api/me/prefs", { method: "PUT", body: { theme } }).catch(() => {});
}

$("theme-button").addEventListener("click", () => setAppearance(currentAppearance() === "dark" ? "light" : "dark"));
// However it changed: chosen here, on the Account page, or the device turning dark.
window.addEventListener("lookchange", () => {
  showThemeButton();
  // The Account page's own choice, when it is open, says the same.
  if ($("appearance-choice")) $("appearance-choice").value = chosenAppearance();
});
showThemeButton();

// --- routing ---------------------------------------------------------------------------------------

/** The page's name in the browser tab: "Clearance queue, Security". Never whose record is open: the tab's name stays in the browser's history. */
function showPageTitle() {
  const app = state.branding?.name || "Identity and Visitor Manager";
  const section = SECTIONS.find((s) => s.id === state.section);
  const page = section?.pages.find((p) => p.view === state.view && (!p.sub || shownPage === `badges/${p.sub}`));
  document.title = !state.me || !state.view || state.view === "home" ? app
    : state.view === "account" ? `Your account, ${app}`
      : page ? `${page.label}, ${section.label}` : `${section?.label || app}${section ? `, ${app}` : ""}`;
}

let shownPage = null;

function showView(name, sub = null) {
  const page = `${name}/${name === "badges" ? sub || "all" : ""}`;
  // Another page starts at its top; the same one (a record closed over it) stays where it was.
  if (shownPage !== null && page !== shownPage) window.scrollTo({ top: 0, behavior: "instant" });
  shownPage = page;
  state.view = name;
  state.section = sectionOf(name, sub) || state.section;
  for (const section of document.querySelectorAll("main > .view")) section.hidden = section.id !== `view-${name}`;
  renderSubnav();
  showPageTitle();
  applySeason();
}

/** Reads the address and shows what it names. Detail pages open over their list. */
function route() {
  if (!state.me) return;
  visited.address = location.hash;
  refreshCounts();
  // Anything after ? is for the page itself (QuickBooks coming back to #finance-settings?qbo=connected).
  const [name, sub] = location.hash.replace(/^#/, "").split("?")[0].split("/");
  if (name === "visitor" && sub && canReadVisitors()) {
    if (!state.view || !["visitors", "here", "visits", "home", "people", "duplicates"].includes(state.view)) { showView("visitors"); showVisitors(); }
    openVisitor(Number(sub), refreshCurrentView);
    return;
  }
  if (name === "company" && sub && canReadDirectory()) {
    showView("companies");
    showCompanies(Number(sub));
    return;
  }
  if (name === "person" && sub && canReadDirectory()) {
    if (!state.view || state.view === "account" || state.view === "settings") { showView("people"); showPeople(); }
    openPerson(Number(sub), refreshCurrentView);
    return;
  }
  if (name === "lease" && sub && canSeeLeases()) {
    if (state.view !== "leases") { showView("leases"); showLeases(); }
    openLease(Number(sub));
    return;
  }
  if (name === "agreement" && sub && canSeeLeases()) {
    if (state.view !== "leases") { showView("leases"); showLeases(); }
    openAgreement(Number(sub));
    return;
  }
  if (name === "mod" && sub && canSeeLeases()) {
    if (state.view !== "mods" && state.view !== "leases") { showView("mods"); showMods(); }
    openMod(Number(sub), refreshCurrentView);
    return;
  }
  if (name === "invoice" && sub && canReadFinance()) {
    if (!["invoices", "balances", "payments", "home"].includes(state.view)) { showView("invoices"); showInvoices(); }
    openInvoice(Number(sub));
    return;
  }
  if (name === "alarm" && sub && canReadAlarms()) {
    if (!["alarms", "home"].includes(state.view)) { showView("alarms"); showAlarms(); }
    openAlarm(Number(sub));
    return;
  }
  if (name === "guard-report" && sub && canReadAlarms()) {
    if (!["guard-reports", "home"].includes(state.view)) { showView("guard-reports"); showGuardReports(); }
    openGuardReport(Number(sub));
    return;
  }
  if (name === "badge" && sub && canReadBadges()) {
    if (!["badges", "temporary", "home"].includes(state.view)) { showView("badges"); showBadges(); }
    openBadge(Number(sub), refreshCurrentView);
    return;
  }
  let view = VIEWS[name] ? name : "home";
  if (view === "settings" && !isAdmin() && !canManageFields()) view = "home";
  if ((view === "companies" || view === "people") && !canReadDirectory()) view = "home";
  if (view === "pocs" && !canEditDirectory()) view = "home";
  if (["here", "visitors", "visits", "expected"].includes(view) && !canReadVisitors()) view = "home";
  if (view === "duplicates" && !canMergePeople()) view = "home";
  if ((view === "badges" || view === "temporary") && !canReadBadges()) view = "home";
  if (view === "clearance" && !isSecurity()) view = "home";
  if (["alarms", "guard-reports"].includes(view) && !canReadAlarms()) view = "home";
  if (view === "clearances" && !seesSecurity()) view = "home";
  if (["floors", "offices", "roomtypes", "rates"].includes(view) && !canReadFacilities()) view = "home";
  if (["leases", "mods", "insurance", "charges"].includes(view) && !canSeeLeases()) view = "home";
  if (["invoices", "balances", "payments"].includes(view) && !canReadFinance()) view = "home";
  if (view === "finance-settings" && !canEditFinance()) view = "home";
  showView(view, sub);
  VIEWS[view](sub);
}

/** Re-renders whatever is on screen after a change made in a dialog. */
function refreshCurrentView() {
  if (state.view === "companies") showCompanies();
  else if (state.view === "people") loadPeople();
  else if (state.view === "visitors") loadVisitors();
  else if (state.view === "here") loadHere();
  else if (state.view === "visits") loadVisits();
  else if (state.view === "expected") loadExpected();
  else if (state.view === "badges") loadBadges();
  else if (state.view === "temporary") loadTemporary();
  else if (state.view === "clearance") showClearance();
  else if (state.view === "home") loadDashboard();
  else if (VIEWS[state.view]) VIEWS[state.view]();
}

// --- Back, and links out of a window ---------------------------------------------------------------
//
// A record opens in a window over its list, at an address of its own. Going anywhere else (Back,
// or a link in the window) puts the window away first, so Back closes a record and one never
// opens on top of another. Each address is numbered as it is visited, so closing a record knows
// whether its list is the page before it, or it was opened straight from a link.

const visited = { address: location.hash, at: history.state?.ivm || 0, asking: false };
history.scrollRestoration = "manual";
if (history.state?.ivm === undefined) history.replaceState({ ivm: 0 }, "");

/** Puts another address in place of this one, without a step for Back. */
function replaceAddress(address) {
  history.replaceState({ ivm: visited.at }, "", address);
  visited.address = location.hash;
}

/** Leaves a closed record's address (#invoice/9, kind "invoice"): back to the page before it, or to its list when there is none. */
function leaveRecord(kind, list) {
  if (!location.hash.startsWith(`#${kind}/`)) return;
  if (visited.at > 0) history.back();
  else replaceAddress(list);
}

async function onNavigate() {
  if ([...openWindows].some((w) => w.typedIn)) {
    // Something typed in it would be lost: stay, and ask first.
    history.pushState({ ivm: visited.at }, "", visited.address || "#home");
    if (visited.asking) return;
    visited.asking = true;
    const leave = await confirmDialog("What you typed here hasn't been saved.", { title: "Leave without saving?", confirmLabel: "Leave", danger: true });
    visited.asking = false;
    if (!leave) return;
    closeWindows();
    history.back();
    return;
  }
  if (history.state?.ivm === undefined) {
    visited.at += 1;
    history.replaceState({ ivm: visited.at }, "");
  } else {
    visited.at = history.state.ivm;
  }
  closeWindows();
  route();
}

window.addEventListener("hashchange", onNavigate);

// --- counts in the navigation ----------------------------------------------------------------

/** title: what the count is made of, for a section's count that adds several up. */
function setPill(id, n, title = null) {
  const el = $(id);
  if (!el) return;
  el.textContent = String(n);
  el.hidden = !n;
  if (title !== null) {
    el.parentElement.title = n ? title : "";
    el.setAttribute("aria-label", title);
  }
}

/** "1 visitor to check, 4 badges overdue": the parts of a count that aren't 0. */
function countParts(parts) {
  return parts.filter(([n]) => n).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(", ");
}

/** The counts beside the sections and pages: who is in the building (at the chosen site), and what needs attention. */
function showCounts() {
  const v = state.config?.visits;
  const here = v ? Object.entries(v.here).filter(([site]) => !state.site || site === String(state.site)).reduce((n, [, c]) => n + c, 0) : 0;
  const late = (v?.badgesLeft || 0) + (v?.tempOverdue || 0);
  const queue = state.config?.clearance?.queue || 0;
  const mail = state.config?.securityMail || {};
  setPill("nav-here", here);
  setPill("nav-review", v?.review || 0);
  setPill("nav-expected", v?.expected || 0);
  setPill("nav-badges", late);
  setPill("nav-temporary", v?.tempOverdue || 0);
  setPill("nav-clearance", queue);
  setPill("nav-alarms", mail.alarms || 0);
  setPill("nav-guard", mail.reports || 0);
  // On the sections, only what needs someone to act.
  setPill("nav-visitors", (v?.review || 0) + late, countParts([[v?.review || 0, "visitor to check", "visitors to check"], [late, "badge overdue", "badges overdue"]]));
  setPill("nav-security", queue + (mail.alarms || 0), countParts([[queue, "clearance to validate", "clearances to validate"], [mail.alarms || 0, "alarm not yet opened", "alarms not yet opened"]]));
}

async function refreshCounts() {
  if (!state.me) return;
  try {
    if (canReadVisitors()) state.config.visits = await api("/api/visits/summary");
    if (isSecurity()) state.config.clearance.queue = (await api("/api/clearance/queue-count")).count;
    if (canReadAlarms()) state.config.securityMail = { ...state.config.securityMail, ...(await api("/api/security/mail/unread")) };
    showCounts();
    loadBadgeAlerts();
  } catch {
    // The counts are a convenience; the pages show the real lists.
  }
}

setInterval(() => { if (!document.hidden) refreshCounts(); }, 60 * 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshCounts(); });

/** The site to show: the one this tab is on, else the one they start at when they sign in (all of them, unless they chose otherwise on Your account). */
function startingSite() {
  let kept = null;
  let last = "";
  try {
    kept = sessionStorage.getItem(SESSION_SITE_KEY);
    last = localStorage.getItem(SITE_KEY) || "";
  } catch { /* storage blocked */ }
  if (kept !== null) return kept;
  const start = state.prefs.startSite;
  // The site they chose last, wherever they chose it; this browser's choice if they never have.
  if (start === "last") return state.prefs.site ? String(state.prefs.site) : last;
  return start && start !== "all" ? String(start) : "";
}

async function startApp() {
  try {
    state.config = await api("/api/config");
    state.prefs = await api("/api/me/prefs");
    await loadSchema();
  } catch (error) {
    showAuth(error.message);
    return;
  }
  state.site = startingSite();
  try { sessionStorage.setItem(SESSION_SITE_KEY, state.site); } catch { /* storage blocked */ }
  // Light or dark, and the theme, as chosen on their account, wherever they chose them.
  applyAppearance(state.prefs.appearance);
  applyTheme(state.prefs.theme);
  applyConfig();
  $("main").hidden = false;
  $("nav").hidden = false;
  $("header-actions").hidden = false;
  $("footer").hidden = false;
  state.view = null;
  shownPage = null;
  route();
  seasonWelcome();
}

checkSession();

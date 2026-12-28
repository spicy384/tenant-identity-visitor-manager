// 01-core.js: element helpers, the api() wrapper, formatting, toasts and dialogs.
// One of the classic scripts index.html loads in order; they share one global scope,
// so a function or const defined here is visible to the files that follow.

const state = {
  me: null,          // the signed-in user
  csrfToken: null,
  config: null,      // { version, access, sites, siteCount }
  schema: null,      // { company: [fields], person: [fields] } the caller can see
  site: "",          // the site picker: "" for every site, else a site id
  view: null
};

const $ = (id) => document.getElementById(id);

/**
 * Builds an element. attrs: class, text, html is never accepted (text only, so nothing
 * from the server is ever parsed as markup), on<event> handlers, dataset, and any
 * other attribute or property. Children may be nodes, strings, arrays or null.
 */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "text") el.textContent = value;
    else if (key === "dataset") Object.assign(el.dataset, value);
    else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2).toLowerCase(), value);
    // Only a function is ever a handler, and no link runs script: text from the server can't become either.
    else if (key.startsWith("on") && key in el) continue;
    else if (["href", "src", "action", "formaction"].includes(key) && /^\s*(javascript|vbscript):/i.test(String(value))) continue;
    else if (key in el && typeof value !== "string") el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

function debounce(fn, ms = 250) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

const isAdmin = () => Boolean(state.config?.access?.isAdmin);
const canEditDirectory = () => state.config?.access?.directory === "edit";
const canReadVisitors = () => ["read", "edit"].includes(state.config?.access?.visitors);
const canEditVisitors = () => state.config?.access?.visitors === "edit";
// Corrects the visit log's times and badges: those who change visitors, and Security.
const canCorrectVisits = () => Boolean(state.config?.access?.correctVisits);
const canReadBadges = () => ["read", "edit", "manage"].includes(state.config?.access?.badges);
/** Gives badges out and takes them back. */
const canEditBadges = () => ["edit", "manage"].includes(state.config?.access?.badges);
/** Keeps the badge stock: adds, changes and removes badges (Security). */
const canManageBadges = () => state.config?.access?.badges === "manage";
/** Reads Security's alarms and guard reports (Security, and an alarm responder). */
const canReadAlarms = () => Boolean(state.config?.access?.alarms);
/** Sees clearance level names (Settings > Roles); everyone else sees badge template images instead. */
const canSeeClearances = () => Boolean(state.config?.access?.clearances);
/** Sees floors, offices, who has them and what they cost (Settings > Roles). */
const canReadFacilities = () => ["read", "edit"].includes(state.config?.access?.facilities);
/** Draws floors and offices, assigns them and sets rates. */
const canEditFacilities = () => state.config?.access?.facilities === "edit";
/** Records the notice a tenant gives on a lease: those who change leases, and Contracts. */
const canRecordNotice = () => Boolean(state.config?.access?.recordNotice);
/** Writes MODs to leases and keeps their section templates: those who change leases, and Contracts. */
const canDraftMods = () => Boolean(state.config?.access?.draftMods);
/** Keeps agreements other than leases (room rentals and the rest): those who change leases, and Contracts. */
const canEditAgreements = () => Boolean(state.config?.access?.editAgreements);
/** The parties to a MOD's review this account answers for: operations, contracts, finance. */
const modParties = () => state.config?.access?.modParties || [];
/** Sees invoices, payments and balances (Settings > Roles). */
const canReadFinance = () => ["read", "edit"].includes(state.config?.access?.finance);
/** Makes and issues invoices, records payments, keeps the billing settings and QuickBooks (Finance). */
const canEditFinance = () => state.config?.access?.finance === "edit";
/** Sees leases and charges: those who see facilities or the books. */
const canSeeLeases = () => canReadFacilities() || canReadFinance();
/** Logs charges and keeps the price list: those who change facilities (Managers) or keep the books (Finance). */
const canEditCharges = () => canEditFacilities() || canEditFinance();
/** Adds and changes custom fields: for one kind of record, or (no argument) for any. */
const canManageFields = (entity = null) => {
  const mine = state.config?.access?.fieldEntities || [];
  return entity ? mine.includes(entity) : mine.length > 0;
};

/** The app's name (header, sign-in page, browser tab) and its logo, as set under Settings > General. */
function applyBranding(branding) {
  if (!branding) return;
  state.branding = branding;
  showPageTitle();
  if ($("brand-name")) $("brand-name").textContent = branding.name;
  if ($("auth-sub")) $("auth-sub").textContent = branding.name;
  showBrandLogo();
}

// Where a logo goes, and the standard mark it stands in place of: the header, the sign-in page.
const BRAND_LOGOS = [["brand-logo", "brand-mark"], ["auth-logo", "auth-mark"]];

/** The address of the installation's own logo for the page as it shows now (the one for dark pages on a dark page, when there is one), or null. */
function brandLogoSrc() {
  const logo = state.branding?.logo || {};
  const slot = currentAppearance() === "dark" && logo.dark ? "dark" : logo.light ? "light" : null;
  return slot ? `/branding/logo/${slot}?v=${logo[slot]}` : null;
}

/** The logo in place of the standard mark, and as the browser tab's icon. */
function showBrandLogo() {
  if (!state.branding) return;
  const src = brandLogoSrc();
  for (const [logoId, markId] of BRAND_LOGOS) {
    const img = $(logoId);
    if (!img) continue;
    if (src && img.getAttribute("src") !== src) img.src = src;
    img.hidden = !src;
    $(markId).hidden = Boolean(src);
  }
  // A logo that spells the name out needs no second copy beside it (screen readers keep it).
  $("brand-name")?.parentElement.classList.toggle("visually-hidden", Boolean(src) && state.branding.showName === false);
  showTabIcon();
}
// A logo that can't be had (taken away since): the standard mark again.
for (const [logoId, markId] of BRAND_LOGOS) $(logoId)?.addEventListener("error", () => { $(logoId).hidden = true; $(markId).hidden = false; });
// Light to dark: the logo for dark pages, when there is one.
window.addEventListener("lookchange", showBrandLogo);

let tabIconWanted;
/** The browser tab's icon: the logo when it is about square (a wide one would be squeezed into it), else the standard one. */
function showTabIcon() {
  const version = state.branding?.logo?.light;
  const want = version ? `/branding/logo/light?v=${version}` : null;
  const link = document.querySelector('link[rel="icon"]');
  if (want === tabIconWanted || !link) return;
  tabIconWanted = want;
  const standard = () => { link.setAttribute("type", "image/svg+xml"); link.href = "/icon.svg"; };
  if (!want) { standard(); return; }
  const probe = new Image();
  probe.onload = () => {
    if (tabIconWanted !== want) return;
    const shape = probe.naturalWidth / (probe.naturalHeight || 1);
    if (shape < 0.8 || shape > 1.25) { standard(); return; }
    link.removeAttribute("type");
    link.href = want;
  };
  probe.onerror = () => { if (tabIconWanted === want) standard(); };
  probe.src = want;
}
const multiSite = () => (state.config?.sites || []).length > 1;

// --- API -----------------------------------------------------------------------

class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

// The version this page was served by; the server says which version it runs on every API reply.
const PAGE_VERSION = document.querySelector('meta[name="app-version"]')?.content || null;

/**
 * After an upgrade, a page left open keeps running the old version's scripts. When the server
 * says it runs another version, a bar offers to reload (once).
 */
function noticeVersion(res) {
  const running = res.headers.get("x-app-version");
  if (!PAGE_VERSION || !running || running === PAGE_VERSION || $("update-bar")) return;
  const bar = h("div", { id: "update-bar", class: "update-bar", role: "status" },
    h("span", { text: `This app was updated to ${running}. Reload to use the new version (anything not yet saved here will be lost).` }),
    h("button", { type: "button", class: "primary small", text: "Reload", onclick: () => location.reload() }));
  document.body.prepend(bar);
}

/** JSON request to the app's API; throws ApiError with the server's message. */
async function api(url, { method = "GET", body = undefined, raw = false } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET" && state.csrfToken) headers["x-csrf-token"] = state.csrfToken;
  let res;
  try {
    res = await fetch(url, { method, headers, body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)), credentials: "same-origin" });
  } catch {
    throw new ApiError("Could not reach the server. Check the network connection.", 0, null);
  }
  noticeVersion(res);
  if (raw) {
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new ApiError(data.error || `Request failed (HTTP ${res.status}).`, res.status, data);
    }
    return res;
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith("/api/auth/")) {
    // Signed out elsewhere or the session expired: back to the sign-in card.
    showAuth("Your session has ended. Sign in again.");
  }
  if (!res.ok) throw new ApiError(data.error || `Request failed (HTTP ${res.status}).`, res.status, data);
  return data;
}

/** Saves a file the server sends (CSV exports, backups) under the name it suggests. */
async function download(url) {
  const res = await api(url, { raw: true });
  const blob = await res.blob();
  const name = (/filename="([^"]+)"/.exec(res.headers.get("content-disposition") || "") || [])[1] || "download";
  const a = h("a", { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/** The text of a file the user picks, or null if they cancel. */
function pickFileText(accept = ".csv,text/csv") {
  return new Promise((resolve) => {
    const input = h("input", { type: "file", accept });
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      resolve(file ? await file.text() : null);
    });
    input.click();
  });
}

// --- formatting ------------------------------------------------------------------

const DAY_MS = 86400000;

function fmtDateTime(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const today = new Date();
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === today.toDateString()) return `Today ${time}`;
  const yesterday = new Date(today.getTime() - DAY_MS);
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday ${time}`;
  const opts = { weekday: "short", month: "short", day: "numeric" };
  if (d.getFullYear() !== today.getFullYear()) opts.year = "numeric";
  return `${d.toLocaleDateString([], opts)} ${time}`;
}

/** Just the time of day: "4:30 PM". */
function fmtTime(ms) {
  return ms ? new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
}

/** A clock time kept as "18:00", shown as the rest of the app shows times: "6:00 PM". */
function fmtClock(hhmm) {
  const [hours, minutes] = String(hhmm || "").split(":").map(Number);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return hhmm || "";
  return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function fmtDate(ms) {
  if (!ms) return "";
  return new Date(ms).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
}

/** "Jane Doe", or "Jane (Janie) Doe" when they go by another name. */
function personName(p) {
  if (!p) return "";
  const preferred = p.preferredName && p.preferredName !== p.firstName ? ` (${p.preferredName})` : "";
  return `${p.firstName || ""}${preferred} ${p.lastName || ""}`.trim();
}

const AREA_LABELS = { none: "No access", read: "Read only", edit: "Read and change" };
const BADGE_LABELS = { none: "No access", read: "Read only", edit: "Issue and return", manage: "Issue, return and manage" };
const ACCESS_LABELS = { hidden: "Hidden", view: "Read only", edit: "Can change" };

// --- feedback --------------------------------------------------------------------

// The toast is a popover so it shows above an open dialog (both live in the top layer,
// and the later one wins); without popover support it moves into the topmost dialog.
let toastTimer = null;
function toast(message, kind = "ok") {
  const el = $("toast");
  el.textContent = message;
  el.className = `toast ${kind}`;
  const popover = typeof el.showPopover === "function";
  if (popover) {
    try {
      if (el.matches(":popover-open")) el.hidePopover();
      el.showPopover();
    } catch {
      // Already shown or detached; the text still updated.
    }
  } else {
    const top = [...document.querySelectorAll("dialog[open]")].pop();
    (top || document.body).append(el);
    el.hidden = false;
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    // It goes back down the way it came, then hides.
    el.classList.add("is-leaving");
    toastTimer = setTimeout(() => {
      el.classList.remove("is-leaving");
      if (popover) {
        try { el.hidePopover(); } catch { /* already hidden */ }
      } else {
        el.hidden = true;
      }
    }, reducedMotion() ? 0 : 200);
  }, kind === "error" ? 6000 : 3000);
}

// --- dialogs ---------------------------------------------------------------------

// The windows open over the page, the topmost last. Each has abandon(), which puts it away
// without an answer (going to another page), and typedIn, once something has been typed in it.
const openWindows = new Set();

/** Puts every open window away, as going to another page does. What they waited for never comes, so nothing they lead to happens. */
function closeWindows() {
  for (const dlg of [...openWindows].reverse()) dlg.abandon();
}

/**
 * Keeps an open window among openWindows. close(): puts it away. Digits typed or shown in it
 * are wiped as it goes.
 */
function trackWindow(dlg, close) {
  openWindows.add(dlg);
  dlg.typedIn = false;
  dlg.addEventListener("input", (e) => {
    if (e.target.type !== "search" && e.target.closest("form, .form-grid, .wizard-body, .mod-editor")) dlg.typedIn = true;
  });
  dlg.abandon = () => {
    openWindows.delete(dlg);
    for (const input of dlg.querySelectorAll(".masked-digits")) input.value = "";
    for (const out of dlg.querySelectorAll(".digits-out")) out.textContent = "";
    close();
  };
}

/**
 * Closes a dialog the way it came in (it shrinks back, or a sheet slides back down; see
 * styles.css), then takes it out of the page. instant: it's already out of sight.
 */
function dismissDialog(dlg, { instant = false } = {}) {
  const done = () => {
    // A dialog opened meanwhile keeps the focus (closing would hand it back to the page).
    const newer = [...document.querySelectorAll("dialog[open]")].some((d) => d !== dlg && !d.classList.contains("is-closing"));
    const keep = newer ? document.activeElement : null;
    if (dlg.open) dlg.close();
    dlg.remove();
    if (keep && keep !== document.activeElement) keep.focus({ preventScroll: true });
  };
  // It leaves while still open (browsers don't reliably animate a closed one), taking no clicks.
  dlg.classList.add("is-closing");
  if (instant || reducedMotion() || !dlg.open) done();
  else setTimeout(done, 200);
}

/**
 * On a phone a dialog is a sheet from the bottom: its top can be dragged, following the finger,
 * and let go it either goes away (pulled far enough, or flicked down) or springs back, at the
 * finger's speed. It can be caught again while it moves. dismiss() puts it away for good.
 */
function sheetGesture(dlg, dismiss) {
  const handle = dlg.querySelector(".dialog-head");
  const isSheet = () => Boolean(window.matchMedia && matchMedia("(max-width: 640px)").matches);
  let y = 0;
  let drag = null;
  let motion = null;
  const set = (value) => {
    y = value;
    dlg.style.transform = value ? `translateY(${value}px)` : "";
    // The dimming behind follows how far it has gone.
    dlg.style.setProperty("--scrim", String(Math.min(1, Math.max(0, 1 - value / (dlg.offsetHeight || 1)))));
  };
  handle.addEventListener("pointerdown", (e) => {
    if (!isSheet() || e.button !== 0 || e.target.closest("button, a, input, select, textarea")) return;
    const caught = Boolean(motion);
    motion?.stop();
    motion = null;
    drag = { id: e.pointerId, grab: e.clientY - y, startY: e.clientY, moved: caught, track: trackVelocity() };
    drag.track.add(0, e.clientY);
    dlg.style.transition = "none";
    // Held from the start, so a quick pull that leaves the bar still drags it (and selects no text).
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    // A little movement first, so a tap on the title stays a tap.
    if (!drag.moved && Math.abs(e.clientY - drag.startY) < 6) return;
    // From then on it stays under the finger, at the point it was grabbed.
    drag.moved = true;
    drag.track.add(0, e.clientY);
    const raw = e.clientY - drag.grab;
    // Upward, it resists: there's nothing more above.
    set(raw < 0 ? rubberband(raw, dlg.offsetHeight) : raw);
  });
  const release = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const was = drag;
    drag = null;
    if (!was.moved && !y) {
      dlg.style.transition = "";
      return;
    }
    const v = was.track.velocity().y;
    const height = dlg.offsetHeight;
    // A clear flick decides by its direction; otherwise by where it would come to rest.
    const away = Math.abs(v) > 300 ? v > 0 : y + projectMomentum(v) > height * 0.4;
    motion = springTo({
      from: y,
      to: away ? height : 0,
      velocity: v,
      damping: away ? 1 : 0.8,
      response: away ? 0.3 : 0.35,
      onUpdate: set,
      onDone: () => {
        motion = null;
        if (away) dismiss();
        else {
          set(0);
          dlg.style.transition = "";
        }
      }
    });
  };
  handle.addEventListener("pointerup", release);
  handle.addEventListener("pointercancel", release);
}

/**
 * Opens a modal. `body` is a node; `actions` are { label, kind, value, close=true,
 * onClick } and the promise resolves with the value of the action that closed it
 * (null for Escape or Cancel). An onClick that throws keeps the dialog open and shows
 * the error in it.
 */
function openDialog({ title, body, actions = [{ label: "Close", value: null }], wide = false, full = false, onOpen = null }) {
  return new Promise((resolve) => {
    const error = h("p", { class: "message error pre", hidden: true });
    const footer = h("div", { class: "dialog-actions" });
    const dlg = h("dialog", { class: `dialog${wide ? " wide" : ""}${full ? " full" : ""}` },
      h("div", { class: "dialog-head" }, h("span", { class: "sheet-grabber", "aria-hidden": "true" }), h("h3", { text: title }), h("button", { type: "button", class: "icon-close", "aria-label": "Close", onclick: () => finish(null) }, "×")),
      h("div", { class: "dialog-body" }, error, body),
      footer);
    let done = false;
    function finish(value, { instant = false } = {}) {
      if (done) return;
      done = true;
      openWindows.delete(dlg);
      dismissDialog(dlg, { instant });
      resolve(value);
    }
    async function run(action, btn) {
      if (!action.onClick) return finish(action.value ?? null);
      error.hidden = true;
      btn.disabled = true;
      try {
        const result = await action.onClick();
        if (action.close !== false) finish(result === undefined ? action.value ?? true : result);
      } catch (e) {
        error.textContent = e.message;
        error.hidden = false;
        dlg.querySelector(".dialog-body").scrollTop = 0;
      } finally {
        btn.disabled = false;
      }
      return null;
    }
    // Rarer and destructive actions ({ more: true }) wait in a More menu at the left, so the
    // buttons in view are the likely ones.
    const extra = actions.filter((a) => a.more);
    if (extra.length) {
      const menu = h("div", { class: "action-menu", role: "menu", hidden: true });
      const toggle = h("button", { type: "button", class: "secondary", "aria-haspopup": "menu", "aria-expanded": "false", text: "More" });
      const close = () => { menu.hidden = true; toggle.setAttribute("aria-expanded", "false"); };
      toggle.addEventListener("click", () => {
        if (!menu.hidden) return close();
        menu.hidden = false;
        toggle.setAttribute("aria-expanded", "true");
        menu.querySelector("button")?.focus();
        return null;
      });
      for (const action of extra) {
        const item = h("button", { type: "button", role: "menuitem", class: `site-option${action.kind === "danger" ? " is-danger" : ""}`, text: action.label });
        item.addEventListener("click", () => { close(); run(action, item); });
        menu.append(item);
      }
      menu.addEventListener("keydown", (e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        close();
        toggle.focus();
      });
      dlg.addEventListener("click", (e) => { if (!e.target.closest(".more-wrap")) close(); });
      footer.append(h("div", { class: "more-wrap" }, toggle, menu));
    }
    for (const action of actions.filter((a) => !a.more)) {
      const btn = h("button", { type: "button", class: action.kind || "secondary", text: action.label });
      btn.addEventListener("click", () => run(action, btn));
      footer.append(btn);
    }
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); finish(null); });
    dlg.showError = (message) => { error.textContent = message; error.hidden = !message; };
    dlg.finish = finish;
    trackWindow(dlg, () => {
      if (done) return;
      done = true;
      dismissDialog(dlg);
    });
    document.body.append(dlg);
    dlg.showModal();
    sheetGesture(dlg, () => finish(null, { instant: true }));
    if (onOpen) onOpen(dlg);
  });
}

// What each Security panel is searching for, kept while it is drawn again.
const securityFilters = {};
const filterMemory = (key) => { securityFilters[key] ||= {}; return securityFilters[key]; };

/** Forgets what was searched for on Home and the Security pages, so the next to sign in here doesn't see it. */
function forgetSearches() {
  for (const key of Object.keys(securityFilters)) delete securityFilters[key];
  $("home-search-results").replaceChildren();
  $("home-search-results").hidden = true;
  for (const el of document.querySelectorAll("#home-search input, #view-alarms .toolbar input, #view-alarms .toolbar select, #view-guard-reports .toolbar input, #view-guard-reports .toolbar select")) {
    if (el.type === "checkbox") el.checked = false;
    else el.value = "";
  }
}

/**
 * A search box and dropdowns over rows already in the page: what is typed stays in the browser.
 * words(row): the text a row is found by (what it shows). filters: { key, label, value(row) }, each a
 * dropdown of the values the rows have, shown when there are two or more; label is its "any" choice.
 * render(rows): draws them (also when there are none at all). memory: an object keeping the
 * choices when the panel is drawn again. { tools, body }: to place, tools null with nothing to search.
 */
function rowFilter({ list, words, filters = [], render, memory = {}, placeholder = "Search", noMatch = "Nothing matches." }) {
  const body = h("div", {});
  const search = h("input", { type: "search", placeholder, "aria-label": placeholder });
  search.value = memory.q || "";
  const count = h("span", { class: "muted small-text nowrap" });
  const texts = new Map(list.map((row) => [row, [words(row)].flat(Infinity).filter(Boolean).join(" ").toLowerCase()]));
  const choices = filters.map((f) => {
    const values = [...new Set(list.map(f.value).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const select = h("select", { "aria-label": f.label }, h("option", { value: "", text: f.label }), values.map((v) => h("option", { value: v, text: v })));
    select.value = values.includes(memory[f.key]) ? memory[f.key] : "";
    return { f, select, shown: values.length > 1 };
  });
  function draw() {
    const terms = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    memory.q = search.value;
    for (const { f, select } of choices) memory[f.key] = select.value;
    const rows = list.filter((row) => terms.every((t) => texts.get(row).includes(t)) && choices.every(({ f, select }) => !select.value || f.value(row) === select.value));
    count.textContent = rows.length === list.length ? "" : `Showing ${rows.length} of ${list.length}`;
    body.replaceChildren(rows.length || !list.length ? render(rows) : h("p", { class: "muted", text: noMatch }));
  }
  search.addEventListener("input", debounce(draw, 120));
  for (const { select } of choices) select.addEventListener("change", draw);
  draw();
  return { body, tools: list.length ? h("div", { class: "toolbar" }, search, choices.filter((c) => c.shown).map((c) => c.select), count) : null };
}

function confirmDialog(message, { title = "Are you sure?", confirmLabel = "Confirm", danger = false } = {}) {
  return openDialog({
    title,
    body: h("p", { text: message }),
    actions: [{ label: "Cancel", value: false }, { label: confirmLabel, kind: danger ? "danger" : "primary", value: true }]
  });
}

/**
 * A form in a dialog. fields: { name, label, type (text, email, tel, url, textarea,
 * select, checkbox, number, date, password, readonly), value, options [{value,label}],
 * required, placeholder, hint, autofocus, half }. { type: "heading" } adds a heading and
 * { node } any element. onSubmit(values) may throw to keep the dialog open with the
 * message; its return value resolves the promise.
 */
function formDialog({ title, fields, submitLabel = "Save", onSubmit, extraActions = [], wide = false, intro = null }) {
  const form = h("form", { class: "stack form-grid", autocomplete: "off" });
  if (intro) form.append(intro);
  const inputs = {};
  for (const f of fields) {
    if (f.type === "heading") {
      form.append(h("h4", { class: "form-heading", text: f.label }));
      continue;
    }
    if (f.node) {
      form.append(f.node);
      continue;
    }
    const id = `f-${f.name}-${Math.random().toString(36).slice(2, 7)}`;
    if (f.type === "readonly") {
      form.append(h("div", { class: `readonly-field${f.half ? " half" : ""}` }, h("span", { class: "label", text: f.label }), h("div", { class: f.pre ? "pre" : null, text: f.value === null || f.value === undefined || f.value === "" ? "—" : String(f.value) })));
      continue;
    }
    let input;
    if (f.type === "textarea") {
      input = h("textarea", { id, name: f.name, rows: f.rows || 3, placeholder: f.placeholder || "" });
      input.value = f.value ?? "";
    } else if (f.type === "select") {
      input = h("select", { id, name: f.name }, (f.options || []).map((o) => h("option", { value: o.value, text: o.label })));
      input.value = f.value ?? (f.options?.[0]?.value ?? "");
    } else if (f.type === "checkbox") {
      input = h("input", { id, name: f.name, type: "checkbox" });
      input.checked = Boolean(f.value);
    } else {
      input = h("input", { id, name: f.name, type: f.type || "text", placeholder: f.placeholder || "", autocomplete: f.autocomplete || "off" });
      if (f.min !== undefined) input.min = f.min;
      if (f.max !== undefined) input.max = f.max;
      if (f.step !== undefined) input.step = f.step;
      input.value = f.value ?? "";
    }
    if (f.required) input.required = true;
    if (f.disabled) input.disabled = true;
    if (f.onChange) input.addEventListener("change", () => f.onChange(input, inputs));
    inputs[f.name] = input;
    const hint = f.hint ? h("span", { class: "hint", text: f.hint }) : null;
    if (f.type === "checkbox") {
      form.append(h("label", { class: "check-row", for: id }, input, h("span", { text: f.label }), hint));
    } else {
      form.append(h("label", { for: id, class: f.half ? "half" : null }, h("span", { text: f.label }), input, hint));
    }
  }
  const values = () => Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.type === "checkbox" ? el.checked : el.value]));
  // Enter in a text field submits, as a form would.
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    form.closest("dialog")?.querySelector(".dialog-actions .primary")?.click();
  });
  return openDialog({
    title,
    body: form,
    wide,
    actions: [
      ...extraActions.map((a) => ({ ...a, onClick: a.onClick ? () => a.onClick(values()) : undefined })),
      { label: "Cancel", value: null },
      {
        label: submitLabel,
        kind: "primary",
        onClick: async () => {
          for (const el of Object.values(inputs)) {
            if (!el.checkValidity()) {
              el.reportValidity();
              throw new Error("Fill in the required fields.");
            }
          }
          return onSubmit(values(), inputs);
        }
      }
    ],
    onOpen: (dlg) => {
      const first = fields.find((f) => f.autofocus) || fields.find((f) => f.name && inputs[f.name] && !f.disabled);
      // Without scrolling to it: a window that opens on what is on record starts at its top.
      if (first && inputs[first.name] && !matchMedia("(pointer: coarse)").matches) inputs[first.name].focus({ preventScroll: true });
      for (const f of fields) if (f.onChange && inputs[f.name]) f.onChange(inputs[f.name], inputs, dlg);
    }
  });
}

// --- small shared renderers --------------------------------------------------------

/**
 * What a row of a table opens, as a link in it: the row takes a click anywhere, and the link
 * is how the keyboard and a screen reader get there. to: an address (#visitor/5), or a function.
 */
function rowLink(to, text) {
  const own = (e) => e.stopPropagation();
  if (typeof to === "function") return h("button", { type: "button", class: "row-link", text, onclick: (e) => { own(e); to(); } });
  return h("a", { class: "row-link", href: to, text, onclick: own });
}

/** A table's column headings. figures: those over a column of figures, lined up on the right as the figures are. */
const headCells = (labels, figures = []) => labels.map((t) => h("th", { class: figures.includes(t) ? "num" : null, text: t }));

/** "1 lease", "4 leases": a count, for beside a page's title. */
const countText = (n, one, many = `${one}s`) => `${Number(n).toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** The count (or other short fact) beside a page's title. */
function setTitleNote(id, text) {
  const el = $(id);
  if (!el) return;
  el.textContent = text || "";
  el.hidden = !text;
}

// The More menu beside a page's buttons (.page-more in index.html): the ones used less often.
function closePageMenus(except = null) {
  for (const wrap of document.querySelectorAll(".page-more")) {
    if (wrap === except) continue;
    wrap.querySelector(".action-menu").hidden = true;
    wrap.querySelector("[aria-expanded]").setAttribute("aria-expanded", "false");
  }
}
document.addEventListener("click", (e) => {
  const wrap = e.target.closest(".page-more");
  const toggle = e.target.closest(".page-more > [aria-expanded]");
  // A choice made in the menu, or a click elsewhere, closes it.
  if (!toggle) return closePageMenus();
  closePageMenus(wrap);
  const menu = wrap.querySelector(".action-menu");
  menu.hidden = !menu.hidden;
  toggle.setAttribute("aria-expanded", String(!menu.hidden));
  if (!menu.hidden) [...menu.children].find((el) => !el.hidden)?.focus();
  return null;
});
document.addEventListener("keydown", (e) => {
  const wrap = e.key === "Escape" ? e.target.closest?.(".page-more") : null;
  if (!wrap || wrap.querySelector(".action-menu").hidden) return;
  closePageMenus();
  wrap.querySelector("[aria-expanded]").focus();
});

/** The shape of content still loading, in place of the word. */
function skeletonLines() {
  return h("div", { class: "skeleton", role: "status", "aria-label": "Loading" }, h("span"), h("span"), h("span"));
}

// --- tables as cards on a phone ----------------------------------------------------------------
// A .phone-cards table shows each row as a card on a phone, each value beside its column's
// heading (styles.css). The cells carry their heading, labelled whenever rows are added.
function labelCells(table) {
  const heads = [...(table.tHead?.rows[0]?.cells || [])].map((th) => th.textContent.trim());
  for (const body of table.tBodies) {
    for (const tr of body.rows) {
      let col = 0;
      for (const td of tr.cells) {
        td.dataset.label = td.colSpan > 1 ? "" : heads[col] || "";
        col += td.colSpan;
      }
    }
  }
}
let labelling = false;
new MutationObserver(() => {
  if (labelling) return;
  labelling = true;
  requestAnimationFrame(() => {
    labelling = false;
    for (const table of document.querySelectorAll("table.phone-cards")) labelCells(table);
  });
}).observe(document.body, { childList: true, subtree: true });

// --- filters on a phone ------------------------------------------------------------------------
// A list's filters fold behind a Filters button on a phone (styles.css shows it there). The
// button counts the filters that are on, so a filtered list never passes for the whole of it.
function filterCount(set) {
  let n = 0;
  for (const el of set.querySelectorAll("select, input")) {
    if (el.type === "checkbox") n += el.checked ? 1 : 0;
    else if (el.tagName === "SELECT") n += el.selectedIndex > 0 ? 1 : 0;
    else n += el.value ? 1 : 0;
  }
  return n;
}
/** Brings each Filters button's count up to date (lists call it as they load). */
function showFilterCounts() {
  for (const toggle of document.querySelectorAll(".filters-toggle")) {
    const n = filterCount(document.getElementById(toggle.getAttribute("aria-controls")));
    toggle.textContent = n ? `Filters (${n})` : "Filters";
  }
}
for (const toggle of document.querySelectorAll(".filters-toggle")) {
  const set = document.getElementById(toggle.getAttribute("aria-controls"));
  toggle.addEventListener("click", () => toggle.setAttribute("aria-expanded", String(set.classList.toggle("is-open"))));
  set.addEventListener("change", showFilterCounts);
  set.addEventListener("input", showFilterCounts);
}

function emptyRow(colspan, message) {
  return h("tr", {}, h("td", { colspan, class: "empty", text: message }));
}

/** The site query string for lists, from the header's site picker. */
function siteQuery() {
  return state.site ? { site: state.site } : {};
}

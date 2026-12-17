// 31-season.js: the seasonal look on the staff pages (Christmas, December 1 to January 2).
// Whether it shows (Settings > Seasonal look, and each person's own switch on their Account
// page), what hangs on the page itself (lights under the header, snow on Home's cards, a few
// characters), and the Settings page. The scene behind the page is drawn by /season.js.
//
// Colors come from /season.css, keyed on <html data-season="christmas">, which 00-theme.js
// puts back before the page draws from what this browser was last told (SEASON_KEY).

const SEASON_KEY = "ivm-season";
const SEASON_SLEIGH_KEY = "ivm-season-sleigh";
// The pages about alarms and clearances keep the colors and nothing else: no scene, no lights.
const SEASON_QUIET = ["alarms", "guard-reports", "clearance", "clearances"];

const seasonal = { scene: null, lights: null, lightsAt: -1, ledge: null, cat: null, hat: null, offLink: null, watching: false };

/** The season as the server keeps it: from the configuration, or before sign-in from the session check. */
const seasonSettings = () => state.config?.season || state.season || null;
/** Whether this person (before sign-in, this browser) wants it. */
function seasonWanted() {
  if (state.me && state.prefs) return state.prefs.season !== false;
  try {
    return JSON.parse(localStorage.getItem(SEASON_KEY) || "null")?.mine !== false;
  } catch {
    return true;
  }
}
const seasonOn = () => Boolean(seasonal.scene?.showing);
const seasonQuiet = () => Boolean(state.me) && SEASON_QUIET.includes(state.view);
/** "December 1 to January 2", from the season's days. */
function seasonDays(s) {
  const day = (md) => new Date(2001, Number(md.slice(0, 2)) - 1, Number(md.slice(3))).toLocaleDateString(undefined, { month: "long", day: "numeric" });
  return `${day(s.from)} to ${day(s.to)}`;
}

/**
 * Puts the look on, changes it or takes it away, as the settings, the person, the day and the
 * page say. It is decoration: if it fails, the page (signing in, above all) goes on without it.
 */
function applySeason() {
  try {
    putSeason();
  } catch (error) {
    console.error(error);
  }
}

function putSeason() {
  const s = seasonSettings();
  const root = document.documentElement;
  const mine = seasonWanted();
  if (s) {
    // Kept for the next time this browser opens the page, so it never shows the other look first.
    try { localStorage.setItem(SEASON_KEY, JSON.stringify({ id: s.id, when: s.when, from: s.from, to: s.to, mine })); } catch { /* storage blocked */ }
  }
  const on = mine && Season.inSeason(s);
  const was = root.dataset.season;
  if (on) root.dataset.season = s.id;
  else delete root.dataset.season;
  if ((was || null) !== (on ? s.id : null)) showLook();
  if (seasonal.offLink) seasonal.offLink.hidden = !on || !state.me;
  if (!on || seasonQuiet()) {
    seasonal.scene?.hide();
    undressSeason();
    return;
  }
  if (!seasonal.scene) {
    seasonal.scene = Season.createScene({
      open: "html, body, main, main > .view, .dashboard, .dash-column, .split, .app-footer, .auth-overlay",
      words: "main > .view:not([hidden]) :is(.page-title, .toolbar h3, .toolbar-title, .toolbar label, .toolbar .muted, .filter-set label, .tabs, .stack > p.muted), .badge-alerts-head"
    });
    seasonal.scene.each(drawSeasonPieces);
  }
  seasonal.scene.show({ ...s, night: currentAppearance() === "dark" });
  dressSeason();
}

// --- what hangs on the page --------------------------------------------------------------------------

function seasonCanvas(className) {
  return h("canvas", { class: `${className} no-print`, "aria-hidden": "true" });
}

/** Everything the page itself wears, put on or brought up to date. */
function dressSeason() {
  const s = seasonSettings();
  if (!seasonal.lights) {
    seasonal.lights = seasonCanvas("");
    seasonal.hat = seasonCanvas("season-hat");
    const hat = Season.art().hat;
    seasonal.hat.width = hat.width;
    seasonal.hat.height = hat.height;
    seasonal.hat.getContext("2d").drawImage(hat, 0, 0);
    seasonal.ledge = { canvas: seasonCanvas("season-ledge"), actors: [], W: 0 };
    seasonal.ledge.canvas.addEventListener("click", (e) => seasonPoke(e, seasonal.ledge.canvas, seasonal.ledge.actors));
    const cat = seasonCanvas("season-cat");
    cat.width = 36;
    cat.height = 27;
    seasonal.cat = { canvas: cat, actor: new Season.Actor("cat", 3, 0, 0, { dir: 1 }) };
    cat.addEventListener("click", (e) => seasonPoke(e, cat, [seasonal.cat.actor]));
    $("chrome").append(h("div", { class: "season-lights no-print", "aria-hidden": "true" }, seasonal.lights));
    // On the standard mark only: an installation's own logo is left as it is.
    $("brand-mark").append(seasonal.hat);
    $("home-search").append(seasonal.ledge.canvas);
  }
  seasonal.hat.hidden = !s.characters;
  seasonal.lights.parentElement.hidden = !s.lights;
  seasonal.lightsAt = -1;
  if (!seasonal.watching) {
    seasonal.watching = true;
    // Home's cards come and go (a refresh, a drag, another width); each has its snow again.
    const again = debounce(() => { if (seasonOn()) dressHome(); }, 60);
    new MutationObserver(again).observe($("home-modules"), { childList: true, subtree: true });
    new ResizeObserver(again).observe($("home-modules"));
  }
  for (const cap of document.querySelectorAll(".season-cap")) cap.remove();
  dressHome();
}

function undressSeason() {
  if (!seasonal.lights) return;
  seasonal.hat.hidden = true;
  seasonal.lights.parentElement.hidden = true;
  seasonal.ledge.canvas.hidden = true;
  seasonal.cat.canvas.remove();
  for (const cap of document.querySelectorAll(".season-cap")) cap.remove();
}

/** Home: snow on each card, the cat on one, and the walkers on the search box. */
function dressHome() {
  const s = seasonSettings();
  const night = currentAppearance() === "dark";
  const home = state.view === "home" && !dashboard.editing;
  const cards = home ? [...document.querySelectorAll("#home-modules .dash-card")] : [];
  if (s.snow !== "off") {
    cards.forEach((card, n) => {
      const kept = card.querySelector(":scope > .season-cap");
      if (kept && kept.dataset.width === String(card.offsetWidth)) return;
      kept?.remove();
      if (!card.offsetWidth) return;
      const cap = Season.snowCap(card.offsetWidth, n, night);
      cap.className = "season-cap no-print";
      cap.setAttribute("aria-hidden", "true");
      cap.dataset.width = String(card.offsetWidth);
      card.append(cap);
    });
  }
  // The cat sleeps on the first card of the second column (the only one, on a phone).
  const columns = document.querySelectorAll("#home-modules .dash-column");
  const under = s.characters && home ? columns[Math.min(1, columns.length - 1)]?.querySelector(".dash-card") : null;
  if (!under) seasonal.cat.canvas.remove();
  else if (seasonal.cat.canvas.parentElement !== under) under.append(seasonal.cat.canvas);

  // The walkers have the stretch between the greeting and the buttons, when there is one.
  const ledge = seasonal.ledge;
  ledge.canvas.hidden = true;
  if (!home || !s.characters || $("home-search").hidden) return;
  const search = $("home-search").getBoundingClientRect();
  const text = document.createRange();
  text.selectNodeContents($("home-greeting"));
  const greeting = text.getBoundingClientRect();
  const button = [...document.querySelectorAll(".dashboard-head button")].find((b) => b.offsetWidth);
  const buttonAt = button?.getBoundingClientRect();
  const from = greeting.right + 14;
  const to = !buttonAt || buttonAt.top > greeting.bottom ? search.right : buttonAt.left - 12;
  if (to - from < 130 || search.top - greeting.bottom > 30) return;
  ledge.W = Math.floor((to - from) / 2);
  ledge.canvas.hidden = false;
  ledge.canvas.width = ledge.W;
  ledge.canvas.height = 32;
  Object.assign(ledge.canvas.style, { left: `${from - search.left}px`, width: `${ledge.W * 2}px` });
  if (!ledge.actors.length) {
    ledge.actors = [new Season.Actor("elf", ledge.W * 0.2, 1, 0, { gift: Season.art().gifts[2], dir: 1 }), new Season.Actor("penguin", ledge.W * 0.7, 1, 0, { dir: -1 })];
  }
  for (const a of ledge.actors) {
    a.max = Math.max(1, ledge.W - a.a.w - 9);
    a.x = Math.min(a.x, a.max);
  }
  seasonal.scene.kick();
}

/** A click on a canvas drawn at two page pixels to one: whoever is there says something. */
function seasonPoke(e, canvas, actors) {
  const r = canvas.getBoundingClientRect();
  const hit = actors.find((a) => a.hit((e.clientX - r.left) / 2, (e.clientY - r.top) / 2));
  if (!hit) return;
  hit.poke();
  seasonal.scene?.kick();
}

/** One step of characters on a canvas of their own; with no time passing they only finish what they say. */
function seasonStep(actors, dt, real) {
  for (const a of actors) {
    if (dt) { a.step(dt); continue; }
    if (a.left > 0 && (a.left -= real) <= 0) a.text = null;
    a.vy = 0;
    a.dy = 0;
  }
}

/** With every frame of the scene: the lights, the walkers and the cat. */
function drawSeasonPieces(dt, t, real) {
  const night = currentAppearance() === "dark";
  const blink = Math.floor(t * 1.8);
  if (!seasonal.lights.parentElement.hidden && seasonal.lightsAt !== blink) {
    seasonal.lightsAt = blink;
    Season.drawLights(seasonal.lights, $("chrome").offsetWidth, blink, night);
  }
  const { canvas, actors, W } = seasonal.ledge;
  if (!canvas.hidden && canvas.offsetWidth) {
    const g = canvas.getContext("2d");
    g.clearRect(0, 0, W, 32);
    seasonStep(actors, dt, real);
    for (const a of actors) a.draw(g, 31, dt > 0);
    for (const a of actors) a.talk(g, W);
  }
  const cat = seasonal.cat;
  if (cat.canvas.isConnected) {
    const g = cat.canvas.getContext("2d");
    g.clearRect(0, 0, 36, 27);
    seasonStep([cat.actor], dt, real);
    cat.actor.draw(g, 25, false);
    const k = (t * 0.5) % 3;
    if (cat.actor.text) cat.actor.talk(g, 36);
    else if (k > 0.4) Season.words(g, "Z", 4 - Math.floor(k), 9 - Math.floor(k * 2), night ? "#dfe8fb" : "#3a5273");
  }
}

// --- moments -------------------------------------------------------------------------------------------

/** A visitor's check-in is finished: a present opens, and the village hops. */
function seasonGift() {
  if (!seasonOn()) return;
  seasonal.scene.gift();
  seasonal.scene.hop();
}

/** Signed in: the sleigh goes by, once each time the browser is opened. */
function seasonWelcome() {
  applySeason();
  try {
    if (sessionStorage.getItem(SEASON_SLEIGH_KEY)) return;
    if (seasonOn() && seasonal.scene.sleigh()) sessionStorage.setItem(SEASON_SLEIGH_KEY, "1");
  } catch { /* storage blocked: no sleigh, rather than one at every load */ }
}

// Light to dark: the night scene. (showLook says so from applySeason too, which then goes on itself.)
window.addEventListener("lookchange", () => { if (seasonOn()) applySeason(); });
// The day it starts or ends, on a page left open.
setInterval(() => { if (!document.hidden && Season.inSeason(seasonSettings()) !== Boolean(document.documentElement.dataset.season)) applySeason(); }, 5 * 60 * 1000);

// --- each person's switch ---------------------------------------------------------------------------------

/** Turns it on or off for the person signed in, wherever they sign in. */
async function setSeasonWanted(wanted) {
  state.prefs = await api("/api/me/prefs", { method: "PUT", body: { season: wanted } });
  softly(applySeason);
}

/** For the Account page: the switch, or nothing while the look is off for everyone. */
function seasonChoice() {
  const s = seasonSettings();
  if (!s || s.when === "off") return null;
  const input = h("input", { type: "checkbox", id: "season-choice" });
  input.checked = seasonWanted();
  input.addEventListener("change", async () => {
    try {
      await setSeasonWanted(input.checked);
      toast("Saved.");
    } catch (error) {
      input.checked = !input.checked;
      toast(error.message, "error");
    }
  });
  return h("label", { class: "check-row" }, input, h("span", { text: `Show the ${s.name} look` }),
    h("span", { class: "hint", text: `Snow, lights and a few small characters, ${s.when === "on" ? "on now" : `from ${seasonDays(s)}`}. It stays still on a device set to reduce motion.` }));
}

// A way out on every page, without going to look for it.
seasonal.offLink = h("button", { type: "button", class: "link-btn season-off", hidden: true, text: "Turn off the Christmas look", onclick: async () => {
  try {
    await setSeasonWanted(false);
    if ($("season-choice")) $("season-choice").checked = false;
    toast("Turned off for you. It can be turned back on under your account.");
  } catch (error) {
    toast(error.message, "error");
  }
} });
$("footer").append(seasonal.offLink);

// --- Settings > Seasonal look --------------------------------------------------------------------------------

async function settingsSeason(body) {
  const s = await api("/api/settings/season");
  const { form } = settingsForm({
    title: s.name,
    intro: "Snow, lights and a few small characters, for everyone who signs in. Each person can turn it off for themselves, under their account or at the foot of any page.",
    fields: [
      { name: "when", label: "Show it", type: "select", half: true, value: s.when, options: [{ value: "dates", label: `From ${seasonDays(s)}` }, { value: "on", label: "Now, whatever the date" }, { value: "off", label: "Never" }], hint: "It comes and goes by itself, by the date where each person is." },
      { name: "snow", label: "Snow", type: "select", half: true, value: s.snow, options: [{ value: "light", label: "Light" }, { value: "heavy", label: "Heavy" }, { value: "off", label: "None" }], hint: "It falls behind the page, never over it." },
      { name: "characters", label: "The village and its characters", type: "checkbox", value: s.characters, hint: "Santa, an elf, a reindeer and company, along the foot of the page." },
      { name: "lights", label: "Lights under the header", type: "checkbox", value: s.lights, hint: "A string of colored bulbs across the top." },
      { name: "moving", label: "Movement", type: "checkbox", value: s.moving, hint: "Take the tick off for a still picture, over remote desktop for example." },
      { name: "kiosks", label: "The visitor kiosks too", type: "checkbox", value: s.kiosks, hint: "Visitors in the lobby see it. A kiosk picks a change up within ten minutes." }
    ],
    onSave: async (v) => {
      await api("/api/settings/season", { method: "PUT", body: v });
      await reloadConfig();
      applySeason();
      if (v.when !== "off" && !seasonWanted()) return "Saved. You have it turned off for yourself, under your account.";
      return "Saved.";
    }
  });
  body.append(form, seasonCastPanel());
}

/** Everyone in it, to say hello to. They move here whether or not the look is on. */
function seasonCastPanel() {
  const people = Object.values(Season.art().cast).map((a) => {
    const canvas = seasonCanvas("");
    canvas.width = 42;
    canvas.height = 42;
    const actor = new Season.Actor(a.id, Math.round(21 - a.w / 2), 0, 0, { dir: 1, stay: true, gift: a.id === "elf" ? Season.art().gifts[1] : null });
    // The bubble has 42 pixels: each says the shortest thing it knows.
    const says = [...a.say].sort((x, y) => x.length - y.length)[0];
    return { canvas, actor, button: h("button", { type: "button", class: "season-person", onclick: () => actor.poke(says) }, canvas, a.name) };
  });
  const grid = h("div", { class: "season-cast" }, people.map((p) => p.button));
  let last = performance.now();
  const tick = () => {
    if (!grid.isConnected) return;
    const now = performance.now();
    const real = Math.min(0.1, (now - last) / 1000);
    last = now;
    for (const { canvas, actor } of people) {
      const g = canvas.getContext("2d");
      g.clearRect(0, 0, 42, 42);
      seasonStep([actor], reducedMotion() ? 0 : real, real);
      actor.draw(g, 40, false);
      actor.talk(g, 42);
    }
    setTimeout(tick, 50);
  };
  setTimeout(tick, 0);
  return h("div", { class: "panel" }, h("h3", { text: "The characters" }), h("p", { class: "muted", text: "Click one to say hello. They answer wherever they are on the page." }), grid);
}

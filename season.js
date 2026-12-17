/**
 * The seasonal look: Christmas, for everyone, from December 1 to January 2. Settings >
 * Seasonal look says when it shows and what is in it; each person can turn it off for
 * themselves (prefs.js), and the visitor kiosks have a switch of their own.
 *
 * The server only keeps the choices and hands them out, the season's days with them. The page
 * decides whether today is in it (public/season.js), by the date where the person is, so
 * nothing needs to run here on the day it starts or ends.
 */
const SEASON = { id: "christmas", name: "Christmas", from: "12-01", to: "01-02" };
const WHEN = ["off", "dates", "on"];
const SNOW = ["off", "light", "heavy"];
const SWITCHES = ["characters", "lights", "kiosks", "moving"];
const DEFAULTS = { when: "dates", snow: "light", characters: true, lights: true, kiosks: true, moving: true };
const DOC = "season";

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function createSeason({ db }) {
  /** { when, snow, characters, lights, kiosks, moving }. */
  function settings() {
    const stored = db.readDoc(DOC, {}) || {};
    const out = { ...DEFAULTS };
    if (WHEN.includes(stored.when)) out.when = stored.when;
    if (SNOW.includes(stored.snow)) out.snow = stored.snow;
    for (const key of SWITCHES) if (typeof stored[key] === "boolean") out[key] = stored[key];
    return out;
  }

  /** The settings with the season itself (its id, name and days), as the staff pages get them. */
  const get = () => ({ ...SEASON, ...settings() });

  /** The same for a kiosk, or null when kiosks keep their own look. */
  function forKiosk() {
    const s = get();
    return s.kiosks && s.when !== "off" ? s : null;
  }

  /** Saves what is given of the settings; anything else refuses the lot. */
  function save(input = {}) {
    const next = settings();
    if (input.when !== undefined) {
      if (!WHEN.includes(input.when)) throw fail(400, "The look is off, shown in its season, or on now.");
      next.when = input.when;
    }
    if (input.snow !== undefined) {
      if (!SNOW.includes(input.snow)) throw fail(400, "Snow is off, light or heavy.");
      next.snow = input.snow;
    }
    for (const key of SWITCHES) {
      if (input[key] === undefined) continue;
      if (typeof input[key] !== "boolean") throw fail(400, `"${key}" is on or off.`);
      next[key] = input[key];
    }
    db.writeDoc(DOC, next);
    return get();
  }

  return { get, forKiosk, save };
}

module.exports = { createSeason, SEASON };

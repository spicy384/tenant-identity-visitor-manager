/**
 * Each person's own preferences, kept on the server so they follow them to any device: the
 * site they last chose in the header, which site to start at when they sign in (all, the one they
 * last chose, or a site's id), the modules on their dashboard (Home), in order, their appearance
 * (light or dark, or as the device is set), their theme (a named look; themes.js), and whether
 * they see the seasonal look when there is one (season.js; they do until they turn it off).
 *
 * A module is offered only to roles that may see what it shows; one a person can no longer
 * see (their role changed) is left out of what they get back, and refused when saved.
 */

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

const APPEARANCES = ["auto", "light", "dark"];
const STANDARD_THEME = "standard";

function createPrefs({ db, access, themes = { has: (id) => id === STANDARD_THEME } }) {
  const securityOrAdmin = (ctx) => (access.isSecurity(ctx) || ctx.isAdmin) && access.canSeeClearances(ctx);
  const MODULES = {
    badgeNeeded: (ctx) => access.canReadVisitors(ctx) && access.canEditBadges(ctx),
    here: (ctx) => access.canReadVisitors(ctx),
    expected: (ctx) => access.canReadVisitors(ctx),
    review: (ctx) => access.canReadVisitors(ctx),
    badgesOut: (ctx) => access.canReadBadges(ctx),
    temporaryOut: (ctx) => access.canReadBadges(ctx),
    tenants: (ctx) => access.canReadDirectory(ctx),
    clearanceQueue: (ctx) => access.isSecurity(ctx),
    rechecks: securityOrAdmin,
    debriefed: securityOrAdmin,
    validations: securityOrAdmin,
    alarms: (ctx) => access.canReadAlarms(ctx),
    guardReports: (ctx) => access.canReadAlarms(ctx),
    occupancy: (ctx) => access.canReadFacilities(ctx),
    leasesEnding: (ctx) => access.canReadFacilities(ctx) || access.canReadFinance(ctx),
    leaseNotices: (ctx) => access.canReadFacilities(ctx) || access.canReadFinance(ctx),
    roomRentals: (ctx) => access.canReadFacilities(ctx) || access.canReadFinance(ctx),
    insurance: (ctx) => access.canReadFacilities(ctx) || access.canReadFinance(ctx),
    insuranceExpiring: (ctx) => access.canReadFacilities(ctx) || access.canReadFinance(ctx),
    overdueInvoices: (ctx) => access.canReadFinance(ctx)
  };
  // What each role starts with, in order (only the modules it may see are kept). Not badgeNeeded,
  // which anyone may add: the banner on every page has the same names.
  const DEFAULTS = {
    security: ["clearanceQueue", "alarms", "rechecks", "debriefed", "badgesOut", "temporaryOut", "here"],
    responder: ["alarms", "guardReports"],
    admin: ["here", "expected", "rechecks", "badgesOut", "temporaryOut", "tenants", "occupancy", "overdueInvoices", "leasesEnding", "leaseNotices", "roomRentals", "insurance"],
    contracts: ["leaseNotices", "roomRentals", "leasesEnding", "insurance", "tenants", "occupancy"],
    finance: ["overdueInvoices", "leasesEnding", "insurance", "occupancy", "tenants"],
    manager: ["here", "expected", "review", "badgesOut", "temporaryOut", "tenants", "occupancy", "leasesEnding", "leaseNotices", "roomRentals", "insuranceExpiring", "insurance", "overdueInvoices"],
    other: ["here", "expected", "review", "badgesOut", "temporaryOut", "tenants", "occupancy", "leasesEnding", "insurance", "overdueInvoices"]
  };

  const available = (ctx) => Object.keys(MODULES).filter((id) => MODULES[id](ctx));
  // With several roles, each role's starting modules in turn (highest role first), without repeats.
  const defaults = (ctx) => [...new Set((ctx.roles?.length ? ctx.roles : [ctx.role]).flatMap((r) => DEFAULTS[r?.id] || DEFAULTS.other))].filter((id) => MODULES[id](ctx));
  const key = (user) => `prefs.${user.id}`;

  /**
   * What is kept for them. Before there were themes, light or dark was kept as "theme"; one
   * kept that way is their appearance.
   */
  function storedFor(user) {
    const stored = { ...(db.readDoc(key(user), {}) || {}) };
    if (APPEARANCES.includes(stored.theme)) {
      if (stored.appearance === undefined) stored.appearance = stored.theme;
      delete stored.theme;
    }
    return stored;
  }

  /** { site, startSite, dashboard (the modules they see, in order), appearance, theme, season, available, defaults }. */
  function get(user, ctx) {
    const stored = storedFor(user);
    const allowed = new Set(available(ctx));
    const site = stored.site && (!ctx.sites || ctx.sites.has(Number(stored.site))) ? Number(stored.site) : null;
    const dashboard = Array.isArray(stored.dashboard) ? stored.dashboard.filter((id) => allowed.has(id)) : defaults(ctx);
    const appearance = APPEARANCES.includes(stored.appearance) ? stored.appearance : "auto";
    // A theme that is no longer there goes back to the standard look.
    const theme = typeof stored.theme === "string" && themes.has(stored.theme) ? stored.theme : STANDARD_THEME;
    // A site they can no longer see goes back to all of theirs.
    const startSite = stored.startSite === "last" || (Number.isInteger(stored.startSite) && (!ctx.sites || ctx.sites.has(stored.startSite))) ? stored.startSite : "all";
    return { site, startSite, dashboard, appearance, theme, season: stored.season !== false, available: [...allowed], defaults: defaults(ctx) };
  }

  /** Saves what is given: site (a site id, or null for all their sites), startSite (all, last or a site id), dashboard (module ids, or null for the defaults), appearance (auto, light or dark), theme (a theme's id) and season (whether they see the seasonal look). */
  function save(user, ctx, patch = {}, { siteExists = () => true } = {}) {
    const next = storedFor(user);
    if (patch.site !== undefined) {
      if (patch.site === null || patch.site === "") next.site = null;
      else {
        const id = Number(patch.site);
        if (!Number.isInteger(id) || !siteExists(id)) throw fail(400, "No such site.");
        if (ctx.sites && !ctx.sites.has(id)) throw fail(403, "This account can't see that site.");
        next.site = id;
      }
    }
    if (patch.startSite !== undefined) {
      if (patch.startSite === "all" || patch.startSite === "last") next.startSite = patch.startSite;
      else {
        const id = Number(patch.startSite);
        if (!Number.isInteger(id) || id <= 0 || !siteExists(id)) throw fail(400, "Start at all sites, the last one chosen, or a site.");
        if (ctx.sites && !ctx.sites.has(id)) throw fail(403, "This account can't see that site.");
        next.startSite = id;
      }
    }
    if (patch.appearance !== undefined) {
      if (!APPEARANCES.includes(patch.appearance)) throw fail(400, "The appearance is auto, light or dark.");
      next.appearance = patch.appearance;
    }
    if (patch.theme !== undefined) {
      if (typeof patch.theme !== "string" || !themes.has(patch.theme)) throw fail(400, "There is no such theme.");
      next.theme = patch.theme;
    }
    if (patch.season !== undefined) {
      if (typeof patch.season !== "boolean") throw fail(400, "The seasonal look is on or off.");
      next.season = patch.season;
    }
    if (patch.dashboard !== undefined) {
      if (patch.dashboard === null) delete next.dashboard;
      else {
        if (!Array.isArray(patch.dashboard) || patch.dashboard.length > 20) throw fail(400, "A dashboard is a list of modules.");
        const allowed = new Set(available(ctx));
        const list = [...new Set(patch.dashboard.map(String))];
        const refused = list.filter((id) => !allowed.has(id));
        if (refused.length) throw fail(403, `Not available to this account: ${refused.join(", ")}.`);
        next.dashboard = list;
      }
    }
    db.writeDoc(key(user), next);
    return get(user, ctx);
  }

  return { get, save, modules: Object.keys(MODULES) };
}

module.exports = { createPrefs };

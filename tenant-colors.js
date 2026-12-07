/**
 * A color for each company with a room on a floor, for the plan colored by tenant: on screen
 * (GET /api/floors/:id) and in the layout's PDF (floor-pdf.js), from the one place so the two
 * agree.
 *
 * A company has the color chosen for it (companies.plan_color), when one was. Otherwise its
 * color comes from its id, so it has the same one on every floor and from one day to the next.
 * Two companies on a floor whose ids ask for the same color: the one added first keeps it and
 * the other takes the next color free; a color chosen for a company is not given out to
 * another on its floor. A floor with more companies than colors has colors twice; the names
 * over the rooms still tell them apart.
 */

// In an order that keeps one color unlike the next: companies added one after another get neighbors.
const PALETTE = [
  "#2563eb", "#dc2626", "#059669", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#65a30d", "#9a3412",
  "#4338ca", "#0d9488", "#c026d3", "#ca8a04", "#166534", "#f97316", "#9f1239", "#4ade80", "#f472b6"
];
// A room more than one company has, and a room nobody has.
const SEVERAL = "#475569";
const NONE = "#94a3b8";
const COLOR_RE = /^#[0-9a-f]{6}$/i;

// A company deleted since goes by the name it had.
const keyOf = (a) => (a.companyId ? `c${a.companyId}` : `n${String(a.companyName || "").trim().toLowerCase()}`);

function wanted(tenant) {
  if (tenant.companyId) return tenant.companyId % PALETTE.length;
  let sum = 0;
  for (const ch of tenant.key) sum = (sum * 31 + ch.charCodeAt(0)) % 9973;
  return sum % PALETTE.length;
}

/** The companies that have a room today, each once. */
const tenantsOf = (o) => {
  const seen = new Map();
  for (const a of o.holders || []) if (a.companyName && !seen.has(keyOf(a))) seen.set(keyOf(a), { key: keyOf(a), companyId: a.companyId || null, name: a.companyName, chosen: COLOR_RE.test(a.companyColor || "") ? a.companyColor.toLowerCase() : null });
  return [...seen.values()];
};

/**
 * The colors of `offices` (rooms as facilities.listOffices gives them) by who has each today.
 * `floor` is every room of their floor, when `offices` is only some of them: the colors are
 * given out over the whole floor, so a part of it is colored as the whole is.
 * Returns { tenants: [{ companyId, name, color, chosen, rooms }] by name (those with a room to themselves, and how many),
 * several: { color, rooms } (rooms more than one company has), none: { color, rooms },
 * rooms: { [office id]: color } for the rooms somebody has }.
 */
function tenantColors(offices, floor = offices) {
  const all = new Map();
  for (const o of floor) for (const t of tenantsOf(o)) if (!all.has(t.key)) all.set(t.key, t);
  const order = [...all.values()].sort((a, b) => (a.companyId || Infinity) - (b.companyId || Infinity) || a.key.localeCompare(b.key));
  const taken = new Set();
  for (const tenant of order.filter((t) => t.chosen)) {
    tenant.color = tenant.chosen;
    if (PALETTE.includes(tenant.chosen)) taken.add(PALETTE.indexOf(tenant.chosen));
  }
  for (const tenant of order.filter((t) => !t.chosen)) {
    let i = wanted(tenant);
    for (let tries = 0; tries < PALETTE.length && taken.has(i); tries += 1) i = (i + 1) % PALETTE.length;
    if (taken.has(i)) i = wanted(tenant);
    taken.add(i);
    tenant.color = PALETTE[i];
  }

  const rooms = {};
  const counts = new Map();
  let several = 0;
  let none = 0;
  for (const o of offices) {
    const here = tenantsOf(o);
    if (!here.length) { none += 1; continue; }
    if (here.length > 1) { several += 1; rooms[o.id] = SEVERAL; continue; }
    rooms[o.id] = all.get(here[0].key).color;
    counts.set(here[0].key, (counts.get(here[0].key) || 0) + 1);
  }
  // The key has those with a room of their own: a company with only a share of one is under "several".
  const tenants = order.filter((t) => counts.has(t.key))
    .map((t) => ({ companyId: t.companyId, name: t.name, color: t.color, chosen: Boolean(t.chosen), rooms: counts.get(t.key) }))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  return { tenants, several: { color: SEVERAL, rooms: several }, none: { color: NONE, rooms: none }, rooms };
}

module.exports = { tenantColors, PALETTE };

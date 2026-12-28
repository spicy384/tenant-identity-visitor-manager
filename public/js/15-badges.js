// 15-badges.js: the Badges page, a badge's dialog (details, holder, history), giving out
// and taking back badges, the badge section on person and visitor dialogs, and
// Settings > Badges and clearances.

const BADGES_PAGE = 200;
// picked: badges chosen to change several at once (Security; 21-bulk.js), id -> the badge as listed.
const badgesView = { offset: 0, picked: new Map() };
const BADGE_TYPE_LABELS = { personnel: "Personnel", tenant: "Tenant", visitor: "Visitor" };
const BADGE_STATUS_LABELS = { active: "Active", lost: "Lost", retired: "Retired" };
let clearanceCache = null;

async function clearanceInfo(fresh = false) {
  if (!clearanceCache || fresh) clearanceCache = await api("/api/clearance");
  return clearanceCache;
}

/** A badge's clearance level: its name, or for those who don't see names Cleared; else Uncleared. */
function badgeLevelText(b) {
  return b.clearanceLevelName || (b.cleared ? "Cleared" : "Uncleared");
}

/** "Reserved for Tom Tech" beside a badge on offer that is kept for other visitors, else null. */
const reservedTag = (b) => {
  const who = Array.isArray(b.reservedFor) ? b.reservedFor.map((x) => x.name).join(", ") : b.reservedFor;
  return who ? h("span", { class: "badge warn", text: `Reserved for ${who}` }) : null;
};

/** A badge template image from its ref (the server never says which level it is): small, or large. */
function templateImg(ref, { large = false, alt = "Badge image" } = {}) {
  return ref ? h("img", { class: large ? "badge-template-large" : "badge-thumb", src: `/api/badge-templates/${encodeURIComponent(ref)}/image`, alt, loading: "lazy" }) : null;
}

/** A badge to look at: the blank template uploaded for its kind and level, and its number beside it (or under it). With no template, the number alone. */
function badgeTag(b, { under = false } = {}) {
  return h("span", { class: `badge-tag${under ? " under" : ""}` }, templateImg(b.template, { alt: "" }), h("span", { text: b.label ?? b.number }));
}

/** The template kind for a badge type: visitor badges have their own image, the rest the tenant one. */
const templateKind = (type) => (type === "visitor" ? "visitor" : "tenant");

/**
 * Badges on offer as a list to pick from, each with its image, the one matching
 * `suggested` first. With `allowNone`, "No badge" is the first choice. With `filterable`, a
 * box above the list narrows it to the badges whose number has what is typed, choosing the one
 * that matches exactly, else the first left. With `chooseFirst` off nothing is chosen until
 * the person picks one (typing chooses only an exact match, or the one badge left), for when
 * the choice must be the badge in their hand. onChange() runs whenever the choice may have
 * changed. A badge with `unavailable` (why it can't be given: "With Jane Doe", "Lost") is
 * listed with that beside it and can't be chosen. Returns { node, value() (badge id or ""),
 * chosen() (the badge or null), filter (that box, or null) }.
 */
function badgePicker(list, { suggested = null, allowNone = false, label = "Badge to give", showType = false, filterable = false, chooseFirst = true, onChange = () => {}, noMatch = "No badge matches that number." } = {}) {
  const name = `badge-pick-${Math.random().toString(36).slice(2, 8)}`;
  const ordered = [...list].sort((a, b) => Number(b.template === suggested && Boolean(suggested)) - Number(a.template === suggested && Boolean(suggested)));
  const row = (value, children, checked, off = false) => {
    const input = h("input", { type: "radio", name, value });
    input.checked = checked;
    input.disabled = off;
    return h("label", { class: `badge-pick-row${off ? " is-unavailable" : ""}` }, input, children);
  };
  // The first that can be given: the one chosen to start with, when one is.
  const firstFree = ordered.findIndex((b) => !b.unavailable);
  const node = h("div", { class: "badge-pick-list", role: "radiogroup", "aria-label": label },
    allowNone ? row("", h("span", { text: "No badge" }), true) : null,
    ordered.map((b, i) => row(String(b.id), [
      templateImg(b.template) || h("span", { class: "badge-thumb empty", title: "No image for this badge yet" }),
      h("span", { class: "mono", text: b.label }),
      h("span", { class: "muted small-text", text: [showType ? BADGE_TYPE_LABELS[b.type] : null, badgeLevelText(b), multiSite() ? badgeSitesText(b) : null].filter(Boolean).join(" · ") }),
      b.unavailable ? h("span", { class: "badge muted", text: b.unavailable }) : reservedTag(b)
    ].filter(Boolean), chooseFirst && !allowNone && i === firstFree, Boolean(b.unavailable))));
  const value = () => node.querySelector("input:checked")?.value || "";
  const chosen = () => list.find((b) => String(b.id) === value()) || null;
  node.addEventListener("change", () => onChange());
  if (!filterable) return { node, value, chosen, filter: null };
  // "101 4000 1", "101-40001" and "40001" all find 101-40001.
  const plain = (t) => String(t ?? "").toLowerCase().replace(/[\s-]+/g, "");
  const filter = h("input", { type: "search", placeholder: "Type a badge number to find it", autocomplete: "off", "aria-label": "Find a badge by number" });
  const none = h("p", { class: "muted small-text", text: noMatch, hidden: true });
  filter.addEventListener("input", () => {
    const q = plain(filter.value);
    let first = null;
    let exact = null;
    let left = 0;
    for (const r of node.querySelectorAll(".badge-pick-row")) {
      const b = list.find((x) => String(x.id) === r.querySelector("input").value);
      const names = b ? [plain(b.label), plain(b.number)] : [];
      r.hidden = Boolean(q) && !names.some((n) => n.includes(q));
      // One that can't be given is shown when it matches, but never chosen.
      if (!r.hidden && b && !b.unavailable) {
        left += 1;
        first ??= r;
        if (names.includes(q)) exact ??= r;
      }
    }
    // Chosen for them: the exact match; else the first left, or (with nothing chosen for them) the only one left.
    const pick = exact || (chooseFirst || (q && left === 1) ? first : null);
    const checked = node.querySelector("input:checked");
    const gone = Boolean(checked && checked.closest(".badge-pick-row").hidden);
    if (pick && (exact || !checked || gone)) pick.querySelector("input").checked = true;
    else if (gone) checked.checked = false;
    none.hidden = Boolean(first);
    onChange();
  });
  return { node: h("div", { class: "stack badge-pick-find" }, filter, node, none), value, chosen, filter };
}

/**
 * Badges to pick one from by its number, as a grid: each one's picture with the number under
 * it, those that can be given first, then the rest dimmed with why not (their `unavailable`).
 * The box above narrows it to the numbers that have what is typed. Nothing is chosen for the
 * person: they click the badge in their hand, or type (or scan) its number, which picks the one
 * it names, or the only one left. In the grid the arrow keys move between badges.
 * at: where they are, for the count ("Harbor Point"). onChange() runs whenever the choice or
 * what is typed may have changed. Returns { node, box (the number box), typed(), chosen()
 * (the badge or null), left() (how many free ones what is typed leaves), gone() (the badge
 * that can't be given whose number was typed, or null) }.
 */
function badgeGrid(list, { label = "Badges", at = null, onChange = () => {} } = {}) {
  const plain = (t) => String(t ?? "").toLowerCase().replace(/[\s-]+/g, "");
  const byNumber = (a, b) => String(a.label).localeCompare(String(b.label), undefined, { numeric: true });
  const free = list.filter((b) => !b.unavailable).sort(byNumber);
  const out = list.filter((b) => b.unavailable).sort(byNumber);
  let chosen = null;
  // Picked by typing: let go of again when what is typed no longer names it.
  let byTyping = false;
  // Not told of the first drawing: whoever asked for the grid doesn't have it yet.
  let ready = false;
  const changed = () => { if (ready) onChange(); };
  const about = (b) => [badgeLevelText(b), multiSite() ? badgeSitesText(b) : null].filter(Boolean).join(" · ");
  const buttons = free.map((b) => h("button", { type: "button", "aria-pressed": "false", tabindex: "-1", title: about(b) || null, onclick: () => choose(chosen === b ? null : b) }, badgeTag(b, { under: true }), reservedTag(b)));
  const offs = out.map((b) => h("div", { class: "badge-off" }, badgeTag(b, { under: true }), h("span", { text: b.unavailable })));
  const grid = h("div", { class: "badge-grid", role: "group", "aria-label": label }, buttons, offs);
  const box = h("input", { type: "search", placeholder: "Type or scan a badge number", autocomplete: "off", "aria-label": "Badge number" });
  const count = h("p", { class: "muted small-text", role: "status" });
  const none = h("p", { class: "muted small-text", role: "status", hidden: true });
  const typed = () => box.value.trim();
  const names = (b) => [plain(b.label), plain(b.number)];
  const has = (b) => !typed() || names(b).some((n) => n.includes(plain(typed())));
  const left = () => free.filter(has).length;
  const gone = () => (typed() ? out.find((b) => names(b).includes(plain(typed()))) || null : null);
  const shown = () => buttons.filter((b) => !b.hidden);
  // One stop for the Tab key: the badge chosen, else the first shown.
  const oneStop = () => {
    const stop = buttons[free.indexOf(chosen)] || shown()[0];
    for (const b of buttons) b.tabIndex = b === stop ? 0 : -1;
  };
  function choose(b, { typing = false } = {}) {
    chosen = b;
    byTyping = Boolean(b) && typing;
    buttons.forEach((x, i) => x.setAttribute("aria-pressed", String(free[i] === b)));
    oneStop();
    changed();
  }
  function narrow() {
    const q = plain(typed());
    buttons.forEach((b, i) => { b.hidden = !has(free[i]); });
    offs.forEach((b, i) => { b.hidden = !has(out[i]); });
    const n = left();
    count.textContent = !free.length ? "" : q ? `${n} of ${free.length} free ${free.length === 1 ? "badge matches" : "badges match"}`
      : `${free.length} free${out.length ? ` of ${list.length}` : ""}${at ? ` at ${at}` : ""}`;
    const off = gone();
    none.textContent = off ? `${off.label} can't be given: ${off.unavailable.replace(/^(With|They|Lost|Retired|Expired|Not)/, (w) => w.toLowerCase())}.`
      : "None of the free badges has that number. You can still give it as typed; it is checked then.";
    none.hidden = !q || (n > 0 && !off) || !list.length;
    grid.hidden = !list.length || (Boolean(q) && !n && !offs.some((b) => !b.hidden));
    const exact = q ? free.find((b) => names(b).includes(q)) || (n === 1 ? free.find(has) : null) : null;
    if (exact) choose(exact, { typing: true });
    else if (chosen && (byTyping || !has(chosen))) choose(null);
    else { oneStop(); changed(); }
  }
  box.addEventListener("input", narrow);
  grid.addEventListener("keydown", (e) => {
    const all = shown();
    const i = all.indexOf(e.target.closest("button"));
    if (i < 0) return;
    const across = all.filter((b) => b.offsetTop === all[0].offsetTop).length;
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + across, ArrowUp: i - across, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (!all[to]) return;
    for (const b of all) b.tabIndex = b === all[to] ? 0 : -1;
    all[to].focus();
  });
  narrow();
  ready = true;
  return { node: h("div", {}, h("div", { class: "badge-choose-find" }, box, count), grid, none), box, typed, chosen: () => chosen, left, gone };
}

/**
 * The kind of badge to hand someone, as a large image with what it is under it. There is
 * always something to see: with no image set for that kind yet, a blank badge that says so.
 */
function badgeKindFigure(ref, caption) {
  return h("figure", { class: "badge-suggest" },
    templateImg(ref, { large: true, alt: caption })
      || h("div", { class: "badge-template-large empty", role: "img", "aria-label": `${caption}: no image set yet` }, h("span", { text: `No image is set for this badge yet${isAdmin() ? ". Add one under Settings > Badges and clearances." : "."}` })),
    h("figcaption", { class: "small-text", text: caption }));
}

/** The large image of the badge to hand over, when the server has one for them. */
function suggestedBadge(ref) {
  return ref ? h("figure", { class: "badge-suggest" }, templateImg(ref, { large: true, alt: "The badge to give them" }), h("figcaption", { class: "small-text", text: "Give them this badge" })) : null;
}

/**
 * For staff who don't see clearance level names: a badge's level, chosen by the badge's image,
 * or Uncleared. `current`: the badge's image ref, "" when it is Uncleared, null for a new one
 * (Uncleared to start with). Returns { node, setKind(kind), value() (template ref, "" for
 * Uncleared), changed() }.
 */
function templatePicker(templates, { kind = "tenant", current = null } = {}) {
  const name = `template-pick-${Math.random().toString(36).slice(2, 8)}`;
  const grid = h("div", { class: "template-picker" });
  const note = h("span", { class: "hint" });
  const node = h("div", { class: "full-row template-field" }, h("span", { class: "label", text: "Clearance level, by the badge's image" }), grid, note);
  current ??= "";
  let chosen = current;
  function render() {
    const list = templates.filter((t) => t.cleared && t.kind === kind);
    const plain = templates.find((t) => !t.cleared && t.kind === kind);
    if (chosen !== "" && !list.some((t) => t.ref === chosen)) chosen = "";
    const choice = (value, content) => {
      const input = h("input", { type: "radio", name, value });
      input.checked = value === chosen;
      input.addEventListener("change", () => { chosen = value; });
      return h("label", { class: "template-choice" }, input, content);
    };
    grid.replaceChildren(
      choice("", h("span", { class: "stack" }, plain ? templateImg(plain.ref, { alt: "Uncleared badge" }) : null, h("span", { class: "small-text", text: "Uncleared" }))),
      ...list.map((t, i) => choice(t.ref, templateImg(t.ref, { alt: `Cleared badge, choice ${i + 1}` }))));
    note.textContent = list.length
      ? "Uncleared, or the image the badge matches. Only someone whose clearance covers a cleared badge can be given it."
      : "There are no images of cleared badges yet, so it can only be Uncleared; an administrator adds them under Settings > Badges and clearances.";
  }
  render();
  return { node, setKind: (k) => { kind = k; render(); }, value: () => chosen, changed: () => chosen !== current };
}

/** Where a badge is valid: its sites, or every site. */
function badgeSitesText(b) {
  return b.sites && b.sites.length ? b.sites.map((s) => s.name).join(", ") : "Every site";
}

function badgeStateBadge(b) {
  if (b.status !== "active") return h("span", { class: `badge ${b.status === "lost" ? "bad" : "muted"}`, text: BADGE_STATUS_LABELS[b.status] });
  if (b.holder?.overdue) return h("span", { class: "badge bad", text: "Overdue" });
  // In stock but past its date: it can't be given out.
  if (!b.holder && b.expired) return h("span", { class: "badge bad", text: "Expired" });
  return b.holder ? h("span", { class: "badge warn", text: b.holder.temporary ? "Temporary" : "Assigned" }) : h("span", { class: "badge ok", text: "Available" });
}

/** Days from today to a YYYY-MM-DD date (negative once it has passed). */
function daysUntil(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date();
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(t.getFullYear(), t.getMonth(), t.getDate())) / DAY_MS);
}

/** A badge's expiry: its date, marked Expired, or how soon when within 30 days. */
function badgeExpiryCell(b) {
  if (!b.expiresOn) return "";
  const days = daysUntil(b.expiresOn);
  const soon = days < 0 || b.expired ? h("span", { class: "badge bad", text: "Expired" })
    : days <= 30 ? h("span", { class: "badge warn", text: days === 0 ? "Last day" : `${days} ${days === 1 ? "day" : "days"} left` }) : null;
  return [h("span", { class: "nowrap", text: dateText(b.expiresOn) }), soon];
}

/** "Lent for the day, in place of P-001, due back today 11:59 PM" for a badge lent for the day. */
function temporaryText(a) {
  if (!a?.temporary) return "";
  return `Temporary${a.eventTitle ? `, for ${a.eventTitle}` : ""}${a.replacesNumber ? `, in place of ${a.replacesNumber}` : ""}, due back ${fmtDateTime(a.dueAt - 60000)}`;
}

/** Who may lend badges for the day from anywhere: those who give badges out and can find people. */
const canLendBadges = () => canEditBadges() && canReadDirectory();

/**
 * Lending a badge for the day to someone who forgot theirs, from anywhere: find them, pick a
 * badge (a visitor badge, or one Security marked temporary), and it is due back at midnight.
 * The badges out for the day are listed underneath, to take back. Resolves true if anything changed.
 */
async function lendBadgeDialog() {
  let changed = false;
  const search = h("input", { type: "search", placeholder: "Name or company", autocomplete: "off", "aria-label": "Who forgot their badge?" });
  const results = h("div", { class: "dash-list" });
  const chosen = h("div", { class: "stack" });
  const out = h("div", { class: "stack" });
  const body = h("div", { class: "stack" },
    h("label", {}, h("span", { text: "Who forgot their badge?" }), search),
    results, chosen, out);

  async function find() {
    const q = search.value.trim();
    chosen.replaceChildren();
    if (!q) { results.replaceChildren(); return; }
    try {
      const { people } = await api(`/api/people?${new URLSearchParams({ q, limit: "8" })}`);
      results.replaceChildren(...(people.length ? people.map((p) => h("button", { type: "button", class: "dash-row dash-add-row", onclick: () => choose(p) },
        h("span", { class: "dash-row-main" }, h("span", { class: "dash-row-title", text: personName(p) }), h("span", { class: "muted small-text", text: [p.companyName, p.jobTitle].filter(Boolean).join(" · ") }))))
        : [h("p", { class: "muted small-text", text: "Nobody by that name." })]));
    } catch (error) {
      results.replaceChildren(h("p", { class: "message error", text: error.message }));
    }
  }

  async function choose(p) {
    results.replaceChildren();
    search.value = personName(p);
    chosen.replaceChildren(h("p", { class: "muted", text: "Loading…" }));
    let data;
    try {
      data = await api(`/api/badge-holders/person/${p.id}`);
    } catch (error) {
      chosen.replaceChildren(h("p", { class: "message error", text: error.message }));
      return;
    }
    const own = data.current.filter((a) => !a.temporary);
    const onLoan = data.current.find((a) => a.temporary);
    const head = h("div", {}, h("strong", { text: personName(p) }), p.companyName ? h("span", { class: "muted", text: ` · ${p.companyName}` }) : null,
      h("div", { class: "muted small-text", text: own.length ? `Their badge: ${own.map((a) => a.badgeLabel).join(", ")}` : "No badge of their own on record." }));
    if (onLoan) {
      chosen.replaceChildren(head, h("p", { class: "message", text: `They already have badge ${onLoan.badgeLabel}. ${temporaryText(onLoan)}.` }),
        h("div", { class: "btn-row" }, h("button", { type: "button", class: "secondary small", text: `Take back ${onLoan.badgeLabel}`, onclick: async () => {
          if (await takeBackBadge(onLoan.badgeId, onLoan.badgeLabel, onLoan.holderName)) { changed = true; choose(p); showOut(); }
        } })));
      return;
    }
    if (!data.temporary.length) {
      chosen.replaceChildren(head, h("p", { class: "muted small-text", text: "No badge is free to assign them for the day: a free visitor badge, or one Security marked temporary, that they may hold." }));
      return;
    }
    const pick = badgePicker(data.temporary, { label: "Temporary badge", showType: true, filterable: true });
    const forWhich = own.length > 1 ? h("select", { "aria-label": "In place of" }, own.map((a) => h("option", { value: String(a.badgeId), text: `in place of ${a.badgeLabel}` }))) : null;
    const lend = h("button", { type: "button", class: "primary", text: "Assign until midnight", onclick: async () => {
      const b = pick.chosen();
      if (!b) return;
      lend.disabled = true;
      try {
        const r = await giveBadge(b.id, { kind: "person", holderId: p.id, ...(own.length ? { replacesBadgeId: forWhich ? Number(forWhich.value) : own[0].badgeId } : {}) });
        if (!r) return;
        changed = true;
        toast(`Badge ${r.badge.label} assigned to ${personName(p)} until midnight.`);
        // Ready for the next person.
        search.value = "";
        chosen.replaceChildren();
        search.focus();
        showOut();
      } catch (error) {
        toast(error.message, "error");
        lend.disabled = false;
      }
    } });
    // Typing a number narrows the list; Enter assigns the badge chosen.
    pick.filter.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); lend.click(); } });
    chosen.replaceChildren(head, h("span", { class: "label", text: "Temporary badge" }), pick.node, h("div", { class: "btn-row" }, forWhich, lend));
    pick.filter.focus();
  }

  async function showOut() {
    try {
      const { badges } = await api(`/api/badges?${new URLSearchParams({ state: "temporary", limit: "50", ...siteQuery() })}`);
      out.replaceChildren(h("h4", { text: badges.length ? `Temporary badges out (${badges.length})` : "Temporary badges out" }),
        badges.length ? h("ul", { class: "plain-list" }, badges.map((b) => h("li", { class: "row-between" },
          h("span", {}, h("a", { href: `#badge/${b.id}`, class: "mono", text: b.label }), h("span", { text: ` ${b.holder.name}` }), b.holder.company ? h("span", { class: "muted small-text", text: ` · ${b.holder.company}` }) : null,
            h("div", { class: `small-text ${b.holder.overdue ? "bad-text" : "muted"}`, text: `${temporaryText(b.holder)}${b.holder.overdue ? " (overdue)" : ""}` })),
          h("button", { type: "button", class: "link-btn", text: "Take back", onclick: async () => { if (await takeBackBadge(b.id, b.label, b.holder.name)) { changed = true; showOut(); } } }))))
          : h("p", { class: "muted small-text", text: "No temporary badge is out." }));
    } catch (error) {
      out.replaceChildren(h("p", { class: "message error", text: error.message }));
    }
  }

  search.addEventListener("input", debounce(find, 250));
  showOut();
  await openDialog({ title: "Assign Temporary Badge", body, onOpen: () => search.focus() });
  return changed;
}

async function loadBadges() {
  const table = $("badges-table");
  showFilterCounts();
  const picking = canManageBadges();
  const all = h("input", { type: "checkbox", "aria-label": "Choose every badge on this page" });
  const q = $("badges-search").value.trim();
  let data;
  try {
    data = await api(`/api/badges?${new URLSearchParams({ limit: String(BADGES_PAGE), offset: String(badgesView.offset), ...(q ? { q } : {}), ...($("badges-type").value ? { type: $("badges-type").value } : {}), ...($("badges-state").value ? { state: $("badges-state").value } : {}), ...siteQuery() })}`);
  } catch (error) {
    clear(table.tBodies[0]).append(emptyRow(1, error.message));
    return;
  }
  // Facility codes only where some badge has one.
  const codes = data.badges.some((b) => b.facilityCode);
  const head = ["Badge", ...(codes ? ["Facility code"] : []), "Type", "Clearance level", ...(multiSite() ? ["Valid at"] : []), "Expires", "Status", "Held by", "Since"];
  table.tHead.replaceChildren(h("tr", {}, picking ? h("th", { class: "pick-cell" }, all) : null, headCells(head)));
  if (picking) head.push("");
  const boxes = [];
  const rows = data.badges.map((b) => {
    const box = picking ? h("input", { type: "checkbox", "aria-label": `Choose badge ${b.label}` }) : null;
    const row = h("tr", { class: `clickable${b.status !== "active" ? " inactive" : ""}${badgesView.picked.has(b.id) ? " is-picked" : ""}` },
      picking ? h("td", { class: "pick-cell", onclick: (e) => e.stopPropagation() }, box) : null,
      h("td", {}, h("a", { class: "badge-link", href: `#badge/${b.id}`, onclick: (e) => e.stopPropagation() }, badgeTag({ ...b, label: b.number })), b.temporary ? h("span", { class: "badge muted", text: "Temporary" }) : null),
      codes ? h("td", { text: b.facilityCode || "" }) : null,
      h("td", { text: BADGE_TYPE_LABELS[b.type] }),
      h("td", { text: badgeLevelText(b) }),
      multiSite() ? h("td", { class: "small-text", text: badgeSitesText(b) }) : null,
      h("td", { class: "small-text" }, badgeExpiryCell(b)),
      h("td", {}, badgeStateBadge(b)),
      h("td", {}, b.holder ? [h("span", { text: b.holder.name }), b.holder.company ? h("div", { class: "muted small-text", text: b.holder.company }) : null, b.holder.temporary ? h("div", { class: `small-text ${b.holder.overdue ? "bad-text" : "muted"}`, text: temporaryText(b.holder) }) : null] : ""),
      h("td", { class: "small-text nowrap", text: b.holder ? fmtDateTime(b.holder.assignedAt) : "" }));
    row.addEventListener("click", () => { location.hash = `#badge/${b.id}`; });
    if (box) {
      box.checked = badgesView.picked.has(b.id);
      box.addEventListener("change", () => {
        if (box.checked) badgesView.picked.set(b.id, b);
        else badgesView.picked.delete(b.id);
        row.classList.toggle("is-picked", box.checked);
        all.checked = boxes.every((x) => x.box.checked);
        renderBadgeActions();
      });
      boxes.push({ box, b });
    }
    return row;
  });
  all.checked = boxes.length > 0 && boxes.every((x) => x.box.checked);
  all.addEventListener("change", () => {
    for (const x of boxes) if (x.box.checked !== all.checked) { x.box.checked = all.checked; x.box.dispatchEvent(new Event("change")); }
  });
  renderBadgeActions();
  clear(table.tBodies[0]).append(...(rows.length ? rows : [emptyRow(head.length, q || $("badges-state").value || $("badges-type").value ? "No badges match." : "No badges yet. Add one, or a range of them.")]));
  const from = data.total ? badgesView.offset + 1 : 0;
  const filtered = Boolean(q || $("badges-state").value);
  const base = { ...($("badges-type").value ? { type: $("badges-type").value } : {}), ...siteQuery() };
  // How many there are, and how many of them are out (its own question: the page is only some of them).
  if (filtered) setTitleNote("badges-note", `${data.total} found`);
  else api(`/api/badges?${new URLSearchParams({ ...base, state: "assigned", limit: "1" })}`)
    .then((out) => setTitleNote("badges-note", data.total ? `${countText(data.total, "badge")}, ${out.total} out` : ""))
    .catch(() => setTitleNote("badges-note", countText(data.total, "badge")));
  $("badges-page").textContent = `${from}-${badgesView.offset + data.badges.length} of ${data.total}`;
  $("badges-prev").disabled = badgesView.offset === 0;
  $("badges-next").disabled = badgesView.offset + BADGES_PAGE >= data.total;
}

const reloadBadges = debounce(() => { badgesView.offset = 0; loadBadges(); }, 250);
$("badges-search").addEventListener("input", reloadBadges);
$("badges-type").addEventListener("change", reloadBadges);
$("badges-state").addEventListener("change", reloadBadges);
$("badges-prev").addEventListener("click", () => { badgesView.offset = Math.max(0, badgesView.offset - BADGES_PAGE); loadBadges(); });
$("badges-next").addEventListener("click", () => { badgesView.offset += BADGES_PAGE; loadBadges(); });

// --- adding and editing ---------------------------------------------------------------------

/**
 * The type, clearance level and site fields. Staff who see clearance levels choose a level by
 * name (Uncleared, the lowest, for none); the rest by the badge's image. Returns
 * { fields, body(values) }: body() gives the request's type, level, sites and temporary flag.
 */
async function badgeKindFields(badge = null) {
  const info = await clearanceInfo(true);
  const byImage = canSeeClearances() ? null : templatePicker((await api("/api/badge-templates")).templates, { kind: templateKind(badge?.type || "tenant"), current: badge ? (badge.cleared ? badge.template : "") : null });
  const mine = state.config.sites.map((s) => s.id);
  // A limited account starts with its own sites ticked: it can't make a badge valid everywhere.
  const current = badge ? (badge.sites.length ? badge.sites.map((s) => s.id).filter((id) => mine.includes(id)) : null) : (state.config.access.sitesLimited ? mine : null);
  const sitesPicker = multiSite() || state.config.access.sitesLimited ? siteLimitPicker(current) : null;
  if (sitesPicker) sitesPicker.node.querySelector(".label").textContent = "Valid at";
  const fields = [
    { name: "type", label: "Type", type: "select", half: true, value: badge?.type || "tenant", options: info.badgeTypes, hint: "Personnel badges go to building staff, tenant badges to tenants' people, visitor badges to visitors.",
      onChange: (input) => { if (byImage) byImage.setKind(templateKind(input.value)); } },
    byImage
      ? { node: byImage.node }
      : { name: "clearanceLevelId", label: "Clearance level", type: "select", half: true, value: String(badge?.clearanceLevelId || ""), options: [{ value: "", label: info.uncleared }, ...info.levels.map((l) => ({ value: String(l.id), label: l.name }))], hint: "Anyone of the right type may hold an Uncleared badge; a higher level only someone whose clearance covers it." },
    ...(sitesPicker ? [{ node: sitesPicker.node }] : []),
    { name: "expiresOn", label: "Expires (optional)", type: "date", half: true, value: badge?.expiresOn || "", hint: "Good through this day; after it the badge can't be given out. Security sees it coming under Re-checks and expiry." },
    { name: "temporary", label: "Temporary badge: lent for the day to someone who forgot theirs", type: "checkbox", value: Boolean(badge?.temporary), hint: "Kept for lending only, and due back by midnight. Visitor badges can be lent to tenants for the day too, without this." }
  ];
  // Custom badge fields (Settings > Fields), as the role sees them.
  const custom = recordForm((state.schema.badge || []).filter((f) => !f.builtIn), badge);
  if (custom.fields.length) fields.push({ type: "heading", label: "More about the badge" }, ...custom.fields);
  // A level picked by image goes as its template ref, and only when it is new or changed.
  const level = (v) => {
    if (!byImage) return { clearanceLevelId: v.clearanceLevelId ? Number(v.clearanceLevelId) : null };
    return !badge || byImage.changed() || v.type !== badge.type ? { templateRef: byImage.value() || "" } : {};
  };
  const body = (v) => ({ type: v.type, ...level(v), expiresOn: v.expiresOn || null, temporary: Boolean(v.temporary), ...(sitesPicker ? { siteIds: sitesPicker.value() || [] } : {}), ...custom.collect(v) });
  return { fields, body };
}

/** The facility code box (2-3 digits, optional), as CCURE 9000 has it. */
function facilityCodeField(value = "") {
  return { name: "facilityCode", label: "Facility code (optional)", half: true, value: value || "", placeholder: "2-3 digits",
    hint: "Kept apart from the number, as in CCURE 9000. The same number can be under several facility codes." };
}

$("badges-lend").addEventListener("click", async () => {
  if (await lendBadgeDialog()) loadBadges();
});

$("badges-add").addEventListener("click", async () => {
  const kind = await badgeKindFields();
  const badge = await formDialog({
    title: "Add badge",
    wide: true,
    fields: [facilityCodeField(), { name: "number", label: "Badge number", required: true, half: true, autofocus: true }, ...kind.fields, { name: "notes", label: "Notes", type: "textarea", rows: 2 }],
    submitLabel: "Add badge",
    onSubmit: async (v) => (await api("/api/badges", { method: "POST", body: { facilityCode: v.facilityCode, number: v.number, notes: v.notes, ...kind.body(v) } })).badge
  });
  if (badge) {
    toast(`Added badge ${badge.label}.`);
    loadBadges();
  }
});

$("badges-range").addEventListener("click", async () => {
  const kind = await badgeKindFields();
  const result = await formDialog({
    title: "Add a range of badges",
    wide: true,
    intro: h("p", { class: "muted", text: "For a box of badges numbered in sequence, such as B-0001 to B-0050. All get the same facility code, type and clearance level." }),
    fields: [
      { ...facilityCodeField(), half: false },
      { name: "prefix", label: "Prefix", half: true, placeholder: "B-" },
      { name: "width", label: "Digits (pad with zeros to)", type: "number", half: true, value: 4, min: 0, max: 12 },
      { name: "from", label: "From", type: "number", half: true, required: true, value: 1, min: 0 },
      { name: "to", label: "To", type: "number", half: true, required: true, value: 50, min: 0 },
      ...kind.fields
    ],
    submitLabel: "Add badges",
    onSubmit: async (v) => api("/api/badges/range", { method: "POST", body: { facilityCode: v.facilityCode, prefix: v.prefix, width: Number(v.width), from: Number(v.from), to: Number(v.to), ...kind.body(v) } })
  });
  if (result) {
    toast(`Added ${result.count} badges, ${result.first.label} to ${result.last.label}.`);
    loadBadges();
  }
});

async function editBadge(badge) {
  const kind = await badgeKindFields(badge);
  const elsewhere = badge.sites.filter((s) => !state.config.sites.some((x) => x.id === s.id));
  return formDialog({
    title: `Edit badge ${badge.label}`,
    wide: true,
    fields: [
      facilityCodeField(badge.facilityCode),
      { name: "number", label: "Badge number", required: true, half: true, value: badge.number },
      { name: "status", label: "Status", type: "select", half: true, value: badge.status, options: Object.entries(BADGE_STATUS_LABELS).map(([value, label]) => ({ value, label })), hint: badge.holder ? "Take it back before marking it lost or retired." : "Retired badges stay on record with their history." },
      ...kind.fields,
      ...(elsewhere.length ? [{ type: "readonly", name: "elsewhere", label: "Also valid at (sites you don't see; kept as they are)", value: elsewhere.map((s) => s.name).join(", ") }] : []),
      { name: "notes", label: "Notes", type: "textarea", rows: 2, value: badge.notes }
    ],
    onSubmit: async (v) => (await api(`/api/badges/${badge.id}`, { method: "PUT", body: { facilityCode: v.facilityCode, number: v.number, status: v.status, notes: v.notes, ...kind.body(v) } })).badge
  });
}

// --- giving out and taking back ------------------------------------------------------------------

/** Finds a person (personnel and tenant badges) or visitor (visitor badges) and gives them the badge. */
async function assignBadgeDialog(badge) {
  const kind = badge.type === "visitor" ? "visitor" : "person";
  const results = h("div", { class: "choices-list" });
  const message = h("p", { class: "message error", hidden: true });
  const search = h("input", { type: "search", placeholder: kind === "visitor" ? "Type the visitor's name" : "Type the person's name or company", autocomplete: "off" });
  let dlg = null;
  const run = debounce(async () => {
    const q = search.value.trim();
    clear(results);
    message.hidden = true;
    if (q.length < 2) return;
    const list = kind === "visitor"
      ? (await api(`/api/visitors?${new URLSearchParams({ q, limit: "15" })}`)).visitors
      : (await api(`/api/people?${new URLSearchParams({ q, limit: "15" })}`)).people;
    for (const x of list) {
      results.append(h("button", { type: "button", class: "pick-row", onclick: async () => {
        message.hidden = true;
        try {
          if (await giveBadge(badge.id, { kind, holderId: x.id })) dlg.finish(x);
        } catch (error) {
          message.textContent = error.message;
          message.hidden = false;
        }
      } }, h("strong", { text: kind === "visitor" ? visitorName(x) : personName(x) }), " ",
      h("span", { class: "muted small-text", text: kind === "visitor" ? [x.organization, x.clearanceLevelName].filter(Boolean).join(" · ") : [x.companyName, x.jobTitle, x.clearanceLevelName].filter(Boolean).join(" · ") })));
    }
    if (!list.length) results.append(h("p", { class: "muted", text: "Nobody matches." }));
  }, 250);
  search.addEventListener("input", run);
  const given = await openDialog({
    title: `Give badge ${badge.label}`,
    wide: true,
    body: h("div", { class: "stack" },
      h("div", { class: "with-thumb" }, templateImg(badge.template), h("p", { class: "muted", text: `${BADGE_TYPE_LABELS[badge.type]} badge, ${badgeLevelText(badge)}.${badge.cleared ? " Only someone whose clearance covers it can hold it." : ""}` })),
      message, search, results),
    actions: [{ label: "Cancel", value: null }],
    onOpen: (d) => { dlg = d; setTimeout(() => search.focus(), 50); }
  });
  if (given) toast(`Badge ${badge.label} given to ${kind === "visitor" ? visitorName(given) : personName(given)}.`);
  return given;
}

/**
 * Gives a badge. A tenant badge past what the company may hold is an extra one: asked first,
 * then given and charged. Resolves to the server's answer, or null when the charge is declined.
 */
async function giveBadge(badgeId, body) {
  try {
    return await api(`/api/badges/${badgeId}/assign`, { method: "POST", body });
  } catch (error) {
    if (error.data?.code !== "badge_allotment") throw error;
    const a = error.data.allotment;
    const cost = a.price ? fmtMoney(a.price) : null;
    const ok = await confirmDialog(`${a.companyName} holds all ${a.allowed} of the tenant badges its desks and earlier badges allow. This one is an extra badge${cost ? `: ${cost} is charged to ${a.companyName} on its next invoice` : ""}. It stays theirs, to hand to anyone at the company.`,
      { title: "An extra tenant badge", confirmLabel: cost ? `Give it and charge ${cost}` : "Give it" });
    if (!ok) return null;
    return api(`/api/badges/${badgeId}/assign`, { method: "POST", body: { ...body, chargeExtra: true } });
  }
}

async function takeBackBadge(badgeId, number, holderName, outcome = "returned") {
  const note = await formDialog({
    title: outcome === "lost" ? `Badge ${number} lost` : `Take back badge ${number}`,
    intro: h("p", { text: outcome === "lost" ? `${holderName} no longer has badge ${number}. It is marked lost and can't be given out until it turns up (edit it back to active).` : `${holderName} hands back badge ${number}.` }),
    fields: [{ name: "note", label: "Note (optional)", type: "textarea", rows: 2 }],
    submitLabel: outcome === "lost" ? "Mark lost" : "Taken back",
    onSubmit: async (v) => { await api(`/api/badges/${badgeId}/return`, { method: "POST", body: { outcome, note: v.note } }); return true; }
  });
  if (note) {
    toast(outcome === "lost" ? `Badge ${number} marked lost.` : `Badge ${number} taken back.`);
    refreshCounts();
  }
  return Boolean(note);
}

// --- a badge's dialog ---------------------------------------------------------------------------

async function openBadge(id, onChange = () => {}) {
  let data;
  try {
    data = await api(`/api/badges/${id}`);
  } catch (error) {
    toast(error.message, "error");
    return;
  }
  const { badge, history: held } = data;
  const body = h("div", { class: "detail" },
    h("p", {}, badgeStateBadge(badge)),
    h("dl", { class: "facts inline-facts" },
      h("dt", { text: "Facility code" }), h("dd", { class: "mono", text: badge.facilityCode || "None" }),
      h("dt", { text: "Badge number" }), h("dd", { class: "mono", text: badge.number }),
      h("dt", { text: "Type" }), h("dd", { text: BADGE_TYPE_LABELS[badge.type] }),
      h("dt", { text: "Clearance level" }), h("dd", { text: badgeLevelText(badge) }),
      badge.template ? [h("dt", { text: "Looks like" }), h("dd", {}, templateImg(badge.template, { large: true, alt: `Badge ${badge.label}` }))] : null,
      badge.expiresOn ? [h("dt", { text: "Expires" }), h("dd", {}, badgeExpiryCell(badge))] : null,
      badge.temporary ? [h("dt", { text: "Temporary" }), h("dd", { text: "Lent for the day to people who forgot their own badge" })] : null,
      multiSite() ? [h("dt", { text: "Valid at" }), h("dd", { text: badgeSitesText(badge) })] : null,
      badge.holder ? [h("dt", { text: "Held by" }), h("dd", {}, h("a", { href: badge.holder.kind === "visitor" ? `#visitor/${badge.holder.id}` : `#person/${badge.holder.id}`, text: badge.holder.name }), badge.holder.company ? ` (${badge.holder.company})` : "", h("span", { class: "muted", text: ` since ${fmtDateTime(badge.holder.assignedAt)}${badge.holder.assignedBy ? `, given by ${badge.holder.assignedBy}` : ""}` }),
        badge.holder.temporary ? h("div", { class: badge.holder.overdue ? "bad-text" : "muted", text: `${temporaryText(badge.holder)}${badge.holder.overdue ? " (overdue)" : ""}` }) : null)] : null,
      badge.reservedFor?.length ? [h("dt", { text: "Reserved for" }), h("dd", {}, badge.reservedFor.flatMap((x, i) => [i ? ", " : null, canReadVisitors() ? h("a", { href: `#visitor/${x.id}`, text: x.name }) : x.name]).filter(Boolean))] : null,
      badge.notes ? [h("dt", { text: "Notes" }), h("dd", { class: "pre", text: badge.notes })] : null,
      // Custom badge fields with a value.
      (state.schema.badge || []).filter((f) => !f.builtIn).map((f) => {
        const shown = displayValue(f, badge.custom?.[f.key] ?? null, badge);
        return shown === null ? null : [h("dt", { text: f.label }), h("dd", { class: f.type === "longtext" ? "pre" : null }, shown)];
      })),
    h("h4", { text: "Who has held it" }),
    held.length
      ? h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
        h("thead", {}, h("tr", {}, ["Holder", "Given", "Back", ""].map((t) => h("th", { text: t })))),
        h("tbody", {}, held.map((a) => h("tr", {},
          h("td", {}, h("span", { text: a.holderName }), a.holderCompany ? h("div", { class: "muted small-text", text: a.holderCompany }) : null),
          h("td", { class: "small-text" }, fmtDateTime(a.assignedAt), a.assignedBy ? h("div", { class: "muted", text: a.assignedBy }) : null),
          h("td", { class: "small-text" }, a.returnedAt ? [fmtDateTime(a.returnedAt), a.returnedBy ? h("div", { class: "muted", text: a.returnedBy }) : null] : h("span", { class: "badge warn", text: "Still out" })),
          h("td", { class: "small-text" }, a.outcome === "lost" ? h("span", { class: "badge bad", text: "Lost" }) : "", a.temporary ? h("div", { class: "muted", text: a.eventTitle ? `for ${a.eventTitle}` : a.replacesNumber ? `in place of ${a.replacesNumber}` : "lent for the day" }) : null, a.note ? h("div", { class: "muted", text: a.note }) : null))))))
      : h("p", { class: "muted", text: "Never given out." }));
  // The likely next step is the main button; Lost and Delete wait under More.
  const actions = [];
  if (canEditBadges() && badge.holder) actions.push({ label: "Lost", value: "lost", more: true });
  if (canManageBadges() && !held.length) actions.push({ label: "Delete", kind: "danger", value: "delete", more: true });
  const next = canEditBadges() ? (badge.holder ? { label: "Take back", value: "back" } : badge.status === "active" ? { label: "Give out", value: "assign" } : null) : null;
  actions.push({ label: "Close", kind: next ? "secondary" : "primary", value: null });
  if (canManageBadges()) actions.push({ label: "Edit", value: "edit" });
  if (next) actions.push({ ...next, kind: "primary" });
  const result = await openDialog({ title: `Badge ${badge.label}`, body, wide: true, actions });
  const again = () => openBadge(id, onChange);
  try {
    if (result === "edit") { if (await editBadge(badge)) { toast("Saved."); onChange(); } return again(); }
    if (result === "assign") { if (await assignBadgeDialog(badge)) onChange(); return again(); }
    if (result === "back" || result === "lost") { if (await takeBackBadge(badge.id, badge.label, badge.holder.name, result === "lost" ? "lost" : "returned")) onChange(); return again(); }
    if (result === "delete") {
      if (!(await confirmDialog(`Delete badge ${badge.label}?`, { danger: true, confirmLabel: "Delete" }))) return again();
      await api(`/api/badges/${badge.id}`, { method: "DELETE" });
      toast(`Deleted badge ${badge.label}.`);
      onChange();
    }
  } catch (error) {
    toast(error.message, "error");
    return again();
  }
  leaveRecord("badge", "#badges");
}

// --- a person's badge in the people tables ----------------------------------------------------------------

/** The badges a person holds, each opening its dialog; with none of their own, a way to assign one. */
function personBadgeCell(p, onChange) {
  const held = p.heldBadges || [];
  const stop = (e) => e.stopPropagation();
  return h("div", { class: "nowrap" }, held.map((b) => h("div", {},
      h("a", { href: `#badge/${b.id}`, class: "badge-link", onclick: stop }, badgeTag(b)),
      b.temporary ? h("span", { class: "muted small-text", text: " lent today" }) : null)),
    canEditBadges() && p.active && !held.some((b) => !b.temporary)
      ? h("button", { type: "button", class: "link-btn small-text", text: "Assign badge", onclick: async (e) => {
        stop(e);
        if (await assignBadgeToPerson(p)) onChange();
      } })
      : null);
}

/** Picks a badge for a person from those they may hold, and gives it. Resolves true when given. */
async function assignBadgeToPerson(p) {
  let data;
  try {
    data = await api(`/api/badge-holders/person/${p.id}`);
  } catch (error) {
    toast(error.message, "error");
    return false;
  }
  if (!data.available.length) {
    toast(`No badge is free that ${personName(p)} may hold.`, "error");
    return false;
  }
  const pick = badgePicker(data.available, { suggested: data.suggested, filterable: data.available.length > 8 });
  const given = await openDialog({
    title: `Assign a badge to ${personName(p)}`,
    wide: true,
    body: h("div", { class: "badge-give" }, suggestedBadge(data.suggested), h("div", { class: "stack" }, pick.node)),
    actions: [
      { label: "Cancel", value: null },
      { label: "Assign badge", kind: "primary", onClick: async () => {
        const chosen = pick.chosen();
        if (!chosen) throw new Error("Choose a badge.");
        // Declining the charge for an extra badge leaves them without one.
        return (await giveBadge(chosen.id, { kind: "person", holderId: p.id })) ? chosen : null;
      } }
    ]
  });
  if (given) toast(`Badge ${given.label} given to ${personName(p)}.`);
  return Boolean(given);
}

// --- the badge section on a person's or visitor's dialog -----------------------------------------------

/** Their badges now, a way to give them one they may hold, and the ones they had before. */
function badgeSection(kind, holderId, { onChange = null, showCurrent = true } = {}) {
  if (!canReadBadges()) return null;
  const box = h("div", { class: "stack badge-section" }, h("h4", { text: "Badges" }), h("p", { class: "muted", text: "Loading…" }));
  // After a badge is given or taken back: the record is drawn again when it shows the badge elsewhere too.
  const changed = () => (onChange ? onChange() : render());
  async function render() {
    let data;
    try {
      data = await api(`/api/badge-holders/${kind}/${holderId}`);
    } catch (error) {
      box.replaceChildren(h("h4", { text: "Badges" }), h("p", { class: "message error", text: error.message }));
      return;
    }
    const parts = [h("h4", { text: "Badges" })];
    if (data.current.length && !showCurrent) {
      // Shown large at the top of the record.
    } else if (data.current.length) {
      parts.push(h("ul", { class: "plain-list" }, data.current.map((a) => h("li", { class: "row-between" },
        h("span", {}, h("a", { href: `#badge/${a.badgeId}`, class: "mono", text: a.badgeLabel }), h("span", { class: "muted small-text", text: ` ${BADGE_TYPE_LABELS[a.badgeType]} · since ${fmtDateTime(a.assignedAt)}` }),
          a.temporary ? h("div", { class: `small-text ${a.overdue ? "bad-text" : "muted"}`, text: `${temporaryText(a)}${a.overdue ? " (overdue)" : ""}` }) : null),
        canEditBadges() ? h("span", { class: "btn-row" },
          h("button", { type: "button", class: "link-btn", text: "Take back", onclick: async () => { if (await takeBackBadge(a.badgeId, a.badgeLabel, a.holderName)) changed(); } }),
          h("button", { type: "button", class: "link-btn danger-text", text: "Lost", onclick: async () => { if (await takeBackBadge(a.badgeId, a.badgeLabel, a.holderName, "lost")) changed(); } })) : null))));
    } else {
      parts.push(h("p", { class: "muted", text: "No badge at the moment." }));
    }
    if (canEditBadges()) {
      if (data.available.length) {
        const pick = badgePicker(data.available, { suggested: data.suggested, filterable: data.available.length > 8 });
        parts.push(h("div", { class: "badge-give" },
          suggestedBadge(data.suggested),
          h("div", { class: "stack" }, pick.node, h("div", { class: "btn-row" }, h("button", { type: "button", class: "secondary small", text: "Give badge", onclick: async () => {
            const chosen = pick.chosen();
            if (!chosen) return;
            try {
              if (!(await giveBadge(chosen.id, { kind, holderId }))) return;
              toast(`Badge ${chosen.label} given.`);
              changed();
            } catch (error) {
              toast(error.message, "error");
            }
          } })))));
      } else {
        parts.push(h("p", { class: "muted small-text", text: kind === "visitor" ? "No visitor badge weighted as their clearance is free (uncleared ones, until Security validates their clearance)." : `No badge is free that they may hold${kind === "person" ? " (personnel badges are for building staff, tenant badges for everyone else, and a cleared badge needs a clearance that covers it)" : " (a cleared badge needs a clearance that covers it)"}.` }));
      }
    }
    // Forgot their badge today: one lent for the day (a visitor badge, or a temporary one), standing in for theirs.
    const own = data.current.filter((a) => !a.temporary);
    if (canEditBadges() && kind === "person" && !data.current.some((a) => a.temporary)) {
      if (data.temporary.length) {
        const tmp = h("select", { "aria-label": "Temporary badge" }, data.temporary.map((b) => h("option", { value: String(b.id), text: `${b.label} · ${BADGE_TYPE_LABELS[b.type]}${b.cleared ? ` · ${badgeLevelText(b)}` : ""}${b.reservedFor ? ` · reserved for ${b.reservedFor}` : ""}` })));
        const forWhich = own.length > 1 ? h("select", { "aria-label": "In place of" }, own.map((a) => h("option", { value: String(a.badgeId), text: `in place of ${a.badgeLabel}` }))) : null;
        parts.push(h("div", { class: "temp-row" },
          h("span", { class: "small-text", text: "Forgot their badge today?" }),
          h("div", { class: "btn-row" }, tmp, forWhich, h("button", { type: "button", class: "secondary small", text: "Assign temporary badge", onclick: async () => {
            try {
              const r = await giveBadge(tmp.value, { kind, holderId, ...(own.length ? { replacesBadgeId: forWhich ? Number(forWhich.value) : own[0].badgeId } : {}) });
              if (!r) return;
              toast(`Badge ${r.badge.label} assigned until midnight.`);
              changed();
            } catch (error) {
              toast(error.message, "error");
            }
          } }))));
      } else {
        parts.push(h("p", { class: "muted small-text", text: "Forgot their badge today? No badge is free to assign them for the day: a free visitor badge, or one Security marked temporary, that they may hold." }));
      }
    }
    if (data.past.length) {
      parts.push(h("details", {}, h("summary", { class: "small-text", text: `Earlier badges (${data.past.length})` }),
        h("ul", { class: "plain-list small-text" }, data.past.map((a) => h("li", {}, h("span", { class: "mono", text: a.badgeLabel }), ` ${fmtDate(a.assignedAt)} to ${fmtDate(a.returnedAt)}${a.eventTitle ? `, for ${a.eventTitle}` : ""}${a.outcome === "lost" ? ", lost" : ""}`)))));
    }
    box.replaceChildren(...parts);
  }
  render();
  return box;
}

// --- Settings > Badges and clearances --------------------------------------------------------------------

async function settingsBadges(body) {
  const info = await clearanceInfo(true);
  const changed = async () => { await reloadConfig(); renderSettings(); };
  body.append(
    recheckPanel(),
    await badgeImagesPanel(info.levels),
    h("div", { class: "panel" },
      h("div", { class: "panel-head" }, h("h3", { text: "Clearance levels" }), h("button", { type: "button", class: "primary small", text: "Add level", onclick: () => editLevel(null).then((x) => x && changed()) })),
      h("p", { class: "muted", text: "Higher in the order covers everything below it: someone at TS//SCI FSP may hold a TS//SCI CI badge, not the other way round. Levels given the same order stand in for each other: a visitor at one is offered the badges at any of them. Uncleared is built in, below them all: its badges can go to anyone of the right type. People and visitors carry a level, with when it was granted, set only by the Security role when it validates one; an unvalidated clearance counts as none. A clearance has no expiry date: it stands until Security debriefs its holder." }),
      h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
        h("thead", {}, h("tr", {}, ["Level", "Order", "Used by", ""].map((t) => h("th", { text: t })))),
        h("tbody", {}, h("tr", {},
          h("td", {}, h("strong", { text: info.uncleared })),
          h("td", { class: "muted small-text", text: "Lowest" }),
          h("td", { class: "small-text", text: "—" }),
          h("td", { class: "muted small-text", text: "Built in" })), info.levels.map((l) => h("tr", {},
          h("td", {}, h("strong", { text: l.name })),
          h("td", { text: String(l.rank) }),
          h("td", { class: "small-text", text: l.inUse ? `${l.inUse}` : "—" }),
          h("td", {}, h("div", { class: "btn-row" },
            h("button", { type: "button", class: "link-btn", text: "Edit", onclick: () => editLevel(l).then((x) => x && changed()) }),
            h("button", { type: "button", class: "link-btn danger-text", text: "Delete", onclick: async () => {
              if (!(await confirmDialog(`Delete the clearance level ${l.name}?`, { danger: true, confirmLabel: "Delete" }))) return;
              try { await api(`/api/clearance/levels/${l.id}`, { method: "DELETE" }); changed(); } catch (error) { toast(error.message, "error"); }
            } }))))))))));
}

/**
 * Settings > Badges and clearances: what each level's badges look like, for staff who don't
 * see clearance level names. A tenant image (personnel badges use it too) and a visitor
 * image per level, and a pair for uncleared badges.
 */
async function badgeImagesPanel(levels) {
  const panel = h("div", { class: "panel" });
  async function render() {
    const { templates } = await api("/api/badge-templates");
    const find = (levelId, kind) => templates.find((t) => t.levelId === levelId && t.kind === kind);
    const cell = (levelId, kind, label) => {
      const t = find(levelId, kind);
      const file = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif,image/svg+xml", hidden: true });
      file.addEventListener("change", async () => {
        const f = file.files?.[0];
        if (!f) return;
        try {
          await api(`/api/badge-templates/${levelId}/${kind}`, { method: "PUT", body: { dataUrl: await imageToPng(f, 800) } });
          toast(`Saved the ${label} image.`);
          render();
        } catch (error) {
          toast(error.message, "error");
        }
      });
      return h("td", {}, h("div", { class: "template-cell" },
        t ? templateImg(t.ref, { alt: label }) : h("span", { class: "muted small-text", text: "No image" }),
        h("div", { class: "btn-row" },
          h("button", { type: "button", class: "link-btn", text: t ? "Replace" : "Upload", onclick: () => file.click() }),
          t ? h("button", { type: "button", class: "link-btn danger-text", text: "Remove", onclick: async () => {
            if (!(await confirmDialog(`Remove the ${label} image?`, { danger: true, confirmLabel: "Remove" }))) return;
            try { await api(`/api/badge-templates/${levelId}/${kind}`, { method: "DELETE" }); render(); } catch (error) { toast(error.message, "error"); }
          } }) : null),
        file));
    };
    const row = (levelId, name) => h("tr", {}, h("td", {}, h("strong", { text: name })),
      cell(levelId, "tenant", `${name} tenant badge`), cell(levelId, "visitor", `${name} visitor badge`));
    panel.replaceChildren(
      h("div", { class: "panel-head" }, h("h3", { text: "Badge images" })),
      h("p", { class: "muted", text: "What each level's badges look like. Staff whose role doesn't see clearance levels (Settings > Roles) see these instead of level names: beside each badge, large when they give one out, and to choose a cleared badge's level. Personnel badges use the tenant image. PNG or JPEG, up to 1 MB; other images are converted." }),
      h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
        h("thead", {}, h("tr", {}, ["Level", "Tenant and personnel badge", "Visitor badge"].map((x) => h("th", { text: x })))),
        h("tbody", {}, row(0, "Uncleared"), levels.map((l) => row(l.id, l.name))))));
  }
  await render();
  return panel;
}

function editLevel(level) {
  return formDialog({
    title: level ? `Edit ${level.name}` : "Add clearance level",
    fields: [
      { name: "name", label: "Name", required: true, value: level?.name, half: true },
      { name: "rank", label: "Order (higher covers lower)", type: "number", half: true, value: level?.rank ?? "", placeholder: "After the highest", hint: "Levels with the same number are weighted the same: a badge at one can go to someone at another." }
    ],
    onSubmit: async (v) => (level
      ? await api(`/api/clearance/levels/${level.id}`, { method: "PUT", body: { name: v.name, rank: v.rank === "" ? undefined : Number(v.rank) } })
      : await api("/api/clearance/levels", { method: "POST", body: { name: v.name, ...(v.rank === "" ? {} : { rank: Number(v.rank) }) } })).level
  });
}

/** The Badges page: under Tenants it shows people's badges, under Visitors visitors', under Security all. */
function showBadges(scope) {
  const type = { tenants: "people", visitors: "visitor" }[scope] ?? "";
  if ((scope || "all") !== (state.badgesScope || "all")) {
    $("badges-type").value = type;
    badgesView.offset = 0;
  }
  state.badgesScope = scope || "all";
  $("badges-title").textContent = { tenants: "Tenant badges", visitors: "Visitor badges" }[scope] || "All badges";
  renderSubnav();
  loadBadges();
}

// --- temporary badges: out now, and the log (Tenants > Temporary badges) ---------------------------

const TEMPORARY_PAGE = 50;
const temporaryView = { offset: 0 };

/** Who had a badge: their name (a link to them, for those who see the directory) over their company. */
function temporaryHolder(name, company, personId) {
  return [personId && canReadDirectory() ? h("a", { href: `#person/${personId}`, text: name, onclick: (e) => e.stopPropagation() }) : h("span", { text: name }),
    company ? h("div", { class: "muted small-text", text: company }) : null];
}

/** The temporary badges out now, those overdue first, each with Return for those who take badges back. */
async function loadTemporaryOut() {
  const table = $("temporary-out-table");
  const head = ["Badge", "Held by", "In place of", "Given", "Due back", ...(canEditBadges() ? [""] : [])];
  table.tHead.replaceChildren(h("tr", {}, head.map((t) => h("th", { text: t }))));
  let data;
  try {
    data = await api(`/api/badges?${new URLSearchParams({ state: "temporary", limit: "500", ...siteQuery() })}`);
  } catch (error) {
    clear(table.tBodies[0]).append(emptyRow(head.length, error.message));
    return;
  }
  const list = data.badges.filter((b) => b.holder).sort((a, b) => Number(b.holder.overdue) - Number(a.holder.overdue) || (a.holder.dueAt ?? Infinity) - (b.holder.dueAt ?? Infinity));
  setTitleNote("temporary-note", list.length ? `${list.length} out now` : "None out now");
  const rows = list.map((b) => {
    const row = h("tr", { class: "clickable" },
      h("td", {}, h("a", { class: "badge-link", href: `#badge/${b.id}`, onclick: (e) => e.stopPropagation() }, badgeTag(b))),
      h("td", {}, temporaryHolder(b.holder.name, b.holder.company, b.holder.kind === "person" ? b.holder.id : null)),
      h("td", { class: "mono", text: b.holder.replacesNumber || "" }),
      h("td", { class: "small-text" }, h("span", { class: "nowrap", text: fmtDateTime(b.holder.assignedAt) }), b.holder.assignedBy ? h("div", { class: "muted", text: `by ${b.holder.assignedBy}` }) : null),
      h("td", { class: "small-text nowrap" }, b.holder.dueAt ? h("span", { class: b.holder.overdue ? "bad-text" : null, text: fmtDateTime(b.holder.dueAt - 60000) }) : "", b.holder.overdue ? [" ", h("span", { class: "badge bad", text: "Overdue" })] : null),
      canEditBadges() ? h("td", { class: "row-actions" }, h("button", { type: "button", class: "secondary small", text: "Return", "aria-label": `Return badge ${b.label} from ${b.holder.name}`,
        onclick: async (e) => { e.stopPropagation(); if (await takeBackBadge(b.id, b.label, b.holder.name)) loadTemporary(); } })) : null);
    row.addEventListener("click", () => { location.hash = `#badge/${b.id}`; });
    return row;
  });
  clear(table.tBodies[0]).append(...(rows.length ? rows : [emptyRow(head.length, "No temporary badge is out.")]));
}

/** What became of a loan: still out (overdue or not), back (late or not), or lost. */
function temporaryOutcome(e) {
  if (e.outcome === "lost") return h("span", { class: "badge bad", text: "Lost" });
  if (!e.returnedAt) return h("span", { class: `badge ${e.overdue ? "bad" : "warn"}`, text: e.overdue ? "Overdue" : "Out" });
  return e.late ? h("span", { class: "badge warn", text: "Back late" }) : h("span", { class: "badge ok", text: "Returned" });
}

/** The log: every time a temporary badge was lent, the latest first. */
async function loadTemporaryLog() {
  const table = $("temporary-log-table");
  showFilterCounts();
  const head = ["Badge", "Held by", "In place of, or for", "Given", "Due back", "Back", "Status", "Note"];
  table.tHead.replaceChildren(h("tr", {}, head.map((t) => h("th", { text: t }))));
  const q = $("temporary-search").value.trim();
  const filters = { status: $("temporary-status").value, from: $("temporary-from").value, to: $("temporary-to").value };
  let data;
  try {
    data = await api(`/api/badges/temporary-log?${new URLSearchParams({ limit: String(TEMPORARY_PAGE), offset: String(temporaryView.offset), ...(q ? { q } : {}),
      ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)), ...siteQuery() })}`);
  } catch (error) {
    clear(table.tBodies[0]).append(emptyRow(head.length, error.message));
    return;
  }
  const by = (who) => (who ? h("div", { class: "muted", text: `by ${who}` }) : null);
  const rows = data.entries.map((e) => {
    const row = h("tr", { class: "clickable" },
      h("td", {}, rowLink(`#badge/${e.badgeId}`, e.badgeLabel)),
      h("td", {}, temporaryHolder(e.holderName, e.holderCompany, e.kind === "person" ? e.holderId : null)),
      e.eventTitle ? h("td", { class: "small-text", text: `For ${e.eventTitle}` }) : h("td", { class: "mono", text: e.replacesNumber || "" }),
      h("td", { class: "small-text" }, h("span", { class: "nowrap", text: fmtDateTime(e.assignedAt) }), by(e.assignedBy)),
      h("td", { class: "small-text nowrap", text: e.dueAt ? fmtDateTime(e.dueAt - 60000) : "" }),
      h("td", { class: "small-text" }, e.returnedAt ? [h("span", { class: "nowrap", text: fmtDateTime(e.returnedAt) }), by(e.returnedBy)] : ""),
      h("td", {}, temporaryOutcome(e)),
      h("td", { class: "small-text", text: e.note || "" }));
    row.addEventListener("click", () => { location.hash = `#badge/${e.badgeId}`; });
    return row;
  });
  const filtered = q || Object.values(filters).some(Boolean);
  clear(table.tBodies[0]).append(...(rows.length ? rows : [emptyRow(head.length, filtered ? "No loan matches." : "No temporary badge has been lent yet.")]));
  const from = data.total ? temporaryView.offset + 1 : 0;
  $("temporary-page").textContent = `${from}-${temporaryView.offset + data.entries.length} of ${data.total}`;
  $("temporary-prev").disabled = temporaryView.offset === 0;
  $("temporary-next").disabled = temporaryView.offset + TEMPORARY_PAGE >= data.total;
}

function loadTemporary() {
  loadTemporaryOut();
  loadTemporaryLog();
}

const reloadTemporaryLog = debounce(() => { temporaryView.offset = 0; loadTemporaryLog(); }, 250);
for (const id of ["temporary-status", "temporary-from", "temporary-to"]) $(id).addEventListener("change", reloadTemporaryLog);
$("temporary-search").addEventListener("input", reloadTemporaryLog);
$("temporary-prev").addEventListener("click", () => { temporaryView.offset = Math.max(0, temporaryView.offset - TEMPORARY_PAGE); loadTemporaryLog(); });
$("temporary-next").addEventListener("click", () => { temporaryView.offset += TEMPORARY_PAGE; loadTemporaryLog(); });
$("temporary-lend").addEventListener("click", async () => {
  if (await lendBadgeDialog()) loadTemporary();
});

function showTemporary() {
  loadTemporary();
}

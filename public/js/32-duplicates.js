// 32-duplicates.js: visitors who are, or become, people in the directory. The Duplicates page
// (visitors who look like someone in People), merging a visitor into a person, moving a visitor to
// People as someone new, and putting one back. For accounts that change visitors and the directory.

const canMergePeople = () => canEditDirectory() && canEditVisitors();

const SIGN_LABELS = { email: "Same email", phone: "Same phone", name: "Same name", similar: "Similar name", company: "Same company" };
const STRENGTHS = { "very likely": { label: "Very likely", cls: "ok" }, likely: { label: "Likely", cls: "" }, possible: { label: "Possible", cls: "muted" } };
const signsText = (signs) => signs.map((s, i) => (i ? SIGN_LABELS[s].toLowerCase() : SIGN_LABELS[s])).join(", ");
const phoneDigits = (v) => String(v || "").replace(/\D/g, "").slice(-10);
const samePhone = (a, b) => phoneDigits(a).length >= 7 && phoneDigits(a) === phoneDigits(b);

/** What is known of a person, on one line, to tell them from someone of the same name. */
function personLine(p) {
  const badges = (p.heldBadges || []).map((b) => b.label);
  return [p.companyName, p.jobTitle, p.email, p.mobile || p.workPhone, badges.length ? `badge ${badges.join(", ")}` : null].filter(Boolean).join(" · ");
}

// --- the page ---------------------------------------------------------------------------------

async function showDuplicates() {
  const table = $("duplicates-table");
  const head = ["Visitor", "In People", "Why", ""];
  table.tHead.replaceChildren(h("tr", {}, head.map((t) => h("th", { text: t }))));
  if (!table.tBodies[0].children.length) clear(table.tBodies[0]).append(emptyRow(head.length, "Looking…"));
  let data;
  try {
    data = await api("/api/duplicates");
  } catch (error) {
    clear(table.tBodies[0]).append(emptyRow(head.length, error.message));
    return;
  }
  $("duplicates-different").hidden = !data.different;
  $("duplicates-different").textContent = `Different people (${data.different})`;
  $("duplicates-note").textContent = data.total > data.pairs.length ? `The ${data.pairs.length} likeliest of ${data.total}. The rest show as you work through these.` : "";
  const rows = data.pairs.map(({ visitor, person, signs, strength }) => h("tr", {},
    h("td", {}, h("a", { href: `#visitor/${visitor.id}` }, h("strong", { text: visitorName(visitor) })), visitor.blocked ? h("span", { class: "badge bad", text: "Blocked" }) : null,
      h("div", { class: "muted small-text", text: [visitor.organization, visitor.email, visitor.phone, visitor.lastVisitAt ? `last visit ${fmtDate(visitor.lastVisitAt)}` : "never visited"].filter(Boolean).join(" · ") })),
    h("td", {}, h("a", { href: `#person/${person.id}` }, h("strong", { text: personName(person) })), h("div", { class: "muted small-text", text: personLine(person) })),
    h("td", { class: "small-text" }, h("span", { class: `badge duplicate-strength ${STRENGTHS[strength].cls}`, text: STRENGTHS[strength].label }), h("div", { class: "muted", text: signsText(signs) })),
    h("td", {}, h("div", { class: "btn-row" },
      h("button", { type: "button", class: "primary small", text: "Merge…", "aria-label": `Merge the visitor ${visitorName(visitor)} into ${personName(person)}`, onclick: async () => {
        if (await mergeIntoPerson(visitor.id, person.id)) showDuplicates();
      } }),
      h("button", { type: "button", class: "secondary small", text: "Different people", "aria-label": `${visitorName(visitor)} and ${personName(person)} are different people`, onclick: async () => {
        try {
          await api("/api/duplicates/different", { method: "POST", body: { visitorId: visitor.id, personId: person.id } });
          toast("Noted. They won't be offered again.");
          showDuplicates();
        } catch (error) {
          toast(error.message, "error");
        }
      } })))));
  clear(table.tBodies[0]).append(...(rows.length ? rows : [emptyRow(head.length, "No duplicates found: no visitor looks like anyone active in People.")]));
}

$("duplicates-different").addEventListener("click", async () => {
  const list = h("ul", { class: "plain-list" });
  async function draw() {
    const { pairs } = await api("/api/duplicates/different");
    clear(list).append(...(pairs.length ? pairs.map((p) => h("li", { class: "row-between" },
      h("span", {}, h("strong", { text: visitorName(p.visitor) }), h("span", { class: "muted", text: p.visitor.organization ? ` (${p.visitor.organization})` : "" }), " is not ", h("strong", { text: personName(p.person) }),
        h("span", { class: "muted", text: p.person.companyName ? ` (${p.person.companyName})` : "" }),
        h("div", { class: "muted small-text", text: `Said ${p.by ? `by ${p.by} ` : ""}on ${fmtDate(p.at)}` })),
      h("button", { type: "button", class: "link-btn nowrap", text: "Undo", "aria-label": `Undo: ${visitorName(p.visitor)} may be ${personName(p.person)}`, onclick: async () => {
        try {
          await api(`/api/duplicates/different/${p.visitor.id}/${p.person.id}`, { method: "DELETE" });
          await draw();
        } catch (error) {
          toast(error.message, "error");
        }
      } }))) : [h("li", { class: "muted", text: "None." })]));
  }
  try {
    await draw();
  } catch (error) {
    toast(error.message, "error");
    return;
  }
  await openDialog({ title: "Said to be different people", wide: true, body: h("div", { class: "stack" }, h("p", { class: "muted", text: "These look alike, and aren't offered as duplicates. Undo offers the two again." }), list) });
  showDuplicates();
});

// --- moving and merging ---------------------------------------------------------------------------

/** What moving a visitor does, in plain words. `who`: the person they become ("them" for someone new). */
function moveNotes(plan, who = null) {
  const several = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const events = [...plan.events.map((e) => `${e.title} (${fmtDate(Date.parse(`${e.date}T12:00:00`))})`), ...(plan.eventsElsewhere ? [`${several(plan.eventsElsewhere, "event", "events")} at another site`] : [])];
  const notes = [
    plan.visits ? `Their ${plan.visits === 1 ? "visit stays" : `${plan.visits} visits stay`} in the visit log, and ${plan.visits === 1 ? "shows" : "show"} on ${who ? `${who}'s` : "their"} page in People.` : null,
    "They no longer show under Visitors, and can't check in as one.",
    plan.reservedCount ? `${plan.reserved ? `The badge${plan.reservedCount === 1 ? "" : "s"} reserved for them (${plan.reserved.join(", ")})` : several(plan.reservedCount, "badge reserved for them", "badges reserved for them")} ${plan.reservedCount === 1 ? "is" : "are"} released.` : null,
    events.length ? `They are taken off the guest list of: ${events.join("; ")}.` : null,
    plan.clearance === "carry" ? "Their validated clearance goes with them. As a person's, it needs no re-check." : null,
    plan.clearance === "ask" && !plan.requestWaiting ? "Their clearance as a visitor isn't carried over. Security is asked to validate it on their record in People." : null,
    plan.clearance === "ask" && plan.requestWaiting ? "Their clearance as a visitor isn't carried over." : null,
    plan.requestWaiting ? "The clearance request waiting with Security goes with them." : null
  ].filter(Boolean);
  return h("div", { class: "move-notes move-intro" }, h("strong", { text: "What happens" }), h("ul", { class: "small-text" }, notes.map((t) => h("li", { text: t }))));
}

const cantMove = (visitor, plan) => openDialog({
  title: `${visitorName(visitor)} can't be moved yet`,
  body: h("div", { class: "stack" }, plan.blockers.map((t) => h("p", { text: t })))
});

/** Says how it went, and for Security offers to match the person's badges to a clearance carried over. */
async function moved(result, text) {
  toast(`${text}${result.clearance === "ask" && result.requested ? " Security has been asked to validate their clearance." : ""}`);
  refreshCounts();
  if (result.badges?.length) await offerBadgeMatch(result.badges, result.level);
}

/**
 * Merges a visitor into someone in People: what only the visitor's record has can be added to the
 * person's. Returns the person's id, or null.
 */
async function mergeIntoPerson(visitorId, personId) {
  let visitor; let person; let fields; let plan;
  try {
    [{ visitor }, { person, fields }, { plan }] = await Promise.all([api(`/api/visitors/${visitorId}`), api(`/api/people/${personId}`), api(`/api/visitors/${visitorId}/to-person?personId=${personId}`)]);
  } catch (error) {
    toast(error.message, "error");
    return null;
  }
  if (plan.blockers.length) { await cantMove(visitor, plan); return null; }
  const editable = (key) => fields.some((f) => f.key === key && f.access === "edit");
  // Each detail the person's record can take from the visitor's: ticked when it has none.
  const adds = [];
  const offer = (key, label, value, now = person[key]) => {
    if (editable(key)) adds.push({ key, value, field: { name: `add_${key}`, type: "checkbox", value: !now, label: now ? `${label}: ${value}, in place of ${now}` : `${label}: ${value}` } });
  };
  if (visitor.email && visitor.email.toLowerCase() !== String(person.email || "").toLowerCase()) offer("email", "Email", visitor.email);
  if (visitor.phone && !samePhone(visitor.phone, person.mobile) && !samePhone(visitor.phone, person.workPhone)) offer(!person.mobile || person.workPhone || !editable("workPhone") ? "mobile" : "workPhone", !person.mobile || person.workPhone || !editable("workPhone") ? "Mobile" : "Work phone", visitor.phone);
  if (visitor.notes && editable("notes") && !String(person.notes || "").includes(visitor.notes)) {
    adds.push({ key: "notes", value: [person.notes, visitor.notes].filter(Boolean).join("\n\n"), field: { name: "add_notes", type: "checkbox", value: !person.notes, label: `${person.notes ? "Notes, after what is there" : "Notes"}: ${visitor.notes.length > 160 ? `${visitor.notes.slice(0, 160)}…` : visitor.notes}` } });
  }
  if (!person.active && editable("active")) adds.push({ key: "active", value: true, field: { name: "add_active", type: "checkbox", value: true, label: "Make them active in People again" } });
  const result = await formDialog({
    title: `Merge ${visitorName(visitor)} into ${personName(person)}`,
    wide: true,
    intro: h("div", { class: "stack move-intro" },
      h("div", { class: "merge-pair" },
        h("div", {}, h("span", { class: "label", text: "Visitor" }), h("strong", { text: visitorName(visitor) }), h("div", { class: "muted small-text", text: [visitor.organization, visitor.email, visitor.phone].filter(Boolean).join(" · ") || "No other details" })),
        h("span", { class: "merge-arrow", "aria-hidden": "true", text: "→" }),
        h("div", {}, h("span", { class: "label", text: "Kept, in People" }), h("strong", { text: personName(person) }), person.active ? null : h("span", { class: "badge muted", text: "Inactive" }), h("div", { class: "muted small-text", text: personLine(person) || "No other details" }))),
      moveNotes(plan, personName(person))),
    fields: [...(adds.length ? [{ type: "heading", label: "Also add to their record in People" }] : []), ...adds.map((a) => a.field)],
    submitLabel: "Merge",
    onSubmit: (v) => api(`/api/visitors/${visitorId}/to-person`, { method: "POST", body: { personId, person: Object.fromEntries(adds.filter((a) => v[a.field.name]).map((a) => [a.key, a.value])) } })
  });
  if (!result) return null;
  await moved(result, `Merged into ${personName(person)}.`);
  return result.personId;
}

/**
 * Asks who in People a visitor is: those they may be already, or anyone by searching. Answers a
 * person's id, "new" for someone not there yet (when `offerNew`), or null.
 */
async function choosePerson(visitor, matches, { offerNew = true } = {}) {
  const results = h("div", { class: "choices-list" });
  let target = null;
  const row = (p, why = null) => {
    const b = h("button", { type: "button", class: "pick-row" }, h("strong", { text: personName(p) }), p.active ? null : h("span", { class: "badge muted", text: "Inactive" }), " ",
      h("span", { class: "muted small-text", text: personLine(p) }), why ? h("div", { class: "small-text", text: why }) : null);
    b.addEventListener("click", () => {
      target = p;
      for (const x of results.children) x.classList.toggle("is-active", x === b);
    });
    return b;
  };
  const search = h("input", { type: "search", placeholder: "Search everyone in People", "aria-label": "Search everyone in People" });
  let asked = 0;
  const draw = async () => {
    const q = search.value.trim();
    const mine = ++asked;
    if (q.length < 2) {
      target = null;
      clear(results).append(...matches.map((m) => row(m.person, signsText(m.signs))));
      return;
    }
    const { people } = await api(`/api/people?${new URLSearchParams({ q, limit: "20", all: "1" })}`);
    if (mine !== asked) return;
    target = null;
    clear(results).append(...(people.length ? people.map((p) => row(p)) : [h("p", { class: "muted", text: "Nobody matches." })]));
  };
  search.addEventListener("input", debounce(() => draw().catch((error) => toast(error.message, "error")), 250));
  await draw();
  return openDialog({
    title: matches.length ? `Is ${visitorName(visitor)} in People already?` : `Merge ${visitorName(visitor)} into someone in People`,
    wide: true,
    body: h("div", { class: "stack" },
      h("p", { class: "muted", text: matches.length ? "Someone there looks like them. If it is them, choose them and merge, so they aren't in People twice." : "Find who they are in People." }), search, results),
    actions: [
      { label: "Cancel", value: null },
      ...(offerNew ? [{ label: "No, add them as someone new", value: "new" }] : []),
      { label: "Merge…", kind: "primary", onClick: async () => {
        if (!target) throw new Error("Choose the person they are.");
        return target.id;
      } }
    ]
  });
}

/** Moves a visitor to People: into someone already there, or as someone new. Returns the person's id, or null. */
async function moveToPeople(visitor) {
  let plan; let matches; let companies;
  try {
    ({ plan, matches } = await api(`/api/visitors/${visitor.id}/to-person`));
    if (!plan.blockers.length) companies = await companyChoices();
  } catch (error) {
    toast(error.message, "error");
    return null;
  }
  if (plan.blockers.length) { await cantMove(visitor, plan); return null; }
  let choice = matches.length ? await choosePerson(visitor, matches) : "new";
  if (choice === "new") {
    if (!companies.length) {
      toast("Add a company first: everyone in People belongs to one.", "error");
      return null;
    }
    const form = recordForm(state.schema.person, null, { companies });
    // Filled in from the visitor. Their own company, when it is one on record here.
    const employer = companies.find((c) => c.name.trim().toLowerCase() === String(visitor.organization || "").trim().toLowerCase());
    const from = { firstName: visitor.firstName, lastName: visitor.lastName, email: visitor.email, mobile: visitor.phone, notes: visitor.notes, company: employer ? String(employer.id) : null };
    for (const spec of form.fields) {
      if (from[spec.name]) spec.value = from[spec.name];
      if (spec.name === "company" && !employer && visitor.organization) spec.hint = `As a visitor, they were from ${visitor.organization}, which isn't one of the companies here.`;
    }
    const result = await formDialog({
      title: `Move ${visitorName(visitor)} to People`,
      wide: true,
      intro: moveNotes(plan),
      fields: form.fields,
      extraActions: matches.length ? [] : [{ label: "They're in People already…", value: "merge", more: true }],
      submitLabel: "Move to People",
      onSubmit: (v) => api(`/api/visitors/${visitor.id}/to-person`, { method: "POST", body: { person: form.collect(v) } })
    });
    if (!result) return null;
    if (result !== "merge") {
      await moved(result, `${visitorName(visitor)} is in People now.${canEditBadges() ? " Give them their badge here." : ""}`);
      return result.personId;
    }
    choice = await choosePerson(visitor, [], { offerNew: false });
  }
  return choice ? mergeIntoPerson(visitor.id, choice) : null;
}

/** Opens a person in place of the visitor they were, so Back goes to the list. */
function goToPerson(id) {
  if (location.hash.startsWith("#visitor/")) {
    history.replaceState(null, "", `#person/${id}`);
    route();
  } else {
    location.hash = `#person/${id}`;
  }
}

/** Makes a moved visitor an ordinary visitor again, after asking. True when it did. */
async function separateVisitor(visitor, person) {
  const who = person ? `${person.name} of ${person.companyName}` : "the person they were merged with";
  if (!(await confirmDialog(`For a visitor who isn't ${who}, or was moved by mistake. ${visitorName(visitor)} is a visitor again, with their visits, and the record in People stays as it is. Badges that were reserved for them, events they were expected at and their clearance as a visitor don't come back.`, { title: `Put ${visitorName(visitor)} back in Visitors?`, confirmLabel: "Put back in Visitors" }))) return false;
  await api(`/api/visitors/${visitor.id}/separate`, { method: "POST" });
  toast(`${visitorName(visitor)} is a visitor again.`);
  refreshCounts();
  return true;
}

/** At the top of a visitor's window, when they are in People now. */
function movedBanner(visitor, moved, openThem) {
  return h("div", { class: "moved-banner", role: "note" },
    h("div", {}, h("strong", { text: "In People now" }), moved.person ? h("span", { text: `: ${moved.person.name}, ${moved.person.companyName}` }) : null,
      h("div", { class: "muted small-text", text: `Since ${fmtDate(moved.at)}${moved.by ? `, moved by ${moved.by}` : ""}. This keeps their visits from before.` })),
    moved.person ? h("button", { type: "button", class: "secondary small", text: "Open in People", onclick: openThem }) : null);
}

/** On a person's page: their visits from when they were a visitor. Nothing for someone who never was one. */
function earlierVisitsSection(person, openVisitorRecord) {
  if (!canReadVisitors()) return null;
  const box = h("div", { class: "stack", hidden: true });
  const draw = async () => {
    const { records, visits, visitCount } = await api(`/api/people/${person.id}/visits`);
    box.hidden = !records.length;
    if (!records.length) return;
    clear(box).append(h("h4", { text: `Visits before they were in People${visitCount > visits.length ? ` (latest ${visits.length} of ${visitCount})` : ` (${visitCount})`}` }),
      ...records.map((r) => h("div", { class: "row-between small-text" }, h("span", { class: "muted", text: `As the visitor ${r.name}, until ${fmtDate(r.movedAt)}${r.movedBy ? ` (moved by ${r.movedBy})` : ""}` }),
        h("button", { type: "button", class: "link-btn nowrap", text: "Open visitor record", onclick: () => openVisitorRecord(r.id) }))),
      visitsTable(visits, { showVisitor: false, onChange: () => draw().catch(() => {}) }));
  };
  draw().catch(() => {}); // the rest of the page stands without it
  return box;
}

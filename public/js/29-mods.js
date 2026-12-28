/**
 * MODs: the formal modifications to a lease (mods.js on the server). The overview page, a
 * MOD's window, the editor that builds one from sections and a pricing block, and the section
 * templates. Those who see leases read them; those who change leases, and Contracts, write them;
 * Operations, Contracts and (when the rent changes) Finance each approve one sent for review.
 * An approved MOD has its PDF for signing, written from the document template kept here, and is
 * followed from there: sent to the client, their signed copy, the fully executed copy, and
 * applying it to its lease.
 */
// Where a MOD stands (its stage): its status, and once approved how far its signing has got.
const MOD_STATUS = {
  draft: { label: "Draft", cls: "muted" }, review: { label: "In review", cls: "warn" }, approved: { label: "Approved", cls: "ok" },
  sent: { label: "With the client", cls: "warn" }, partial: { label: "Signed by the client", cls: "warn" }, executed: { label: "Fully executed", cls: "ok" }
};
const modStage = (m) => m.stage || m.status;
const MOD_PARTIES = { operations: "Operations", contracts: "Contracts", finance: "Finance" };
/** "Operations, Contracts and Finance". */
const modPartyList = (list) => list.map((p) => MOD_PARTIES[p] || p).join(", ").replace(/, ([^,]*)$/, " and $1");
/** Whether this account reviews a MOD: answers for one of the parties it needs. */
const reviewsMod = (mod) => mod.review.needed.some((p) => modParties().includes(p));
const MOD_TAGS = { renewal: "Renewal", rate: "Rate change", rooms: "Room change", other: "Other" };
// How a room is priced in a MOD's pricing.
const MOD_BASES = { lease: "As the lease has it", standard: "Standard room rate", tenant: "Custom tenant rate", room: "Custom room rate" };
// What each kind of section does, and the places its wording can have (as mods.js has them).
const MOD_KINDS = { term: "Extends the term", add_room: "Adds a room", remove_room: "Removes a room", commencement: "Changes the commencement date", text: "Other (wording only)", rent: "The rent line" };
const MOD_PLACES = {
  term: ["old end date", "new end date"],
  add_room: ["room", "floor", "size", "from date"],
  remove_room: ["room", "floor", "last day"],
  commencement: ["old commencement date", "new commencement date"],
  text: [],
  rent: ["old rent", "new rent", "escalation rate", "effective date"]
};
const MOD_PURPOSE = "The purpose of this modification is to:";

const modStatusBadge = (m) => h("span", { class: `badge ${MOD_STATUS[modStage(m)]?.cls || "muted"}`, text: MOD_STATUS[modStage(m)]?.label || modStage(m) });
/** A MOD's status for a list: with who it still waits for, in review. */
const modStatusCell = (m) => h("td", {}, modStatusBadge(m),
  m.status === "draft" && !m.ready ? h("span", { class: "badge muted", text: "Unfinished" }) : null,
  m.status === "review" ? h("div", { class: "muted small-text", text: `Waiting for ${modPartyList(m.review.missing)}` }) : null,
  modStage(m) === "executed" ? h("div", { class: "muted small-text", text: m.appliedAt ? "Applied to the lease" : "Not applied to the lease yet" }) : null);
const modTagBadges = (m) => m.tags.map((t) => h("span", { class: "badge", text: MOD_TAGS[t] || t }));
const modBy = (at, by) => `${fmtDateTime(at)}${by ? ` by ${by}` : ""}`;

// --- the overview ------------------------------------------------------------------------------------

$("mods-search").addEventListener("input", debounce(() => loadMods(), 250));
$("mods-status").addEventListener("change", () => loadMods());
$("mods-tag").addEventListener("change", () => loadMods());
$("mods-templates").addEventListener("click", () => modTemplates());
$("mods-document").addEventListener("click", () => modDocument());
$("mods-add").addEventListener("click", async () => {
  const leaseId = await modChooseLease();
  if (!leaseId) return;
  const saved = await editMod(leaseId, null);
  if (saved) location.hash = `#mod/${saved.id}`;
});

function showMods() {
  $("mods-add").hidden = !canDraftMods();
  $("mods-document").hidden = !canDraftMods();
  const mine = $("mods-status").querySelector('option[value="mine"]');
  mine.hidden = !modParties().length;
  mine.disabled = !modParties().length;
  if (mine.disabled && $("mods-status").value === "mine") $("mods-status").value = "";
  loadMods();
}

async function loadMods() {
  const table = $("mods-table");
  const head = ["MOD", "Company", "Lease", "Covers", "What it does", "Takes effect", "Status", "Changed"];
  table.tHead.replaceChildren(h("tr", {}, head.map((t) => h("th", { text: t }))));
  showFilterCounts();
  let mods;
  let waiting = 0;
  let mine = 0;
  const status = $("mods-status").value;
  try {
    ({ mods, waiting, mine } = await api(`/api/mods?${new URLSearchParams({ ...(status === "mine" ? { awaiting: "me" } : { status }), tag: $("mods-tag").value, q: $("mods-search").value.trim() })}`));
  } catch (error) {
    clear(table.tBodies[0]).append(emptyRow(head.length, error.message));
    return;
  }
  $("mods-status").querySelector('option[value="review"]').textContent = waiting ? `In review (${waiting})` : "In review";
  $("mods-status").querySelector('option[value="mine"]').textContent = mine ? `Waiting for my review (${mine})` : "Waiting for my review";
  if (state.site) mods = mods.filter((m) => !m.sites?.length || m.sites.some((s) => String(s.id) === String(state.site)));
  setTitleNote("mods-note", mods.length ? countText(mods.length, "MOD") : "");
  if (!mods.length) {
    clear(table.tBodies[0]).append(emptyRow(head.length, status === "mine" ? "Nothing is waiting for your review." : canDraftMods() ? "No MODs here. Start one with Create MOD, or from a lease's window." : "No MODs here."));
    return;
  }
  clear(table.tBodies[0]).append(...mods.map((m) => {
    const row = h("tr", { class: "clickable" },
      h("td", { class: "nowrap" }, rowLink(`#mod/${m.id}`, `MOD ${m.number}`)),
      h("td", { text: m.companyName }),
      h("td", { class: "nowrap small-text", text: m.leaseReference || "" }),
      h("td", {}, modTagBadges(m)),
      h("td", { class: "small-text", text: m.summary || "Nothing in it yet" }),
      h("td", { class: "nowrap small-text", text: m.effectiveDate ? dateText(m.effectiveDate) : "" }),
      modStatusCell(m),
      h("td", { class: "small-text", text: modBy(m.updatedAt, m.updatedBy) }));
    row.addEventListener("click", () => { location.hash = `#mod/${m.id}`; });
    return row;
  }));
}

/** Asks which lease a new MOD is for. Resolves its id, or null. */
async function modChooseLease() {
  let leases;
  try {
    ({ leases } = await api("/api/leases?status="));
  } catch (error) {
    toast(error.message, "error");
    return null;
  }
  if (state.site) leases = leases.filter((l) => !l.sites.length || l.sites.some((s) => String(s.id) === String(state.site)));
  if (!leases.length) {
    toast("There is no lease to write a MOD for yet.", "error");
    return null;
  }
  return formDialog({
    title: "Create MOD",
    intro: h("p", { class: "muted full-row", text: "Choose the lease it changes. The MOD opens blank: add a section for each thing it does." }),
    fields: [{
      name: "leaseId", label: "Lease", type: "select", required: true,
      options: [{ value: "", label: "Choose a lease" }, ...leases.map((l) => ({ value: String(l.id), label: [l.companyName, l.reference, LEASE_STATUS[l.status].label].filter(Boolean).join(" · ") }))]
    }],
    submitLabel: "Continue",
    onSubmit: (v) => {
      if (!v.leaseId) throw new Error("Choose the lease.");
      return Number(v.leaseId);
    }
  });
}

/** A lease's MODs, for its window: open(mod) when one is chosen. */
function modLeaseTable(mods, open) {
  if (!mods.length) return h("p", { class: "muted small-text", text: canDraftMods() ? "No MODs to this lease yet. Create MOD starts one: a renewal, a room added or removed, a new rate, or anything else, together or apart." : "No MODs to this lease yet." });
  return h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
    h("thead", {}, h("tr", {}, ["MOD", "Covers", "What it does", "Takes effect", "Status"].map((t) => h("th", { text: t })))),
    h("tbody", {}, mods.map((m) => {
      const row = h("tr", { class: "clickable" },
        h("td", { class: "nowrap" }, rowLink(() => open(m), m.number)),
        h("td", {}, modTagBadges(m)),
        h("td", { class: "small-text", text: m.summary || "Nothing in it yet" }),
        h("td", { class: "nowrap small-text", text: m.effectiveDate ? dateText(m.effectiveDate) : "" }),
        modStatusCell(m));
      row.addEventListener("click", () => open(m));
      return row;
    }))));
}

// --- one MOD -------------------------------------------------------------------------------------------

/** How a MOD prices the lease: each room that is in it on the day, or the one flat rent. */
function modPricingTable(mod) {
  const p = mod.pricing;
  const from = p.effectiveDate ? ` from ${dateText(p.effectiveDate)}` : "";
  if (p.mode === "flat") return h("p", { text: p.after === null ? "One flat rent for the whole lease, not given yet." : `One flat rent for the whole lease: ${fmtMoney(p.after)} a month${from}.` });
  return h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
    h("thead", {}, h("tr", {}, ["Room", "Floor", "Size", "Priced", "Rate", `A month${from}`].map((t) => h("th", { text: t })))),
    h("tbody", {}, p.rooms.map((r) => h("tr", { class: r.counted ? "" : "muted" },
      h("td", {}, h("strong", { text: r.name }), h("div", { class: "muted small-text", text: [r.existing ? null : "added by this MOD", r.sharePct < 100 ? `${r.sharePct}% of the room` : null].filter(Boolean).join(" · ") })),
      h("td", { class: "small-text", text: r.floorName || "" }),
      h("td", { class: "small-text", text: fmtSqft(r.sqft) }),
      h("td", { class: "small-text", text: r.counted ? MOD_BASES[r.basis] || r.basis : "" }),
      h("td", { class: "small-text", text: r.counted && r.rate !== null ? fmtRate(r.rate) : "" }),
      h("td", { class: "small-text" }, r.counted ? (r.monthly === null ? h("span", { class: "danger-text", text: r.problem || "Not worked out" }) : fmtMoney(r.monthly)) : "Not in the lease that day"))))));
}

/** What has happened to a MOD since it was first sent, in a line each. */
function modEventText(e) {
  const party = MOD_PARTIES[e.party] || e.party;
  return e.kind === "sent" ? "Sent for review"
    : e.kind === "approved" ? `Approved for ${party}`
      : e.kind === "unapproved" ? `${party}'s approval taken back`
        : e.kind === "changed" ? `Changed during review${e.note ? `. ${e.note}` : ""}`
          : e.kind === "returned" ? `Sent back to draft${e.note ? `: ${e.note}` : ""}`
            : e.kind === "released" ? "Approved with the approvals it had: Finance's review was turned off"
              : e.kind === "sent_client" ? `Sent to the client${e.note ? `: ${e.note}` : ""}`
                : e.kind === "unsent" ? "Not sent to the client after all"
                  : e.kind === "partial" ? `The client's signed copy kept${e.note ? `: ${e.note}` : ""}`
                    : e.kind === "executed" ? `The fully executed copy kept${e.note ? `: ${e.note}` : ""}`
                      : e.kind === "applied" ? "Applied to the lease" : e.kind;
}

/** Who reviews a MOD and where each stands: act({ approve | unapprove: party }) from its buttons. */
function modReviewTable(mod, act) {
  return h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
    h("thead", {}, h("tr", {}, ["Reviewed by", "Approval", ""].map((t) => h("th", { text: t })))),
    h("tbody", {}, mod.review.needed.map((party) => {
      const signed = mod.review.signed.find((s) => s.party === party);
      const mine = modParties().includes(party);
      // Once it has gone to the client an approval can't be taken back (send it back to draft instead).
      const fixed = ["sent", "partial", "executed"].includes(modStage(mod));
      return h("tr", {},
        h("td", {}, h("strong", { text: MOD_PARTIES[party] }), party === "finance" ? h("div", { class: "muted small-text", text: "It changes the rent" }) : null),
        h("td", { class: "small-text" }, signed ? [h("span", { class: "badge ok", text: "Approved" }), ` ${modBy(signed.at, signed.by)}`] : h("span", { class: "badge warn", text: "Waiting" })),
        h("td", { class: "nowrap" }, !mine || (signed && fixed) ? null : signed
          ? h("button", { type: "button", class: "link-btn small-text", text: "Take back", title: `Take ${MOD_PARTIES[party]}'s approval back`, onclick: () => act({ unapprove: party }) })
          : h("button", { type: "button", class: "secondary small", text: "Approve", title: `Approve for ${MOD_PARTIES[party]}`, onclick: () => act({ approve: party }) })));
    }))));
}

/** A MOD's window. onChange() after anything about it changes. Resolves when it is closed. */
async function openMod(id, onChange = () => {}) {
  let mod;
  try {
    ({ mod } = await api(`/api/mods/${id}`));
  } catch (error) {
    toast(error.message, "error");
    leaveRecord("mod", "#mods");
    return null;
  }
  const fact = (label, value) => (value === null || value === undefined || value === "" ? null : [h("dt", { text: label }), h("dd", {}, value)]);
  const isDraft = mod.status === "draft";
  const stage = modStage(mod);
  const approved = mod.status === "approved";
  const may = canDraftMods();
  const reviewer = !isDraft && reviewsMod(mod);
  // Mine to approve still: the parties I answer for that haven't.
  const toApprove = isDraft ? [] : mod.review.missing.filter((party) => modParties().includes(party));
  let modDialog = null;
  const p = mod.pricing;
  const body = h("div", { class: "detail" },
    h("p", {}, modStatusBadge(mod), modTagBadges(mod)),
    h("dl", { class: "facts inline-facts" },
      fact("Company", mod.companyName),
      fact("Lease", mod.leaseReference || "No reference"),
      fact("Takes effect", mod.effectiveDate ? dateText(mod.effectiveDate) : null),
      fact("Rent a month", p && p.before !== null && p.after !== null
        ? h("span", {}, `${fmtMoney(p.before)} to ${fmtMoney(p.after)}`, h("span", { class: `badge ${p.difference > 0 ? "warn" : p.difference < 0 ? "ok" : "muted"}`, text: rentChangeText(p.difference) })) : null),
      fact("Review", isDraft ? `By ${modPartyList(mod.review.needed)}, once it is sent${mod.review.needed.includes("finance") ? " (Finance, as it changes the rent)" : ""}` : null),
      fact("Sent for review", mod.submittedAt ? modBy(mod.submittedAt, mod.submittedBy) : null),
      fact("Approved", mod.approvedAt ? fmtDateTime(mod.approvedAt) : null),
      fact("Sent to the client", mod.sentAt ? modBy(mod.sentAt, mod.sentBy) : null),
      fact("Fully executed", mod.executedAt ? modBy(mod.executedAt, mod.executedBy) : null),
      fact("Applied to the lease", mod.appliedAt ? modBy(mod.appliedAt, mod.appliedBy) : null),
      fact("Notes", mod.notes ? h("span", { class: "pre", text: mod.notes }) : null)),
    isDraft && !mod.ready ? h("div", { class: "message warn mod-problems" }, h("div", {},
      h("strong", { text: "To finish before it can be sent for review" }),
      h("ul", {}, mod.problems.map((x) => h("li", { text: `${x.where}: ${x.message}` }))))) : null,
    h("h4", { text: "What it says" }),
    mod.language.length ? [h("p", { text: MOD_PURPOSE }), h("ol", { class: "mod-language" }, mod.language.map((t) => h("li", { class: "pre", text: t })))] : h("p", { class: "muted", text: "Nothing in it yet." }),
    p ? [h("h4", { text: "Pricing" }), modPricingTable(mod)] : null,
    isDraft ? null : [h("h4", { text: "Review" }), modReviewTable(mod, (what) => modDialog?.finish(what)),
      mod.status === "review" ? h("p", { class: "muted small-text", text: "A change made during the review clears the approvals of the other parties, who review it again." }) : null],
    approved ? [h("h4", { text: "Signing" }),
      // A step passed over (a signed copy kept without it) reads as not recorded, not as done.
      h("ul", { class: "mod-steps" }, [["Sent to the client", Boolean(mod.sentAt), ["partial", "executed"].includes(stage)], ["Signed by the client", Boolean(mod.partialAt), stage === "executed"], ["Fully executed", stage === "executed", false], ["Applied to the lease", Boolean(mod.appliedAt), false]]
        .map(([label, done, passed]) => h("li", {}, h("span", { class: `badge ${done ? "ok" : "muted"}`, text: done ? "Done" : passed ? "Not recorded" : "To do" }), h("span", { text: label })))),
      mod.copies.length ? h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
        h("thead", {}, h("tr", {}, ["Signed copy", "Which", "Kept"].map((t) => h("th", { text: t })))),
        h("tbody", {}, mod.copies.map((c) => h("tr", {},
          h("td", {}, h("a", { href: `/api/lease-documents/${encodeURIComponent(c.ref)}`, target: "_blank", rel: "noopener", text: c.name })),
          h("td", { class: "small-text", text: c.stage === "executed" ? "Fully executed" : "Signed by the client" }),
          h("td", { class: "small-text", text: modBy(c.at, c.by) })))))) : h("p", { class: "muted small-text", text: "No signed copy yet. The PDF for signing has a signature field for each party; the copies that come back are kept here and with the lease's documents." })] : null,
    mod.effects?.length && !isDraft ? [h("h4", { text: mod.appliedAt ? "What it changed on the lease" : "What it changes on the lease" }),
      h("ul", { class: "mod-effects" }, mod.effects.map((t) => h("li", { text: t }))),
      stage === "executed" && !mod.appliedAt ? h("p", { class: "message warn", text: "Fully executed, but not applied to the lease yet: the lease still reads as it did before this MOD." }) : null] : null,
    mod.events?.length ? [h("h4", { text: "History" }), h("ul", { class: "mod-history" }, mod.events.map((e) => h("li", {}, h("span", { text: modEventText(e) }), h("span", { class: "muted small-text", text: ` ${modBy(e.at, e.by)}` }))))] : null,
    h("p", { class: "muted small-text", text: `${isDraft ? "A draft: it follows its lease until it is sent, and changes nothing on the lease." : mod.appliedAt ? "Fully executed, and applied to the lease." : approved ? "Approved by everyone who reviews it. It changes nothing on the lease until it is fully executed and applied." : "As it read when it was sent for review, or last changed there. It changes nothing on the lease yet."} Written ${modBy(mod.createdAt, mod.createdBy)}${mod.updatedAt !== mod.createdAt ? `; changed ${modBy(mod.updatedAt, mod.updatedBy)}` : ""}.` }));
  const acts = may || reviewer;
  const actions = [];
  if (may && isDraft) actions.push({ label: "Delete", kind: "danger", value: "delete", more: true });
  if (!isDraft && acts && stage !== "executed") actions.push({ label: "Send back to draft", value: "withdraw", more: true });
  if (may && stage === "sent") actions.push({ label: "Not sent after all", value: "unsent", more: true });
  if (may && stage === "approved") actions.push({ label: "Keep the client's signed copy", value: { copy: "partial" }, more: true });
  if (may && ["approved", "sent"].includes(stage)) actions.push({ label: "Keep the fully executed copy", value: { copy: "executed" }, more: true });
  if (!location.hash.startsWith("#lease/")) actions.push({ label: "Open the lease", value: "lease", more: acts });
  actions.push({ label: "Close", kind: acts ? "secondary" : "primary", value: null });
  if (may && isDraft) {
    actions.push({ label: "Edit", kind: mod.ready ? "secondary" : "primary", value: "edit" });
    if (mod.ready) actions.push({ label: "Send for review", kind: "primary", value: "submit" });
  }
  if (mod.status === "review" && reviewer) actions.push({ label: "Change", kind: "secondary", value: "edit" });
  if (toApprove.length) actions.push({ label: `Approve for ${MOD_PARTIES[toApprove[0]]}`, kind: "primary", value: { approve: toApprove[0] } });
  // The paper itself: for signing once it is approved, a draft to read before.
  if (mod.language.length) actions.push({ label: approved ? "PDF for signing" : "Preview the PDF", kind: "secondary", close: false, onClick: () => { window.open(`/api/mods/${mod.id}/pdf`, "_blank", "noopener"); } });
  if (may && stage === "approved") actions.push({ label: "Mark as sent", kind: "primary", value: "sent" });
  if (may && stage === "sent") actions.push({ label: "Client's signed copy", kind: "primary", value: { copy: "partial" } });
  if (may && stage === "partial") actions.push({ label: "Fully executed copy", kind: "primary", value: { copy: "executed" } });
  if (may && stage === "executed" && !mod.appliedAt) actions.push({ label: "Apply to the lease", kind: "primary", value: "apply" });
  const result = await openDialog({ title: `MOD ${mod.number}: ${mod.companyName}${mod.leaseReference ? `, lease ${mod.leaseReference}` : ""}`, body, wide: true, actions, onOpen: (d) => { modDialog = d; } });
  const changed = () => {
    if (state.view === "mods") loadMods();
    onChange();
  };
  try {
    if (result === "lease") {
      location.hash = `#lease/${mod.leaseId}`;
      return null;
    }
    if (result === "edit") {
      const saved = await editMod(mod.leaseId, mod);
      if (saved) {
        toast(`MOD ${saved.number} saved.`);
        changed();
      }
      return openMod(id, onChange);
    }
    if (result === "submit") {
      if (await confirmDialog(`Send MOD ${mod.number} for review by ${modPartyList(mod.review.needed)}? What it says now is kept as it is, and each of them approves it.`, { title: "Send for review", confirmLabel: "Send" })) {
        await api(`/api/mods/${mod.id}/submit`, { method: "POST", body: {} });
        toast(`MOD ${mod.number} sent for review.`);
        changed();
      }
      return openMod(id, onChange);
    }
    if (result?.approve) {
      const done = (await api(`/api/mods/${mod.id}/approve`, { method: "POST", body: { party: result.approve } })).mod;
      toast(done.status === "approved" ? `MOD ${mod.number} is approved by everyone who reviews it.` : `Approved for ${MOD_PARTIES[result.approve]}. Still waiting for ${modPartyList(done.review.missing)}.`);
      changed();
      return openMod(id, onChange);
    }
    if (result?.unapprove) {
      if (await confirmDialog(`Take ${MOD_PARTIES[result.unapprove]}'s approval of MOD ${mod.number} back?${mod.status === "approved" ? " It is in review again until it is given." : ""}`, { title: "Take the approval back", confirmLabel: "Take back" })) {
        await api(`/api/mods/${mod.id}/unapprove`, { method: "POST", body: { party: result.unapprove } });
        toast(`${MOD_PARTIES[result.unapprove]}'s approval taken back.`);
        changed();
      }
      return openMod(id, onChange);
    }
    if (result === "sent") {
      const done = await formDialog({
        title: `MOD ${mod.number} sent to the client`,
        intro: h("p", { class: "muted full-row", text: "Marks it as sent for signing. The PDF for signing is the paper to send; nothing is emailed from here." }),
        fields: [{ name: "note", label: "A note (optional)", placeholder: "Emailed to their office manager" }],
        submitLabel: "Mark as sent",
        onSubmit: (v) => api(`/api/mods/${mod.id}/sent`, { method: "POST", body: { note: v.note } })
      });
      if (done) {
        toast(`MOD ${mod.number} is with the client.`);
        changed();
      }
      return openMod(id, onChange);
    }
    if (result === "unsent") {
      await api(`/api/mods/${mod.id}/sent`, { method: "POST", body: { sent: false } });
      toast(`MOD ${mod.number} is approved, and not yet sent.`);
      changed();
      return openMod(id, onChange);
    }
    if (result?.copy) {
      const kept = await modKeepCopy(mod, result.copy);
      if (kept) {
        if (kept.notApplied) toast(`The copy is kept. ${kept.notApplied}`, "error");
        else toast(result.copy === "partial" ? `The client's signed copy of MOD ${mod.number} is kept.` : kept.mod.appliedAt ? `MOD ${mod.number} is fully executed, and applied to the lease.` : `MOD ${mod.number} is fully executed.`);
        changed();
      }
      return openMod(id, onChange);
    }
    if (result === "apply") {
      const sure = await confirmDialog(mod.effects.length ? `Apply MOD ${mod.number} to the lease? ${mod.effects.join(" ")} This can't be undone from here: a later change is another MOD, or an edit of the lease.` : `Apply MOD ${mod.number}? It is wording only: nothing on the lease changes.`, { title: "Apply to the lease", confirmLabel: "Apply" });
      if (sure) {
        await api(`/api/mods/${mod.id}/apply`, { method: "POST", body: {} });
        toast(`MOD ${mod.number} applied to the lease.`);
        changed();
      }
      return openMod(id, onChange);
    }
    if (result === "withdraw") {
      const sent = await formDialog({
        title: `Send MOD ${mod.number} back to draft`,
        intro: h("p", { class: "muted full-row", text: "It leaves the review to be changed, every approval it has is cleared, and it follows the lease as it stands now. It is sent for review again when it is ready." }),
        fields: [{ name: "note", label: "Why it goes back", type: "textarea", rows: 3, required: true, placeholder: "The tenant asked for eighteen months, not twelve." }],
        submitLabel: "Send back",
        onSubmit: (v) => api(`/api/mods/${mod.id}/withdraw`, { method: "POST", body: { note: v.note } })
      });
      if (sent) {
        toast(`MOD ${mod.number} is a draft again.`);
        changed();
      }
      return openMod(id, onChange);
    }
    if (result === "delete") {
      if (!(await confirmDialog(`Delete MOD ${mod.number}? Only a draft can be deleted, and it can't be brought back.`, { danger: true, confirmLabel: "Delete" }))) return openMod(id, onChange);
      await api(`/api/mods/${mod.id}`, { method: "DELETE" });
      toast(`MOD ${mod.number} deleted.`);
      changed();
    }
  } catch (error) {
    toast(error.message, "error");
    return openMod(id, onChange);
  }
  leaveRecord("mod", "#mods");
  return null;
}

/**
 * Keeps a signed copy of a MOD: the client's (partial), or the fully executed one, which can
 * be applied to the lease in the same step. Resolves { mod, notApplied }, or null.
 */
async function modKeepCopy(mod, stage) {
  const fileInput = h("input", { type: "file", accept: ".pdf,.png,.jpg,.jpeg" });
  const executed = stage === "executed";
  return formDialog({
    title: executed ? `MOD ${mod.number}: the fully executed copy` : `MOD ${mod.number}: the client's signed copy`,
    intro: h("p", { class: "muted full-row", text: executed ? "The MOD signed by both parties. It is kept with the lease's documents, and the MOD can't be changed after this." : "The MOD as the client signed it, before it is countersigned. It is kept with the lease's documents." }),
    fields: [
      { node: h("label", { class: "full-row" }, h("span", { text: "The signed copy" }), fileInput, h("span", { class: "hint", text: "A PDF, or a PNG or JPEG scan, up to 25 MB." })) },
      ...(executed ? [
        { name: "apply", label: "Apply it to the lease now", type: "checkbox", value: true, hint: "Without this the copy is kept and the lease stays as it is, until Apply to the lease." },
        { node: h("div", { class: "full-row small-text" }, mod.effects.length ? [h("strong", { text: "Applied, it changes the lease:" }), h("ul", { class: "mod-effects" }, mod.effects.map((t) => h("li", { text: t })))] : h("span", { class: "muted", text: "It is wording only: nothing on the lease changes when it is applied." })) }
      ] : [])
    ],
    submitLabel: executed ? "Keep, fully executed" : "Keep the copy",
    onSubmit: async (v) => {
      const file = fileInput.files[0];
      if (!file) throw new Error("Choose the signed copy.");
      if (file.size > 25 * 1048576) throw new Error("That file is larger than 25 MB; save it smaller (a scan in black and white, or at a lower resolution).");
      const headers = { "content-type": "application/octet-stream" };
      if (state.csrfToken) headers["x-csrf-token"] = state.csrfToken;
      const res = await fetch(`/api/mods/${mod.id}/copies?${new URLSearchParams({ stage, name: file.name, ...(executed && v.apply ? { apply: "1" } : {}) })}`, { method: "POST", headers, body: file, credentials: "same-origin" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `The copy couldn't be kept (HTTP ${res.status}).`);
      return data;
    }
  });
}

// --- writing one -----------------------------------------------------------------------------------------

/** The same day a year on: where an annual renewal's term would end. */
function modYearOn(day) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Writes a MOD to a lease, or changes a draft: its number, a section for each thing it does
 * (added from the section templates), the pricing, and notes. What it would say is asked of the
 * server as it is written, and shown beside each part. Resolves the saved MOD, or null.
 */
async function editMod(leaseId, mod = null) {
  let lease;
  let templates;
  let nextNumber = mod?.number || "";
  try {
    [{ lease }, { templates }] = await Promise.all([api(`/api/leases/${leaseId}`), api("/api/mod-templates")]);
    if (!mod) ({ nextNumber } = await api(`/api/leases/${leaseId}/mods/preview`, { method: "POST", body: {} }));
  } catch (error) {
    toast(error.message, "error");
    return null;
  }
  const sectionTemplates = templates.filter((t) => t.kind !== "rent");
  const rentTemplates = templates.filter((t) => t.kind === "rent");
  // As the lease's rent stands at the latest: a MOD may have changed how it is worked out.
  const fixed = (lease.rentModeLatest || lease.rentMode) === "fixed";
  const inReview = Boolean(mod) && mod.status !== "draft";
  const roomNames = new Map((mod?.rooms || []).map((r) => [r.officeId, r.name]));
  const draft = {
    sections: (mod?.sections || []).map((s) => ({ key: s.key, templateId: s.templateId, kind: s.kind, name: s.name, wording: s.wording, fields: { ...s.fields }, custom: s.custom || "", ownWords: Boolean(s.custom) })),
    pricing: mod?.pricing ? {
      effectiveDate: mod.pricing.effectiveDate || "", mode: mod.pricing.mode, flatMonthly: mod.pricing.flatMonthly ?? "",
      rooms: Object.fromEntries(Object.entries(mod.pricing.choices || {}).map(([k, c]) => [k, { basis: c.basis, rate: c.rate ?? "", monthly: c.monthly ?? "" }])),
      templateId: mod.pricing.templateId, name: mod.pricing.name, wording: mod.pricing.wording, custom: mod.pricing.custom || "", ownWords: Boolean(mod.pricing.custom)
    } : null
  };
  const given = (v) => (v === "" || v === null || v === undefined ? null : v);
  const content = () => ({
    sections: draft.sections.map((s) => ({ key: s.key, templateId: s.templateId, kind: s.kind, name: s.name, wording: s.wording, fields: s.fields, custom: s.ownWords ? s.custom : null })),
    pricing: draft.pricing ? {
      effectiveDate: given(draft.pricing.effectiveDate), mode: draft.pricing.mode, flatMonthly: given(draft.pricing.flatMonthly),
      rooms: Object.fromEntries(Object.entries(draft.pricing.rooms).filter(([, c]) => c.basis !== "lease").map(([k, c]) => [k, { basis: c.basis, rate: given(c.rate), monthly: given(c.monthly) }])),
      templateId: draft.pricing.templateId, name: draft.pricing.name, wording: draft.pricing.wording, custom: draft.pricing.ownWords ? draft.pricing.custom : null
    } : null
  });

  let last = null;
  let asked = 0;
  const outs = new Map();
  const state2 = { priceRows: new Map(), priceSig: null, price: null };
  const sectionsBox = h("div", { class: "stack" });
  const pricingBox = h("div", { class: "stack" });
  const readBox = h("div", { class: "stack" });
  const trouble = h("p", { class: "message error", hidden: true });

  async function ask() {
    asked += 1;
    const mine = asked;
    try {
      const { preview } = await api(`/api/leases/${lease.id}/mods/preview`, { method: "POST", body: content() });
      if (mine !== asked) return;
      last = preview;
      trouble.hidden = true;
      paint(preview);
    } catch (error) {
      if (mine !== asked) return;
      trouble.textContent = error.message;
      trouble.hidden = false;
    }
  }
  const refresh = debounce(ask, 300);

  const labelled = (label, input, { half = true, hint = null } = {}) => h("label", { class: half ? "half" : null }, h("span", { text: label }), input, hint ? h("span", { class: "hint", text: hint }) : null);
  function dateField(obj, name, { min = null, max = null, onSet = null } = {}) {
    const input = h("input", { type: "date" });
    input.value = obj[name] || "";
    if (min) input.min = min;
    if (max) input.max = max;
    input.addEventListener("input", () => {
      obj[name] = input.value;
      if (onSet) onSet();
      refresh();
    });
    return input;
  }
  /** Wording written by hand in place of the template's: the link that turns it on and off, and its box. */
  function ownWording(part, generated) {
    const box = h("textarea", { rows: 3, "aria-label": "The wording, written by hand" });
    box.value = part.custom || "";
    box.addEventListener("input", () => {
      part.custom = box.value;
      refresh();
    });
    const wrap = h("div", { class: "stack", hidden: !part.ownWords }, box, h("span", { class: "hint", text: "Written by hand for this MOD: it says exactly this, and nothing in it is filled in for you." }));
    const toggle = h("button", { type: "button", class: "link-btn small-text", text: part.ownWords ? "Use the template's wording" : "Write the wording by hand" });
    toggle.addEventListener("click", () => {
      part.ownWords = !part.ownWords;
      if (part.ownWords && !part.custom) {
        part.custom = generated() || "";
        box.value = part.custom;
      }
      wrap.hidden = !part.ownWords;
      toggle.textContent = part.ownWords ? "Use the template's wording" : "Write the wording by hand";
      refresh();
    });
    return { wrap, toggle };
  }

  /** The rooms free for an added room's dates, with the one already chosen kept in the list. */
  function roomChoice(s) {
    const select = h("select", { "aria-label": "Room" }, h("option", { value: "", text: "Give the date first" }));
    const hint = h("span", { class: "hint" });
    let loads = 0;
    async function load() {
      const from = s.fields.from;
      if (!from) return;
      loads += 1;
      const mine = loads;
      const until = draft.sections.find((x) => x.kind === "term" && x.fields.endDate)?.fields.endDate || lease.endDate;
      let found = [];
      let failed = "";
      try {
        found = (await api(`/api/offices?${new URLSearchParams({ freeFrom: from, ...(until ? { freeTo: until } : {}) })}`)).offices;
      } catch (error) {
        failed = error.message;
      }
      if (mine !== loads) return;
      const rooms = found.filter((o) => !lease.offices.some((x) => x.officeId === o.id));
      const chosen = s.fields.officeId;
      const kept = chosen && !rooms.some((o) => o.id === chosen) ? [h("option", { value: String(chosen), text: `${roomNames.get(chosen) || "The room chosen"} (not free for those dates)` })] : [];
      select.replaceChildren(h("option", { value: "", text: rooms.length ? "Choose a room" : "No room is free for those dates" }), ...kept,
        ...rooms.map((o) => h("option", { value: String(o.id), text: [o.name, officeWhere(o), o.sqft !== null ? fmtSqft(o.sqft) : "no size", o.freeShare < 100 ? `${o.freeShare}% free` : null].filter(Boolean).join(" · ") })));
      select.value = chosen ? String(chosen) : "";
      for (const o of rooms) roomNames.set(o.id, o.name);
      hint.textContent = failed || (rooms.length ? `${rooms.length} free from ${dateText(from)}${until ? ` to ${dateText(until)}` : ""}.` : "");
    }
    select.addEventListener("change", () => {
      s.fields.officeId = Number(select.value) || null;
      refresh();
    });
    return { node: h("label", {}, h("span", { text: "Room" }), select, hint), load };
  }

  function sectionCard(s, i) {
    const out = { text: null, issues: h("ul", { class: "mod-issues", hidden: true }), generated: "" };
    outs.set(s.key, out);
    const fields = [];
    if (s.kind === "term") {
      fields.push(labelled("New end date", dateField(s.fields, "endDate"), { hint: lease.endDate ? `The lease ends on ${dateText(lease.endDate)} now.` : "The lease has no end date now." }));
    } else if (s.kind === "add_room") {
      const rooms = roomChoice(s);
      fields.push(labelled("From (its first day in the lease)", dateField(s.fields, "from", { min: lease.startDate, onSet: () => rooms.load() })));
      const share = h("input", { type: "number", step: "0.01", min: "0.01", max: "100", placeholder: "100" });
      share.value = s.fields.sharePct ?? "";
      share.addEventListener("input", () => {
        s.fields.sharePct = share.value === "" ? null : Number(share.value);
        refresh();
      });
      fields.push(labelled("Share of the room (%)", share, { hint: "Empty for the whole room." }), rooms.node);
      rooms.load();
    } else if (s.kind === "remove_room") {
      const select = h("select", {}, h("option", { value: "", text: lease.offices.length ? "Choose a room" : "The lease has no rooms" }),
        lease.offices.map((o) => h("option", { value: String(o.officeId), text: [o.name, o.floorName, o.sqft !== null ? fmtSqft(o.sqft) : null].filter(Boolean).join(" · ") })));
      select.value = s.fields.officeId ? String(s.fields.officeId) : "";
      select.addEventListener("change", () => {
        s.fields.officeId = Number(select.value) || null;
        refresh();
      });
      fields.push(labelled("Room", select), labelled("Its last day in the lease", dateField(s.fields, "lastDay", { min: lease.startDate }), { hint: "It is free from the next day." }));
    } else if (s.kind === "commencement") {
      fields.push(labelled("New commencement date", dateField(s.fields, "date"), { hint: `It is ${dateText(lease.commencementDate)} now. The yearly increases are counted from it.` }));
    } else {
      const box = h("textarea", { rows: 4, placeholder: "What this section says. Bullets are fine: Contracts writes the formal wording." });
      box.value = s.fields.text || "";
      box.addEventListener("input", () => {
        s.fields.text = box.value;
        refresh();
      });
      fields.push(labelled("Wording", box, { half: false }));
    }
    const move = (by) => {
      const j = i + by;
      if (j < 0 || j >= draft.sections.length) return;
      [draft.sections[i], draft.sections[j]] = [draft.sections[j], draft.sections[i]];
      drawSections();
      refresh();
    };
    const own = s.kind === "text" ? null : ownWording(s, () => out.generated);
    if (s.kind !== "text") out.text = h("p", { class: "mod-text pre", text: "…" });
    return h("div", { class: "mod-card" },
      h("div", { class: "panel-head" },
        h("div", {}, h("strong", { text: `${i + 1}. ${s.name}` }), h("span", { class: "muted small-text", text: MOD_KINDS[s.kind] })),
        h("div", { class: "btn-row" },
          h("button", { type: "button", class: "link-btn small-text", text: "Up", disabled: i === 0, title: "Move this section up", onclick: () => move(-1) }),
          h("button", { type: "button", class: "link-btn small-text", text: "Down", disabled: i === draft.sections.length - 1, title: "Move this section down", onclick: () => move(1) }),
          h("button", { type: "button", class: "link-btn danger-text small-text", text: "Remove", onclick: () => {
            draft.sections.splice(i, 1);
            drawSections();
            refresh();
          } }))),
      h("div", { class: "form-grid" }, fields),
      out.text, own ? own.wrap : null, out.issues,
      own ? h("div", {}, own.toggle) : null);
  }

  function drawSections() {
    outs.clear();
    sectionsBox.replaceChildren(...(draft.sections.length ? draft.sections.map(sectionCard)
      : [h("p", { class: "muted", text: "Nothing in it yet. Add a section for each thing the MOD does: a renewal that also adds a room is two sections." })]));
  }

  const addSelect = h("select", { "aria-label": "Section to add" }, sectionTemplates.length ? sectionTemplates.map((t) => h("option", { value: String(t.id), text: t.name })) : h("option", { value: "", text: "No section templates: make one from the MODs page" }));
  const addRow = h("div", { class: "mod-add" }, addSelect, h("button", { type: "button", class: "secondary small", text: "Add section", disabled: !sectionTemplates.length, onclick: () => {
    const t = sectionTemplates.find((x) => String(x.id) === addSelect.value);
    if (!t) return;
    const fields = t.kind === "term" ? { endDate: lease.endDate ? modYearOn(lease.endDate) : "" }
      : t.kind === "add_room" ? { officeId: null, from: leaseChangeDay(lease), sharePct: null }
        : t.kind === "remove_room" ? { officeId: null, lastDay: "" }
          : t.kind === "commencement" ? { date: "" } : { text: t.wording || "" };
    draft.sections.push({ key: `k${Date.now().toString(36)}${draft.sections.length}`, templateId: t.id, kind: t.kind, name: t.name, wording: t.wording, fields, custom: "", ownWords: false });
    drawSections();
    ask();
    sectionsBox.lastElementChild?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  } }));

  // --- pricing ---
  function addPricing() {
    const renewal = draft.sections.some((s) => s.kind === "term");
    const first = (last?.sections || []).map((s) => s.date).filter(Boolean).sort()[0];
    const escalates = (t) => /\{\s*escalation rate\s*\}/i.test(t.wording);
    const t = (renewal && lease.escalationPct ? rentTemplates.find(escalates) : rentTemplates.find((x) => !escalates(x))) || rentTemplates[0] || null;
    draft.pricing = { effectiveDate: first || leaseChangeDay(lease), mode: fixed ? "flat" : "rooms", flatMonthly: "", rooms: {}, templateId: t?.id ?? null, name: t?.name || MOD_KINDS.rent, wording: t?.wording || "", custom: "", ownWords: false };
    drawPricing();
    ask();
  }

  function drawPricing() {
    state2.priceRows.clear();
    state2.priceSig = null;
    state2.price = null;
    const p = draft.pricing;
    if (!p) {
      pricingBox.replaceChildren(
        h("p", { class: "muted small-text", text: "No pricing in this MOD: the rent stays as the lease has it. Pricing is always its own choice, so add it whenever the rent changes: at a renewal, with a room added or removed, or for a new rate." }),
        h("div", { class: "btn-row" }, h("button", { type: "button", class: "secondary small", text: "Add pricing", onclick: addPricing })));
      return;
    }
    const roomsBody = h("tbody", {});
    const roomsWrap = h("div", { class: "table-wrap", hidden: p.mode !== "rooms" }, h("table", { class: "table compact mod-pricing" },
      h("thead", {}, h("tr", {}, ["Room", "Size", "Priced", "A month"].map((t) => h("th", { text: t })))), roomsBody));
    const flat = h("input", { type: "number", step: "0.01", min: "0", placeholder: fixed ? "The lease's rent" : "" });
    flat.value = p.flatMonthly ?? "";
    flat.addEventListener("input", () => {
      p.flatMonthly = flat.value;
      refresh();
    });
    const flatWrap = labelled("Flat monthly rent ($)", flat, { hint: fixed ? "Empty to keep the rent the lease has." : "One rent for the whole lease, whatever rooms it has." });
    flatWrap.hidden = p.mode !== "flat";
    const mode = h("select", {}, h("option", { value: "rooms", text: "A rate for each room" }), h("option", { value: "flat", text: "A flat rate for the whole lease" }));
    mode.value = p.mode;
    mode.addEventListener("change", () => {
      p.mode = mode.value;
      roomsWrap.hidden = p.mode !== "rooms";
      flatWrap.hidden = p.mode !== "flat";
      ask();
    });
    // The rent line's wording: a rent template, or the wording it was added with if that has since changed or gone.
    const current = rentTemplates.find((t) => t.id === p.templateId && t.wording === p.wording);
    const wording = h("select", {},
      current ? null : h("option", { value: "kept", text: p.wording ? `${p.name} (as it was when added)` : "Choose the wording" }),
      rentTemplates.map((t) => h("option", { value: String(t.id), text: t.name })));
    wording.value = current ? String(current.id) : "kept";
    wording.addEventListener("change", () => {
      const t = rentTemplates.find((x) => String(x.id) === wording.value);
      if (!t) return;
      p.templateId = t.id;
      p.name = t.name;
      p.wording = t.wording;
      refresh();
    });
    const price = { roomsBody, totals: h("p", { class: "mod-totals" }), text: h("p", { class: "mod-text pre", text: "…" }), issues: h("ul", { class: "mod-issues", hidden: true }), generated: "" };
    state2.price = price;
    const own = ownWording(p, () => price.generated);
    pricingBox.replaceChildren(h("div", { class: "mod-card" },
      h("div", { class: "panel-head" },
        h("div", {}, h("strong", { text: "Pricing" }), h("span", { class: "muted small-text", text: "The rent line" })),
        h("div", { class: "btn-row" }, h("button", { type: "button", class: "link-btn danger-text small-text", text: "Remove", onclick: () => {
          draft.pricing = null;
          drawPricing();
          ask();
        } }))),
      h("div", { class: "form-grid" },
        labelled("The rent takes effect on", dateField(p, "effectiveDate", { min: lease.startDate })),
        labelled("Priced by", mode),
        flatWrap),
      roomsWrap,
      price.totals,
      h("div", { class: "form-grid" }, labelled("Wording of the rent line", wording, { half: false })),
      price.text, own.wrap, price.issues,
      h("div", {}, own.toggle)));
  }

  /** One room's row in the pricing: how it is priced, the rate or rent that asks for, and what it comes to. */
  function priceRow(r) {
    const p = draft.pricing;
    const choice = p.rooms[r.officeId] || (p.rooms[r.officeId] = { basis: fixed ? "standard" : "lease", rate: "", monthly: "" });
    const basis = h("select", { "aria-label": `How ${r.name} is priced` }, Object.entries(MOD_BASES).filter(([k]) => k !== "lease" || !fixed).map(([k, label]) => h("option", { value: k, text: label })));
    basis.value = choice.basis;
    const rate = h("input", { type: "number", step: "0.0001", min: "0", placeholder: "$ a sq ft", "aria-label": `${r.name}: rate a square foot a month` });
    rate.value = choice.rate ?? "";
    const monthly = h("input", { type: "number", step: "0.01", min: "0", placeholder: "or $ a month", "aria-label": `${r.name}: rent a month` });
    monthly.value = choice.monthly ?? "";
    const show = () => {
      rate.hidden = !["tenant", "room"].includes(choice.basis);
      monthly.hidden = choice.basis !== "room";
    };
    show();
    basis.addEventListener("change", () => {
      choice.basis = basis.value;
      show();
      ask();
    });
    rate.addEventListener("input", () => {
      choice.rate = rate.value;
      refresh();
    });
    monthly.addEventListener("input", () => {
      choice.monthly = monthly.value;
      refresh();
    });
    const row = { note: h("div", { class: "muted small-text" }), out: h("td", { class: "small-text" }) };
    row.node = h("tr", {},
      h("td", {}, h("strong", { text: r.name }), row.note),
      h("td", { class: "small-text", text: fmtSqft(r.sqft) }),
      h("td", {}, h("div", { class: "mod-price-inputs" }, basis, rate, monthly)),
      row.out);
    return row;
  }

  function paintPricing(preview) {
    const p = preview.pricing;
    const price = state2.price;
    if (!p || !price || !draft.pricing) return;
    if (p.mode === "rooms") {
      const sig = p.rooms.map((r) => r.officeId).join();
      if (sig !== state2.priceSig) {
        state2.priceSig = sig;
        state2.priceRows = new Map(p.rooms.map((r) => [r.officeId, priceRow(r)]));
        price.roomsBody.replaceChildren(...(p.rooms.length ? p.rooms.map((r) => state2.priceRows.get(r.officeId).node) : [emptyRow(4, "The lease has no rooms: add one in a section, or price it at a flat rate.")]));
      }
      for (const r of p.rooms) {
        const row = state2.priceRows.get(r.officeId);
        row.note.textContent = [r.existing ? r.className : `added by this MOD, from ${r.joins ? dateText(r.joins) : "a day to give"}`, r.removed && r.leaves ? `leaves after ${dateText(r.leaves)}` : null, r.sharePct < 100 ? `${r.sharePct}% of the room` : null].filter(Boolean).join(" · ");
        row.node.classList.toggle("muted", !r.counted && Boolean(p.effectiveDate));
        row.out.replaceChildren(...(!p.effectiveDate ? [""] : !r.counted ? ["Not in the lease that day"]
          : r.monthly === null ? [h("span", { class: "danger-text", text: r.problem || "Not worked out" })]
            : [h("strong", { text: fmtMoney(r.monthly) }), r.rate !== null ? h("div", { class: "muted", text: fmtRate(r.rate) }) : ""]));
      }
    }
    price.generated = p.generated;
    price.totals.replaceChildren(...(p.before === null && p.after === null ? [h("span", { class: "muted", text: "The rent before and after shows here once the day and the prices are given." })]
      : ["Rent a month: ", h("strong", { text: fmtMoney(p.before) }), " before, ", h("strong", { text: p.after === null ? "not worked out yet" : fmtMoney(p.after) }), p.effectiveDate ? ` from ${dateText(p.effectiveDate)}` : "",
        p.difference === null ? "" : h("span", { class: `badge ${p.difference > 0 ? "warn" : p.difference < 0 ? "ok" : "muted"}`, text: rentChangeText(p.difference) })]));
    price.text.textContent = p.text || "No wording yet.";
    price.issues.replaceChildren(...p.issues.map((t) => h("li", { text: t })));
    price.issues.hidden = !p.issues.length;
  }

  function paint(preview) {
    for (const r of preview.rooms) roomNames.set(r.officeId, r.name);
    for (const s of preview.sections) {
      const out = outs.get(s.key);
      if (!out) continue;
      out.generated = s.generated;
      if (out.text) out.text.textContent = s.text || "No wording yet.";
      out.issues.replaceChildren(...s.issues.map((t) => h("li", { text: t })));
      out.issues.hidden = !s.issues.length;
    }
    paintPricing(preview);
    const left = preview.problems.length;
    readBox.replaceChildren(
      preview.language.length ? h("div", {}, h("p", { text: MOD_PURPOSE }), h("ol", { class: "mod-language" }, preview.language.map((t) => h("li", { class: "pre", text: t })))) : h("p", { class: "muted", text: "Nothing yet." }),
      h("p", {}, h("span", { class: `badge ${preview.ready ? "ok" : "warn"}`, text: preview.ready ? (inReview ? "Nothing is missing" : "Ready to send for review") : `${left} ${left === 1 ? "thing" : "things"} to finish before it can be ${inReview ? "saved" : "sent for review"}` }),
        preview.sections.length || preview.pricing ? modTagBadges(preview) : null));
  }

  const number = h("input", { type: "text", maxlength: "20", required: true });
  number.value = nextNumber;
  const notes = h("textarea", { rows: 2, placeholder: "Why this MOD: the tenant's email of the 3rd, what was agreed…" });
  notes.value = mod?.notes || "";
  const body = h("div", { class: "stack mod-editor" },
    trouble,
    inReview ? h("p", { class: "message warn", text: `MOD ${mod.number} is in review. Saving a change keeps what it then says, and clears the approvals of the other parties, who review it again. Your own approval stays.` }) : null,
    h("p", { class: "muted small-text", text: `${lease.companyName}${lease.reference ? `, lease ${lease.reference}` : ""}: ${dateText(lease.startDate)} to ${lease.endDate ? dateText(lease.endDate) : "no end date"}; ${rentText(lease)} now; ${lease.escalationPct ? `up ${lease.escalationPct}% each year from ${dateText(lease.commencementDate)}` : "no yearly increase"}.` }),
    h("div", { class: "form-grid" }, labelled("MOD number", number, { hint: "The next for this lease is suggested. Change it if the paper has another." })),
    h("h4", { text: "Sections" }),
    sectionsBox, addRow,
    h("h4", { text: "Pricing" }),
    pricingBox,
    h("h4", { text: "How it reads" }),
    readBox,
    h("div", { class: "form-grid" }, labelled("Notes (kept with the MOD, not part of it)", notes, { half: false })));
  drawSections();
  drawPricing();
  ask();
  return openDialog({
    title: mod ? `Edit MOD ${mod.number}: ${lease.companyName}` : `New MOD for ${lease.companyName}`,
    body, wide: true,
    actions: [
      { label: "Cancel", value: null },
      { label: inReview ? "Save the change" : mod ? "Save" : "Save as a draft", kind: "primary", onClick: async () => {
        if (!number.value.trim()) throw new Error("Give the MOD its number.");
        const payload = { number: number.value.trim(), notes: notes.value, ...content() };
        return (mod ? await api(`/api/mods/${mod.id}`, { method: "PUT", body: payload }) : await api(`/api/leases/${lease.id}/mods`, { method: "POST", body: payload })).mod;
      } }
    ],
    onOpen: () => { if (!draft.sections.length && !matchMedia("(pointer: coarse)").matches) addSelect.focus({ preventScroll: true }); }
  });
}

// --- Settings > MOD review (administrators) -----------------------------------------------------------------

async function settingsMods(body) {
  const { settings } = await api("/api/settings/mods");
  const { form } = settingsForm({
    title: "MOD review",
    intro: "A MOD sent for review is approved by Operations (those who change leases) and by Contracts. Finance (those who keep the books) approves it too when it changes the rent, unless that is turned off here.",
    fields: [
      { name: "financeReview", label: "Finance approves MODs that change the rent", type: "checkbox", value: settings.financeReview,
        hint: "Off: no MOD waits for Finance, and one in review that waited only for Finance is approved with the approvals it has. On again: MODs still in review that change the rent wait for Finance; ones already approved stay approved." }
    ],
    onSave: async (v) => {
      const saved = await api("/api/settings/mods", { method: "PUT", body: { financeReview: v.financeReview } });
      return saved.approved ? `Saved. ${saved.approved} ${saved.approved === 1 ? "MOD that waited only for Finance is" : "MODs that waited only for Finance are"} now approved.` : "Saved.";
    }
  });
  body.append(form);
}

// --- section templates --------------------------------------------------------------------------------------

/** The section templates: what a MOD's sections and its rent line are added from. */
// --- the document ---------------------------------------------------------------------------------------

/** A picture file as a data: URL. */
function modFileUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("That file couldn't be read."));
    reader.readAsDataURL(file);
  });
}

/**
 * The document template: what every MOD's PDF is written from. The lines around the MOD's own
 * wording, who signs for the landlord, the footer, the type and the logo.
 */
async function modDocument() {
  let document_;
  try {
    ({ document: document_ } = await api("/api/mod-document"));
  } catch (error) {
    toast(error.message, "error");
    return;
  }
  const places = document_.places.map((p) => `{${p}}`).join(", ");
  const logoBox = h("div", { class: "mod-logo" });
  const logoInput = h("input", { type: "file", accept: ".png,.jpg,.jpeg", hidden: true });
  const showLogo = (logo) => {
    logoBox.replaceChildren(
      logo ? h("img", { src: `/api/mod-document/logo/${encodeURIComponent(logo.ref)}`, alt: "The logo" }) : h("span", { class: "muted small-text", text: "No logo: the heading starts the page." }),
      h("button", { type: "button", class: "secondary small", text: logo ? "Change the logo" : "Add a logo", onclick: () => logoInput.click() }),
      logo ? h("button", { type: "button", class: "link-btn danger-text", text: "Remove", onclick: async () => {
        try {
          showLogo((await api("/api/mod-document/logo", { method: "DELETE" })).document.logo);
        } catch (error) {
          toast(error.message, "error");
        }
      } }) : "");
  };
  logoInput.addEventListener("change", async () => {
    const file = logoInput.files[0];
    logoInput.value = "";
    if (!file) return;
    try {
      if (file.size > 2 * 1048576) throw new Error("The logo is larger than 2 MB: save it smaller.");
      showLogo((await api("/api/mod-document/logo", { method: "PUT", body: { data: await modFileUrl(file), name: file.name } })).document.logo);
    } catch (error) {
      toast(error.message, "error");
    }
  });
  showLogo(document_.logo);
  const body = (v) => ({ landlord: v.landlord, agreement: v.agreement, heading: v.heading, opening: v.opening, listStyle: v.listStyle, closing: v.closing, witness: v.witness, signerName: v.signerName, signerTitle: v.signerTitle,
    footer: v.footer, typeface: v.typeface, fontSize: Number(v.fontSize), logoAlign: v.logoAlign });
  const saved = await formDialog({
    title: "Document template",
    wide: true,
    intro: h("p", { class: "muted full-row", text: `Every MOD's PDF is written from this: the heading, then the opening line, the MOD's own wording, the closing lines, and a signature block for each party. The wording here can have the places ${places}, which each MOD fills in.` }),
    fields: [
      { name: "landlord", label: "Landlord (the company's name, as it signs)", value: document_.landlord, half: true, placeholder: "Example Property Company, LLC" },
      { name: "agreement", label: "The agreement a MOD changes", value: document_.agreement, half: true, placeholder: "Lease Agreement" },
      { name: "heading", label: "Heading (centred, a line each)", type: "textarea", rows: 7, value: document_.heading },
      { name: "opening", label: "Opening line", value: document_.opening },
      { name: "listStyle", label: "The MOD's wording is set as", type: "select", value: document_.listStyle, half: true, options: [{ value: "numbers", label: "A numbered list" }, { value: "bullets", label: "A bulleted list" }, { value: "plain", label: "Paragraphs" }] },
      { name: "typeface", label: "Type", type: "select", value: document_.typeface, half: true, options: [{ value: "serif", label: "Times (serif)" }, { value: "sans", label: "Helvetica (sans-serif)" }] },
      { name: "closing", label: "Closing line", type: "textarea", rows: 2, value: document_.closing },
      { name: "witness", label: "Witness clause", type: "textarea", rows: 3, value: document_.witness },
      { type: "heading", label: "Signing for the landlord" },
      { name: "signerName", label: "Name", value: document_.signerName, half: true, hint: "Printed under the landlord's signature. Empty: a line to fill in." },
      { name: "signerTitle", label: "Title", value: document_.signerTitle, half: true },
      { type: "heading", label: "The page" },
      { name: "footer", label: "Footer (centred at the foot of each page)", value: document_.footer, placeholder: "100 Example Street, Suite 200, Sample City, ST 00000" },
      { name: "fontSize", label: "Type size (points)", type: "number", value: document_.fontSize, min: 9, max: 13, step: 0.5, half: true },
      { name: "logoAlign", label: "Logo", type: "select", value: document_.logoAlign, half: true, options: [{ value: "center", label: "Centred at the top" }, { value: "left", label: "At the top left" }, { value: "right", label: "At the top right" }] },
      { node: h("div", { class: "full-row" }, logoBox, logoInput, h("span", { class: "hint", text: "A PNG or JPEG. It is kept as soon as it is chosen." })) }
    ],
    extraActions: [{ label: "Save and preview", kind: "secondary", close: false, onClick: async (v) => {
      await api("/api/mod-document", { method: "PUT", body: body(v) });
      window.open("/api/mod-document/sample.pdf", "_blank", "noopener");
    } }],
    submitLabel: "Save",
    onSubmit: (v) => api("/api/mod-document", { method: "PUT", body: body(v) })
  });
  if (saved) toast("Document template saved.");
}

async function modTemplates() {
  const may = canDraftMods();
  const box = h("div", { class: "stack" });
  let dlg = null;
  async function render() {
    let templates;
    try {
      ({ templates } = await api("/api/mod-templates"));
    } catch (error) {
      box.replaceChildren(h("p", { class: "message error", text: error.message }));
      return;
    }
    box.replaceChildren(
      h("p", { class: "muted", text: "A MOD is built from these. Each has the wording for one thing a MOD does, with places in braces that the lease and the MOD fill in. A change here is for MODs written afterwards: one already written keeps the wording it was given." }),
      templates.length ? h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
        h("thead", {}, h("tr", {}, ["Template", "What it does", "Wording", ""].map((t) => h("th", { text: t })))),
        h("tbody", {}, templates.map((t) => h("tr", {},
          h("td", {}, h("strong", { text: t.name })),
          h("td", { class: "small-text nowrap", text: t.kindName }),
          h("td", { class: "small-text pre", text: t.wording || (t.kind === "text" ? "Written on each MOD." : "") }),
          h("td", {}, may ? h("div", { class: "btn-row" },
            h("button", { type: "button", class: "link-btn", text: "Edit", onclick: async () => { if (await editModTemplate(t)) render(); } }),
            h("button", { type: "button", class: "link-btn danger-text", text: "Remove", onclick: async () => {
              if (!(await confirmDialog(`Remove the template ${t.name}? MODs already written with it keep their wording.`, { danger: true, confirmLabel: "Remove" }))) return;
              try {
                await api(`/api/mod-templates/${t.id}`, { method: "DELETE" });
                render();
              } catch (error) {
                dlg?.showError(error.message);
              }
            } })) : null)))))) : h("p", { class: "muted", text: "No templates. A MOD needs at least one to add a section from." }),
      may ? h("div", { class: "btn-row" }, h("button", { type: "button", class: "secondary small", text: "New template", onclick: async () => { if (await editModTemplate(null)) render(); } })) : "");
  }
  render();
  await openDialog({ title: "Section templates", body: box, wide: true, onOpen: (d) => { dlg = d; } });
}

async function editModTemplate(template) {
  const places = h("p", { class: "hint full-row" });
  return formDialog({
    title: template ? `Edit ${template.name}` : "New section template",
    wide: true,
    fields: [
      { name: "name", label: "Name", required: true, value: template?.name || "", half: true, placeholder: "Add a storage room" },
      { name: "kind", label: "What it does", type: "select", half: true, value: template?.kind || "term", options: Object.entries(MOD_KINDS).map(([value, label]) => ({ value, label })),
        onChange: (input) => {
          const list = [...MOD_PLACES[input.value], "company", "lease"].map((k) => `{${k}}`).join(", ");
          places.textContent = input.value === "text" ? `An Other section is written on each MOD: wording here is what it starts with. It can have ${list}.`
            : input.value === "rent" ? `Wording for the rent line, chosen in a MOD's pricing. Places it can have, each filled in on the MOD: ${list}.`
              : `Places it can have, each filled in on the MOD: ${list}.`;
        } },
      { name: "wording", label: "Wording", type: "textarea", rows: 5, value: template?.wording || "", placeholder: "Update Clause 1. Demised Premises (A) to add Office {room}." },
      { node: places }
    ],
    submitLabel: template ? "Save" : "Add",
    onSubmit: async (v) => (template ? await api(`/api/mod-templates/${template.id}`, { method: "PUT", body: v }) : await api("/api/mod-templates", { method: "POST", body: v })).template
  });
}

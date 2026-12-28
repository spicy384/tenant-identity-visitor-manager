// 17-clearance.js: clearance validation. The validation tag on people and visitors,
// asking for validation (optionally with the last four of the SSN), and for the Security
// role the queue (#clearance) and validating, which is the only way a clearance is set.
// The digits are typed into a masked box and sent once; Security sees them only on asking,
// in the validation dialog, for a short while. Nothing here keeps them.

const CLEARANCE_STATUS = {
  unvalidated: { label: "Not validated", cls: "muted" },
  requested: { label: "Validation requested", cls: "warn" },
  validated: { label: "Validated", cls: "ok" },
  recheck: { label: "Re-check due", cls: "bad" }
};
const DIGITS_SHOWN_MS = 30 * 1000;
const clearanceView = { loaded: [] };
const holderKind = (x) => (x.kind === "visitor" ? "Visitor" : "Person");
const KIND_FILTER = { key: "kind", label: "People and visitors", value: holderKind };

const isSecurity = () => Boolean(state.config?.clearance?.security);
const canAskValidation = (kind) => isSecurity() || (kind === "person" ? canEditDirectory() : canEditVisitors());
const CLEARANCE_KEYS = ["clearanceStatus", "clearanceLevel", "clearanceGranted", "clearanceValidatedAt", "clearanceValidatedBy", "clearanceDebriefed", "clearanceDebriefedBy"];

/** The validation tag, or null when the caller doesn't see it. */
function clearanceTag(record) {
  const s = CLEARANCE_STATUS[record?.clearanceStatus];
  return s ? h("span", { class: `badge ${s.cls}`, text: s.label, title: "Clearance validation" }) : null;
}

/** When a visitor's validation runs out, as a date, or null. */
function recheckDue(record) {
  if (!record?.clearanceValidatedAt) return null;
  return record.clearanceValidatedAt + (state.config.clearance?.visitorRecheckDays || 90) * DAY_MS;
}

/**
 * The clearance block on a person's or visitor's dialog: the tag, what is on record (as far
 * as the caller sees it), and the buttons to ask for validation or (Security) validate.
 * `done` runs after a change so the dialog can refresh.
 */
function clearanceSection(kind, record, done) {
  if (record.clearanceStatus === undefined) return null;
  const dl = h("dl", { class: "facts inline-facts" });
  const fact = (label, value) => dl.append(h("dt", { text: label }), h("dd", { text: value }));
  if (record.clearanceLevel !== undefined) fact("Level", clearanceText(record));
  if (record.clearanceGranted) fact("Granted", fmtDate(Date.parse(`${record.clearanceGranted}T12:00:00`)));
  if (record.clearanceDebriefed) fact("Debriefed", `${fmtDate(Date.parse(`${record.clearanceDebriefed}T12:00:00`))}${record.clearanceDebriefedBy ? ` by ${record.clearanceDebriefedBy}` : ""}`);
  if (record.clearanceValidatedAt) fact("Validated", `${fmtDateTime(record.clearanceValidatedAt)}${record.clearanceValidatedBy ? ` by ${record.clearanceValidatedBy}` : ""}`);
  if (kind === "visitor" && record.clearanceValidatedAt) fact(record.clearanceStatus === "recheck" ? "Re-check was due" : "Re-check due", fmtDate(recheckDue(record)));
  const buttons = [];
  if (canAskValidation(kind) && record.clearanceStatus !== "requested") {
    buttons.push(h("button", { type: "button", class: "secondary small", text: record.clearanceStatus === "unvalidated" ? "Request validation" : "Request re-validation",
      onclick: async () => { if (await requestValidation(kind, record)) done(); } }));
  }
  if (isSecurity()) {
    buttons.push(h("button", { type: "button", class: "primary small", text: "Validate clearance", onclick: async () => {
      const request = record.clearanceStatus === "requested" ? (await api("/api/clearance/requests")).requests.find((q) => q.kind === kind && q.holderId === record.id) : null;
      if (await validateClearance(kind, record, request)) done();
    } }));
    // Security can correct the name of someone it has validated, and the validation stays.
    if (record.clearanceValidatedAt) {
      buttons.push(h("button", { type: "button", class: "secondary small", text: "Correct name", title: "Change their name and keep the validation", onclick: async () => { if (await correctClearedName(kind, record)) done(); } }));
    }
    // Only a clearance Security has validated can be ended by a debrief.
    if (record.clearanceLevel && record.clearanceValidatedAt) {
      buttons.push(h("button", { type: "button", class: "secondary small", text: "Debrief", onclick: async () => { if (await debriefClearance(kind, record)) done(); } }));
    }
  }
  return h("div", { class: "stack clearance-section" },
    h("h4", {}, "Clearance ", clearanceTag(record)),
    dl.children.length ? dl : null,
    record.clearanceStatus === "requested" ? h("p", { class: "muted small-text", text: "Waiting for the Security role to validate it." }) : null,
    buttons.length ? h("div", { class: "btn-row" }, buttons) : null);
}

/**
 * The Security role corrects the name of someone whose clearance it has validated. The
 * validation stays: renamed by anyone else, it would be taken off. Returns true when changed.
 */
async function correctClearedName(kind, record) {
  const name = kind === "visitor" ? visitorName(record) : personName(record);
  const done = await formDialog({
    title: `Correct ${name}'s name`,
    intro: h("p", { class: "muted", text: "Their clearance stays validated: you are confirming it is the same person under the new name. When anyone else renames them, the validation is taken off and they come to your queue." }),
    fields: [
      { name: "firstName", label: "First name", half: true, value: record.firstName || "", required: true },
      { name: "lastName", label: "Last name", half: true, value: record.lastName || "", required: true }
    ],
    submitLabel: "Save name",
    onSubmit: (v) => api("/api/clearance/rename", { method: "POST", body: { kind, id: record.id, firstName: v.firstName, lastName: v.lastName } })
  });
  if (done?.changed) toast(`Now ${done.firstName} ${done.lastName}. The clearance is still validated.`);
  return Boolean(done?.changed);
}

/** A masked box for the last four of the SSN: not a password field, so nothing offers to save it. */
function digitsInput() {
  return h("input", { type: "text", class: "masked-digits", inputmode: "numeric", maxlength: "4", pattern: "[0-9]{4}", autocomplete: "off", spellcheck: "false",
    "data-lpignore": "true", "data-1p-ignore": "true", "data-bwignore": "true", "data-form-type": "other", "aria-label": "Last four of the SSN" });
}

/** Asks the Security role to validate someone's clearance. Returns true when asked. */
async function requestValidation(kind, record) {
  const name = kind === "visitor" ? visitorName(record) : personName(record);
  const digits = digitsInput();
  const hours = state.config.clearance?.digitsHeldHours || 36;
  try {
    const done = await formDialog({
      title: `Request validation for ${name}`,
      intro: h("p", { class: "muted", text: "The Security role checks the clearance and validates it. Until then it doesn't count for badges." }),
      fields: [
        { node: h("label", { class: "full-row" }, h("span", { text: "Last four of their SSN (optional)" }), digits,
          h("span", { class: "hint", text: `Only the Security role sees it, for this validation. It is never stored: it is wiped when Security validates or cancels, or after ${hours} hours.` })) },
        { name: "note", label: "Note for Security (optional)", type: "textarea", rows: 2, hint: "Kept with the request. Leave the SSN digits out of it." }
      ],
      submitLabel: "Request validation",
      onSubmit: async (v) => {
        const last4 = digits.value.trim();
        if (last4 && !/^\d{4}$/.test(last4)) throw new Error("The last four of the SSN are four digits.");
        return api("/api/clearance/requests", { method: "POST", body: { kind, id: record.id, last4: last4 || null, note: v.note || null } });
      }
    });
    if (done) {
      toast(`Asked Security to validate ${name}'s clearance.`);
      refreshCounts();
    }
    return Boolean(done);
  } finally {
    digits.value = "";
  }
}

/**
 * The Security role validates a clearance: the level (or none) and when it was granted.
 * With a waiting request that came with digits, they can be shown here.
 */
async function validateClearance(kind, record, request = null) {
  const name = kind === "visitor" ? visitorName(record) : personName(record);
  let hideDigits = () => {};
  const extra = [];
  if (request) {
    extra.push(h("div", { class: "readonly-field full-row" }, h("span", { class: "label", text: "Requested" }),
      h("div", { text: `${fmtDateTime(request.requestedAt)}${request.requestedBy ? ` by ${request.requestedBy}` : ""}${request.note ? `: ${request.note}` : ""}` })));
  }
  if (request?.hadDigits) {
    const out = h("span", { class: "mono digits-out", text: request.digitsHeld ? "••••" : "Wiped (kept only for a limited time)" });
    let timer = null;
    const show = h("button", { type: "button", class: "link-btn", text: "Show", hidden: !request.digitsHeld });
    hideDigits = () => {
      clearTimeout(timer);
      timer = null;
      if (request.digitsHeld) out.textContent = "••••";
      show.textContent = "Show";
    };
    show.addEventListener("click", async () => {
      if (timer) return hideDigits();
      try {
        const r = await api(`/api/clearance/requests/${request.id}/digits`, { method: "POST" });
        out.textContent = r.last4;
        show.textContent = "Hide";
        timer = setTimeout(hideDigits, DIGITS_SHOWN_MS);
      } catch (error) {
        toast(error.message, "error");
        if (error.status === 410 || error.status === 404) {
          request.digitsHeld = false;
          out.textContent = "Wiped";
          show.hidden = true;
        }
      }
      return null;
    });
    extra.push(h("div", { class: "readonly-field full-row" }, h("span", { class: "label", text: "Last four of their SSN" }),
      h("div", {}, out, " ", show), h("span", { class: "hint", text: "Shown for 30 seconds. Wiped from the system when you validate or cancel." })));
  }
  const levels = state.config.clearanceLevels || [];
  try {
    const done = await formDialog({
      title: `Validate ${name}'s clearance`,
      intro: h("p", { class: "muted", text: kind === "visitor"
        ? `Choose the clearance you confirmed. A visitor's validation lasts ${state.config.clearance?.visitorRecheckDays || 90} days, then needs re-checking.`
        : "Choose the clearance you confirmed. It counts for badges from now on." }),
      fields: [
        ...extra.map((node) => ({ node })),
        { name: "levelId", label: "Clearance level", type: "select", value: record.clearanceLevel ? String(record.clearanceLevel) : "", options: [{ value: "", label: "Uncleared" }, ...levels.map((l) => ({ value: String(l.id), label: l.name }))] },
        { name: "granted", label: "Granted", type: "date", half: true, value: record.clearanceGranted || "", hint: "Optional: when the clearance was granted." }
      ],
      submitLabel: "Validate",
      onSubmit: (v) => api("/api/clearance/validate", { method: "POST", body: { kind, id: record.id, levelId: v.levelId ? Number(v.levelId) : null, granted: v.granted || null } })
    });
    if (done) {
      toast(`Validated: ${done.level ? done.level.name : "no clearance"}.${done.closed ? " The request is closed and its digits wiped." : ""}`);
      refreshCounts();
      await offerBadgeMatch(done.badges, done.level);
    }
    return Boolean(done);
  } finally {
    hideDigits();
  }
}

/**
 * Security has just validated a person whose own badge is at another clearance level: asks
 * whether the badge should follow, and changes it on a yes. `list` comes with the validation
 * and never holds a visitor's badge, a visitor badge, or one lent for the day.
 */
async function offerBadgeMatch(list, level) {
  if (!list?.length) return;
  const to = level ? level.name : "Uncleared";
  const one = list.length === 1;
  const shown = 12;
  const several = new Set(list.map((b) => b.holderId)).size > 1;
  const yes = await openDialog({
    title: one ? "Change the badge's clearance level too?" : "Change the badges' clearance level too?",
    body: h("div", { class: "stack" },
      h("p", { text: one
        ? `${list[0].holderName} holds a badge at a different clearance level from the one you validated (${to}):`
        : `${several ? "They hold" : `${list[0].holderName} holds`} badges at a different clearance level from the one you validated (${to}):` }),
      h("ul", {}, list.slice(0, shown).map((b) => h("li", { text: `Badge ${b.label}, now ${b.levelName || "Uncleared"}${several ? `, held by ${b.holderName}` : ""}` })),
        list.length > shown ? h("li", { class: "muted", text: `and ${list.length - shown} more` }) : null),
      h("p", { class: "muted", text: `Yes changes ${one ? "the badge" : `all ${list.length} badges`} to ${to}. No leaves ${one ? "it as it is" : "them as they are"}.` })),
    actions: [{ label: "No", value: false }, { label: `Yes, change to ${to}`, kind: "primary", value: true }]
  });
  if (!yes) return;
  try {
    const { changed } = await api("/api/clearance/match-badges", { method: "POST", body: { badgeIds: list.map((b) => b.id) } });
    toast(changed.length === 1 ? `Badge ${changed[0].label} is now ${changed[0].to || "Uncleared"}.` : `${changed.length} badges are now ${to}.`);
  } catch (error) {
    toast(error.message, "error");
  }
}

/**
 * The Security role debriefs someone whose clearance it has validated (they left, or failed a
 * periodic investigation): the clearance ends on the date given, and they are left Uncleared
 * or at a lower level. Validating them again later can give any level. Returns true when done.
 */
async function debriefClearance(kind, record) {
  const name = kind === "visitor" ? visitorName(record) : personName(record);
  const levels = state.config.clearanceLevels || [];
  const held = levels.find((l) => l.id === record.clearanceLevel);
  const lower = levels.filter((l) => held && l.rank < held.rank).sort((a, b) => b.rank - a.rank);
  const done = await formDialog({
    title: `Debrief ${name}`,
    intro: h("p", { class: "muted", text: `Ends ${name}'s clearance${held ? ` (${held.name})` : ""} as of the debrief date. Choose what they are left with: usually Uncleared, or a lower level they keep. If they come back, validating them again can give any level.` }),
    fields: [
      { name: "debriefed", label: "Debriefed on", type: "date", half: true, value: localToday() },
      { name: "levelId", label: "Clearance from now on", type: "select", half: true, value: "", options: [{ value: "", label: "Uncleared" }, ...lower.map((l) => ({ value: String(l.id), label: l.name }))] }
    ],
    submitLabel: "Debrief",
    onSubmit: (v) => {
      if (!v.debriefed) throw new Error("Give the date they were debriefed.");
      return api("/api/clearance/debrief", { method: "POST", body: { kind, id: record.id, levelId: v.levelId ? Number(v.levelId) : null, debriefed: v.debriefed } });
    }
  });
  if (done) {
    toast(`Debriefed: ${done.level ? `now ${done.level.name}` : "now uncleared"}.${done.closed ? " The waiting request is closed and its digits wiped." : ""}`);
    refreshCounts();
    // A badge they still hold that needs more than they have now: said in a notice to
    // acknowledge, since a toast would sit behind the record that is open.
    const n = done.badges.length;
    if (n) {
      await openDialog({
        title: n === 1 ? "A badge to take back" : "Badges to take back",
        body: h("div", { class: "stack" },
          h("p", { text: `${name} still holds ${n === 1 ? "a badge that needs" : "badges that need"} ${done.level ? `a higher clearance than ${done.level.name}` : "a clearance"}:` }),
          h("ul", {}, done.badges.map((x) => h("li", { text: `Badge ${x.label} (${x.levelName})` }))),
          h("p", { class: "muted", text: "The debrief is recorded. Take the badge back, or mark it lost, from their record or the Badges page." })),
        actions: [{ label: "OK", kind: "primary", value: true }]
      });
    }
  }
  return Boolean(done);
}

/**
 * The Security role validates the same clearance for everyone chosen on People or Visitors:
 * for those already checked outside this system. All or nothing. `list` is the records as
 * listed. Returns true when done.
 */
async function validateClearances(kind, list) {
  const n = list.length;
  const noun = kind === "visitor" ? (n === 1 ? "visitor" : "visitors") : (n === 1 ? "person" : "people");
  const names = list.filter((r) => r.lastName).map((r) => (kind === "visitor" ? visitorName(r) : personName(r)));
  const shown = 12;
  const levels = state.config.clearanceLevels || [];
  const done = await formDialog({
    title: `Validate ${n} ${noun}`,
    wide: true,
    intro: h("div", { class: "stack full-row" },
      h("p", { class: "muted", text: `Each gets the clearance chosen here, validated by you now: use it for ${noun} already checked. ${kind === "visitor"
        ? `A visitor's validation lasts ${state.config.clearance?.visitorRecheckDays || 90} days, then needs re-checking. `
        : ""}Any request waiting for them is closed and its digits wiped. If one of them can't be validated, none are.` }),
      names.length ? h("p", { class: "small-text", text: `${names.slice(0, shown).join(", ")}${names.length > shown ? `, and ${names.length - shown} more` : ""}.` }) : null),
    fields: [
      { name: "levelId", label: "Clearance level", type: "select", required: true, value: "",
        options: [{ value: "", label: "Choose a level" }, ...levels.map((l) => ({ value: String(l.id), label: l.name })), { value: "none", label: "Uncleared" }] },
      { name: "granted", label: "Granted", type: "date", half: true, hint: "Optional; the same for each." }
    ],
    submitLabel: `Validate ${n}`,
    onSubmit: (v) => {
      if (!v.levelId) throw new Error("Choose the clearance level.");
      return api("/api/clearance/validate-bulk", { method: "POST", body: { kind, ids: list.map((r) => r.id), levelId: v.levelId === "none" ? null : Number(v.levelId), granted: v.granted || null } });
    }
  });
  if (done) {
    toast(`Validated ${done.validated} ${noun}: ${done.level ? done.level.name : "no clearance"}.${done.closed ? ` ${done.closed} waiting ${done.closed === 1 ? "request" : "requests"} closed.` : ""}`);
    refreshCounts();
    await offerBadgeMatch(done.badges, done.level);
  }
  return Boolean(done);
}

// --- the Security role's queue -------------------------------------------------------------------

async function showClearance() {
  const list = $("clearance-list");
  let data;
  try {
    data = await api("/api/clearance/requests");
  } catch (error) {
    clear(list).append(h("p", { class: "muted", text: error.message }));
    return;
  }
  clearanceView.loaded = data.requests;
  setTitleNote("clearance-note", data.requests.length ? `${data.requests.length} waiting` : "Nothing waiting");
  const digitsText = (q) => (q.digitsHeld ? "Held" : q.hadDigits ? "Wiped" : "Not given");
  // The SSN column (which only ever says whether digits were given) and the buttons stay off
  // the printed list; it prints the names as they are filtered here.
  const queueTable = (requests) => {
    $("clearance-print-title").textContent = `Clearance validation list (${requests.length} ${requests.length === 1 ? "name" : "names"})`;
    return queueRows(requests);
  };
  const queueRows = (requests) => (requests.length
    ? h("div", { class: "table-wrap" }, h("table", { class: "table compact phone-cards" },
      h("thead", {}, h("tr", {}, [["Name"], ["On record"], ["Requested"], ["Note"], ["SSN last four", "no-print"], ["", "no-print"]].map(([t, cls]) => h("th", { text: t, class: cls || null })))),
      h("tbody", {}, requests.map((q) => h("tr", {},
        h("td", {}, rowLink(q.kind === "visitor" ? `#visitor/${q.holderId}` : `#person/${q.holderId}`, q.name),
          h("div", { class: "muted small-text", text: [holderKind(q), q.organization].filter(Boolean).join(", ") })),
        h("td", { class: "small-text" }, q.currentLevel || "None", q.lastValidatedAt ? h("div", { class: "muted", text: `last validated ${fmtDate(q.lastValidatedAt)}` }) : null),
        h("td", { class: "small-text nowrap" }, fmtDateTime(q.requestedAt), q.requestedBy ? h("div", { class: "muted", text: `by ${q.requestedBy}` }) : null),
        h("td", { class: "small-text", text: q.note || "" }),
        h("td", { class: `small-text no-print${q.hadDigits && !q.digitsHeld ? " muted" : ""}`, text: digitsText(q) }),
        h("td", { class: "no-print" }, h("div", { class: "btn-row" },
          h("button", { type: "button", class: "do small", text: "Validate", onclick: () => validateFromQueue(q) }),
          h("button", { type: "button", class: "link-btn danger-text", text: "Cancel", onclick: async () => {
            if (!(await confirmDialog(`Cancel the request for ${q.name}?${q.digitsHeld ? " The SSN digits given with it are wiped." : ""}`, { confirmLabel: "Cancel request", danger: true }))) return;
            try {
              await api(`/api/clearance/requests/${q.id}/cancel`, { method: "POST" });
              toast("Request canceled.");
              refreshCounts();
              showClearance();
            } catch (error) {
              toast(error.message, "error");
            }
          } }))))))))
    : h("p", { class: "muted", text: "Nothing waiting. Requests appear here when someone asks for a clearance to be validated." }));
  // Found by what the table shows: whether digits were given, never the digits, which aren't sent here.
  const queue = rowFilter({
    list: data.requests,
    memory: filterMemory("queue"),
    placeholder: "Search name, organization, note or who asked",
    words: (q) => [q.name, q.organization, holderKind(q), q.currentLevel || "None", fmtDateTime(q.requestedAt), q.requestedBy, q.note],
    filters: [KIND_FILTER, { key: "level", label: "Every clearance on record", value: (q) => q.currentLevel || "None" }, { key: "digits", label: "SSN digits: any", value: digitsText }],
    render: queueTable
  });
  queue.tools?.classList.add("no-print");
  clear(list).append(...[queue.tools, queue.body].filter(Boolean));
  $("clearance-hint").textContent = `SSN digits given with a request are kept in memory only, never stored or logged, and wiped when you validate or cancel, or after ${data.digitsHeldHours} hours.`;
}

async function validateFromQueue(q) {
  let record;
  try {
    record = q.kind === "visitor" ? (await api(`/api/visitors/${q.holderId}`)).visitor : (await api(`/api/people/${q.holderId}`)).person;
  } catch (error) {
    toast(error.message, "error");
    return;
  }
  if (await validateClearance(q.kind, record, q)) showClearance();
}

$("clearance-refresh").addEventListener("click", () => showClearance());
// The list of names waiting to be validated, on paper: who, their company, the clearance on
// record, who asked and when, and the note. Nothing of an SSN is on it: the digits are never
// sent to this page, and the column saying whether any were given is left off as well.
$("clearance-print").addEventListener("click", async () => {
  await showClearance();
  // What is on the page now: the search may have left none.
  if (!$("clearance-list").querySelector("tbody tr")) {
    toast(clearanceView.loaded.length ? "No names match the search to print." : "Nothing is waiting to be validated.");
    return;
  }
  $("clearance-print-time").textContent = `As of ${new Date().toLocaleString()}`;
  window.print();
});
$("clearance-import").addEventListener("click", () => importDialog("clearances").then((done) => { if (done) showClearance(); }));

// --- Security > Re-checks and expiry (Security and administrators) --------------------------------

let overviewCache = null;

/** Clearances coming up, shared by this page and the dashboard modules for a few seconds. */
function clearanceOverview(fresh = false) {
  if (fresh || !overviewCache || overviewCache.at < Date.now() - 15000) {
    overviewCache = { at: Date.now(), promise: api("/api/clearance/overview") };
    overviewCache.promise.catch(() => { overviewCache = null; });
  }
  return overviewCache.promise;
}

const holderHref = (x) => (x.kind === "visitor" ? `#visitor/${x.id}` : `#person/${x.id}`);
const dateText = (iso) => fmtDate(Date.parse(`${iso}T12:00:00`));

/** Security validates from here too; administrators only look. */
async function validateHolder(x, done) {
  let record;
  try {
    record = x.kind === "visitor" ? (await api(`/api/visitors/${x.id}`)).visitor : (await api(`/api/people/${x.id}`)).person;
  } catch (error) {
    toast(error.message, "error");
    return;
  }
  if (await validateClearance(x.kind, record)) done();
}

function clearanceTable(list, columns, empty) {
  if (!list.length) return h("p", { class: "muted", text: empty });
  return h("div", { class: "table-wrap" }, h("table", { class: "table compact phone-cards" },
    h("thead", {}, h("tr", {}, ["Name", ...columns.map((c) => c.label), ""].map((t) => h("th", { text: t })))),
    h("tbody", {}, list.map((x) => h("tr", {},
      h("td", {}, rowLink(holderHref(x), x.name), h("div", { class: "muted small-text", text: [holderKind(x), x.organization].filter(Boolean).join(", ") })),
      columns.map((c) => h("td", { class: "small-text" }, c.cell(x))),
      h("td", {}, isSecurity() ? h("button", { type: "button", class: "do small", text: "Validate", onclick: () => validateHolder(x, () => showClearances()) }) : null))))));
}

async function showClearances() {
  const body = $("clearances-body");
  let o;
  let expiring = null;
  let expired = null;
  try {
    o = await clearanceOverview(true);
    if (canReadBadges()) {
      const q = (state) => api(`/api/badges?${new URLSearchParams({ state, limit: "1000", ...siteQuery() })}`);
      [expiring, expired] = await Promise.all([q("expiring"), q("expired")]);
    }
  } catch (error) {
    body.replaceChildren(h("p", { class: "message error", text: error.message }));
    return;
  }
  const level = { label: "Clearance", cell: (x) => x.levelName || "None" };
  const LEVEL_FILTER = { key: "level", label: "Every clearance", value: (x) => x.levelName || "None" };
  // A panel of people and visitors, with its search and dropdowns beside the heading. pressing: how many of them want doing something about.
  const holderPanel = (key, title, intro, list, columns, empty, { words, filters, pressing = 0 }) => {
    const found = rowFilter({
      list,
      memory: filterMemory(key),
      placeholder: "Search name, organization or clearance",
      words: (x) => [x.name, x.organization, holderKind(x), x.levelName || "None", words(x)],
      filters,
      render: (rows) => clearanceTable(rows, columns, empty)
    });
    return h("div", { class: "panel" }, h("div", { class: "panel-head has-tools" }, h("h3", {}, title, pressing ? h("span", { class: "pill attention", text: String(pressing) }) : null), found.tools), intro && list.length ? h("p", { class: "muted", text: intro }) : null, found.body);
  };
  const overdue = o.rechecks.filter((x) => x.overdue).length;
  setTitleNote("clearances-note", [overdue ? `${countText(overdue, "visitor")} overdue` : null, expired?.total ? `${countText(expired.total, "badge")} expired` : null].filter(Boolean).join(", ") || "Nothing overdue");
  // The visitors overdue first; the badge panels only for roles that read badges.
  body.replaceChildren(...[
    holderPanel("rechecks", "Visitor re-checks", "Until Security validates them again, an overdue visitor's clearance counts as none.",
      o.rechecks, [level, { label: "Re-check due", cell: (x) => [fmtDate(x.dueAt), x.overdue ? h("span", { class: "badge bad", text: "Overdue" }) : null] },
        { label: "Last validated", cell: (x) => `${fmtDate(x.validatedAt)}${x.validatedBy ? ` by ${x.validatedBy}` : ""}` }], `No visitor re-checks due in the next ${o.withinDays} days.`,
      { pressing: overdue, words: (x) => [fmtDate(x.dueAt), x.overdue ? "Overdue" : null, fmtDate(x.validatedAt), x.validatedBy],
        filters: [LEVEL_FILTER, { key: "due", label: "Overdue and coming up", value: (x) => (x.overdue ? "Overdue" : "Coming up") }] }),
    expired ? badgeExpiryPanel("Expired badges", "They can't be given out. Take back any still held, give a new date, or retire them.", expired, "No badge has expired.", "expired") : null,
    expiring ? badgeExpiryPanel("Expiring in the next 30 days", null, expiring, "No badge expires in the next 30 days.", "expiring") : null,
    holderPanel("debriefed", "Recently debriefed", "Check that any badge needing a higher clearance has come back.",
      o.debriefed, [{ label: "Clearance now", cell: (x) => x.levelName || "Uncleared" }, { label: "Debriefed", cell: (x) => `${dateText(x.debriefed)}${x.debriefedBy ? ` by ${x.debriefedBy}` : ""}` }], `Nobody debriefed in the last ${o.recentDays} days.`,
      { words: (x) => [dateText(x.debriefed), x.debriefedBy, x.levelName ? null : "Uncleared"],
        filters: [KIND_FILTER, LEVEL_FILTER, { key: "by", label: "Debriefed by anyone", value: (x) => x.debriefedBy }] }),
    holderPanel("recent", "Recently validated", null,
      o.recent, [level, { label: "Validated", cell: (x) => `${fmtDateTime(x.validatedAt)}${x.validatedBy ? ` by ${x.validatedBy}` : ""}` }], `Nothing validated in the last ${o.recentDays} days.`,
      { words: (x) => [fmtDateTime(x.validatedAt), x.validatedBy],
        filters: [KIND_FILTER, LEVEL_FILTER, { key: "by", label: "Validated by anyone", value: (x) => x.validatedBy }] })].filter(Boolean));
}

/** A panel of badges (from /api/badges) by expiry: each badge, its type and level, who has it, when it expires. */
function badgeExpiryPanel(title, intro, data, empty, state) {
  const list = [...data.badges].sort((a, b) => a.expiresOn.localeCompare(b.expiresOn));
  const heldText = (b) => (b.holder ? "Out" : b.status === "active" ? "In stock" : BADGE_STATUS_LABELS[b.status]);
  const found = rowFilter({
    list,
    memory: filterMemory(`badges-${state}`),
    placeholder: "Search badge, holder, company or level",
    words: (b) => [b.label, b.temporary ? "Temporary" : null, BADGE_TYPE_LABELS[b.type], badgeLevelText(b), b.holder?.name, b.holder?.company, heldText(b), dateText(b.expiresOn)],
    filters: [{ key: "type", label: "Every type", value: (b) => BADGE_TYPE_LABELS[b.type] }, { key: "level", label: "Every clearance level", value: badgeLevelText }, { key: "held", label: "Out and in stock", value: heldText }],
    render: (rows) => (rows.length ? h("div", { class: "table-wrap" }, h("table", { class: "table compact phone-cards" },
      h("thead", {}, h("tr", {}, ["Badge", "Type", "Clearance level", "Held by", "Expires"].map((t) => h("th", { text: t })))),
      h("tbody", {}, rows.map((b) => h("tr", { class: "clickable", onclick: () => { location.hash = `#badge/${b.id}`; } },
        h("td", {}, h("a", { class: "badge-link", href: `#badge/${b.id}`, onclick: (e) => e.stopPropagation() }, badgeTag(b)), b.temporary ? h("span", { class: "badge muted", text: "Temporary" }) : null),
        h("td", { text: BADGE_TYPE_LABELS[b.type] }),
        h("td", { class: "small-text", text: badgeLevelText(b) }),
        h("td", {}, b.holder ? [h("span", { text: b.holder.name }), b.holder.company ? h("div", { class: "muted small-text", text: b.holder.company }) : null] : h("span", { class: "muted", text: b.status === "active" ? "In stock" : BADGE_STATUS_LABELS[b.status] })),
        h("td", { class: "small-text" }, badgeExpiryCell(b))))))) : h("p", { class: "muted small-text", text: empty }))
  });
  return h("div", { class: "panel" },
    h("div", { class: "panel-head has-tools" }, h("h3", {}, title, list.length ? h("span", { class: `pill${state === "expired" ? " attention" : ""}`, text: String(data.total) }) : null),
      found.tools,
      list.length ? h("a", { class: "small-text", href: "#badges", onclick: () => { $("badges-state").value = state; $("badges-type").value = ""; }, text: "Open in All badges" }) : null),
    intro && list.length ? h("p", { class: "muted", text: intro }) : null,
    data.total > list.length ? h("p", { class: "message warn small-text", text: `Searching the ${list.length} loaded here of ${data.total}. Open in All badges to search them all.` }) : null,
    found.body);
}

// --- Settings > Badges and clearances: the visitor re-check period ---------------------------------

function recheckPanel() {
  const days = h("input", { type: "number", min: "1", max: "3650", step: "1", value: String(state.config.clearance?.visitorRecheckDays || 90), "aria-label": "Days between re-checks", class: "narrow" });
  return h("div", { class: "panel" },
    h("div", { class: "panel-head" }, h("h3", { text: "Visitor clearance re-check" })),
    h("p", { class: "muted", text: "A visitor's validated clearance counts for this many days; after that it shows Re-check due and counts as none until Security validates it again. People's validations don't lapse: a person's clearance stands until Security debriefs them." }),
    h("div", { class: "btn-row" }, h("span", { text: "Re-check every" }), days, h("span", { text: "days" }),
      h("button", { type: "button", class: "primary small", text: "Save", onclick: async () => {
        try {
          await api("/api/clearance/settings", { method: "PUT", body: { visitorRecheckDays: Number(days.value) } });
          await reloadConfig();
          toast("Saved.");
        } catch (error) {
          toast(error.message, "error");
        }
      } })));
}

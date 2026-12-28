// 30-agreements.js: Facilities > Leases & Agreements > Agreements. The agreements with companies
// other than leases, each with its papers: a facilities use agreement, signed each time a
// company rents a room by the hour (the room, the day, the times, the hourly rate and the fewest
// hours charged if it has a minimum, billed by a charge logged from it), and any other agreement with the dates it runs. Seen by anyone who
// sees leases; kept by those who change leases, and Contracts; a rental's charge is logged by
// those who log charges (Managers and Finance).

const AGREEMENT_KINDS = { rental: "Facilities use agreement (a room rented by the hour)", other: "Another agreement" };
const RENTAL_TITLE = "Facilities Use Agreement";

/** A time of day as people say it: "9:00 am", "1:30 pm". */
function clockText(time) {
  const m = /^(\d{2}):(\d{2})$/.exec(time || "");
  if (!m) return "";
  const hour = Number(m[1]);
  return `${hour % 12 || 12}:${m[2]} ${hour < 12 ? "am" : "pm"}`;
}

const hoursText = (n) => `${n} ${n === 1 ? "hour" : "hours"}`;
const agreementName = (a) => `${a.title}${a.reference ? ` ${a.reference}` : ""}`;
/** Hours between two times of day, or null when the second isn't after the first. */
function hoursBetween(start, end) {
  const minutes = (t) => (/^\d{2}:\d{2}$/.test(t || "") ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null);
  const [a, b] = [minutes(start), minutes(end)];
  return a === null || b === null || b <= a ? null : Math.round(((b - a) / 60) * 100) / 100;
}

/** Where an agreement stands: not signed, to come, in force (a rental: today) or over. */
function agreementStatusBadge(a) {
  const rental = a.kind === "rental";
  const shown = {
    unsigned: { label: "Not signed", cls: "warn", title: "No signed date yet. Edit it once the agreement is signed, and add the signed copy." },
    upcoming: { label: rental ? "Upcoming" : "Not started", cls: "muted" },
    active: { label: rental ? "Today" : "In force", cls: "ok" },
    ended: { label: rental ? "Done" : "Ended", cls: "" }
  }[a.status];
  return h("span", { class: `badge ${shown.cls}`, text: shown.label, title: shown.title || null });
}

/** Whether a rental has been billed: its invoice, its charge waiting for one, or nothing yet. */
function agreementBillingBadge(a) {
  if (a.kind !== "rental") return null;
  if (a.charge?.billed) {
    const label = `On invoice ${a.charge.invoiceNumber || "(draft)"}`;
    return canReadFinance() ? h("a", { class: "badge ok", href: `#invoice/${a.charge.invoiceId}`, text: label, onclick: (e) => e.stopPropagation() }) : h("span", { class: "badge ok", text: label });
  }
  if (a.charge) return h("span", { class: "badge muted", text: "Charge logged", title: "On the Charges page, waiting for its invoice." });
  if (a.amount > 0) return h("span", { class: "badge warn", text: "Not billed", title: "No charge has been logged for it yet." });
  return h("span", { class: "badge muted", text: "No charge" });
}

/** What an agreement is for, in a line: a rental's room, day and times, or the dates another runs. */
function agreementForText(a) {
  if (a.kind === "rental") return `${a.room.name}${multiSite() && a.room.siteName ? ` · ${a.room.siteName}` : ""} · ${dateText(a.startDate)}, ${clockText(a.startTime)} to ${clockText(a.endTime)}`;
  return `${dateText(a.startDate)} to ${a.endDate ? dateText(a.endDate) : "no end date"}`;
}

/** A rental's amount and how it is made up: the hours charged (its minimum, when it is shorter) at the rate. */
const agreementAmountText = (a) => (a.kind === "rental" ? `${fmtMoney(a.amount)} (${a.billedHours > a.hours ? `${a.billedHours}-hour minimum` : hoursText(a.billedHours)} × ${fmtMoney(a.hourlyRate)})` : "");

$("agreements-search").addEventListener("input", debounce(() => loadAgreements(), 250));
$("agreements-kind").addEventListener("change", () => loadAgreements());
$("agreements-status").addEventListener("change", () => loadAgreements());
$("agreements-add").addEventListener("click", async () => {
  const agreement = await editAgreement(null);
  if (agreement) {
    loadAgreements();
    openAgreement(agreement.id);
  }
});

function showAgreements() {
  loadAgreements();
}

async function loadAgreements() {
  const table = $("agreements-table");
  const head = ["Company", "Agreement", "For", "Amount", "Documents", "Status"];
  table.tHead.replaceChildren(h("tr", {}, headCells(head, ["Amount"])));
  showFilterCounts();
  let agreements;
  try {
    ({ agreements } = await api(`/api/agreements?${new URLSearchParams({ kind: $("agreements-kind").value, status: $("agreements-status").value, q: $("agreements-search").value.trim() })}`));
  } catch (error) {
    clear(table.tBodies[0]).append(emptyRow(head.length, error.message));
    return;
  }
  // A rental is at its room's site; any other agreement is with the company, wherever it is.
  if (state.site) agreements = agreements.filter((a) => !a.room?.siteId || String(a.room.siteId) === String(state.site));
  if (leasesPane() !== "agreements") return;
  setTitleNote("leases-note", agreements.length ? countText(agreements.length, "agreement") : "");
  if (!agreements.length) {
    clear(table.tBodies[0]).append(emptyRow(head.length, canEditAgreements() ? "No agreements here. New agreement adds a room rental, or any other agreement with a company." : "No agreements here."));
    return;
  }
  clear(table.tBodies[0]).append(...agreements.map((a) => {
    const row = h("tr", { class: `clickable${a.status === "ended" && (a.kind !== "rental" || a.charge || !a.amount) ? " inactive" : ""}` },
      h("td", {}, rowLink(`#agreement/${a.id}`, a.companyName)),
      h("td", {}, a.title, a.reference ? h("div", { class: "muted small-text", text: a.reference }) : null),
      h("td", { class: "small-text", text: agreementForText(a) }),
      h("td", { class: "num", text: agreementAmountText(a) }),
      h("td", { class: "small-text", text: a.documents.length ? `${a.documents.length} ${a.documents.length === 1 ? "document" : "documents"}` : "None" }),
      h("td", {}, agreementStatusBadge(a), " ", agreementBillingBadge(a)));
    row.addEventListener("click", () => { location.hash = `#agreement/${a.id}`; });
    return row;
  }));
}

// --- one agreement --------------------------------------------------------------------------------------

/** An agreement's dialog. onChange: called after it, its charge or its documents change, for the page behind it. */
async function openAgreement(id, onChange = () => {}) {
  let agreement;
  try {
    ({ agreement } = await api(`/api/agreements/${id}`));
  } catch (error) {
    toast(error.message, "error");
    leaveRecord("agreement", "#leases/agreements");
    return null;
  }
  const a = agreement;
  const rental = a.kind === "rental";
  const editor = canEditAgreements();
  const fact = (label, value) => (value === null || value === undefined || value === "" ? null : [h("dt", { text: label }), h("dd", {}, value)]);
  const billing = !rental ? null
    : a.charge?.billed ? `On invoice ${a.charge.invoiceNumber || "(a draft)"}: what was rented stays as billed.`
    : a.charge ? `Its charge of ${fmtMoney(a.charge.amount)} is on the Charges page, waiting for its invoice. It follows any change made here until then.`
    : a.amount > 0 ? "Not billed yet: no charge has been logged for it." : "Nothing to bill at $0 an hour.";
  let dialog = null;
  const body = h("div", { class: "detail" },
    h("p", {}, agreementStatusBadge(a), " ", agreementBillingBadge(a)),
    h("dl", { class: "facts inline-facts" },
      fact("Company", a.companyId ? h("a", { href: `#company/${a.companyId}`, text: a.companyName }) : a.companyName),
      fact("Agreement", a.title),
      fact("Reference", a.reference),
      fact("Signed", a.signedDate ? dateText(a.signedDate) : "Not yet"),
      rental ? [
        fact("Room", [a.room.name, a.room.floorName, multiSite() ? a.room.siteName : null].filter(Boolean).join(" · ")),
        fact("Day", dateText(a.startDate)),
        fact("Time", `${clockText(a.startTime)} to ${clockText(a.endTime)} (${hoursText(a.hours)})`),
        fact("Rate", `${fmtMoney(a.hourlyRate)} an hour`),
        fact("Minimum charged", a.minHours ? `${hoursText(a.minHours)}${a.billedHours > a.hours ? ". This rental is shorter, so it is charged for the minimum." : ""}` : null),
        fact("Amount", agreementAmountText(a)),
        fact("Billing", billing)
      ] : fact("Runs", `${dateText(a.startDate)} to ${a.endDate ? dateText(a.endDate) : "no end date"}`),
      fact("Notes", a.notes ? h("span", { class: "pre", text: a.notes }) : null)),
    h("div", { class: "panel-head" }, h("h4", { text: "Documents" }),
      editor ? h("button", { type: "button", class: "secondary small", text: "Add documents", onclick: () => dialog?.finish("add-documents") }) : null),
    a.documents.length
      ? h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
        h("thead", {}, h("tr", {}, ["Document", "Size", "Added", ""].map((t) => h("th", { text: t })))),
        h("tbody", {}, a.documents.map((d) => h("tr", {},
          h("td", {}, h("a", { href: `/api/agreement-documents/${encodeURIComponent(d.ref)}`, target: "_blank", rel: "noopener", text: d.name }), d.description ? h("div", { class: "muted small-text", text: d.description }) : null),
          h("td", { class: "nowrap small-text", text: fileSizeText(d.size) }),
          h("td", { class: "small-text", text: `${fmtDateTime(d.createdAt)}${d.createdBy ? ` by ${d.createdBy}` : ""}` }),
          h("td", {}, editor ? h("button", { type: "button", class: "link-btn danger-text", text: "Remove", onclick: () => dialog?.finish({ removeDocument: d }) }) : null))))))
      : h("p", { class: "muted small-text", text: editor ? "No documents yet. Add the signed agreement, and anything that goes with it." : "No documents yet." }),
    h("p", { class: "muted small-text", text: `Added ${fmtDateTime(a.createdAt)}${a.createdBy ? ` by ${a.createdBy}` : ""}${a.updatedAt !== a.createdAt ? `; changed ${fmtDateTime(a.updatedAt)}${a.updatedBy ? ` by ${a.updatedBy}` : ""}` : ""}.` }));
  const bills = rental && canEditCharges();
  const actions = [];
  if (editor && !a.charge?.billed) actions.push({ label: "Delete", kind: "danger", value: "delete", more: true });
  if (bills && a.charge && !a.charge.billed) actions.push({ label: "Remove charge", kind: "secondary", value: "remove-charge", more: true });
  actions.push({ label: "Close", kind: editor || bills ? "secondary" : "primary", value: null });
  if (bills && !a.charge && a.amount > 0) actions.push({ label: "Log charge", kind: editor ? "secondary" : "primary", value: "log-charge" });
  if (editor) actions.push({ label: "Edit", kind: "primary", value: "edit" });
  const result = await openDialog({ title: `${a.companyName}: ${agreementName(a)}`, body, wide: true, actions, onOpen: (d) => { dialog = d; } });
  const changed = () => {
    if (state.view === "leases") loadAgreements();
    onChange();
  };
  try {
    if (result === "add-documents") {
      if (await addAgreementDocuments(a)) changed();
      return openAgreement(id, onChange);
    }
    if (result?.removeDocument) {
      const d = result.removeDocument;
      if (await confirmDialog(`Remove ${d.name} from this agreement? Its file is deleted.`, { danger: true, confirmLabel: "Remove" })) {
        await api(`/api/agreement-documents/${d.id}`, { method: "DELETE" });
        toast("Document removed.");
        changed();
      }
      return openAgreement(id, onChange);
    }
    if (result === "log-charge") {
      const saved = (await api(`/api/agreements/${a.id}/charge`, { method: "POST" })).agreement;
      toast(`Logged ${fmtMoney(saved.charge.amount)} for ${saved.companyName}, for Finance to invoice.`);
      changed();
      return openAgreement(id, onChange);
    }
    if (result === "remove-charge") {
      if (await confirmDialog(`Take the ${fmtMoney(a.charge.amount)} charge for this rental off the Charges page? The agreement stays, not billed.`, { danger: true, confirmLabel: "Remove charge" })) {
        await api(`/api/agreements/${a.id}/charge`, { method: "DELETE" });
        toast("Charge removed.");
        changed();
      }
      return openAgreement(id, onChange);
    }
    if (result === "edit") {
      if (await editAgreement(a)) changed();
      return openAgreement(id, onChange);
    }
    if (result === "delete") {
      const also = [a.documents.length ? `its ${a.documents.length === 1 ? "document" : `${a.documents.length} documents`}` : null, a.charge ? `its ${fmtMoney(a.charge.amount)} charge` : null].filter(Boolean).join(" and ");
      if (!(await confirmDialog(`Delete this agreement with ${a.companyName}?${also ? ` It takes ${also} with it.` : ""}`, { danger: true, confirmLabel: "Delete" }))) return openAgreement(id, onChange);
      await api(`/api/agreements/${a.id}`, { method: "DELETE" });
      toast("Agreement deleted.");
      changed();
    }
  } catch (error) {
    toast(error.message, "error");
    return openAgreement(id, onChange);
  }
  leaveRecord("agreement", "#leases/agreements");
  return null;
}

// --- its documents --------------------------------------------------------------------------------------

/** Sends one document, as the file itself. */
async function uploadAgreementDocument(agreementId, file, description = "") {
  const headers = { "content-type": "application/octet-stream" };
  if (state.csrfToken) headers["x-csrf-token"] = state.csrfToken;
  const res = await fetch(`/api/agreements/${agreementId}/documents?${new URLSearchParams({ name: file.name, description })}`, { method: "POST", headers, body: file, credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${file.name}: ${res.status === 413 ? "larger than 25 MB; save it smaller (a scan in black and white, or at a lower resolution)." : data.error || `it couldn't be added (HTTP ${res.status}).`}`);
}

const AGREEMENT_FILES_HINT = "PDF, Word (.docx), Excel (.xlsx), PNG or JPEG, up to 25 MB each. You can choose several.";
const agreementFileInput = () => h("input", { type: "file", multiple: true, accept: ".pdf,.docx,.xlsx,.png,.jpg,.jpeg" });
/** The first of the files chosen that is too large to send, as an error; nothing when all fit. */
function checkAgreementFiles(files) {
  for (const file of files) {
    if (file.size > 25 * 1048576) throw new Error(`${file.name}: larger than 25 MB; save it smaller (a scan in black and white, or at a lower resolution).`);
  }
}

/** Adds one or more documents to an agreement, and its signed date if it has none. Resolves to whether anything changed. */
async function addAgreementDocuments(agreement) {
  const fileInput = agreementFileInput();
  let added = 0;
  // Of the files chosen now, how many are in: choosing others starts again.
  let sent = 0;
  let signed = false;
  fileInput.addEventListener("change", () => { sent = 0; });
  await formDialog({
    title: `Add documents to ${agreementName(agreement)}`,
    fields: [
      { node: h("label", { class: "full-row" }, h("span", { text: "Files" }), fileInput, h("span", { class: "hint", text: AGREEMENT_FILES_HINT })) },
      { name: "description", label: "Description (optional)", value: "", placeholder: "Signed copy" },
      ...(agreement.signedDate ? [] : [{ name: "signedDate", label: "Signed on (optional)", type: "date", value: "", max: localToday(), hint: "Fill this in if one of these is the signed agreement: it is marked signed that day." }])
    ],
    submitLabel: "Add",
    onSubmit: async (v) => {
      const chosen = [...fileInput.files].slice(sent);
      if (!chosen.length && !added) throw new Error("Choose a file.");
      checkAgreementFiles(chosen);
      // One at a time. If one is refused, those before it are kept, and adding again carries on from it.
      for (const file of chosen) {
        try {
          await uploadAgreementDocument(agreement.id, file, v.description);
        } catch (error) {
          throw added ? new Error(`${added} added, and stopped there. ${error.message}`) : error;
        }
        added += 1;
        sent += 1;
      }
      if (v.signedDate) {
        await api(`/api/agreements/${agreement.id}`, { method: "PUT", body: { signedDate: v.signedDate } });
        signed = true;
      }
      return true;
    }
  });
  if (added) toast(`${added} ${added === 1 ? "document" : "documents"} added${signed ? ", and the agreement marked signed" : ""}.`);
  return added > 0 || signed;
}

// --- adding and changing one ----------------------------------------------------------------------------

/**
 * The agreement form. A new one says which kind it is, and its fields follow: a rental's room,
 * day, times and hourly rate, or another agreement's dates. A new one can take its papers with
 * it, and a new rental its charge. Resolves to the saved agreement, or null.
 */
async function editAgreement(agreement, { companyId = null } = {}) {
  const [companies, { rooms }, { items }] = await Promise.all([financeCompanies(), api("/api/agreements/rooms"), api("/api/charge-items").catch(() => ({ items: [] }))]);
  const isNew = !agreement;
  // Billed: what was rented stays as it is; the rest can still be changed.
  const fixed = Boolean(agreement?.charge?.billed);
  const hourly = items.filter((i) => (i.active !== false && /^h(ou)?rs?$/i.test(i.unit || "")) || i.id === agreement?.itemId);
  const itemOf = (id) => hourly.find((i) => String(i.id) === String(id));
  const roomLabel = (r) => `${r.name}${r.type ? ` (${r.type})` : ""}${multiSite() ? ` · ${r.siteName}` : ""}`;
  // A room taken off the plan since stays as the rental's room until another is chosen.
  const roomGone = Boolean(agreement?.room && !agreement.room.id);
  const roomOptions = [{ value: "", label: roomGone ? `${agreement.room.name} (no longer on the plan)` : rooms.length ? "Choose a room" : "No rooms on the plans yet" }, ...rooms.map((r) => ({ value: String(r.id), label: roomLabel(r) }))];
  const fileInput = isNew ? agreementFileInput() : null;
  const total = h("p", { class: "message", hidden: true });
  const kindOf = (inputs) => (isNew ? inputs.kind.value : agreement.kind);
  const RENTAL_FIELDS = ["officeId", "date", "startTime", "endTime", "hourlyRate", "minHours", "itemId", "logCharge"];
  const OTHER_FIELDS = ["startDate", "endDate"];
  const REQUIRED = { officeId: true, date: true, startTime: true, endTime: true, hourlyRate: true, startDate: true };
  /** Shows the fields of the kind chosen, and asks only for those. */
  const showKind = (inputs) => {
    const rental = kindOf(inputs) === "rental";
    for (const [names, shown] of [[RENTAL_FIELDS, rental], [OTHER_FIELDS, !rental]]) {
      for (const name of names) {
        if (!inputs[name]) continue;
        inputs[name].closest("label").hidden = !shown;
        inputs[name].required = shown && Boolean(REQUIRED[name]) && !inputs[name].disabled && !(name === "officeId" && roomGone);
      }
    }
    inputs.title.placeholder = rental ? RENTAL_TITLE : "Parking agreement, storage agreement…";
    if (isNew && rental && !inputs.title.value) inputs.title.value = RENTAL_TITLE;
    if (isNew && !rental && inputs.title.value === RENTAL_TITLE) inputs.title.value = "";
    showTotal(inputs);
  };
  /** What the rental comes to, as its times and rate are filled in. */
  const showTotal = (inputs) => {
    const hours = kindOf(inputs) === "rental" ? hoursBetween(inputs.startTime.value, inputs.endTime.value) : null;
    const rate = Number(inputs.hourlyRate?.value);
    total.hidden = hours === null || inputs.hourlyRate.value === "" || !Number.isFinite(rate);
    if (total.hidden) return;
    // Charged for the time rented, or for the agreement's minimum when that is longer.
    const least = Number(inputs.minHours.value) > 0 ? Number(inputs.minHours.value) : 0;
    const charged = Math.max(hours, least);
    total.textContent = `${charged > hours ? `${hoursText(hours)} rented, charged as the ${charged}-hour minimum` : hoursText(hours)} × ${fmtMoney(rate)} = ${fmtMoney(Math.round(charged * rate * 100) / 100)}`;
  };
  let opened = false;
  const rentalFields = [
    { name: "officeId", label: "Room", type: "select", value: String(agreement?.room?.id || ""), options: roomOptions, disabled: fixed },
    { name: "date", label: "Day", type: "date", value: agreement?.kind === "rental" ? agreement.startDate : "", half: true, disabled: fixed },
    { name: "itemId", label: "From the price list", type: "select", value: String(agreement?.itemId || ""), half: true, disabled: fixed,
      options: [{ value: "", label: "Its own rate" }, ...hourly.map((i) => ({ value: String(i.id), label: `${i.name} (${itemPrice(i)})` }))],
      hint: hourly.length ? null : "Price list items charged by the hour are offered here.",
      onChange: (input, inputs) => {
        // Called once as the form opens: an agreement keeps the rate it has.
        if (!opened) { opened = true; return; }
        const item = itemOf(input.value);
        if (item) inputs.hourlyRate.value = item.rate;
        showTotal(inputs);
      } },
    { name: "startTime", label: "From", type: "time", value: agreement?.startTime || "", half: true, disabled: fixed, onChange: (input, inputs) => showTotal(inputs) },
    { name: "endTime", label: "To", type: "time", value: agreement?.endTime || "", half: true, disabled: fixed, onChange: (input, inputs) => showTotal(inputs) },
    { name: "hourlyRate", label: "Hourly rate ($)", type: "number", value: agreement?.hourlyRate ?? "", half: true, step: "0.01", min: 0, disabled: fixed, onChange: (input, inputs) => showTotal(inputs) },
    { name: "minHours", label: "Minimum hours charged (optional)", type: "number", value: agreement?.minHours ?? "", half: true, step: "any", min: 0, max: 24, disabled: fixed, placeholder: "None",
      hint: "A shorter rental is still charged for this many hours.", onChange: (input, inputs) => showTotal(inputs) },
    { node: total }
  ];
  const otherFields = [
    { name: "startDate", label: "Starts", type: "date", value: agreement?.kind === "other" ? agreement.startDate : "", half: true },
    { name: "endDate", label: "Ends (optional)", type: "date", value: agreement?.kind === "other" ? agreement.endDate || "" : "", half: true, hint: "Leave empty if it runs on." }
  ];
  const saved = await formDialog({
    title: isNew ? "New agreement" : `Edit ${agreementName(agreement)}`,
    intro: fixed ? h("p", { class: "message", text: `Its charge is on invoice ${agreement.charge.invoiceNumber || "(a draft)"}, so what was rented stays as billed. The rest can still be changed.` }) : null,
    fields: [
      ...(isNew ? [{ name: "kind", label: "What it is", type: "select", value: "rental", options: Object.entries(AGREEMENT_KINDS).map(([value, label]) => ({ value, label })), onChange: (input, inputs) => showKind(inputs) }] : []),
      { name: "companyId", label: "Company", type: "select", required: true, disabled: fixed, value: String(agreement?.companyId || companyId || ""),
        options: [{ value: "", label: "Choose a company" }, ...companies.map((c) => ({ value: String(c.id), label: c.name }))],
        hint: isNew ? "A company that only rents a room is added under Tenants > Companies first, like any other." : null,
        ...(isNew ? {} : { onChange: (input, inputs) => showKind(inputs) }) },
      { name: "title", label: "Title", required: true, value: agreement?.title || "" },
      { name: "reference", label: "Reference (optional)", value: agreement?.reference || "", half: true, placeholder: "FUA-2027-014" },
      { name: "signedDate", label: "Signed on", type: "date", value: agreement?.signedDate || "", half: true, hint: "Leave empty until it is signed." },
      ...(isNew || agreement.kind === "rental" ? rentalFields : []),
      ...(isNew || agreement.kind === "other" ? otherFields : []),
      ...(isNew && canEditCharges() ? [{ name: "logCharge", label: "Log its charge now, for Finance to invoice", type: "checkbox", value: true }] : []),
      { name: "notes", label: "Notes (optional)", type: "textarea", rows: 2, value: agreement?.notes || "" },
      ...(isNew ? [{ node: h("label", { class: "full-row" }, h("span", { text: "The agreement and its papers (optional)" }), fileInput, h("span", { class: "hint", text: AGREEMENT_FILES_HINT })) }] : [])
    ],
    submitLabel: isNew ? "Add agreement" : "Save",
    onSubmit: async (v) => {
      const kind = isNew ? v.kind : agreement.kind;
      if (fileInput) checkAgreementFiles([...fileInput.files]);
      const body = { title: v.title, reference: v.reference, signedDate: v.signedDate || null, notes: v.notes };
      if (isNew) body.kind = kind;
      if (!fixed) {
        body.companyId = Number(v.companyId);
        if (kind === "rental") Object.assign(body, { officeId: v.officeId ? Number(v.officeId) : null, date: v.date, startTime: v.startTime, endTime: v.endTime, hourlyRate: v.hourlyRate, minHours: v.minHours === "" ? null : v.minHours, itemId: v.itemId ? Number(v.itemId) : null });
      }
      if (kind === "other") Object.assign(body, { startDate: v.startDate, endDate: v.endDate || null });
      // A rental whose room is no longer on the plan keeps it unless another is chosen.
      if (roomGone && !v.officeId) delete body.officeId;
      const result = isNew ? await api("/api/agreements", { method: "POST", body }) : await api(`/api/agreements/${agreement.id}`, { method: "PUT", body });
      return { ...result.agreement, wantsCharge: Boolean(isNew && kind === "rental" && v.logCharge) };
    }
  });
  if (!saved) return null;
  if (!isNew) {
    toast("Agreement saved.");
    return saved;
  }
  // It is on record; what goes with it follows, and anything that fails is said without losing it.
  const notes = [];
  let added = 0;
  for (const file of [...fileInput.files]) {
    try {
      await uploadAgreementDocument(saved.id, file);
      added += 1;
    } catch (error) {
      notes.push(error.message);
    }
  }
  let charged = null;
  if (saved.wantsCharge && saved.amount > 0) {
    try {
      charged = (await api(`/api/agreements/${saved.id}/charge`, { method: "POST" })).agreement.charge;
    } catch (error) {
      notes.push(`Its charge wasn't logged: ${error.message}`);
    }
  }
  toast(`Agreement added${added ? `, with ${added} ${added === 1 ? "document" : "documents"}` : ""}${charged ? `, and ${fmtMoney(charged.amount)} logged for Finance to invoice` : ""}.${notes.length ? ` ${notes.join(" ")}` : ""}`, notes.length ? "error" : "ok");
  return saved;
}

// --- a company's agreements ------------------------------------------------------------------------------

/** The Agreements panel on a company's page: its room rentals and other agreements, those to come first. */
function companyAgreementsPanel(company) {
  const panel = h("div", { class: "panel" }, h("h3", { text: "Agreements" }), skeletonLines());
  // Drawn again in place after a change, however many are made from one open agreement.
  const refresh = () => api(`/api/agreements?companyId=${company.id}`).then(({ agreements }) => {
    const editor = canEditAgreements();
    const rows = agreements.map((a) => h("tr", { class: `clickable${a.status === "ended" ? " inactive" : ""}`, onclick: () => openAgreement(a.id, refresh) },
      h("td", {}, rowLink(() => openAgreement(a.id, refresh), a.title), a.reference ? h("div", { class: "muted small-text", text: a.reference }) : null),
      h("td", { class: "small-text", text: agreementForText(a) }),
      h("td", { class: "nowrap small-text", text: agreementAmountText(a) }),
      h("td", { class: "small-text", text: a.documents.length ? `${a.documents.length} ${a.documents.length === 1 ? "document" : "documents"}` : "None" }),
      h("td", {}, agreementStatusBadge(a), " ", agreementBillingBadge(a))));
    panel.replaceChildren(
      h("div", { class: "panel-head" },
        h("h3", { text: "Agreements" }),
        editor ? h("div", { class: "btn-row" }, h("button", { type: "button", class: "primary small", text: "New agreement", onclick: async () => {
          const agreement = await editAgreement(null, { companyId: company.id });
          if (!agreement) return;
          refresh();
          openAgreement(agreement.id, refresh);
        } })) : null),
      rows.length
        ? h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
          h("thead", {}, h("tr", {}, ["Agreement", "For", "Amount", "Documents", "Status"].map((t) => h("th", { text: t })))),
          h("tbody", {}, rows)))
        : h("p", { class: "muted small-text", text: editor ? "No agreements other than leases. New agreement adds a room rental, or any other agreement." : "No agreements other than leases." }));
  }).catch((error) => panel.replaceChildren(h("h3", { text: "Agreements" }), h("p", { class: "message error", text: error.message })));
  refresh();
  return panel;
}

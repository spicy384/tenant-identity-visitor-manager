// 33-pocs.js: Tenants > PoCs, every tenant's points of contact in one list, by company, for
// those who change the directory (Managers): copy an address, write to a company's invoicing PoCs, or to all of them at once.

const pocsView = { companies: [], without: [], shown: [] };
// Longer than this, some mail programs (and Windows) cut a mailto link short.
const MAX_MAIL_LINK = 1900;

/** Copies text, also where the browser keeps its clipboard from the page (plain HTTP). Whether it could. */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = h("textarea", { class: "visually-hidden", "aria-hidden": "true" });
    const back = document.activeElement;
    box.value = text;
    document.body.append(box);
    box.select();
    let done = false;
    try {
      done = document.execCommand("copy");
    } catch {
      // Not allowed either.
    }
    box.remove();
    back?.focus?.();
    return done;
  }
}

/** The addresses of some PoCs, each once. */
function pocEmails(contacts) {
  const seen = new Map();
  for (const email of contacts.flatMap((c) => c.emails)) if (!seen.has(email.toLowerCase())) seen.set(email.toLowerCase(), email);
  return [...seen.values()];
}

/** A new message to these addresses. field: "to", or "bcc" so that they don't see each other. Outlook parts them with ";". */
function mailLink(emails, field = "to") {
  const list = emails.map((e) => encodeURIComponent(e).replace(/%40/g, "@")).join(";");
  return field === "bcc" ? `mailto:?bcc=${list}` : `mailto:${list}`;
}

async function loadPocs() {
  const body = $("pocs-table").tBodies[0];
  try {
    const data = await api(`/api/pocs?${new URLSearchParams(siteQuery())}`);
    pocsView.companies = data.companies.filter((c) => c.contacts.length);
    pocsView.without = data.companies.filter((c) => !c.contacts.length);
  } catch (error) {
    body.replaceChildren(emptyRow(5, error.message));
    return;
  }
  drawPocs();
}

/** Whether a PoC is in the email to all of them: kept with the PoC, for everyone. */
function groupEmailBox(c) {
  const box = h("input", { type: "checkbox", "aria-label": `Include ${companyContactName(c)} in the email to all PoCs` });
  box.checked = c.groupEmail;
  box.addEventListener("change", async () => {
    box.disabled = true;
    try {
      const { contact } = await api(`/api/companies/${c.companyId}/contacts/${c.id}`, { method: "PUT", body: { groupEmail: box.checked } });
      c.groupEmail = contact.groupEmail;
      toast(c.groupEmail ? `${companyContactName(c)} is in the email to all PoCs again.` : `${companyContactName(c)} is left out of the email to all PoCs.`);
    } catch (error) {
      toast(error.message, "error");
    }
    box.checked = c.groupEmail;
    box.disabled = false;
    box.focus();
    drawEmailButton();
  });
  return h("label", { title: "Untick to leave them out of Email all PoCs. Email invoicing beside a company isn't affected." }, box);
}

function pocRow(c) {
  const dial = (text) => (/^[\d\s().+-]{7,}$/.test(text) ? h("a", { href: `tel:${text.replace(/[^\d+]/g, "")}`, text }) : text);
  const address = c.emails.join("; ");
  return h("tr", {},
    h("td", {}, c.role ? h("span", { class: "poc-role", text: c.role }) : "", c.invoicing ? h("span", { class: "badge", text: "Invoicing", title: "By their PoC Role" }) : null),
    h("td", {}, c.name ? h("strong", { text: c.name }) : ""),
    h("td", {}, c.email ? h("div", { class: "poc-email" },
      h("span", {}, c.email === address ? h("a", { href: mailLink(c.emails), text: c.email }) : c.email),
      address ? h("button", { type: "button", class: "do small", text: "Copy email", "aria-label": `Copy ${address}`, onclick: async () => {
        if (await copyText(address)) toast(`Copied ${address}.`);
        else toast("This browser didn't allow copying. Select the address and copy it.", "error");
      } }) : null) : ""),
    h("td", {}, c.phone ? dial(c.phone) : ""),
    h("td", { class: "poc-group" }, address ? groupEmailBox(c) : ""));
}

function drawPocs() {
  const q = $("pocs-search").value.trim().toLowerCase();
  const has = (...words) => words.some((w) => String(w || "").toLowerCase().includes(q));
  // A company found by its name keeps all its PoCs; otherwise only those that match.
  const shown = pocsView.companies
    .map((c) => ({ ...c, contacts: !q || has(c.name) ? c.contacts : c.contacts.filter((p) => has(p.role, p.name, p.email, p.phone)) }))
    .filter((c) => c.contacts.length);
  const people = shown.flatMap((c) => c.contacts);
  setTitleNote("pocs-note", people.length ? `${countText(people.length, "PoC")} at ${countText(shown.length, "company", "companies")}` : "");

  $("pocs-table").tBodies[0].replaceChildren(...(shown.length ? shown.flatMap((c) => {
    const sites = c.sites.filter((s) => !state.site || String(s.siteId) === String(state.site));
    const where = sites.map((s) => [multiSite() && !state.site ? s.siteName : null, s.suite].filter(Boolean).join(", ")).filter(Boolean).join(" · ");
    const invoicing = pocEmails(c.contacts.filter((p) => p.invoicing));
    return [h("tr", { class: "poc-company" }, h("td", { colspan: 5 }, h("div", { class: "row-between" },
      h("div", {}, h("a", { href: `#company/${c.id}`, text: c.name }), where ? h("span", { class: "muted small-text", text: where }) : null),
      invoicing.length ? h("a", { class: "button-link secondary small", href: mailLink(invoicing), text: "Email invoicing", "aria-label": `Email the invoicing PoCs at ${c.name}`, title: invoicing.join("; ") }) : null))),
    ...c.contacts.map(pocRow)];
  }) : [emptyRow(5, q ? "No PoCs match." : "No PoCs yet. Open a company and choose Add PoC.")]));

  pocsView.shown = people;
  drawEmailButton();

  const without = q ? [] : pocsView.without;
  $("pocs-without").hidden = !without.length;
  $("pocs-without").replaceChildren("No PoC yet: ", ...without.flatMap((c, i) => [i ? ", " : "", h("a", { href: `#company/${c.id}`, text: c.name })]));
}

/** The button that writes to everyone listed, but those left out. In Bcc: tenants don't see each other's addresses. */
function drawEmailButton() {
  const reachable = pocsView.shown.filter((p) => p.emails.length);
  const included = reachable.filter((p) => p.groupEmail);
  const all = pocEmails(included);
  const out = reachable.length - included.length;
  const button = $("pocs-email");
  button.disabled = !all.length;
  button.textContent = all.length ? `Email all PoCs (${included.length})` : "Email all PoCs";
  button.title = all.length ? "Starts one message, with their addresses in Bcc" : out ? "Everyone listed is left out of this email" : "None listed has an email address";
  button.onclick = () => emailAll(all);
  setTitleNote("pocs-left-out", out ? `${out} left out` : "");
}

async function emailAll(emails) {
  const link = mailLink(emails, "bcc");
  if (link.length <= MAX_MAIL_LINK) {
    location.href = link;
    return;
  }
  const list = emails.join("; ");
  const box = h("textarea", { readonly: true, rows: 6, "aria-label": "Addresses" });
  box.value = list;
  const copied = await copyText(list);
  await openDialog({
    title: "Email all PoCs",
    body: h("div", { class: "stack" },
      h("p", { text: `${emails.length} addresses are too many to hand to your mail program at once. ${copied ? "They are copied: start" : "Copy them, then start"} a new message and paste them into Bcc, so tenants don't see each other's addresses.` }),
      box)
  });
}

$("pocs-search").addEventListener("input", debounce(drawPocs, 150));

function showPocs() {
  loadPocs();
}

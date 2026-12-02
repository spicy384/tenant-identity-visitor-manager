// 28-notices.js: Settings > Outgoing mail (the mailbox the app sends its notices from, through
// Microsoft Graph) and Settings > Lease notices (the emails to staff about a tenant's notice
// date: who gets them, the usual notice period, and when they go). Administrators only.

const NOTICE_KIND = { before: "Notice due", after: "Notice overdue" };

// --- Settings > Outgoing mail ----------------------------------------------------------------------

async function settingsOutgoingMail(body) {
  const { settings: m, app } = await api("/api/settings/outgoing-mail");
  const sendTest = async () => {
    const sent = await formDialog({
      title: "Send a test message",
      intro: h("p", { class: "muted full-row", text: `A short message from ${m.from || "the mailbox"}, to see that Microsoft lets the app send.` }),
      fields: [{ name: "to", label: "Send it to", type: "email", required: true, value: "", placeholder: "you@example.com", autofocus: true }],
      submitLabel: "Send",
      onSubmit: async (v) => (await api("/api/settings/outgoing-mail/test", { method: "POST", body: { to: v.to } })).ok
    });
    if (sent) toast("Test message sent.");
    renderSettings();
  };
  const { form } = settingsForm({
    title: "Outgoing mail",
    intro: "The app sends its own notices to staff (lease notices, for now) from one mailbox, through Microsoft Graph. A shared mailbox is best; a copy of everything sent stays in its Sent Items. Nothing is sent until this is on, and the app writes only to the addresses each notice is set to go to.",
    fields: [
      { name: "enabled", label: "Send mail", type: "checkbox", value: m.enabled },
      { name: "from", label: "Send from (mailbox)", value: m.from, half: true, placeholder: "notices@example.com" }
    ],
    onSave: async (v) => {
      await api("/api/settings/outgoing-mail", { method: "PUT", body: { enabled: v.enabled, from: v.from } });
      return v.enabled ? "Saved. Send a test to see that Microsoft lets the app send." : "Saved.";
    },
    extra: () => (m.enabled && m.from ? h("button", { type: "button", class: "secondary", text: "Send a test", onclick: sendTest }) : null)
  });

  const status = h("div", { class: "panel" },
    h("h3", { text: "How sending went" }),
    m.lastError ? h("p", { class: "message error", text: m.lastError }) : m.lastSent ? h("p", { class: "message success", text: `Last sent ${fmtDateTime(m.lastSent)}.` }) : h("p", { class: "muted", text: "Nothing sent yet." }),
    m.log.length ? h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
      h("thead", {}, h("tr", {}, ["When", "What", "To", "How it went"].map((t) => h("th", { text: t })))),
      h("tbody", {}, m.log.map((x) => h("tr", {},
        h("td", { class: "nowrap", text: fmtDateTime(x.at) }),
        h("td", { text: x.what }),
        h("td", { class: "small-text", text: `${x.count} ${x.count === 1 ? "address" : "addresses"}` }),
        h("td", { class: x.ok ? "small-text" : "small-text bad-text", text: x.ok ? "Sent" : x.error })))))) : null);

  const id = app?.clientId || "<application (client) ID>";
  const steps = h("div", { class: "panel" },
    h("h3", { text: "Letting the app send" }),
    h("p", { class: "muted", text: "The app sends as itself, with the app registration under Settings > Microsoft Entra ID (the same one people sign in with)." }),
    app?.ready ? null : h("p", { class: "message error", text: "Set up the app registration under Microsoft Entra ID first: the tenant ID, the client ID, and a certificate or client secret." }),
    h("ol", { class: "plain-list numbered" },
      h("li", {}, "In the Entra admin center: App registrations > this app > API permissions > Add a permission > Microsoft Graph > Application permissions > Mail.Send. Then Grant admin consent."),
      h("li", {}, "Mail.Send on its own lets the app send as any mailbox, so limit it to this one. In Exchange Online PowerShell, as an Exchange administrator:",
        h("pre", { class: "code", text: `New-ApplicationAccessPolicy -AppId ${id} -PolicyScopeGroupId ${m.from || "notices@example.com"} -AccessRight RestrictAccess -Description "Identity and Visitor Manager sends its notices from this mailbox only"` }),
        h("span", { class: "muted", text: "If the app also reads Security's mailbox, use one mail-enabled security group holding both mailboxes as the policy's scope, so the app reaches those two and no others. The policy can take up to an hour to apply." })),
      h("li", {}, "Turn on Send mail above, give the mailbox, save, and send a test.")));

  body.append(form, status, steps);
}

// --- Settings > Lease notices ----------------------------------------------------------------------

async function settingsLeaseNotices(body) {
  const { settings: n, pending, mail } = await api("/api/settings/lease-notices");
  const runNow = async (button) => {
    button.disabled = true;
    try {
      const { sent } = await api("/api/settings/lease-notices/run", { method: "POST", body: {} });
      toast(sent ? `${sent} ${sent === 1 ? "notice" : "notices"} sent.` : "Nothing was due.");
    } catch (error) {
      toast(error.message, "error");
    }
    renderSettings();
  };
  const { form } = settingsForm({
    title: "Lease notices",
    intro: "A tenant must say whether they are staying a number of days before their lease ends: its notice period, which gives each lease with an end date a notice date. The app emails the people below when a notice date is coming and again when it has passed, each time naming the company, its lease and its points of contact, so someone writes to the tenant. It stops once the tenant's notice is recorded on the lease. The app writes to staff only, never to the tenant.",
    fields: [
      { name: "enabled", label: "Send lease notices", type: "checkbox", value: n.enabled },
      { name: "noticeDays", label: "Usual notice period (days before the end)", type: "number", value: n.noticeDays, half: true, required: true, min: 0, max: 730, step: 1, hint: "For leases without one of their own. 0: only leases given their own period have a notice date." },
      { name: "beforeDays", label: "Write this many days before the notice date", type: "number", value: n.beforeDays, half: true, required: true, min: 1, max: 90, step: 1 },
      { name: "afterDays", label: "And again this many days after it", type: "number", value: n.afterDays, half: true, required: true, min: 0, max: 90, step: 1, hint: "Only when no notice is recorded by then." },
      { name: "recipients", label: "Who gets them", type: "textarea", rows: 3, value: n.recipients.join("\n"), hint: "Email addresses of your Contracts and Operations people (or a group's address), one to a line." }
    ],
    onSave: async (v) => {
      await api("/api/settings/lease-notices", { method: "PUT", body: { enabled: v.enabled, noticeDays: v.noticeDays, beforeDays: v.beforeDays, afterDays: v.afterDays, recipients: v.recipients } });
      setTimeout(renderSettings, 900);
      return "Saved.";
    },
    extra: () => (n.enabled && mail.ready && pending.length ? h("button", { type: "button", class: "secondary", text: "Send what is waiting now", onclick: (e) => runNow(e.currentTarget) }) : null)
  });

  const waiting = h("div", { class: "panel" },
    h("h3", { text: "Waiting to go" }),
    !mail.ready ? h("p", { class: "message error" }, "Outgoing mail is off, so nothing is sent. Turn it on under ", h("a", { href: "#settings/outgoing-mail", text: "Outgoing mail" }), ".") : null,
    !n.enabled ? h("p", { class: "muted", text: "Lease notices are off. These would go once they are on:" }) : mail.ready ? h("p", { class: "muted", text: "Checked every hour." }) : null,
    pending.length ? h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
      h("thead", {}, h("tr", {}, ["Company", "Lease", "Notice date", "What goes"].map((t) => h("th", { text: t })))),
      h("tbody", {}, pending.map((p) => h("tr", {},
        h("td", {}, h("a", { href: `#lease/${p.leaseId}`, text: p.companyName })),
        h("td", { class: "small-text", text: p.reference || "" }),
        h("td", { class: "nowrap small-text", text: dateText(p.deadline) }),
        h("td", {}, h("span", { class: `badge ${p.kind === "after" ? "bad" : "warn"}`, text: NOTICE_KIND[p.kind] }))))))) : h("p", { class: "muted", text: "Nothing is waiting." }));

  const history = h("div", { class: "panel" },
    h("h3", { text: "What has gone" }),
    n.lastError ? h("p", { class: "message error", text: n.lastError }) : null,
    n.log.length ? h("div", { class: "table-wrap" }, h("table", { class: "table compact" },
      h("thead", {}, h("tr", {}, ["When", "By", "What went"].map((t) => h("th", { text: t })))),
      h("tbody", {}, n.log.map((x) => h("tr", {},
        h("td", { class: "nowrap", text: fmtDateTime(x.at) }),
        h("td", { text: x.by === "schedule" ? "On schedule" : x.by }),
        h("td", { class: x.ok ? "small-text" : "small-text bad-text", text: x.ok ? (x.before + x.after ? [x.before ? `${x.before} due` : null, x.after ? `${x.after} overdue` : null].filter(Boolean).join(", ") : "Nothing was due") : x.error })))))) : h("p", { class: "muted", text: "No notices have gone yet." }));

  body.append(form, waiting, history);
}

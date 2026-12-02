/**
 * Lease notices: emails to staff (Contracts and Operations, whoever is listed under Settings >
 * Lease notices) about a tenant's notice date, the last day a tenant can say whether they are
 * staying (notice-terms.js). Two for each term of a lease, and only while no notice is recorded
 * on it:
 *
 *   before: the notice date is `beforeDays` away or nearer (10: "10 days out"), so someone
 *           writes to the tenant;
 *   after:  the notice date passed `afterDays` ago or more (5) and still nothing is recorded.
 *
 * Each names the company, its lease and its points of contact (names and email addresses), and
 * goes once: what was sent is kept by lease, kind and end date (lease_notices_sent), so a
 * lease given a new end date is written about again. The app writes to staff only; writing to
 * the tenant is theirs to do.
 *
 * Settings and how the runs went are the "lease-notices" document in the encrypted database.
 * The log counts what went, never to whom.
 */
const { DOC, DEFAULTS, MAX_NOTICE_DAYS, noticeTerms } = require("./notice-terms");
const { addressList, escapeHtml } = require("./mailer");

const MINUTE = 60 * 1000;
const RUN_EVERY_MS = 60 * MINUTE;
const TICK_MS = 5 * MINUTE;
const LOG_SIZE = 30;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

const longDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
const dollars = (n) => `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const daysWord = (n) => `${n} ${n === 1 ? "day" : "days"}`;

/**
 * The email about a lease: { subject, text, html }. kind is before or after; contacts are the
 * company's points of contact ({ name, role, email }); link is the lease's page, when the app
 * knows its own address.
 */
function composeNotice(lease, kind, { contacts = [], link = null } = {}) {
  const n = lease.notice;
  const company = lease.companyName;
  const away = Math.abs(n.daysLeft);
  const subject = kind === "before"
    ? `Lease notice due ${n.daysLeft === 0 ? "today" : `in ${daysWord(away)}`}: ${company}`
    : `Lease notice ${daysWord(away)} overdue: ${company}`;
  const opening = kind === "before"
    ? `${company} has until ${longDate(n.deadline)} (${n.daysLeft === 0 ? "today" : `${daysWord(away)} from now`}) to say whether they are renewing their lease. No notice is recorded yet, so it is time to write to them.`
    : `${company}'s notice date was ${longDate(n.deadline)}, ${daysWord(away)} ago, and no notice is recorded on their lease. They are past the notice date in their agreement.`;
  const rooms = lease.offices.map((o) => o.name).join(", ") || "None";
  const sites = lease.sites.map((s) => s.name).join(", ");
  const facts = [
    ["Lease", lease.reference || `#${lease.id}`],
    ["Rooms", sites ? `${rooms} (${sites})` : rooms],
    ["Term", `${longDate(lease.startDate)} to ${longDate(lease.endDate)}`],
    ["Notice period", `${daysWord(n.days)} before the end`],
    ["Notice date", longDate(n.deadline)],
    ...(lease.currentMonthly === null ? [] : [["Rent now", `${dollars(lease.currentMonthly)} a month`]])
  ];
  const people = contacts.filter((c) => c.name || c.email).map((c) => ({ name: c.name || "", role: c.role || "", email: c.email || "" }));
  const personLine = (c) => `${c.name || c.email}${c.role ? ` (${c.role})` : ""}${c.name && c.email ? `: ${c.email}` : ""}`;
  const closing = kind === "before"
    ? "When they answer, record their notice on the lease so these reminders stop."
    : "If they have answered, record their notice on the lease. Otherwise this is the last reminder for this term.";
  const text = [
    opening, "",
    ...facts.map(([k, v]) => `${k}: ${v}`), "",
    people.length ? "Their points of contact:" : "No points of contact are recorded for this company.",
    ...people.map((c) => `- ${personLine(c)}`), "",
    closing,
    ...(link ? [link] : [])
  ].join("\n");
  const cell = "padding:3px 14px 3px 0;vertical-align:top";
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.5;color:#1f1f1f">
<p>${escapeHtml(opening)}</p>
<table style="border-collapse:collapse;font-size:14px">${facts.map(([k, v]) => `<tr><td style="${cell};color:#5f5f5f">${escapeHtml(k)}</td><td style="${cell}">${escapeHtml(v)}</td></tr>`).join("")}</table>
${people.length
    ? `<p style="margin-bottom:4px">Their points of contact:</p><ul style="margin-top:0">${people.map((c) => `<li>${escapeHtml(c.name || c.email)}${c.role ? ` (${escapeHtml(c.role)})` : ""}${c.name && c.email ? `: <a href="mailto:${escapeHtml(c.email)}">${escapeHtml(c.email)}</a>` : ""}</li>`).join("")}</ul>`
    : "<p>No points of contact are recorded for this company.</p>"}
<p>${escapeHtml(closing)}${link ? ` <a href="${escapeHtml(link)}">Open the lease</a>` : ""}</p>
</div>`;
  return { subject, text, html };
}

function createLeaseNotices({ store, leases, directory, mailer, appUrl = "", now = Date.now, log = console }) {
  const read = () => ({ ...DEFAULTS, ...(store.read(DOC, {}) || {}) });
  const write = (patch) => store.write(DOC, { ...read(), ...patch });
  let running = null;
  let lastRun = 0;

  /** The settings and how the last runs went, as Settings shows them. */
  function settings() {
    const s = read();
    return {
      enabled: Boolean(s.enabled), noticeDays: s.noticeDays, beforeDays: s.beforeDays, afterDays: s.afterDays,
      recipients: Array.isArray(s.recipients) ? s.recipients : [],
      lastError: s.lastError || null, log: Array.isArray(s.log) ? s.log : []
    };
  }

  const wholeIn = (value, min, max, label) => {
    const n = Number(value);
    if (value === "" || value === null || !Number.isInteger(n) || n < min || n > max) throw fail(400, `${label} must be a whole number from ${min} to ${max}.`);
    return n;
  };

  function save(patch = {}) {
    const next = {};
    if (patch.noticeDays !== undefined) next.noticeDays = wholeIn(patch.noticeDays, 0, MAX_NOTICE_DAYS, "The usual notice period");
    if (patch.beforeDays !== undefined) next.beforeDays = wholeIn(patch.beforeDays, 1, 90, "How many days before the notice date to write");
    if (patch.afterDays !== undefined) next.afterDays = wholeIn(patch.afterDays, 0, 90, "How many days after the notice date to write");
    if (patch.recipients !== undefined) next.recipients = addressList(patch.recipients, "Who gets the notices");
    if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
    if ((next.enabled ?? read().enabled) && !(next.recipients ?? read().recipients ?? []).length) throw fail(400, "Say who gets the notices before turning them on.");
    write({ ...next, lastError: null });
    return settings();
  }

  /** The notices that would go now: [{ lease, kind }], the soonest notice date first. */
  function due() {
    const terms = noticeTerms(store.read);
    const out = [];
    for (const lease of leases.noticesDue()) {
      const n = lease.notice;
      const sent = new Set(n.sent.map((x) => x.kind));
      if (n.state === "due" && !sent.has("before")) out.push({ lease, kind: "before" });
      if (n.state === "past" && -n.daysLeft >= terms.afterDays && !sent.has("after")) out.push({ lease, kind: "after" });
    }
    return out;
  }

  /** What is waiting to go, for Settings: [{ leaseId, companyName, reference, kind, deadline, daysLeft }]. */
  const pending = () => due().map(({ lease, kind }) => ({ leaseId: lease.id, companyName: lease.companyName, reference: lease.reference, kind, deadline: lease.notice.deadline, daysLeft: lease.notice.daysLeft }));

  async function runOnce() {
    const s = settings();
    if (!s.recipients.length) throw fail(409, "No one is set to get the notices (Settings > Lease notices).");
    const counts = { before: 0, after: 0 };
    for (const { lease, kind } of due()) {
      const contacts = lease.companyId ? directory.listContacts(lease.companyId) : [];
      const message = composeNotice(lease, kind, { contacts, link: appUrl ? `${appUrl}/#lease/${lease.id}` : null });
      // One that fails stops the run: the rest go with it at the next one.
      await mailer.send({ to: s.recipients, ...message, what: kind === "before" ? "Lease notice due" : "Lease notice overdue" });
      leases.markNoticeSent(lease.id, kind, lease.endDate, s.recipients.length);
      counts[kind] += 1;
    }
    return counts;
  }

  /** Sends what is due now (one run at a time). Kept in the log when something went or went wrong. */
  function run({ by = "schedule" } = {}) {
    if (running) return running;
    running = (async () => {
      const at = now();
      lastRun = at;
      try {
        const counts = await runOnce();
        const entry = { at, by, ok: true, ...counts };
        if (counts.before + counts.after || by !== "schedule") write({ lastError: null, log: [entry, ...(read().log || [])].slice(0, LOG_SIZE) });
        else if (read().lastError) write({ lastError: null });
        return entry;
      } catch (error) {
        const entry = { at, by, ok: false, error: error.message };
        write({ lastError: error.message, log: [entry, ...(read().log || [])].slice(0, LOG_SIZE) });
        if (by === "schedule") log.warn(`Lease notices: ${error.message}`);
        else throw error;
        return entry;
      } finally {
        running = null;
      }
    })();
    return running;
  }

  /** Every few minutes: a run when notices are on, mail can go, and the last run was an hour ago. */
  function start() {
    const timer = setInterval(() => {
      if (running || !read().enabled || !mailer.ready()) return;
      if (now() - lastRun < RUN_EVERY_MS) return;
      run().catch(() => {});
    }, TICK_MS);
    timer.unref();
    return timer;
  }

  return { settings, save, due, pending, run, start };
}

module.exports = { createLeaseNotices, composeNotice };

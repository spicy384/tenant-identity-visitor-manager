/**
 * Routes for the mail the app sends (mailer.js) and the lease notices that go by it
 * (lease-notices.js): both set up by administrators, under Settings > Outgoing mail and
 * Settings > Lease notices. Recording a tenant's notice on a lease is with the leases
 * (finance-routes.js).
 */
const express = require("express");
const { addressList } = require("./mailer");

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function createNoticeRoutes({ mailer, notices, admin, auditFrom, appInfo = () => ({}) }) {
  const router = express.Router();
  const staffName = (req) => req.user?.displayName || req.user?.username || "staff";

  // --- outgoing mail ------------------------------------------------------------------------------

  router.get("/api/settings/outgoing-mail", admin, (req, res) => {
    res.json({ settings: mailer.settings(), app: appInfo() });
  });

  router.put("/api/settings/outgoing-mail", admin, (req, res) => {
    const saved = mailer.save(req.body || {});
    auditFrom(req, "mail.settings", saved.from || "(none)", saved.enabled ? "on" : "off");
    res.json({ ok: true, settings: saved });
  });

  /** A test message to one address ({ to }), to see that Microsoft lets the app send. */
  router.post("/api/settings/outgoing-mail/test", admin, async (req, res) => {
    const to = addressList(req.body?.to, "Send the test to");
    if (to.length !== 1) throw fail(400, "Give one address to send the test to.");
    await mailer.send({
      to, what: "Test message", subject: "Test message from the Identity and Visitor Manager",
      text: `This is a test message, sent by ${staffName(req)} from Settings > Outgoing mail.\n\nIf you are reading it, the app can send mail from ${mailer.settings().from}.`
    });
    auditFrom(req, "mail.test", mailer.settings().from, "a test message sent");
    res.json({ ok: true, settings: mailer.settings() });
  });

  // --- lease notices ------------------------------------------------------------------------------

  const noticeView = () => ({ settings: notices.settings(), pending: notices.pending(), mail: { ready: mailer.ready(), from: mailer.settings().from } });

  router.get("/api/settings/lease-notices", admin, (req, res) => {
    res.json(noticeView());
  });

  router.put("/api/settings/lease-notices", admin, (req, res) => {
    const saved = notices.save(req.body || {});
    auditFrom(req, "lease.notice_settings", saved.enabled ? "on" : "off", `usual notice ${saved.noticeDays} days; written ${saved.beforeDays} days before and ${saved.afterDays} days after; ${saved.recipients.length} ${saved.recipients.length === 1 ? "address" : "addresses"}`);
    res.json({ ok: true, ...noticeView() });
  });

  /** Sends what is due now, without waiting for the hourly run. */
  router.post("/api/settings/lease-notices/run", admin, async (req, res) => {
    if (!notices.settings().enabled) throw fail(409, "Lease notices are off: turn them on first.");
    const entry = await notices.run({ by: staffName(req) });
    auditFrom(req, "lease.notices_run", "now", `${entry.before} due, ${entry.after} overdue sent`);
    res.json({ ok: true, sent: entry.before + entry.after, ...noticeView() });
  });

  return router;
}

module.exports = { createNoticeRoutes };

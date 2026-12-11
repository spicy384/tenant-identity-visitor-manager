/**
 * Mail the app sends, through Microsoft Graph as the app itself: the app registration under
 * Settings > Microsoft Entra ID, with the Mail.Send application permission (admin consent),
 * limited to the one mailbox it sends from by an Exchange application access policy. It sends
 * from that mailbox (a shared one, say notices@), and a copy stays in its Sent Items.
 *
 * Nothing is sent until it is turned on under Settings > Outgoing mail. What the app sends is
 * its own notices to staff (lease-notices.js); it writes to no one outside the addresses those
 * are set to go to.
 *
 * Settings and how the last sends went are the "outgoing-mail" document in the encrypted
 * database. The log says what kind of message went and to how many, never to whom or its words.
 */
const { unreachable } = require("./net-reason");

const DOC = "outgoing-mail";
const LOG_SIZE = 30;
const HTTP_TIMEOUT_MS = 30 * 1000;
const MAX_RECIPIENTS = 50;
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

const DEFAULTS = { enabled: false, from: "" };

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/** Addresses from a list or text (commas, semicolons, spaces or lines between them): lower case, each once. Throws on one that isn't an address. */
function addressList(value, label = "The addresses") {
  const parts = (Array.isArray(value) ? value : String(value ?? "").split(/[\s,;]+/)).map((s) => String(s || "").trim().toLowerCase()).filter(Boolean);
  for (const p of parts) if (p.length > 254 || !EMAIL.test(p)) throw fail(400, `${label}: "${p.slice(0, 80)}" isn't an email address.`);
  const out = [...new Set(parts)];
  if (out.length > MAX_RECIPIENTS) throw fail(400, `${label}: at most ${MAX_RECIPIENTS} addresses.`);
  return out;
}

const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function createMailer({ store, token, graphBase, fetchImpl = globalThis.fetch, now = Date.now, log = console }) {
  const read = () => ({ ...DEFAULTS, ...(store.read(DOC, {}) || {}) });
  const write = (patch) => store.write(DOC, { ...read(), ...patch });

  /** The settings and how the last sends went, as Settings shows them. */
  function settings() {
    const s = read();
    return { enabled: Boolean(s.enabled), from: s.from || "", lastSent: s.lastSent || null, lastError: s.lastError || null, log: Array.isArray(s.log) ? s.log : [] };
  }

  /** Whether mail can go: turned on, with a mailbox to send from. */
  const ready = () => {
    const s = read();
    return Boolean(s.enabled && s.from);
  };

  function save(patch = {}) {
    const next = {};
    if (patch.from !== undefined) {
      const from = String(patch.from || "").trim().toLowerCase();
      if (from && (from.length > 254 || !EMAIL.test(from))) throw fail(400, "The mailbox to send from is an email address, such as notices@example.com.");
      if (from !== read().from) next.lastError = null;
      next.from = from;
    }
    if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
    if ((next.enabled ?? read().enabled) && !(next.from ?? read().from)) throw fail(400, "Give the mailbox to send from.");
    write(next);
    return settings();
  }

  async function post(url, accessToken, body, from) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
    try {
      const res = await fetchImpl(url, { method: "POST", headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: controller.signal });
      if (res.ok) return;
      const answer = await res.json().catch(() => ({}));
      const why = answer?.error?.message ? ` (${String(answer.error.message).split(/\r?\n/)[0]})` : "";
      if (res.status === 401 || res.status === 403) {
        throw fail(502, `Microsoft wouldn't let the app send as ${from}${why}. Give the app registration the Mail.Send application permission with admin consent, and allow it this mailbox in the Exchange application access policy.`);
      }
      if (res.status === 404) throw fail(502, `Microsoft has no mailbox ${from}${why}.`);
      if (res.status === 429) throw fail(502, "Microsoft asked the app to slow down; it tries again later.");
      throw fail(502, `Microsoft Graph answered HTTP ${res.status}${why}.`);
    } catch (error) {
      if (error.name === "AbortError") throw fail(502, "Microsoft Graph didn't answer in time.");
      const why = unreachable(error, url, { who: "Microsoft Graph" });
      if (why) throw fail(502, why.message);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Sends one message: { to, cc, subject, text, html } (html made from the text when not given).
   * `what` names the kind of message for the log ("Lease notice"). Throws when mail is off,
   * there is no one to send to, or Microsoft refuses it; either way the log keeps how it went.
   */
  async function send({ to, cc = [], subject, text = "", html = null, what = "Message" } = {}) {
    const s = read();
    if (!s.enabled || !s.from) throw fail(409, "Outgoing mail is off: an administrator turns it on under Settings > Outgoing mail.");
    const toList = addressList(to, "To");
    const ccList = addressList(cc, "Cc").filter((a) => !toList.includes(a));
    if (!toList.length) throw fail(400, "There is no one to send it to.");
    const title = String(subject || "").replace(/[\r\n]+/g, " ").trim().slice(0, 250);
    if (!title) throw fail(400, "A message needs a subject.");
    const content = html || `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;white-space:pre-wrap">${escapeHtml(text)}</div>`;
    const recipients = (list) => list.map((address) => ({ emailAddress: { address } }));
    const entry = { at: now(), what: String(what).slice(0, 60), count: toList.length + ccList.length };
    try {
      const accessToken = await token();
      await post(`${graphBase()}/v1.0/users/${encodeURIComponent(s.from)}/sendMail`, accessToken, {
        message: { subject: title, body: { contentType: "HTML", content }, toRecipients: recipients(toList), ...(ccList.length ? { ccRecipients: recipients(ccList) } : {}) },
        saveToSentItems: true
      }, s.from);
      write({ lastSent: entry.at, lastError: null, log: [{ ...entry, ok: true }, ...(read().log || [])].slice(0, LOG_SIZE) });
      return { ok: true, count: entry.count };
    } catch (error) {
      write({ lastError: error.message, log: [{ ...entry, ok: false, error: error.message }, ...(read().log || [])].slice(0, LOG_SIZE) });
      log.warn(`Outgoing mail: ${error.message}`);
      throw error;
    }
  }

  return { settings, save, ready, send };
}

module.exports = { createMailer, addressList, escapeHtml, EMAIL };

/**
 * A lease's notice date: a tenant must say whether they are staying a number of days before
 * their lease ends (its notice period: the lease's own, else the usual one from Settings >
 * Lease notices). Until they have, the lease is "due" for the days before that date in which
 * staff are reminded, and "past" once it has gone by. Dates are YYYY-MM-DD.
 */
const DOC = "lease-notices";
const DEFAULTS = { enabled: false, noticeDays: 60, beforeDays: 10, afterDays: 5, recipients: [] };
const INTENTS = ["renew", "leave"];
const MAX_NOTICE_DAYS = 730;

const dayNumber = (date) => Math.round(Date.UTC(...date.split("-").map((n, i) => (i === 1 ? Number(n) - 1 : Number(n)))) / 86400000);
const addDays = (date, n) => new Date((dayNumber(date) + n) * 86400000).toISOString().slice(0, 10);

/** The usual notice period and when staff are written to: { noticeDays, beforeDays, afterDays }. */
function noticeTerms(readDoc) {
  const s = { ...DEFAULTS, ...(readDoc(DOC, {}) || {}) };
  return { noticeDays: s.noticeDays, beforeDays: s.beforeDays, afterDays: s.afterDays };
}

/**
 * Where a lease stands on notice, on `day`: null when it has no end date or needs no notice,
 * else { days, usual, deadline, daysLeft, state, received }. usual: the period is the usual
 * one, not the lease's own. deadline: the last day to give notice. daysLeft: days until it
 * (negative once past). state: received (the tenant has given notice for this term), later,
 * due (within the reminder days), past, or over (the lease has ended).
 */
function noticeOf({ endDate, noticeDays = null, noticeDate = null, noticeIntent = null, noticeBy = null, noticeAt = null }, terms, day) {
  if (!endDate) return null;
  const days = noticeDays ?? terms.noticeDays;
  if (!days) return null;
  const deadline = addDays(endDate, -days);
  const daysLeft = dayNumber(deadline) - dayNumber(day);
  const received = noticeDate ? { date: noticeDate, intent: INTENTS.includes(noticeIntent) ? noticeIntent : null, by: noticeBy || null, at: noticeAt || null } : null;
  const state = endDate < day ? "over" : received ? "received" : daysLeft < 0 ? "past" : daysLeft <= terms.beforeDays ? "due" : "later";
  return { days, usual: noticeDays === null || noticeDays === undefined, deadline, daysLeft, state, received };
}

module.exports = { DOC, DEFAULTS, INTENTS, MAX_NOTICE_DAYS, dayNumber, addDays, noticeTerms, noticeOf };

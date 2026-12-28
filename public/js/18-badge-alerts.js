// 18-badge-alerts.js: the bright banner across staff pages for visitors whose check-in the desk
// hasn't finished: most checked themselves in at a kiosk and wait for the desk to check their
// ID, then for a badge. Shown to staff who give badges out and see that site (and, with a site
// chosen in the picker, only for that site), one line with a button for each that opens the
// check-in at the right step. Each goes once given a badge, marked as needing none, or checked out.

const BADGE_ALERT_POLL_MS = 15 * 1000;
const BADGE_ALERTS_SHOWN = 3;
// expanded: every name, not the first few. open: the names shown on a phone. drawn: what the banner says now.
const badgeAlerts = { list: [], expanded: false, open: false, drawn: null };

const canGiveBadges = () => canEditBadges() && canReadVisitors();

function agoText(ms) {
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  return `at ${fmtDateTime(ms)}`;
}

async function loadBadgeAlerts() {
  if (!state.me || !canGiveBadges()) {
    badgeAlerts.list = [];
    renderBadgeAlerts();
    return;
  }
  try {
    badgeAlerts.list = (await api(`/api/visits/badge-needed?${new URLSearchParams(siteQuery())}`)).visits;
    renderBadgeAlerts();
  } catch {
    // A convenience: the next poll tries again.
  }
}

/** What the desk does next for a visit waiting on it. */
const checkinNext = (a) => (a.stage === "id" ? "Check ID" : "Give badge");

/** Where they are and who they came to see, for whoever points at their button. */
function waitingText(a) {
  return [
    `Checked in ${a.kioskName ? `at ${a.kioskName}` : "at the desk"}${multiSite() ? `, ${a.siteName},` : ""} ${agoText(a.checkedInAt)}.`,
    a.companyName ? `Visiting ${a.companyName}${a.hostName ? `, contact ${a.hostName}` : ""}${a.purpose ? ` (${a.purpose})` : ""}.` : null,
    a.stage === "id" ? (a.noBadge ? "Check their ID. No badge necessary: they were marked so as an expected guest." : "Check their ID, then give them a badge.") : "Their ID is checked; give them a badge."
  ].filter(Boolean).join(" ");
}

function renderBadgeAlerts() {
  const box = $("badge-alerts");
  const list = badgeAlerts.list;
  // Drawn again only when it says something else: read out once, and a button in it keeps the focus.
  const now = JSON.stringify([list.map((a) => [a.visitId, a.stage, a.name, a.siteName, a.noBadge]), badgeAlerts.expanded, badgeAlerts.open]);
  if (now === badgeAlerts.drawn) return;
  badgeAlerts.drawn = now;
  box.hidden = !list.length;
  box.classList.toggle("is-open", badgeAlerts.open);
  if (!list.length) {
    box.replaceChildren();
    return;
  }
  const more = list.length - BADGE_ALERTS_SHOWN;
  const again = (change) => () => { Object.assign(badgeAlerts, change); renderBadgeAlerts(); };
  box.replaceChildren(
    h("strong", {}, `${list.length} ${list.length === 1 ? "visitor" : "visitors"} waiting`, h("span", { class: "wait-where", text: " at the desk" })),
    // On a phone the names wait behind this (styles.css); anywhere wider they are in the line.
    h("button", { type: "button", class: "wait-toggle", "aria-expanded": String(badgeAlerts.open), text: badgeAlerts.open ? "Hide" : "Show", onclick: again({ open: !badgeAlerts.open }) }),
    ...list.map((a, i) => h("button", { type: "button", class: `wait-one${i >= BADGE_ALERTS_SHOWN && !badgeAlerts.expanded ? " wait-extra" : ""}`, title: waitingText(a), onclick: () => continueCheckIn(a.visitId) },
      // With more than one site, which desk they are at.
      h("span", { class: "wait-who" }, h("b", { text: a.name }), multiSite() && a.siteName ? h("span", { class: "wait-site" }, h("span", { class: "visually-hidden", text: " at " }), a.siteName) : null), " ", h("u", { text: checkinNext(a) }))),
    more > 0 ? h("button", { type: "button", class: "wait-more", "aria-expanded": String(badgeAlerts.expanded), text: badgeAlerts.expanded ? "Show fewer" : `${more} more`, onclick: again({ expanded: !badgeAlerts.expanded }) }) : "");
}

setInterval(() => { if (!document.hidden) loadBadgeAlerts(); }, BADGE_ALERT_POLL_MS);
document.addEventListener("visibilitychange", () => { if (!document.hidden) loadBadgeAlerts(); });

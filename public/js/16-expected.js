// 16-expected.js: the Expected page (a day's visitor events and whether each guest has
// arrived), and adding events and their guests.

const GUEST_STATUS = {
  expected: (g) => h("span", { class: "badge muted", text: "Expected" }),
  here: (g) => (g.checkinStage
    ? h("span", { class: "badge warn", text: g.checkinStage === "id" ? "Arrived: check their ID" : "Arrived: needs a badge" })
    : h("span", { class: "badge ok", text: `Here since ${new Date(g.arrivedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` })),
  left: (g) => h("span", { class: "badge", text: `Left ${new Date(g.leftAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` })
};

/**
 * Someone in the directory on an event's list (an event where even they need a visitor badge):
 * they don't check in, so it says whether they have their badge.
 */
const PERSON_STATUS = {
  expected: () => h("span", { class: "badge muted", text: "Expected" }),
  here: (p) => h("span", { class: "badge ok", text: `Badge given ${fmtTime(p.arrivedAt)}` }),
  left: (p) => h("span", { class: p.badgeLost ? "badge bad" : "badge muted", text: `${p.badgeLost ? "Badge lost" : "Badge back"} ${fmtTime(p.leftAt)}` })
};

/** Everyone on an event's list, by last name: its visitors, and the people in the directory (those with a personId). */
const eventGuests = (e) => [...e.guests, ...(e.people || [])].sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName));
/** Where a guest's own record is, and their entry on an event in the API. */
const guestHref = (g) => (g.personId ? `#person/${g.personId}` : `#visitor/${g.visitorId}`);
const guestApi = (e, g) => `/api/events/${e.id}/${g.personId ? `people/${g.personId}` : `guests/${g.visitorId}`}`;
const personTag = () => h("span", { class: "badge muted", text: "In People", title: "In the directory, not a visitor" });

const eventDay = (iso) => fmtDate(Date.parse(`${iso}T12:00:00`));

function expectedDay() {
  if (!$("expected-date").value) $("expected-date").value = localToday();
  return $("expected-date").value;
}

function shiftDay(days) {
  const d = new Date(`${expectedDay()}T12:00:00`);
  d.setDate(d.getDate() + days);
  $("expected-date").value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  loadExpected();
}

$("expected-date").addEventListener("change", () => loadExpected());
$("expected-prev").addEventListener("click", () => shiftDay(-1));
$("expected-next").addEventListener("click", () => shiftDay(1));
$("expected-today").addEventListener("click", () => { $("expected-date").value = localToday(); loadExpected(); });
$("expected-add").addEventListener("click", async () => {
  const event = await editEvent(null);
  if (event) {
    $("expected-date").value = event.date;
    loadExpected();
  }
});

async function loadExpected() {
  // Filled only once the answer is in, so two loads at once (a check-in finishing, say) don't both add the day's events.
  const list = $("expected-list");
  const date = expectedDay();
  let data;
  try {
    data = await api(`/api/events?${new URLSearchParams({ date, ...siteQuery() })}`);
  } catch (error) {
    list.replaceChildren(h("p", { class: "message error", text: error.message }));
    return;
  }
  const guests = data.events.reduce((n, e) => n + eventGuests(e).length, 0);
  setTitleNote("expected-note", data.events.length ? `${countText(data.events.length, "event")}, ${countText(guests, "guest")}` : "");
  if (!data.events.length) {
    list.replaceChildren(h("div", { class: "placeholder", text: `No visitor events on ${fmtDate(Date.parse(`${date}T12:00:00`))}${canEditVisitors() ? ". Add one with New event." : "."}` }));
    return;
  }
  list.replaceChildren(...data.events.map((e) => eventPanel(e)));
}

/** "9:00 AM" from an event's "09:00", as the page shows every other time. */
const eventClock = (hhmm) => {
  const [hour, minute] = String(hhmm).split(":").map(Number);
  return fmtTime(new Date(2000, 0, 1, hour, minute).getTime());
};

/** When an event is, for reading: "9:00 AM – 10:30 AM", "9:00 AM", "Until 10:30 AM", or "" with no time. */
function eventTimeText(e) {
  if (e.startTime && e.endTime) return `${eventClock(e.startTime)} – ${eventClock(e.endTime)}`;
  if (e.startTime) return eventClock(e.startTime);
  return e.endTime ? `Until ${eventClock(e.endTime)}` : "";
}

/**
 * What the desk looks for first on an event: when it is, and its points of contact (each a
 * link to their record, for those who see the directory) with the company they're at.
 */
function eventKeyFacts(e) {
  const when = eventTimeText(e);
  const hosts = e.hosts || [];
  const fact = (label, ...value) => h("div", { class: "event-fact" }, h("span", { class: "event-fact-label", text: label }), h("span", { class: "event-fact-value" }, ...value));
  const names = hosts.flatMap((p, i) => [i ? ", " : null, canReadDirectory() ? h("a", { href: `#person/${p.id}`, text: p.name }) : p.name]).filter(Boolean);
  const time = when ? fact("Time", when) : null;
  const contact = hosts.length || e.companyName
    ? fact(hosts.length > 1 ? "Points of Contact (PoCs)" : "Point of Contact (PoC)",
      ...(hosts.length ? names : [h("span", { class: "event-fact-none", text: "None given" })]),
      e.companyName ? h("span", { class: "event-fact-more", text: e.companyName }) : null)
    : null;
  return time || contact ? h("div", { class: "event-facts" }, time, contact) : null;
}

function eventPanel(e) {
  const counts = { expected: 0, here: 0, left: 0 };
  const guests = eventGuests(e);
  for (const g of guests) counts[g.status] += 1;
  const isToday = e.date === localToday();
  const checkIn = async (g) => {
    try {
      const visitor = (await api(`/api/visitors/${g.visitorId}`)).visitor;
      if (await checkInWizard({ visitor, event: e })) loadExpected();
    } catch (error) {
      toast(error.message, "error");
    }
  };
  return h("div", { class: "panel" },
    h("div", { class: "panel-head" },
      h("div", { class: "event-head" },
        h("h3", { text: e.title }),
        eventKeyFacts(e),
        multiSite() || e.repeatText ? h("p", { class: "muted small-text", text: [multiSite() ? e.siteName : null, e.repeatText ? `Repeats ${repeatPhrase(e)}` : null].filter(Boolean).join(" · ") }) : null),
      canEditVisitors() ? h("div", { class: "btn-row" },
        h("button", { type: "button", class: "secondary small", text: "Add guest", onclick: async () => {
          const scope = await seriesScope(e, { title: "Add guests", one: "To this date only", following: "To this and later dates" });
          if (scope && (await addGuestDialog(e, scope))) loadExpected();
        } }),
        h("button", { type: "button", class: "secondary small", text: "Edit", onclick: async () => {
          const scope = await seriesScope(e, { title: `Edit ${e.title}`, one: "This date only", following: "This and later dates" });
          if (scope && (await editEvent(e, scope))) loadExpected();
        } }),
        h("button", { type: "button", class: "link-btn danger-text", text: "Delete", onclick: async () => {
          const scope = e.seriesId
            ? await seriesScope(e, { title: `Cancel ${e.title}`, one: "Cancel this date only", following: "Cancel this and later dates", danger: true })
            : (await confirmDialog(`Delete ${e.title}? Its guests stay on record.`, { danger: true, confirmLabel: "Delete" })) && "one";
          if (!scope) return;
          const { count } = await api(`/api/events/${e.id}?scope=${scope}`, { method: "DELETE" });
          if (count > 1) toast(`Canceled ${count} dates.`);
          loadExpected();
          refreshCounts();
        } })) : null),
    eventNotes(e),
    h("p", { class: "small-text muted", text: `${guests.length} expected: ${counts.here} here, ${counts.left} left, ${counts.expected} not arrived yet.` }),
    e.includePeople ? h("p", { class: "small-text muted", text: "People need a visitor badge here too. They don't check in: Give badge lends them one for the day." }) : null,
    guests.length
      ? h("div", { class: "table-wrap" }, h("table", { class: "table compact phone-cards" },
        h("thead", {}, h("tr", {}, ["Guest", "Company", "Status", ...(canReadBadges() ? ["Badge"] : []), ""].map((t) => h("th", { text: t })))),
        h("tbody", {}, guests.map((g) => (g.personId ? eventPersonRow(e, g, isToday) : h("tr", {},
          h("td", {}, rowLink(guestHref(g), `${g.firstName} ${g.lastName}`), g.blocked ? h("span", { class: "badge bad", text: "Blocked" }) : null),
          h("td", { text: g.organization || "" }),
          h("td", {}, GUEST_STATUS[g.status](g)),
          canReadBadges() ? h("td", {}, guestBadgeCell(e, g)) : null,
          h("td", {}, canEditVisitors() ? h("div", { class: "btn-row" },
            g.status === "expected" && isToday ? h("button", { type: "button", class: "do small", text: "Check in", onclick: () => checkIn(g) }) : null,
            // Left while the event is still on: they may be back for it.
            g.mayReturn && isToday ? h("button", { type: "button", class: "secondary small", text: "Check in again", onclick: () => checkIn(g) }) : null,
            g.checkinStage ? h("button", { type: "button", class: "do small", text: "Finish check-in", onclick: async () => { if (await continueCheckIn(g.visitId)) loadExpected(); } }) : null,
            removeGuestButton(e, g, loadExpected)) : null)))))))
      : h("p", { class: "muted", text: "No guests yet." }));
}

/** Someone in the directory on an event's list, as a row beside its visitors. */
function eventPersonRow(e, p, isToday) {
  const name = `${p.firstName} ${p.lastName}`;
  const may = canGiveBadges() && canEditVisitors();
  const give = async () => { if (await giveEventBadge(e, p)) loadExpected(); };
  return h("tr", {},
    h("td", {}, canReadDirectory() ? rowLink(guestHref(p), name) : h("strong", { text: name }), " ", personTag(), p.active ? null : h("span", { class: "badge bad", text: "Inactive" })),
    h("td", { text: p.companyName || "" }),
    h("td", {}, PERSON_STATUS[p.status](p)),
    canReadBadges() ? h("td", {}, guestBadgeCell(e, p)) : null,
    h("td", {}, canEditVisitors() ? h("div", { class: "btn-row" },
      may && isToday && p.status === "expected" ? h("button", { type: "button", class: "do small", text: "Give badge", onclick: give }) : null,
      may && p.mayReturn ? h("button", { type: "button", class: "secondary small", text: "Give badge again", onclick: give }) : null,
      may && p.status === "here" && p.badge ? h("button", { type: "button", class: "secondary small", text: "Take back badge", onclick: async () => { if (await takeBackBadge(p.badge.id, p.badge.label, name)) loadExpected(); } }) : null,
      removeGuestButton(e, p, loadExpected)) : null));
}

/**
 * Hands someone in the directory a visitor badge for today's event, lent until the end of the
 * day: the one picked for them, or another chosen here; or notes the one they have already.
 * True once they have it.
 */
async function giveEventBadge(e, p) {
  const name = `${p.firstName} ${p.lastName}`;
  const give = async (badgeId) => {
    const { badge, already } = await api(`${guestApi(e, p)}/give-badge`, { method: "POST", body: { badgeId } });
    toast(already ? `${name} has badge ${badge.label} for ${e.title}.` : `Badge ${badge.label} is with ${name} until the end of today.`);
    refreshCounts();
    return true;
  };
  try {
    const { available, holding } = await api(`${guestApi(e, p)}/badge-options`);
    if (holding) {
      return (await confirmDialog(`${name} already has visitor badge ${holding.label} for the day. Is it the one they're using for ${e.title}?`, { title: `Badge for ${name}`, confirmLabel: `Yes, badge ${holding.label}` })) && await give(holding.id);
    }
    const picked = p.status === "expected" ? p.badge : null;
    const ready = picked && available.some((b) => b.id === picked.id);
    if (ready) {
      const choice = await openDialog({
        title: `Badge for ${name}`,
        body: h("p", {}, "Hand them visitor badge ", h("strong", { class: "mono", text: picked.label }), ", picked for them. It is lent until the end of today."),
        actions: [{ label: "Cancel", value: null }, { label: "Another badge", value: "other" }, { label: "Give badge", kind: "primary", value: "give" }]
      });
      if (!choice) return false;
      if (choice === "give") return await give(picked.id);
    }
    return Boolean(await chooseEventBadge(e, p, { available, choose: (b) => give(b.id),
      intro: `${picked && !ready ? `Badge ${picked.label}, picked for them, can't be given now. ` : ""}Choose the visitor badge you hand them. It is lent until the end of today.` }));
  } catch (error) {
    toast(error.message, "error");
    return false;
  }
}

/**
 * Choosing among the visitor badges on offer to a guest of an event (available, from their
 * badge-options), by number. choose(badge) saves it; an error it throws shows in the window.
 * True once one is saved.
 */
function chooseEventBadge(e, g, { available, later = false, intro, choose }) {
  // Visitors are offered the badges of their own clearance level; people, any their clearance covers.
  const fits = g.personId ? `${g.firstName} may have` : `at ${g.firstName}'s clearance level`;
  const free = [...available].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  const total = free.length;
  const search = h("input", { type: "search", placeholder: "Filter by badge number", autocomplete: "off", inputmode: "numeric", "aria-label": "Filter by badge number" });
  const results = h("div", { class: "choices-list short" });
  let dialog = null;
  let saving = false;
  const pick = async (b) => {
    if (saving) return;
    saving = true;
    try {
      await choose(b);
      dialog?.finish(true);
    } catch (error) {
      dialog?.showError(error.message);
    } finally {
      saving = false;
    }
  };
  // Every badge on offer, in number order, until a filter narrows them; a very long list stops at LIST_MAX.
  const LIST_MAX = 200;
  const showBadges = () => {
    const q = search.value.trim().toLowerCase();
    // An exact number first, then the rest in order.
    const exact = (b) => b.label.toLowerCase() === q || b.number.toLowerCase() === q;
    const badges = q ? free.filter((b) => b.label.toLowerCase().includes(q)).sort((a, b) => exact(b) - exact(a)) : free;
    results.replaceChildren(...badges.slice(0, LIST_MAX).map((b) => h("button", { type: "button", class: `pick-row${b.id === g.badge?.id ? " is-active" : ""}`, onclick: () => pick(b) },
      h("strong", { class: "mono", text: b.label }), " ", h("span", { class: "muted small-text", text: badgeLevelText(b) }), b.outNow ? h("span", { class: "badge warn", text: "Out now" }) : null, reservedTag(b))));
    if (badges.length > LIST_MAX) results.append(h("p", { class: "muted small-text", text: `The first ${LIST_MAX} of ${badges.length}. Filter by number to find the rest.` }));
    if (q && !badges.length) results.append(h("p", { class: "muted small-text", text: `No ${later ? "" : "free "}visitor badge here with that number ${fits}${later ? ` on ${eventDay(e.date)}` : ""}.` }));
  };
  showBadges();
  search.addEventListener("input", showBadges);
  // Enter takes the first match once a filter is typed, never just the top of the whole list.
  search.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    if (search.value.trim()) results.querySelector(".pick-row")?.click();
  });
  const at = multiSite() ? ` at ${e.siteName}` : "";
  const now = g.badge && g.status === "expected" ? `; now ${g.badge.label}${g.badge.source === "reserved" ? ", reserved on their record. A badge picked here is for this event only" : ""}` : "";
  return openDialog({
    title: `Badge for ${g.firstName} ${g.lastName}`,
    body: h("div", { class: "stack" },
      h("p", { class: "muted", text: intro }),
      h("label", {}, h("span", { text: "Visitor badge" }), search,
        h("span", { class: "hint", text: total ? `${total} ${later ? `available on ${eventDay(e.date)}` : "free"} ${g.personId ? `that ${fits}` : fits}${at}${now}.`
          : `No visitor badge ${fits} is ${later ? `available on ${eventDay(e.date)}` : "free"}${at}.` })),
      results),
    actions: [{ label: "Cancel", value: null }],
    onOpen: (dlg) => { dialog = dlg; setTimeout(() => search.focus(), 50); }
  });
}

/**
 * Takes a guest off an event: one not yet arrived from this date (and, on a repeating event,
 * its later dates if asked); one who came only from the later dates, their visit staying with
 * this one. Null when there's nothing to take them off. after() runs once they're off.
 */
function removeGuestButton(e, g, after) {
  const name = `${g.firstName} ${g.lastName}`;
  const came = g.status !== "expected";
  if (came && !e.seriesId) return null;
  return h("button", { type: "button", class: "link-btn danger-text", text: came ? "Remove from later dates" : "Remove", onclick: async () => {
    const scope = came
      ? (await confirmDialog(`Take ${name} off the later dates of ${e.title}? They ${g.personId ? "were given a badge" : "came"} on ${eventDay(e.date)}, so they stay on it.`, { title: `Remove ${name}`, danger: true, confirmLabel: "Remove from later dates" })) && "following"
      : e.seriesId
        ? await seriesScope(e, { title: `Remove ${name}`, one: "From this date only", following: "From this and later dates", danger: true })
        : (await confirmDialog(`Take ${name} off ${e.title}? They stay ${g.personId ? "in People" : "on record as a visitor"}.`, { title: `Remove ${name}`, danger: true, confirmLabel: "Remove" })) && "one";
    if (!scope) return;
    try {
      await api(`${guestApi(e, g)}?scope=${scope}`, { method: "DELETE" });
      toast(`${name} removed${came ? " from the later dates" : ""}.`);
      after();
      refreshCounts();
    } catch (error) {
      toast(error.message, "error");
    }
  } });
}

/**
 * The visitor badge kept for a guest (picked for this event, or reserved on their record), and
 * for those who give badges, picking one for this event. Clear undoes a pick; a reservation is
 * released on the visitor's record.
 */
function guestBadgeCell(e, g) {
  const may = canGiveBadges() && canEditVisitors() && g.status === "expected";
  const reserved = g.badge?.source === "reserved";
  const pickBadge = async () => {
    // Only the badges here weighted as this guest's own clearance (uncleared ones, while their
    // clearance doesn't count); for an event still to come those out now are offered too.
    try {
      const { available, later } = await api(`${guestApi(e, g)}/badge-options`);
      const chosen = await chooseEventBadge(e, g, { available, later,
        intro: `${g.personId ? "On the day, Give badge offers this one to hand them." : "Check-in tells the front desk to hand them this badge when they arrive."}${later ? ` Badges out now are listed too: if one isn't back by then, ${g.personId ? "you choose another" : "check-in says so and asks for another"}.` : ""}`,
        choose: (b) => api(`${guestApi(e, g)}/badge`, { method: "PUT", body: { badgeId: b.id } }) });
      if (chosen) loadExpected();
    } catch (error) {
      toast(error.message, "error");
    }
  };
  const clearBadge = async () => {
    try {
      await api(`${guestApi(e, g)}/badge`, { method: "PUT", body: { badgeId: null } });
      loadExpected();
    } catch (error) {
      toast(error.message, "error");
    }
  };
  // No badge necessary (escorted, say): their check-in is done once their ID is checked.
  const setNoBadge = async (on) => {
    const scope = await seriesScope(e, { title: `${on ? "No badge necessary for" : "A badge after all for"} ${g.firstName} ${g.lastName}`, one: "This date only", following: "This and later dates" });
    if (!scope) return;
    try {
      await api(`${guestApi(e, g)}/no-badge`, { method: "PUT", body: { noBadge: on, scope } });
      loadExpected();
    } catch (error) {
      toast(error.message, "error");
    }
  };
  // Someone in the directory is on the list for a badge: there's no "none necessary".
  const noBadgeButton = may && !g.personId ? h("button", { type: "button", class: "link-btn", text: "No badge necessary", title: "Their check-in is done once their ID is checked, with no badge to give", onclick: () => setNoBadge(true) }) : null;
  if (g.noBadge) {
    return h("span", { class: "btn-row" }, h("span", { class: "badge muted", text: "No badge necessary", title: g.noBadgeBy ? `Said ${g.noBadgeBy}` : null }),
      may ? h("button", { type: "button", class: "link-btn", text: "Pick badge", onclick: pickBadge }) : null,
      may ? h("button", { type: "button", class: "link-btn danger-text", text: "Clear", onclick: () => setNoBadge(false) }) : null);
  }
  if (g.badge) {
    return h("span", { class: "btn-row" }, h("span", { class: "mono", text: g.badge.label }),
      reserved ? h("span", { class: "muted small-text", text: "Reserved" }) : null,
      may ? h("button", { type: "button", class: "link-btn", text: "Change", onclick: pickBadge }) : null,
      may && !reserved ? h("button", { type: "button", class: "link-btn danger-text", text: "Clear", onclick: clearBadge }) : null,
      noBadgeButton);
  }
  return may ? h("span", { class: "btn-row" }, h("button", { type: "button", class: "link-btn", text: "Pick badge", onclick: pickBadge }), noBadgeButton) : h("span", { class: "muted small-text", text: "—" });
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ORDINAL_WORDS = ["first", "second", "third", "fourth", "last"];

/** How a repeating event repeats, for reading: "every week on Tuesday, until Dec 31, 2026". */
const repeatPhrase = (e) => e.repeatText.replace(/^Every/, "every").replace(/until (\d{4}-\d{2}-\d{2})$/, (m, d) => `until ${eventDay(d)}`);

/**
 * For a date of a repeating event: whether a change is for that date alone ("one") or for it
 * and its later dates ("following"); null if backed out. "one" at once for an event that
 * doesn't repeat.
 */
/** An event's notes, with a way to add or change them without the rest of the event form. */
function eventNotes(e) {
  const may = canEditVisitors();
  if (!e.notes && !may) return "";
  const edit = async () => {
    const scope = await seriesScope(e, { title: `Notes on ${e.title}`, one: "This date only", following: "This and later dates" });
    if (!scope) return;
    const saved = await formDialog({
      title: `Notes on ${e.title}`,
      fields: [{ name: "notes", label: "Notes", type: "textarea", rows: 6, value: e.notes || "", autofocus: true }],
      submitLabel: "Save",
      onSubmit: (v) => api(`/api/events/${e.id}`, { method: "PUT", body: { notes: v.notes, scope } })
    });
    if (saved) loadExpected();
  };
  return h("div", { class: "event-notes" },
    e.notes ? h("p", { class: "pre small-text", text: e.notes }) : null,
    may ? h("button", { type: "button", class: "link-btn small-text", text: e.notes ? "Edit notes" : "Add notes", onclick: edit }) : null);
}

function seriesScope(e, { title, one, following, danger = false }) {
  if (!e.seriesId) return Promise.resolve("one");
  return openDialog({
    title,
    body: h("p", { text: `${e.title} repeats ${repeatPhrase(e)}. This is its date on ${eventDay(e.date)}.` }),
    actions: [{ label: "Back", value: null }, { label: one, value: "one" }, { label: following, kind: danger ? "danger" : "primary", value: "following" }]
  });
}

/**
 * Who an event is for: type a name, pick the person, and their company comes with them (or
 * pick a company, with no one in particular). More people of that company can then be added:
 * each is a point of contact, in the order picked. onPick({ companyId, companyName, hosts:
 * [{ id, name }], siteId }) runs after each change, with null when cleared. siteId: only people there.
 */
function eventContactPicker(initial, { siteId = null, onPick }) {
  let chosen = initial;
  const search = h("input", { type: "search", autocomplete: "off" });
  const results = h("div", { class: "choices-list short", hidden: true });
  const shown = h("div", { class: "poc-picked" });
  const hint = h("span", { class: "hint" });
  const show = () => {
    search.placeholder = chosen ? `Add another from ${chosen.companyName}` : "Start typing a name";
    hint.textContent = chosen
      ? `Anyone else at ${chosen.companyName} the guests may ask for. Clear to choose another company.`
      : "The person they're visiting; their company comes with them, and more of its people can be added. Or type a company's name.";
    if (!chosen) return shown.replaceChildren(h("p", { class: "small-text muted", text: "No particular company." }));
    const remove = (p) => set({ ...chosen, hosts: chosen.hosts.filter((x) => x.id !== p.id) });
    return shown.replaceChildren(...[
      h("p", { class: "small-text" }, "Visiting ", h("strong", { text: chosen.companyName }), chosen.hosts.length ? ". " : ", no one in particular. ",
        h("button", { type: "button", class: "link-btn", text: "Clear", onclick: () => set(null) })),
      chosen.hosts.length ? h("div", { class: "poc-chips", role: "list", "aria-label": "Points of contact" }, chosen.hosts.map((p) => h("span", { class: "poc-chip", role: "listitem" },
        h("span", { text: p.name }), h("button", { type: "button", class: "poc-chip-x", "aria-label": `Remove ${p.name}`, title: `Remove ${p.name}`, onclick: () => remove(p) }, "×")))) : null].filter(Boolean));
  };
  function set(value) {
    chosen = value;
    search.value = "";
    clear(results).hidden = true;
    show();
    onPick(value);
  }
  // The first person brings their company; after that, only people of that company are added.
  const addPerson = (p) => {
    const person = { id: p.id, name: personName(p) };
    if (chosen && chosen.companyId === p.companyId) return set({ ...chosen, hosts: [...chosen.hosts.filter((x) => x.id !== p.id), person] });
    return set({ companyId: p.companyId, companyName: p.companyName, hosts: [person], siteId: p.siteId });
  };
  const row = (onclick, name, detail) => h("button", { type: "button", class: "pick-row", onclick }, h("strong", { text: name }), " ", h("span", { class: "muted small-text", text: detail }));
  const run = debounce(async () => {
    const q = search.value.trim();
    if (q.length < 2) return (clear(results).hidden = true);
    const within = chosen;
    const where = { q, ...(siteId ? { site: String(siteId) } : {}) };
    const [people, companies] = await Promise.all([
      api(`/api/people?${new URLSearchParams({ ...where, ...(within ? { companyId: String(within.companyId) } : {}), limit: "8" })}`).then((r) => r.people).catch(() => []),
      within ? [] : api(`/api/companies?${new URLSearchParams({ ...where, limit: "4" })}`).then((r) => r.companies).catch(() => [])
    ]);
    if (search.value.trim() !== q || chosen !== within) return; // typed or picked meanwhile: a newer search is coming
    clear(results).hidden = false;
    for (const p of people.filter((x) => x.canHost !== false && !(within && within.hosts.some((y) => y.id === x.id)))) {
      results.append(row(() => addPerson(p), personName(p), [p.companyName, p.jobTitle].filter(Boolean).join(" · ")));
    }
    for (const c of companies) results.append(row(() => set({ companyId: c.id, companyName: c.name, hosts: [], siteId: null }), c.name, "The company, no one in particular"));
    if (!results.children.length) results.append(h("p", { class: "muted", text: within ? `No one else by that name at ${within.companyName}.` : "No one by that name, nor a company." }));
  }, 200);
  search.addEventListener("input", run);
  // Enter picks the first match rather than saving the form.
  search.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    results.querySelector(".pick-row")?.click();
  });
  show();
  const node = h("div", { class: "full-row stack" },
    h("label", {}, h("span", { text: "Points of Contact (PoCs)" }), search, hint),
    results, shown);
  return { node, value: () => chosen };
}

/** The repeat choices for a first date: on its day of the month, or its weekday of the month. */
function monthlyOptions(iso) {
  const d = new Date(`${iso || localToday()}T12:00:00`);
  return [{ value: "date", label: `On day ${d.getDate()}` }, { value: "weekday", label: `On the ${ORDINAL_WORDS[Math.ceil(d.getDate() / 7) - 1]} ${WEEKDAY_NAMES[d.getDay()]}` }];
}

/** A date a number of months after another (YYYY-MM-DD). */
function monthsAfter(iso, months) {
  const d = new Date(`${iso}T12:00:00`);
  d.setMonth(d.getMonth() + months);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * The event form: site, name, date and times, points of contact (and so the company), notes,
 * and for a new event how it repeats. scope "following" changes a repeating event's later
 * dates too (they keep their own dates).
 */
async function editEvent(event, scope = "one") {
  const usable = state.config.sites.filter((s) => s.active || s.id === event?.siteId);
  const single = usable.length <= 1;
  let picked = event?.companyId ? { companyId: event.companyId, companyName: event.companyName, hosts: event.hosts || [] } : null;
  let siteInput = null;
  // Every site in use is offered, and the points of contact may be from a company at another
  // site (a tenant using a conference room elsewhere): on the event's date their guests check in
  // here. Until the site is chosen by hand (a new event), picking a point of contact moves it to
  // one of their company's. companySites: the picked company's sites, or null when unknown.
  let siteChosen = Boolean(event);
  let companySites = null;
  const elsewhere = h("p", { class: "muted small-text full-row", hidden: true });
  const noteElsewhere = () => {
    const away = picked && siteInput && companySites?.length && !companySites.some((x) => String(x.siteId) === siteInput.value);
    elsewhere.hidden = !away;
    if (away) {
      const here = usable.find((x) => String(x.id) === siteInput.value)?.name || "this site";
      elsewhere.textContent = `${picked.companyName} is at ${companySites.map((x) => x.siteName).join(" and ")}. Its guests check in at ${here} on the event's date.`;
    }
  };
  const followContact = async (preferred = null) => {
    companySites = null;
    noteElsewhere();
    if (!picked) return;
    const want = picked.companyId;
    const { company } = await api(`/api/companies/${want}`).catch(() => ({ company: null }));
    if (picked?.companyId !== want || !company) return; // picked again meanwhile, or unknown
    companySites = company.sites || [];
    const at = (id) => companySites.some((x) => String(x.siteId) === String(id)) && usable.some((x) => String(x.id) === String(id));
    if (siteInput && !siteChosen && !at(siteInput.value)) {
      const to = [preferred, ...usable.map((x) => x.id)].find((id) => id && at(id));
      if (to) siteInput.value = String(to);
    }
    noteElsewhere();
  };
  const contact = eventContactPicker(picked, { siteId: single ? usable[0]?.id : null, onPick: (value) => { picked = value; followContact(value?.siteId); } });

  // Repeating (a new event only): which weekdays, for weekly.
  const dayBoxes = WEEKDAY_NAMES.map((name, i) => h("input", { type: "checkbox", value: String(i), "aria-label": name }));
  const daysNode = h("div", { class: "full-row stack", hidden: true }, h("span", { class: "label", text: "On" }),
    h("div", { class: "btn-row" }, dayBoxes.map((box, i) => h("label", { class: "check-row" }, box, h("span", { text: WEEKDAY_NAMES[i].slice(0, 3) })))));
  const showRepeat = (inputs) => {
    if (!inputs.repeat) return;
    const how = inputs.repeat.value;
    const date = inputs.date.value || localToday();
    inputs.until.closest("label").hidden = !how;
    inputs.until.required = Boolean(how);
    inputs.until.min = date;
    inputs.until.max = monthsAfter(date, 12);
    if (how && !inputs.until.value) inputs.until.value = monthsAfter(date, 3);
    inputs.interval.closest("label").hidden = how !== "weekly";
    daysNode.hidden = how !== "weekly";
    if (!dayBoxes.some((b) => b.checked)) dayBoxes[new Date(`${date}T12:00:00`).getDay()].checked = true;
    inputs.by.closest("label").hidden = how !== "monthly";
    const by = inputs.by.value;
    inputs.by.replaceChildren(...monthlyOptions(date).map((o) => h("option", { value: o.value, text: o.label })));
    inputs.by.value = by || "date";
  };

  const fields = [
    ...(single ? [] : [{ name: "siteId", label: "Site", type: "select", value: String(event?.siteId || state.site || usable[0]?.id || ""), half: true, options: usable.map((s) => ({ value: String(s.id), label: s.name })),
      onChange: (input, inputs, dlg) => {
        if (!dlg) {
          siteChosen = true;
          return noteElsewhere();
        }
        siteInput = input;
        return followContact(event?.siteId);
      } }]),
    { name: "title", label: "Event", required: true, value: event?.title, placeholder: "Quarterly review, interviews, delivery…", half: !single },
    scope === "following"
      ? { name: "date", label: "Date", type: "readonly", value: `${eventDay(event.date)} (later dates keep their own)`, half: true }
      : { name: "date", label: event ? "Date" : "Date (the first, if it repeats)", type: "date", required: true, value: event?.date || expectedDay(), half: true, onChange: (input, inputs) => showRepeat(inputs) },
    { name: "startTime", label: "From", type: "time", value: event?.startTime || "", half: true },
    { name: "endTime", label: "Until", type: "time", value: event?.endTime || "", half: true },
    { node: contact.node },
    { node: elsewhere },
    ...(event ? [] : [
      { name: "repeat", label: "Repeats", type: "select", value: "", half: true, onChange: (input, inputs) => showRepeat(inputs),
        options: [{ value: "", label: "Doesn't repeat" }, { value: "daily", label: "Every day" }, { value: "weekdays", label: "Every weekday (Monday to Friday)" }, { value: "weekly", label: "Weekly" }, { value: "monthly", label: "Monthly" }] },
      { name: "until", label: "Until (its last date)", type: "date", half: true, hint: "At most a year after the first date. Each date is an event of its own." },
      { name: "interval", label: "Every", type: "select", value: "1", half: true, options: [{ value: "1", label: "Week" }, { value: "2", label: "Other week" }] },
      { node: daysNode },
      { name: "by", label: "Each month", type: "select", half: true, options: monthlyOptions(event?.date || expectedDay()), hint: "On day 29 to 31, a month without that day is skipped." }
    ]),
    { name: "includePeople", label: "Include People, not just Visitors", type: "checkbox", value: Boolean(event?.includePeople),
      hint: "For a space with its own badges, where even people in the directory need a visitor badge. Adding guests then finds both." },
    { name: "notes", label: "Notes", type: "textarea", rows: 2, value: event?.notes }
  ];
  const saved = await formDialog({
    title: event ? `Edit ${event.title}${scope === "following" ? `, ${eventDay(event.date)} and later dates` : event.seriesId ? `, ${eventDay(event.date)} only` : ""}` : "New visitor event",
    wide: true,
    fields,
    submitLabel: event ? "Save" : "Add event",
    onSubmit: async (v) => {
      const who = contact.value();
      const body = { title: v.title, startTime: v.startTime, endTime: v.endTime, companyId: who?.companyId ?? null, hostIds: (who?.hosts || []).map((p) => p.id), notes: v.notes, includePeople: v.includePeople, siteId: Number(v.siteId || usable[0]?.id) };
      if (scope !== "following") body.date = v.date;
      if (!event && v.repeat) {
        body.repeat = { freq: v.repeat, until: v.until, interval: Number(v.interval), by: v.by, days: dayBoxes.filter((b) => b.checked).map((b) => Number(b.value)) };
        if (v.repeat === "weekly" && !body.repeat.days.length) throw new Error("Choose the days of the week it's on.");
      }
      return (event ? await api(`/api/events/${event.id}`, { method: "PUT", body: { ...body, scope } }) : await api("/api/events", { method: "POST", body })).event;
    }
  });
  if (saved && !event) {
    toast(saved.count > 1 ? `Added ${saved.title} on ${saved.count} dates. Now add its guests: they're expected on each date.` : `Added ${saved.title}. Now add its guests.`);
    await addGuestDialog(saved, "following");
    refreshCounts();
  } else if (saved && saved.count > 1) {
    toast(`Saved ${saved.count} dates.`);
  }
  return saved;
}

/**
 * Adds guests to an event: someone on record (search), or someone new; with scope
 * "following", to its later dates too. A name typed under Someone new is looked up when Done
 * (or Enter) is pressed: someone on record by that name or email is offered, and only someone
 * on record nowhere is added as a new visitor, once the desk says so. Resolves true if any
 * were added.
 */
async function addGuestDialog(event, scope = "one") {
  let added = 0;
  // An event where even people in the directory need a visitor badge finds them too.
  const withPeople = event.includePeople && canReadDirectory();
  const findPeople = (q) => (withPeople ? api(`/api/contacts?${new URLSearchParams({ q })}`).then((r) => r.people) : Promise.resolve([]));
  let listed = new Set(); // the people on it already
  // The guests on this date, each with Remove.
  const current = h("div", { class: "stack" });
  const showCurrent = async () => {
    const e = (await api(`/api/events/${event.id}`).catch(() => ({ event }))).event;
    const guests = eventGuests(e);
    listed = new Set(e.people.map((p) => p.personId));
    current.replaceChildren(h("h4", { text: `On this event${guests.length ? ` (${guests.length})` : ""}` }),
      guests.length ? h("ul", { class: "plain-list" }, guests.map((g) => h("li", { class: "row-between" },
        h("span", {}, h("strong", { text: `${g.firstName} ${g.lastName}` }), g.organization || g.companyName ? h("span", { class: "muted small-text", text: ` · ${g.organization || g.companyName}` }) : null,
          g.status !== "expected" ? h("span", { class: "muted small-text", text: g.personId ? (g.status === "here" ? " · has their badge" : " · badge back") : g.status === "here" ? " · here" : " · came" }) : null,
          g.noBadge ? h("span", { class: "muted small-text", text: " · no badge necessary" }) : null, g.personId ? [" ", personTag()] : null),
        removeGuestButton(e, g, () => { added += 1; showCurrent(); }) || "")))
        : h("p", { class: "muted", text: "No guests yet." }));
  };
  showCurrent();
  const results = h("div", { class: "choices-list" });
  const message = h("p", { class: "message", hidden: true });
  const search = h("input", { type: "search", placeholder: withPeople ? "Search Visitors and People" : "Search visitors on record", "aria-label": withPeople ? "Search Visitors and People" : "Search visitors on record", autocomplete: "off" });
  const say = (text, kind = "success") => { message.className = `message ${kind}`; message.textContent = text; message.hidden = false; };
  // For those who give badges out: the guests added while this is ticked need none.
  const noBadge = h("input", { type: "checkbox" });
  const add = async (body, name) => {
    try {
      if (body.personId) await api(`/api/events/${event.id}/people`, { method: "POST", body: { ...body, scope } });
      else await api(`/api/events/${event.id}/guests`, { method: "POST", body: { ...body, scope, noBadge: noBadge.checked } });
      added += 1;
      say(`${name} added. Add another, or press Done.`);
      showCurrent();
      return true;
    } catch (error) {
      // A likely duplicate: say who is on record, and offer to add a new one anyway.
      if (error.status === 409 && body.visitor && !body.addAnyway && (await confirmDialog(`${error.message}`, { title: "Already on record?", confirmLabel: "Add a new visitor anyway" }))) {
        return add({ ...body, addAnyway: true }, name);
      }
      say(error.status === 409 && body.visitor ? "Not added. Search for them above to add the one on record." : error.message, "error");
    }
    return false;
  };
  const run = debounce(async () => {
    const q = search.value.trim();
    clear(results);
    if (q.length < 2) return;
    const [{ visitors }, people] = await Promise.all([api(`/api/visitors?${new URLSearchParams({ q, limit: "10" })}`), findPeople(q)]);
    if (search.value.trim() !== q) return; // typed on meanwhile: a newer search is coming
    clear(results);
    for (const p of people.filter((x) => !listed.has(x.id)).slice(0, 10)) {
      const row = h("button", { type: "button", class: "pick-row", onclick: async () => { if (await add({ personId: p.id }, personName(p))) row.remove(); } },
        h("strong", { text: personName(p) }), " ", h("span", { class: "muted small-text", text: [p.companyName, p.jobTitle].filter(Boolean).join(" · ") }), " ", personTag());
      results.append(row);
    }
    for (const v of visitors) {
      results.append(h("button", { type: "button", class: "pick-row", onclick: () => add({ visitorId: v.id }, visitorName(v)) },
        h("strong", { text: visitorName(v) }), " ", h("span", { class: "muted small-text", text: [v.organization, (v.companies || []).map((c) => c.companyName).join(", ")].filter(Boolean).join(" · ") })));
    }
    if (!visitors.length && !people.length) results.append(h("p", { class: "muted", text: "Nobody by that name on record; type them in under Someone new." }));
    else if (!results.children.length) results.append(h("p", { class: "muted", text: "They're on this event already." }));
  }, 250);
  search.addEventListener("input", run);
  const first = h("input", { placeholder: "First name", "aria-label": "First name" });
  const last = h("input", { placeholder: "Last name", "aria-label": "Last name" });
  const org = h("input", { placeholder: "Their company (optional)", "aria-label": "Their company" });
  const email = h("input", { type: "email", placeholder: "Email (optional)", "aria-label": "Email" });
  const typed = [first, last, org, email];
  const lower = (s) => String(s || "").trim().toLowerCase();
  /**
   * The guest typed under Someone new, if any: added if they're on record (picked by the desk),
   * else as a new visitor once the desk agrees. True when there's nothing left to add (nothing
   * was typed, or they were added); false to stay, with something to fix or not added.
   */
  async function addTyped() {
    if (!typed.some((i) => i.value.trim())) return true;
    if (!first.value.trim() || !last.value.trim()) {
      say("Enter their first and last name, or clear what you typed.", "error");
      return false;
    }
    const name = `${first.value.trim()} ${last.value.trim()}`;
    // On record already: the same name, or the same email. As a visitor, or (where they're included) in People.
    const found = new Map();
    const same = (x) => lower(`${x.firstName} ${x.lastName}`) === lower(name) || (x.preferredName && lower(`${x.preferredName} ${x.lastName}`) === lower(name)) || (email.value.trim() && lower(x.email) === lower(email.value));
    for (const q of [name, email.value.trim()].filter(Boolean)) {
      const [{ visitors }, people] = await Promise.all([api(`/api/visitors?${new URLSearchParams({ q, limit: "20" })}`), findPeople(q)]);
      for (const p of people.filter(same)) found.set(`p${p.id}`, { name: personName(p), from: p.companyName, detail: ["In People", p.companyName, p.email], body: { personId: p.id } });
      for (const v of visitors.filter(same)) found.set(`v${v.id}`, { name: visitorName(v), from: v.organization, detail: [withPeople ? "Visitor" : null, v.organization, v.email, (v.companies || []).map((c) => c.companyName).join(", ")], body: { visitorId: v.id } });
    }
    let ok;
    if (found.size) {
      const list = [...found].slice(0, 4).map(([key, x]) => ({ key, ...x }));
      const choice = await openDialog({
        title: `${name} is on record`,
        body: h("div", { class: "stack" },
          h("p", { text: list.length === 1 ? `Add ${list[0].body.personId ? "them from People" : "the visitor on record"} to the event, or add someone new with the same name?` : "Choose the one on record to add to the event, or add someone new with the same name." }),
          h("ul", { class: "plain-list" }, list.map((v) => h("li", {}, h("strong", { text: v.name }), " ", h("span", { class: "muted small-text", text: v.detail.filter(Boolean).join(" · ") }))))),
        actions: [{ label: "Back", value: null }, { label: "Add someone new", value: "new" },
          ...list.map((v) => ({ label: list.length === 1 ? `Add ${v.name}` : `Add ${v.name}${v.from ? ` (${v.from}${withPeople ? v.body.personId ? ", in People" : ", visitor" : ""})` : withPeople ? v.body.personId ? " (in People)" : " (visitor)" : ""}`, kind: "primary", value: v.key }))]
      });
      if (!choice) return false;
      ok = choice === "new"
        ? await add({ visitor: { firstName: first.value, lastName: last.value, organization: org.value, email: email.value }, addAnyway: true }, name)
        : await add(found.get(choice).body, found.get(choice).name);
    } else {
      if (!(await confirmDialog(`${name} isn't on record. Add them as a new visitor and a guest of ${event.title}?`, { title: "Add a new visitor?", confirmLabel: "Add new visitor" }))) return false;
      ok = await add({ visitor: { firstName: first.value, lastName: last.value, organization: org.value, email: email.value } }, name);
    }
    if (ok) for (const i of typed) i.value = "";
    return ok;
  }
  // Add guest (or Enter) adds the one typed and stays, ready for the next; Done adds anyone
  // still typed in and closes.
  const addNew = h("button", { type: "button", class: "primary", text: "Add guest" });
  const addAndStay = async () => {
    if (!typed.some((i) => i.value.trim())) {
      say("Enter their first and last name.", "error");
      first.focus();
      return;
    }
    addNew.disabled = true;
    let ok = false;
    try {
      ok = await addTyped();
    } catch (error) {
      say(error.message, "error");
    } finally {
      addNew.disabled = false;
    }
    // Ready for the next name, once the question asked on the way (a dialog over this one) has gone.
    if (ok) {
      first.focus();
      setTimeout(() => { if (!typed.some((i) => i.value) && document.activeElement !== search) first.focus(); }, 260);
    }
  };
  addNew.addEventListener("click", addAndStay);
  for (const i of typed) i.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addAndStay(); } });
  let dlg = null;
  await openDialog({
    title: `Guests for ${event.title}${event.seriesId ? scope === "following" ? `, ${eventDay(event.date)} and later dates` :`, ${eventDay(event.date)} only` : ""}`,
    wide: true,
    body: h("div", { class: "stack" },
      message,
      current,
      canGiveBadges() ? h("label", { class: "check-row" }, noBadge, h("span", { text: withPeople ? "No badge necessary for the visitors added now" : "No badge necessary for the guests added now" }),
        h("span", { class: "hint", text: "Escorted guests, say: their check-in is done once their ID is checked. Untick it for the ones who need a badge; it can be changed for each guest afterwards, in the Badge column." })) : null,
      h("h4", { text: "Add someone on record" }),
      withPeople ? h("p", { class: "muted small-text", text: "People need a visitor badge at this event too, so both Visitors and People are found." })
        : event.includePeople ? h("p", { class: "muted small-text", text: "This event includes People, but this account can't see the directory, so only visitors are found." }) : null,
      search, results,
      h("h4", { text: "Someone new" }),
      h("div", { class: "form-grid" }, first, last, org, email),
      h("div", { class: "btn-row" }, addNew, h("span", { class: "muted small-text", text: "Adds them and clears the boxes for the next guest." })),
      h("p", { class: "muted small-text", text: "Add as many as are coming, one at a time, then press Done. If someone is on record already you can add that visitor; otherwise you're asked before they're added as a new visitor, linked to the event's company and point of contact, so the kiosk recognizes them on the day." })),
    actions: [{ label: "Done", kind: "secondary", close: false, onClick: async () => { if (await addTyped()) dlg.finish(true); } }],
    onOpen: (d) => { dlg = d; setTimeout(() => search.focus(), 50); }
  });
  if (added) refreshCounts();
  return added > 0;
}

function showExpected() {
  loadExpected();
}

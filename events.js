/**
 * Visitor events: a meeting, an interview day, a delivery window. Each is at a site on a
 * date, optionally for a company and its points of contact there (one or several people), with
 * a list of expected guests (visitors).
 *
 * An event can repeat (daily, on weekdays, weekly on chosen days, or monthly) up to a year
 * ahead. Each date is an event of its own in a series (series_id, the first date's id), so a
 * date can be changed, canceled or given guests alone, or with every later date of its series
 * (scope "following").
 *
 * The Expected page lists a day's events and whether each guest has arrived. A guest's
 * arrival is noted against the event when they check in at that site that day, at the
 * kiosk or the desk (visitors.checkIn). The kiosk offers an expected guest their event's
 * company and first point of contact first.
 *
 * An event held where even people in the directory need a visitor badge (includePeople) has
 * them on its list too (event_people). They don't check in and have no visit: the desk lends
 * them a visitor badge for the day, which is their arrival, and its return their leaving.
 */
const { today } = require("./clearance");
const { contactIds, MAX_CONTACTS, clockAt } = require("./visitors");

const { badgeLabel } = require("./badges");

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

const inList = (ids) => ids.map(() => "?").join(",");

const DAY = 86400000;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ORDINALS = ["first", "second", "third", "fourth", "last"];
// Every date is worked in UTC, so no time zone or daylight saving shifts a day.
const dayOf = (iso) => Date.parse(`${iso}T00:00:00Z`);
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Which of its weekday a date is in its month: 1 to 4, or 5 (the fifth, taken as the last). */
const nthOfMonth = (iso) => Math.ceil(new Date(dayOf(iso)).getUTCDate() / 7);
/** Whether a day is the last of its weekday in its month. */
const lastOfMonth = (t) => new Date(t + 7 * DAY).getUTCMonth() !== new Date(t).getUTCMonth();

/**
 * A repeat rule, checked: { freq: "daily" | "weekdays" | "weekly" | "monthly", interval (weekly:
 * 1 or 2 weeks), days (weekly: 0 Sunday to 6 Saturday), by (monthly: "date", the same date, or
 * "weekday", the same weekday of the month, such as the second Tuesday), until (a date at most
 * a year after the first) }.
 */
function cleanRule(input, start) {
  const freq = String(input?.freq || "");
  if (!["daily", "weekdays", "weekly", "monthly"].includes(freq)) throw fail(400, "Choose how the event repeats.");
  const until = String(input.until || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(dayOf(until))) throw fail(400, "Choose the date it repeats until.");
  if (until <= start) throw fail(400, "It must repeat until a later date.");
  const yearOn = new Date(dayOf(start));
  yearOn.setUTCFullYear(yearOn.getUTCFullYear() + 1);
  if (dayOf(until) > yearOn.getTime()) throw fail(400, "An event repeats for at most a year.");
  const rule = { freq, until };
  if (freq === "weekly") {
    rule.interval = Number(input.interval) === 2 ? 2 : 1;
    const days = [...new Set((Array.isArray(input.days) ? input.days : []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    rule.days = days.length ? days : [new Date(dayOf(start)).getUTCDay()];
  }
  if (freq === "monthly") rule.by = input.by === "weekday" ? "weekday" : "date";
  return rule;
}

/** The dates a rule gives from `start` (included when it fits the rule) to its end. */
function datesOf(rule, start) {
  const out = [];
  const first = new Date(dayOf(start));
  const nth = nthOfMonth(start);
  // Weeks counted from the Sunday of the first date's week, for every other week.
  const week0 = dayOf(start) - first.getUTCDay() * DAY;
  for (let t = dayOf(start); t <= dayOf(rule.until); t += DAY) {
    const d = new Date(t);
    const wd = d.getUTCDay();
    let fits;
    if (rule.freq === "daily") fits = true;
    else if (rule.freq === "weekdays") fits = wd >= 1 && wd <= 5;
    else if (rule.freq === "weekly") fits = rule.days.includes(wd) && Math.floor((t - week0) / (7 * DAY)) % rule.interval === 0;
    else if (rule.by === "date") fits = d.getUTCDate() === first.getUTCDate(); // a month without that date is skipped
    // The same weekday of the month: the second Tuesday, say; a fifth one means the last.
    else fits = wd === first.getUTCDay() && (nth === 5 ? lastOfMonth(t) : Math.ceil(d.getUTCDate() / 7) === nth);
    if (fits) out.push(isoOf(t));
  }
  return out;
}

/** "Every week on Tuesday and Thursday, until 2026-12-31", and so on. */
function ruleText(rule, start) {
  if (!rule) return null;
  const until = `, until ${rule.until}`;
  const and = (list) => (list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}` : list[0]);
  if (rule.freq === "daily") return `Every day${until}`;
  if (rule.freq === "weekdays") return `Every weekday${until}`;
  if (rule.freq === "weekly") return `Every ${rule.interval === 2 ? "other week" : "week"} on ${and(rule.days.map((d) => WEEKDAYS[d]))}${until}`;
  const first = new Date(dayOf(start));
  if (rule.by === "date") return `Every month on day ${first.getUTCDate()}${until}`;
  return `Every month on the ${ORDINALS[nthOfMonth(start) - 1]} ${WEEKDAYS[first.getUTCDay()]}${until}`;
}
const hostName = (p) => (p && p.first_name ? `${p.preferred_name || p.first_name} ${p.last_name}` : null);

function createEvents({ db, now = Date.now }) {
  const raw = db.raw;

  const SELECT = `SELECT e.*, s.name AS site_name, s.time_zone, c.name AS company_name
    FROM visitor_events e JOIN sites s ON s.id = e.site_id LEFT JOIN companies c ON c.id = e.company_id`;

  /** Each event's points of contact, in the order given: a Map of event id to [{ id, name, active }]. */
  function contactsOf(eventIds) {
    const found = new Map();
    if (!eventIds.length) return found;
    const list = raw.prepare(`SELECT ec.event_id, p.id, p.first_name, p.last_name, p.preferred_name, p.active FROM event_contacts ec JOIN people p ON p.id = ec.person_id
      WHERE ec.event_id IN (${inList(eventIds)}) ORDER BY ec.position, ec.person_id`).all(...eventIds);
    for (const r of list) {
      if (!found.has(r.event_id)) found.set(r.event_id, []);
      found.get(r.event_id).push({ id: r.id, name: hostName(r), active: Boolean(r.active) });
    }
    return found;
  }

  /** Makes `ids` an event's points of contact, in that order. */
  function setContacts(eventId, ids) {
    raw.prepare("DELETE FROM event_contacts WHERE event_id = ?").run(eventId);
    const add = raw.prepare("INSERT INTO event_contacts (event_id, person_id, position) VALUES (?, ?, ?)");
    ids.forEach((id, i) => add.run(eventId, id, i));
  }

  function guestsOf(eventIds) {
    const out = new Map();
    if (!eventIds.length) return out;
    const kept = (id, number, code, source) => ({ id, number, facilityCode: code ?? null, label: badgeLabel(code, number), source });
    const rows = raw.prepare(`SELECT g.event_id, g.visitor_id, g.visit_id, g.badge_id, g.no_badge, g.no_badge_by, b.number AS badge_number, b.facility_code AS badge_code, rb.id AS reserved_id, rb.number AS reserved_number, rb.facility_code AS reserved_code, v.first_name, v.last_name, v.organization, v.blocked, x.checked_in_at, x.checked_out_at, x.checkin_stage, e.date, e.start_time, e.end_time, s.time_zone
      FROM event_guests g JOIN visitor_events e ON e.id = g.event_id JOIN sites s ON s.id = e.site_id JOIN visitors v ON v.id = g.visitor_id LEFT JOIN visits x ON x.id = g.visit_id LEFT JOIN badges b ON b.id = g.badge_id
      LEFT JOIN badges rb ON rb.id = (SELECT k.id FROM visitor_reserved_badges vr JOIN badges k ON k.id = vr.badge_id WHERE vr.visitor_id = g.visitor_id AND k.status = 'active'
          AND (NOT EXISTS (SELECT 1 FROM badge_sites bs WHERE bs.badge_id = k.id) OR EXISTS (SELECT 1 FROM badge_sites bs WHERE bs.badge_id = k.id AND bs.site_id = e.site_id))
        ORDER BY vr.rowid LIMIT 1)
      WHERE g.event_id IN (${inList(eventIds)}) ORDER BY v.last_name COLLATE NOCASE, v.first_name COLLATE NOCASE`).all(...eventIds);
    // An event still on today: its end time not reached, or with no times at all (the whole day).
    const stillOn = (r) => r.date === today(r.time_zone, now()) && (r.end_time ? r.end_time > clockAt(r.time_zone, now()) : !r.start_time);
    for (const r of rows) {
      if (!out.has(r.event_id)) out.set(r.event_id, []);
      out.get(r.event_id).push({
        visitorId: r.visitor_id,
        firstName: r.first_name,
        lastName: r.last_name,
        organization: r.organization,
        blocked: Boolean(r.blocked),
        visitId: r.visit_id,
        // Left before a later event began: expected at that one again (visitors.checkOut lets go of it).
        status: !r.visit_id ? "expected" : r.checked_out_at ? "left" : "here",
        // Left while the event is still on: they may be checked in again for it.
        mayReturn: Boolean(r.visit_id && r.checked_out_at && stillOn(r)),
        // Arrived, but the desk hasn't finished checking them in (their ID, or a badge).
        checkinStage: r.visit_id && !r.checked_out_at && ["id", "badge"].includes(r.checkin_stage) ? r.checkin_stage : null,
        // The visitor badge kept for them, as check-in will offer it: the one picked for this event,
        // else (until they arrive) the first reserved on their record that can be used at this site.
        badge: r.badge_id ? kept(r.badge_id, r.badge_number, r.badge_code, "event")
          : !r.visit_id && r.reserved_id && !r.no_badge ? kept(r.reserved_id, r.reserved_number, r.reserved_code, "reserved") : null,
        // Marked as needing no badge for this event (escorted, say), and by whom: once their ID
        // is checked, their check-in is done.
        noBadge: Boolean(r.no_badge) && !r.badge_id,
        noBadgeBy: r.no_badge && !r.badge_id ? r.no_badge_by || null : null,
        arrivedAt: r.checked_in_at ?? null,
        leftAt: r.checked_out_at ?? null
      });
    }
    return out;
  }

  /**
   * The people in the directory on each event's list: a Map of event id to their entries, by
   * last name. Their status follows the visitor badge lent to them for it: "expected" with none
   * yet, "here" while they have it, "left" once it's back.
   */
  function peopleOf(eventIds) {
    const out = new Map();
    if (!eventIds.length) return out;
    const list = raw.prepare(`SELECT g.event_id, g.person_id, g.assignment_id, p.first_name, p.last_name, p.preferred_name, p.active, c.name AS company_name, c.active AS company_active,
        b.id AS badge_id, b.number AS badge_number, b.facility_code AS badge_code, a.assigned_at, a.returned_at, a.outcome, e.date, s.time_zone
      FROM event_people g JOIN visitor_events e ON e.id = g.event_id JOIN sites s ON s.id = e.site_id JOIN people p ON p.id = g.person_id JOIN companies c ON c.id = p.company_id
      LEFT JOIN badge_assignments a ON a.id = g.assignment_id LEFT JOIN badges b ON b.id = coalesce(a.badge_id, g.badge_id)
      WHERE g.event_id IN (${inList(eventIds)}) ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE`).all(...eventIds);
    for (const r of list) {
      if (!out.has(r.event_id)) out.set(r.event_id, []);
      out.get(r.event_id).push({
        personId: r.person_id,
        firstName: r.preferred_name || r.first_name,
        lastName: r.last_name,
        companyName: r.company_name,
        active: Boolean(r.active && r.company_active),
        status: !r.assignment_id ? "expected" : r.returned_at ? "left" : "here",
        // Its badge back, with the day not over: they may be given one again.
        mayReturn: Boolean(r.assignment_id && r.returned_at && r.date === today(r.time_zone, now())),
        badge: r.badge_id ? { id: r.badge_id, number: r.badge_number, facilityCode: r.badge_code ?? null, label: badgeLabel(r.badge_code, r.badge_number), given: Boolean(r.assignment_id) } : null,
        badgeLost: r.outcome === "lost",
        arrivedAt: r.assigned_at ?? null,
        leftAt: r.returned_at ?? null
      });
    }
    return out;
  }

  function rows(list) {
    const guests = guestsOf(list.map((r) => r.id));
    const people = peopleOf(list.map((r) => r.id));
    const contacts = contactsOf(list.map((r) => r.id));
    const hostsOf = (id) => (contacts.get(id) || []).map((x) => ({ id: x.id, name: x.name }));
    return list.map((r) => ({
      id: r.id,
      siteId: r.site_id,
      siteName: r.site_name,
      title: r.title,
      date: r.date,
      startTime: r.start_time,
      endTime: r.end_time,
      companyId: r.company_id,
      companyName: r.company_name,
      // Its points of contact, in the order given; hostId and hostName are the first of them.
      hosts: hostsOf(r.id),
      hostId: hostsOf(r.id)[0]?.id ?? null,
      hostName: hostsOf(r.id)[0]?.name ?? null,
      notes: r.notes,
      // The series a repeating event's date belongs to (null: it doesn't repeat), and how it repeats.
      seriesId: r.series_id ?? null,
      repeat: r.series_rule ? JSON.parse(r.series_rule) : null,
      repeatText: r.series_rule ? ruleText(JSON.parse(r.series_rule), seriesStart(r.series_id)) : null,
      createdBy: r.created_by,
      // Held where even people in the directory need a visitor badge: they can be on its list too.
      includePeople: Boolean(r.include_people),
      guests: guests.get(r.id) || [],
      people: people.get(r.id) || []
    }));
  }

  const seriesStart = (seriesId) => raw.prepare("SELECT date FROM visitor_events WHERE id = ?").get(seriesId)?.date
    ?? raw.prepare("SELECT min(date) AS d FROM visitor_events WHERE series_id = ?").get(seriesId).d;

  /** The events a change to `event` reaches: it alone, or (scope "following") it and its series' later dates. */
  function reach(event, scope, sites) {
    if (scope !== "following" || !event.seriesId) return [event.id];
    // Its later dates at the caller's sites (a date moved to another site may not be).
    const sc = siteScope(sites);
    const later = raw.prepare(`SELECT e.id FROM visitor_events e WHERE e.series_id = ? AND e.date >= ? AND e.id != ?${sc.sql ? ` AND ${sc.sql}` : ""} ORDER BY e.date`)
      .all(event.seriesId, event.date, event.id, ...sc.params);
    return [event.id, ...later.map((r) => r.id)];
  }

  function siteScope(sites) {
    if (!sites) return { sql: "", params: [] };
    const ids = [...sites];
    return { sql: ids.length ? `e.site_id IN (${inList(ids)})` : "0", params: ids };
  }

  /** Events from `from` to `to` (YYYY-MM-DD, inclusive), at a site or every site the caller sees. */
  function list({ from, to = from, siteId = null, sites = null } = {}) {
    const where = ["e.date >= ?", "e.date <= ?"];
    const params = [from, to];
    const sc = siteScope(sites);
    if (sc.sql) { where.push(sc.sql); params.push(...sc.params); }
    if (siteId) { where.push("e.site_id = ?"); params.push(siteId); }
    return rows(raw.prepare(`${SELECT} WHERE ${where.join(" AND ")} ORDER BY e.date, coalesce(e.start_time, '99'), e.title`).all(...params));
  }

  function get(id, { sites = null } = {}) {
    const sc = siteScope(sites);
    const r = raw.prepare(`${SELECT} WHERE e.id = ?${sc.sql ? ` AND ${sc.sql}` : ""}`).get(Number(id), ...sc.params);
    return r ? rows([r])[0] : null;
  }

  function clean(input, existing, sites) {
    const out = {};
    const has = (k) => input[k] !== undefined || !existing;
    if (has("siteId")) {
      const site = raw.prepare("SELECT * FROM sites WHERE id = ?").get(Number(input.siteId));
      if (!site) throw fail(400, "Choose the event's site.");
      if (sites && !sites.has(site.id)) throw fail(403, "This account can't add events at that site.");
      out.siteId = site.id;
    }
    if (has("title")) {
      const t = String(input.title || "").trim().replace(/\s+/g, " ").slice(0, 120);
      if (!t) throw fail(400, "Give the event a name.");
      out.title = t;
    }
    if (has("date")) {
      const d = String(input.date || "").trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) throw fail(400, "The date must look like 2026-10-14.");
      out.date = d;
    }
    for (const [key, label] of [["startTime", "Start"], ["endTime", "End"]]) {
      if (input[key] !== undefined) {
        const v = String(input[key] || "").trim();
        if (v && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw fail(400, `${label} must be a time like 09:30.`);
        out[key] = v || null;
      }
    }
    // The company needn't be at the event's site: a tenant may use another site's rooms. On
    // the event's date it counts as at that site for checking in (visitors.companyHere).
    if (input.companyId !== undefined) {
      const cid = input.companyId;
      if (cid === null || cid === "" || cid === undefined) out.companyId = null;
      else {
        const c = raw.prepare("SELECT id FROM companies WHERE id = ?").get(Number(cid));
        if (!c) throw fail(400, "That company doesn't exist.");
        out.companyId = c.id;
      }
    }
    const companyId = out.companyId !== undefined ? out.companyId : existing?.companyId ?? null;
    // Its points of contact: `hostIds`, a list (or `hostId`, one of them), each someone in the
    // event's company. A new company with no list given keeps those it has, if they are in it.
    const given = input.hostIds !== undefined ? input.hostIds : input.hostId;
    if (given !== undefined || out.companyId !== undefined) {
      const ids = given !== undefined ? contactIds(given) : (existing?.hosts || []).map((x) => x.id);
      if (!ids) throw fail(400, "Choose each point of contact from the directory.");
      if (ids.length > MAX_CONTACTS) throw fail(400, `An event has at most ${MAX_CONTACTS} points of contact.`);
      const inCompany = raw.prepare("SELECT 1 FROM people WHERE id = ? AND company_id = ?");
      if (ids.length && (!companyId || ids.some((id) => !inCompany.get(id, companyId)))) {
        throw fail(400, ids.length > 1 ? "Each point of contact must be someone in the event's company." : "The point of contact must be someone in the event's company.");
      }
      out.hostIds = ids;
    }
    if (input.notes !== undefined) out.notes = String(input.notes || "").trim().slice(0, 2000) || null;
    // Turning it off stops people being added; those on the list stay until they're taken off.
    if (input.includePeople !== undefined) out.includePeople = input.includePeople === true;
    return out;
  }

  /**
   * Adds an event; with `repeat` (a rule, see cleanRule), one for each date it gives, as a
   * series. Returns the first, with `count` the number of dates.
   */
  function create(input, { by = null, sites = null } = {}) {
    const v = clean(input, null, sites);
    const rule = input.repeat ? cleanRule(input.repeat, v.date) : null;
    const dates = rule ? datesOf(rule, v.date) : [v.date];
    if (!dates.length) throw fail(400, "Those repeat settings give no dates; check the days chosen.");
    const t = now();
    const insert = raw.prepare(`INSERT INTO visitor_events (site_id, title, date, start_time, end_time, company_id, host_id, notes, include_people, series_rule, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const ids = [];
    db.transaction(() => {
      for (const date of dates) {
        const id = Number(insert.run(v.siteId, v.title, date, v.startTime ?? null, v.endTime ?? null, v.companyId ?? null, v.hostIds?.[0] ?? null, v.notes ?? null, v.includePeople ? 1 : 0, rule ? JSON.stringify(rule) : null, by, t, t).lastInsertRowid);
        setContacts(id, v.hostIds || []);
        ids.push(id);
      }
      if (rule) raw.prepare(`UPDATE visitor_events SET series_id = ? WHERE id IN (${inList(ids)})`).run(ids[0], ...ids);
    });
    return { ...get(ids[0]), count: dates.length };
  }

  /**
   * Changes an event, or (scope "following") it and its series' later dates; those keep their
   * own dates (a new date applies to this one alone). Returns this one, with `count` changed.
   */
  function update(id, input, { sites = null, scope = "one" } = {}) {
    const existing = get(id, { sites });
    if (!existing) throw fail(404, "No such event.");
    const ids = reach(existing, scope, sites);
    const stmt = raw.prepare("UPDATE visitor_events SET site_id = ?, title = ?, date = ?, start_time = ?, end_time = ?, company_id = ?, host_id = ?, notes = ?, include_people = ?, updated_at = ? WHERE id = ?");
    db.transaction(() => {
      for (const eventId of ids) {
        const was = eventId === existing.id ? existing : get(eventId);
        const change = eventId === existing.id ? input : { ...input, date: undefined };
        const changed = clean(change, was, sites);
        const next = { ...was, ...changed };
        const hostIds = changed.hostIds ?? was.hosts.map((x) => x.id);
        stmt.run(next.siteId, next.title, next.date, next.startTime, next.endTime, next.companyId, hostIds[0] ?? null, next.notes, next.includePeople ? 1 : 0, now(), eventId);
        if (changed.hostIds) setContacts(eventId, changed.hostIds);
      }
    });
    return { ...get(id), count: ids.length };
  }

  /** Deletes an event, or (scope "following") it and its series' later dates. Returns it, with `count`. */
  function remove(id, { sites = null, scope = "one" } = {}) {
    const existing = get(id, { sites });
    if (!existing) throw fail(404, "No such event.");
    const ids = reach(existing, scope, sites);
    raw.prepare(`DELETE FROM visitor_events WHERE id IN (${inList(ids)})`).run(...ids);
    return { ...existing, count: ids.length };
  }

  /**
   * Adds an expected guest, to the event or (scope "following") to it and its series' later
   * dates; one already at an event is left as they are. With noBadge, they are marked as
   * needing no badge wherever they were added.
   */
  function addGuest(eventId, visitorId, { sites = null, scope = "one", noBadge = false, by = null } = {}) {
    const event = get(eventId, { sites });
    if (!event) throw fail(404, "No such event.");
    const guest = raw.prepare("SELECT first_name, last_name, person_id FROM visitors WHERE id = ?").get(Number(visitorId));
    if (!guest) throw fail(404, "No such visitor.");
    if (guest.person_id) throw fail(409, `${guest.first_name} ${guest.last_name} is in People now, not a visitor.`);
    db.transaction(() => {
      for (const id of reach(event, scope, sites)) {
        const e = id === event.id ? event : get(id);
        const added = raw.prepare("INSERT OR IGNORE INTO event_guests (event_id, visitor_id, added_at) VALUES (?, ?, ?)").run(e.id, Number(visitorId), now()).changes;
        if (added && noBadge) raw.prepare("UPDATE event_guests SET no_badge = 1, no_badge_by = ? WHERE event_id = ? AND visitor_id = ?").run(by, e.id, Number(visitorId));
        // Already here today at that site (checked in before being added): note it straight away.
        if (e.date === today(raw.prepare("SELECT time_zone FROM sites WHERE id = ?").get(e.siteId).time_zone, now())) {
          const open = raw.prepare("SELECT id FROM visits WHERE visitor_id = ? AND site_id = ? AND checked_out_at IS NULL ORDER BY checked_in_at DESC").get(Number(visitorId), e.siteId);
          if (open) raw.prepare("UPDATE event_guests SET visit_id = ? WHERE event_id = ? AND visitor_id = ? AND visit_id IS NULL").run(open.id, e.id, Number(visitorId));
        }
      }
    });
    return get(event.id);
  }

  /** Takes a guest off the event or (scope "following") it and its series' later dates, where they haven't arrived. */
  /**
   * Takes a guest off an event, and with scope "following" its later dates (where they haven't
   * come). A guest who came on this date stays on it, their visit with the event: they can only
   * be taken off its later dates.
   */
  function removeGuest(eventId, visitorId, { sites = null, scope = "one" } = {}) {
    const event = get(eventId, { sites });
    if (!event) throw fail(404, "No such event.");
    const row = raw.prepare("SELECT visit_id FROM event_guests WHERE event_id = ? AND visitor_id = ?").get(event.id, Number(visitorId));
    if (!row) throw fail(404, "They aren't a guest at this event.");
    const ids = reach(event, scope, sites);
    const later = ids.filter((id) => id !== event.id);
    if (row.visit_id && !later.length) throw fail(409, `They came to ${event.title}, so their visit stays with it${event.seriesId ? "; it has no later dates to take them off" : ""}.`);
    if (!row.visit_id) raw.prepare("DELETE FROM event_guests WHERE event_id = ? AND visitor_id = ?").run(event.id, Number(visitorId));
    if (later.length) raw.prepare(`DELETE FROM event_guests WHERE event_id IN (${inList(later)}) AND visitor_id = ? AND visit_id IS NULL`).run(...later, Number(visitorId));
    return get(event.id);
  }

  function badgeRow(badgeId) {
    const badge = raw.prepare("SELECT id, number, facility_code, type, status FROM badges WHERE id = ?").get(Number(badgeId));
    if (!badge) throw fail(404, "No such badge.");
    badge.number = badgeLabel(badge.facility_code, badge.number); // named with its code in messages
    return badge;
  }

  /** Refuses a badge no one could be handed at `event`: not an active visitor badge valid at its site. */
  function refuseAtEvent(event, badge) {
    if (badge.type !== "visitor") throw fail(400, `Badge ${badge.number} isn't a visitor badge.`);
    if (badge.status !== "active") throw fail(400, `Badge ${badge.number} is ${badge.status}.`);
    const sitesOf = raw.prepare("SELECT site_id FROM badge_sites WHERE badge_id = ?").all(badge.id).map((r) => r.site_id);
    if (sitesOf.length && !sitesOf.includes(event.siteId)) throw fail(400, `Badge ${badge.number} isn't valid at ${event.siteName}.`);
  }

  /** The badges picked on an event's date at its site: [{ badge_id, name }], but for the one picked at this event for `visitorId` or `personId`. */
  function picks(event, { visitorId = null, personId = null } = {}) {
    return [
      ...raw.prepare(`SELECT g.badge_id, v.first_name || ' ' || v.last_name AS name FROM event_guests g JOIN visitor_events e ON e.id = g.event_id JOIN visitors v ON v.id = g.visitor_id
        WHERE g.badge_id IS NOT NULL AND e.site_id = ? AND e.date = ? AND NOT (g.event_id = ? AND g.visitor_id = ?)`).all(event.siteId, event.date, event.id, Number(visitorId) || 0),
      ...raw.prepare(`SELECT g.badge_id, coalesce(p.preferred_name, p.first_name) || ' ' || p.last_name AS name FROM event_people g JOIN visitor_events e ON e.id = g.event_id JOIN people p ON p.id = g.person_id
        WHERE g.badge_id IS NOT NULL AND e.site_id = ? AND e.date = ? AND NOT (g.event_id = ? AND g.person_id = ?)`).all(event.siteId, event.date, event.id, Number(personId) || 0)
    ];
  }

  /** Refuses picking `badge` ahead for someone at `event`. */
  function refusePick(event, badge, who) {
    refuseAtEvent(event, badge);
    const taken = picks(event, who).find((x) => x.badge_id === badge.id);
    if (taken) throw fail(409, `Badge ${badge.number} is picked for ${taken.name} that day.`);
  }

  /**
   * Picks the visitor badge to hand an expected guest when they arrive (null clears it): an
   * active visitor badge valid at the event's site, and not picked for another guest that day
   * at that site. One reserved for another visitor can be picked (the route asks first).
   */
  function setGuestBadge(eventId, visitorId, badgeId, { sites = null } = {}) {
    const event = get(eventId, { sites });
    if (!event) throw fail(404, "No such event.");
    if (!raw.prepare("SELECT 1 FROM event_guests WHERE event_id = ? AND visitor_id = ?").get(event.id, Number(visitorId))) throw fail(404, "They aren't a guest at this event.");
    if (badgeId !== null) {
      const badge = badgeRow(badgeId);
      refusePick(event, badge, { visitorId });
    }
    raw.prepare("UPDATE event_guests SET badge_id = ? WHERE event_id = ? AND visitor_id = ?").run(badgeId === null ? null : Number(badgeId), event.id, Number(visitorId));
    // A badge picked: they need one after all.
    if (badgeId !== null) raw.prepare("UPDATE event_guests SET no_badge = 0, no_badge_by = NULL WHERE event_id = ? AND visitor_id = ?").run(event.id, Number(visitorId));
    return get(event.id);
  }

  /**
   * Says an expected guest needs no badge (escorted, say), or takes that back: once their ID
   * is checked, their check-in is done, with no badge to give. On the event, or (scope
   * "following") on it and its series' later dates, wherever they haven't arrived; a badge
   * picked for them there is let go. One who has arrived is told of as they are checked in.
   */
  function setGuestNoBadge(eventId, visitorId, on, { by = null, sites = null, scope = "one" } = {}) {
    const event = get(eventId, { sites });
    if (!event) throw fail(404, "No such event.");
    const row = raw.prepare("SELECT visit_id FROM event_guests WHERE event_id = ? AND visitor_id = ?").get(event.id, Number(visitorId));
    if (!row) throw fail(404, "They aren't a guest at this event.");
    if (row.visit_id) throw fail(409, "They have arrived: say whether they need a badge as they are checked in.");
    const ids = reach(event, scope, sites);
    raw.prepare(`UPDATE event_guests SET no_badge = ?, no_badge_by = ?, badge_id = CASE WHEN ? = 1 THEN NULL ELSE badge_id END
      WHERE event_id IN (${inList(ids)}) AND visitor_id = ? AND visit_id IS NULL`).run(on ? 1 : 0, on ? by : null, on ? 1 : 0, ...ids, Number(visitorId));
    return get(event.id);
  }

  /**
   * Whether an event is still to come where it is: on a later date, or today and not started
   * (its start time not reached, or none given).
   */
  function isLater(event) {
    const zone = raw.prepare("SELECT time_zone FROM sites WHERE id = ?").get(event.siteId).time_zone;
    const day = today(zone, now());
    if (event.date !== day) return event.date > day;
    if (!event.startTime) return true;
    return event.startTime > new Intl.DateTimeFormat("en-GB", { timeZone: zone || undefined, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now());
  }

  /** The badges picked for others on an event's date at its site (a Set of ids): other than `who` ({ visitorId } or { personId }). */
  const pickedForOthers = (event, who) => new Set(picks(event, who).map((x) => x.badge_id));

  // --- people in the directory on an event's list ------------------------------------------------

  const siteZone = (event) => raw.prepare("SELECT time_zone FROM sites WHERE id = ?").get(event.siteId).time_zone;
  const isToday = (event) => event.date === today(siteZone(event), now());

  /** An event and the person's entry on its list. */
  function onList(eventId, personId, sites) {
    const event = get(eventId, { sites });
    if (!event) throw fail(404, "No such event.");
    const person = event.people.find((p) => p.personId === Number(personId));
    if (!person) throw fail(404, "They aren't on this event's list.");
    return { event, person };
  }

  /**
   * Adds someone in the directory to an event's list or (scope "following") to it and its
   * series' later dates, where people are included; one already on a list is left as they are.
   */
  function addPerson(eventId, personId, { sites = null, scope = "one", by = null } = {}) {
    const event = get(eventId, { sites });
    if (!event) throw fail(404, "No such event.");
    if (!event.includePeople) throw fail(409, `${event.title} is for visitors only. Edit it to include People.`);
    const person = raw.prepare("SELECT p.id, p.first_name, p.last_name, p.active, c.active AS company_active FROM people p JOIN companies c ON c.id = p.company_id WHERE p.id = ?").get(Number(personId));
    if (!person) throw fail(404, "No such person.");
    if (!person.active || !person.company_active) throw fail(409, `${person.first_name} ${person.last_name} is inactive.`);
    const ids = reach(event, scope, sites);
    raw.prepare(`INSERT OR IGNORE INTO event_people (event_id, person_id, added_by, added_at)
      SELECT id, ?, ?, ? FROM visitor_events WHERE include_people = 1 AND id IN (${inList(ids)})`).run(person.id, by, now(), ...ids);
    return get(event.id);
  }

  /** Takes someone in the directory off an event's list, and with scope "following" its later dates; where they were given a badge for it they stay. */
  function removePerson(eventId, personId, { sites = null, scope = "one" } = {}) {
    const { event, person } = onList(eventId, personId, sites);
    const ids = reach(event, scope, sites);
    if (person.status !== "expected" && ids.length === 1) throw fail(409, `They were given a badge for ${event.title}, so they stay on its list${event.seriesId ? "; it has no later dates to take them off" : ""}.`);
    raw.prepare(`DELETE FROM event_people WHERE event_id IN (${inList(ids)}) AND person_id = ? AND assignment_id IS NULL`).run(...ids, person.personId);
    return get(event.id);
  }

  /** Picks the visitor badge to hand someone in the directory at an event (null clears it), as setGuestBadge does for a guest. */
  function setPersonBadge(eventId, personId, badgeId, { sites = null } = {}) {
    const { event, person } = onList(eventId, personId, sites);
    if (person.status !== "expected") throw fail(409, "They have been given a badge for this event already.");
    if (badgeId !== null) refusePick(event, badgeRow(badgeId), { personId });
    raw.prepare("UPDATE event_people SET badge_id = ? WHERE event_id = ? AND person_id = ?").run(badgeId === null ? null : Number(badgeId), event.id, person.personId);
    return get(event.id);
  }

  /**
   * Whether someone in the directory can be handed `badgeId` for an event now: it is on today,
   * they have none for it, and the badge is a visitor badge valid there and not picked for
   * someone else today. Returns { event, person, timeZone }.
   */
  function beforeLending(eventId, personId, badgeId, { sites = null } = {}) {
    const { event, person } = onList(eventId, personId, sites);
    if (!isToday(event)) throw fail(409, `${event.title} isn't today: pick a badge for them instead, to give them on the day.`);
    if (person.status === "here") throw fail(409, `They have badge ${person.badge.label} for this event already.`);
    refusePick(event, badgeRow(badgeId), { personId });
    return { event, person, timeZone: siteZone(event) };
  }

  /** Notes the badge lent to someone in the directory against an event, and the day's others at that site they're on and have none for. */
  function notePersonBadge(event, personId, assignmentId) {
    raw.prepare("UPDATE event_people SET assignment_id = ? WHERE event_id = ? AND person_id = ?").run(assignmentId, event.id, Number(personId));
    raw.prepare(`UPDATE event_people SET assignment_id = ? WHERE person_id = ? AND assignment_id IS NULL
      AND event_id IN (SELECT id FROM visitor_events WHERE site_id = ? AND date = ?)`).run(assignmentId, Number(personId), event.siteId, event.date);
    // The badge's own record says what it was for, whatever becomes of the event.
    raw.prepare("UPDATE badge_assignments SET event_title = ? WHERE id = ? AND event_title IS NULL").run(event.title, assignmentId);
    return get(event.id);
  }

  /** The badge picked ahead for the event guest this visit is (null if none), with the event's title. */
  function badgeForVisit(visitId) {
    const r = raw.prepare(`SELECT g.badge_id, b.number, b.facility_code, e.title FROM event_guests g JOIN visitor_events e ON e.id = g.event_id JOIN badges b ON b.id = g.badge_id
      WHERE g.visit_id = ? ORDER BY coalesce(e.start_time, '99') LIMIT 1`).get(Number(visitId));
    return r ? { id: r.badge_id, number: r.number, label: badgeLabel(r.facility_code, r.number), eventTitle: r.title } : null;
  }

  /**
   * Today's events at `siteId` a visitor is expected at and hasn't arrived for yet, with
   * the company and point of contact to offer them first (the kiosk): hostId and hostName are
   * the first of the event's contacts still active, hostIds all of those.
   */
  function expectedToday(visitorId, siteId) {
    const tz = raw.prepare("SELECT time_zone FROM sites WHERE id = ?").get(siteId)?.time_zone;
    const found = raw.prepare(`SELECT e.id, e.title, e.company_id, c.name AS company_name, c.active AS company_active, g.badge_id
      FROM event_guests g JOIN visitor_events e ON e.id = g.event_id LEFT JOIN companies c ON c.id = e.company_id
      WHERE g.visitor_id = ? AND g.visit_id IS NULL AND e.site_id = ? AND e.date = ? ORDER BY coalesce(e.start_time, '99')`).all(visitorId, siteId, today(tz, now()))
      .filter((r) => r.company_id && r.company_active);
    const contacts = contactsOf(found.map((r) => r.id));
    return found.map((r) => {
      const active = (contacts.get(r.id) || []).filter((x) => x.active);
      return { eventId: r.id, title: r.title, companyId: r.company_id, companyName: r.company_name, hostId: active[0]?.id ?? null, hostName: active[0]?.name ?? null, hostIds: active.map((x) => x.id), badgeId: r.badge_id ?? null };
    });
  }

  /** Expected guests at the caller's sites today who haven't arrived, for the navigation count. */
  function expectedCount(sites = null) {
    const siteRows = raw.prepare("SELECT id, time_zone FROM sites WHERE active = 1").all().filter((s) => !sites || sites.has(s.id));
    let n = 0;
    for (const s of siteRows) {
      n += raw.prepare("SELECT count(*) AS n FROM event_guests g JOIN visitor_events e ON e.id = g.event_id WHERE e.site_id = ? AND e.date = ? AND g.visit_id IS NULL").get(s.id, today(s.time_zone, now())).n;
      n += raw.prepare("SELECT count(*) AS n FROM event_people g JOIN visitor_events e ON e.id = g.event_id WHERE e.site_id = ? AND e.date = ? AND g.assignment_id IS NULL").get(s.id, today(s.time_zone, now())).n;
    }
    return n;
  }

  return { list, get, create, update, remove, addGuest, removeGuest, setGuestBadge, setGuestNoBadge, addPerson, removePerson, setPersonBadge, beforeLending, notePersonBadge, isLater, pickedForOthers, badgeForVisit, expectedToday, expectedCount };
}

module.exports = { createEvents, cleanRule, datesOf, ruleText };

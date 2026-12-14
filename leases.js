/**
 * Leases: a company's agreement for offices, from a start date to an end date (its last day;
 * none: it runs on, month to month). A lease's offices are its office assignments
 * (facilities.js), which carry the lease's company and, unless a later change says otherwise, its dates,
 * so an office still has one company at a time and its history stays. A room can join a lease
 * after it starts, or leave before it ends: its assignment then has its own dates within the
 * lease's, and rent is charged for the days each room is in. Every such change, and every edit
 * to a lease's terms, is kept among the lease's changes (lease_changes) with the monthly rent before and after. An assignment made outside a lease (Rooms, a
 * company's page) gets a lease of its own: every assignment belongs to one.
 *
 * Rent comes from the rates (an office's custom rate or monthly amount on the lease, else its square
 * feet times the lease's rate for its classification, else the rate that applies, or the office's own fixed monthly
 * rent, as facilities.js works it out) or is
 * a fixed monthly amount for the lease. That is the first year's rent: it goes up by escalation_pct
 * on each anniversary of its commencement (the start, unless the lease commences on another day),
 * so a lease that began years ago is entered as it began. Each office's rent is rounded to the
 * cent every year and the lease's rent is their sum, as in finance's escalation tracker. Rent is billed from the start whatever the
 * commencement. A month the lease covers only part of is charged for the days it covers. Money
 * is in dollars, rounded to cents.
 *
 * A lease also keeps its papers: the agreement, mods and amendments, and supporting documents, as stored
 * files, which go when the lease does.
 *
 * A lease with an end date has a notice date (notice-terms.js): the last day its tenant can say
 * whether they are staying, its notice period before the end. The notice they give is kept with
 * the lease for that term: a new end date starts over.
 */
const { localParts } = require("./visit-clock");
const { commencementOf, anniversary, increasesOn, factorAfter, escalate, roundMoney } = require("./rent-terms");
const { noticeTerms, noticeOf, INTENTS, MAX_NOTICE_DAYS } = require("./notice-terms");
const { createRentSteps, STEP_MODES } = require("./rent-steps");

const RENT_MODES = ["rates", "fixed"];
const DOCUMENT_KINDS = ["agreement", "amendment", "supporting"];
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PERIOD_RE = /^(\d{4})-(\d{2})$/;
const MAX_AMOUNT = 100000000;
const MAX_RATE = 100000;
// A lease whose end is this close shows as ending.
const ENDING_DAYS = 90;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

const money = roundMoney;
const rate4 = (n) => (n === null || n === undefined ? null : Math.round(n * 10000) / 10000);
const yearlyOf = (monthly) => (monthly === null ? null : money(monthly * 12));
const text = (v, max) => {
  const s = String(v ?? "").trim().slice(0, max);
  return s || null;
};

function dateInput(value, label, { optional = false } = {}) {
  if (value === null || value === undefined || value === "") {
    if (optional) return null;
    throw fail(400, `Give the ${label}.`);
  }
  const m = DATE_RE.exec(String(value));
  const d = m && new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (!m || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) throw fail(400, `The ${label} must be a date (YYYY-MM-DD).`);
  return String(value);
}

function amountInput(value, label, { optional = true, max = MAX_AMOUNT, places = 2 } = {}) {
  if (value === null || value === undefined || value === "") {
    if (optional) return null;
    throw fail(400, `Give the ${label}.`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > max) throw fail(400, `The ${label} must be a number from 0 to ${max.toLocaleString("en-US")}.`);
  return Math.round(n * 10 ** places) / 10 ** places;
}

/** A month as YYYY-MM, checked. */
function periodInput(value) {
  const m = PERIOD_RE.exec(String(value || ""));
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) throw fail(400, "The month must be YYYY-MM.");
  return String(value);
}

/** The first and last days of a month, and how many days it has. */
function monthBounds(period) {
  const [y, m] = period.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { first: `${period}-01`, last: `${period}-${String(days).padStart(2, "0")}`, days };
}

const dayNumber = (date) => Math.round(Date.UTC(...date.split("-").map((n, i) => (i === 1 ? Number(n) - 1 : Number(n)))) / 86400000);

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const periodName = (period) => `${MONTHS[Number(period.slice(5)) - 1]} ${period.slice(0, 4)}`;
/** A date for reading: "Dec 14, 2026" (and "Dec 14" within a month's rent line). */
const dayWords = (date, { year = true } = {}) => `${MONTHS[Number(date.slice(5, 7)) - 1].slice(0, 3)} ${Number(date.slice(8))}${year ? `, ${date.slice(0, 4)}` : ""}`;
/** The date `n` days after another. */
const shiftDay = (date, n) => { const [y, m, d] = date.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const dollars = (n) => (n === null || n === undefined ? "no rent worked out" : n.toLocaleString("en-US", { style: "currency", currency: "USD" }));
// How a room can be priced in a quote (see quote()).
const QUOTE_BASES = ["lease", "standard", "tenant", "room"];
const CHANGE_KINDS = ["room_added", "room_removed", "room_moved", "room_dates", "edited", "rent"];
/** Whether a lease's room is in it on a date. */
const inOn = (o, date) => o.startDate <= date && (!o.endDate || o.endDate >= date);

function createLeases({ db, facilities, directory, files, now = Date.now }) {
  const raw = db.raw;
  // The rent a MOD gave a lease from a date; without any, a lease's own terms hold throughout.
  const rentSteps = createRentSteps(raw);

  const today = () => {
    const p = localParts(now(), Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  };

  // --- every assignment in a lease ----------------------------------------------------------------

  /**
   * Gives each office assignment that has no lease one: those made together (same company and
   * dates, as "Assign offices" makes them) share one. Run at start-up and after assignments
   * are made outside a lease.
   */
  function adoptAssignments({ by = null } = {}) {
    const loose = raw.prepare("SELECT * FROM office_assignments WHERE lease_id IS NULL ORDER BY company_id, start_date, end_date, id").all();
    if (!loose.length) return 0;
    const groups = new Map();
    for (const a of loose) {
      const key = `${a.company_id}|${a.company_name}|${a.start_date}|${a.end_date || ""}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(a);
    }
    db.transaction(() => {
      for (const list of groups.values()) {
        const a = list[0];
        const t = now();
        const id = raw.prepare(`INSERT INTO leases (company_id, company_name, start_date, end_date, rent_mode, notes, created_by, created_at, updated_by, updated_at)
          VALUES (?, ?, ?, ?, 'rates', ?, ?, ?, ?, ?)`).run(a.company_id, a.company_name, a.start_date, a.end_date, list.length === 1 ? a.notes : null, a.created_by || by, a.created_at || t, by, t).lastInsertRowid;
        const put = raw.prepare("UPDATE office_assignments SET lease_id = ? WHERE id = ?");
        for (const x of list) put.run(id, x.id);
      }
    });
    return groups.size;
  }
  adoptAssignments();

  // --- reading ------------------------------------------------------------------------------------

  const LEASE_SELECT = "SELECT l.*, c.name AS live_name, c.active AS company_active FROM leases l LEFT JOIN companies c ON c.id = l.company_id";

  /** A lease's offices (with their rents from the rates, for its share of each), and the sites they are at. */
  function officesOf(lease) {
    return raw.prepare("SELECT id, office_id, base_rate, base_monthly, share_pct, start_date, end_date FROM office_assignments WHERE lease_id = ? ORDER BY id").all(lease.id).map((a) => {
      const until = a.end_date || lease.end_date || "9999-12-31";
      const o = facilities.getOffice(a.office_id);
      if (!o) return null;
      const sharePct = a.share_pct ?? 100;
      const { rate, source, monthly } = facilities.rentOf(o, o.siteId, lease.company_id, lease, { baseRate: a.base_rate, baseMonthly: a.base_monthly, sharePct });
      return {
        assignmentId: a.id, officeId: o.id, name: o.name, floorId: o.floorId, floorName: o.floorName, siteId: o.siteId, siteName: o.siteName,
        // When it is in the lease: the lease's dates, unless a change added it later or took it off sooner.
        startDate: a.start_date, endDate: a.end_date || null,
        sqft: o.sqft, classKey: o.classId || 0, className: o.classification?.name || "Unclassified", rate, rateSource: source, monthly,
        // The custom rate or monthly amount the lease gives this office, at its start.
        ownRate: a.base_rate ?? null, ownMonthly: a.base_monthly ?? null,
        // How much of the room this lease has, and who else has some of it during the lease.
        sharePct,
        sharedWith: o.assignments.filter((x) => x.id !== a.id && x.startDate <= until && (!x.endDate || x.endDate >= a.start_date))
          .map((x) => ({ companyId: x.companyId, companyName: x.companyName, sharePct: x.sharePct, leaseId: x.leaseId }))
      };
    }).filter(Boolean);
  }

  function statusOf(r, day = today()) {
    if (r.start_date > day) return "upcoming";
    if (r.end_date && r.end_date < day) return "ended";
    if (r.end_date && dayNumber(r.end_date) - dayNumber(day) <= ENDING_DAYS) return "ending";
    return "active";
  }

  /**
   * The full monthly rent after `n` yearly increases: the fixed amount, or the sum of its offices'
   * rents from the rates, each rounded to the cent every year. Null when one of those is missing.
   */
  function monthlyAfter(r, offices, n) {
    if (r.rent_mode === "fixed") return r.monthly_rent === null || r.monthly_rent === undefined ? null : escalate(r.monthly_rent, r, n);
    const parts = offices.map((o) => o.monthly);
    if (!parts.length || parts.some((m) => m === null)) return null;
    return money(parts.reduce((total, monthly) => total + escalate(monthly, r, n), 0));
  }

  /**
   * The full monthly rent on `date` (before any part-month): the first year's, up by the yearly
   * increase for each anniversary of its commencement passed (none before it commences).
   */
  function monthlyOn(r, offices, date, t = rentSteps.termsOn(r, date)) {
    if (t.terms.rent_mode === "fixed") return rentSteps.flatOn(t);
    const parts = offices.map((o) => rentSteps.roomOn(t, o).monthly);
    if (!parts.length || parts.some((m) => m === null)) return null;
    return money(parts.reduce((total, monthly) => total + monthly, 0));
  }

  const rowOf = (id) => raw.prepare(`${LEASE_SELECT} WHERE l.id = ?`).get(Number(id));

  /** How a lease's rent is worked out on a date: "rates" or "fixed" (a MOD may have changed it from a day on). */
  function modeOn(id, date) {
    const r = rowOf(id);
    return r ? rentSteps.termsOn(r, date).terms.rent_mode : null;
  }

  /** A step as the pages get it. */
  const stepOut = (s) => ({ id: s.id, modId: s.modId, modNumber: s.modNumber, effectiveDate: s.effectiveDate, mode: s.mode, flatMonthly: s.flatMonthly, commencementDate: s.commencementDate, rooms: s.rooms.size });

  /**
   * The same for a lease whose rent a MOD has set from a date: a row for each day its rent
   * changes (its start, each anniversary under the terms then in force, each MOD's day), up to
   * the first anniversary after `asOf` and the last MOD's day. A MOD's row names it (mod); the
   * first day to come is "next", any after it "later". Each row counts the rooms in the lease
   * that day (now: as of `asOf`; after its end: those it ends with).
   */
  function stepSchedule(r, all, asOf, steps, { over = false } = {}) {
    const points = new Map([[r.start_date, null]]);
    for (const s of steps) points.set(s.effectiveDate, s);
    const bounds = [r.start_date, ...steps.map((s) => s.effectiveDate)];
    const horizon = [asOf, bounds[bounds.length - 1]].sort().pop();
    bounds.forEach((a, i) => {
      const b = bounds[i + 1] || null;
      const t = rentSteps.termsOn(r, a, steps);
      if (!t.terms.escalation_pct) return;
      for (let n = 1; n <= 100; n += 1) {
        const day = anniversary(commencementOf(t.terms), n);
        if (day <= a) continue;
        if (b && day >= b) break;
        if (!points.has(day)) points.set(day, null);
        if (day > horizon) break;
      }
    });
    const days = [...points.keys()].sort();
    const current = days.filter((d) => d <= asOf).pop() || days[0];
    const rows = [];
    for (const day of days) {
      const after = Boolean(r.end_date) && day > r.end_date;
      if (after && (over || rows.some((x) => x.when === "after"))) break;
      const t = rentSteps.termsOn(r, day, steps);
      const held = after ? r.end_date : day === current ? asOf : day;
      const offices = all.filter((o) => inOn(o, held));
      const monthly = t.terms.rent_mode !== "fixed" && !offices.length ? null : monthlyOn(r, offices, day, t);
      const rates = [...new Set(offices.map((o) => rentSteps.roomOn(t, o).rate))];
      const step = points.get(day);
      rows.push({
        from: day,
        increases: t.up,
        rate: t.terms.rent_mode === "rates" && rates.length === 1 ? rates[0] : null,
        monthly,
        yearly: yearlyOf(monthly),
        when: after ? "after" : day < current ? "past" : day === current ? "now" : rows.some((x) => x.when === "next") ? "later" : "next",
        mod: step ? step.modNumber || "" : null
      });
    }
    return rows;
  }

  /** The one rate per square foot all a lease's offices have in the first year, if they do. */
  function sharedRate(r, offices) {
    const rates = [...new Set(offices.map((o) => o.rate))];
    return r.rent_mode === "rates" && rates.length === 1 ? rates[0] : null;
  }

  /**
   * A lease's rent year by year as of `asOf`, when it has a yearly increase: from when it starts,
   * up to the year after `asOf`. Each is { from, increases, rate, monthly, yearly, when }, when
   * being past, now, next, or after: the year that would follow a term ending before it, at the
   * same yearly increase, which is what a renewal would start at. A lease that is `over` stops
   * at its last year.
   */
  function scheduleOf(r, offices, asOf, { over = false } = {}) {
    if (!r.escalation_pct) return [];
    const commences = commencementOf(r);
    const rate = sharedRate(r, offices);
    const current = increasesOn(r, asOf);
    const rows = [];
    for (let n = 0; n <= 100; n += 1) {
      const from = anniversary(commences, n);
      const after = Boolean(r.end_date) && n > 0 && from > r.end_date;
      if (after && over) break;
      const monthly = monthlyAfter(r, offices, n);
      rows.push({
        from: n === 0 && r.start_date < from ? r.start_date : from,
        increases: n,
        rate: rate === null ? null : rate4(rate * factorAfter(r, n)),
        monthly,
        yearly: yearlyOf(monthly),
        when: after ? "after" : n < current ? "past" : n === current ? "now" : "next"
      });
      if (n > current) break;
    }
    return rows;
  }

  function leaseOut(r, { day = today(), terms = noticeTerms(db.readDoc) } = {}) {
    if (!r) return null;
    const notice = noticeOf({ endDate: r.end_date, noticeDays: r.notice_days, noticeDate: r.notice_date, noticeIntent: r.notice_intent, noticeBy: r.notice_by, noticeAt: r.notice_at }, terms, day);
    const all = officesOf(r);
    // Rent now; not started yet, when it starts; ended, when it ended.
    const asOf = r.start_date > day ? r.start_date : r.end_date && r.end_date < day ? r.end_date : day;
    // The rooms in it then are what its rent comes from; one joining later is listed with them,
    // one that has left is kept apart.
    const offices = all.filter((o) => inOn(o, asOf));
    const listed = all.filter((o) => !o.endDate || o.endDate >= asOf);
    const former = all.filter((o) => o.endDate && o.endDate < asOf);
    // The terms its rent follows then: its own, or what a MOD has set from a day on.
    const steps = rentSteps.of(r.id);
    const t = rentSteps.termsOn(r, asOf, steps);
    // The yearly increases on top of those figures: all it has had, or those since the MOD's day.
    const increases = t.up;
    const costs = new Map(listed.map((o) => [o.assignmentId, rentSteps.roomOn(t, o)]));
    const rates = [...new Set(offices.map((o) => costs.get(o.assignmentId).rate))];
    const currentMonthly = monthlyOn(r, offices, asOf, t);
    return {
      id: r.id,
      reference: r.reference || null,
      companyId: r.company_id,
      companyName: r.live_name || r.company_name,
      // False once the company is marked inactive (it has left): its lease stays on record.
      companyActive: r.company_active !== 0,
      startDate: r.start_date,
      // Always a date: the start when it commences then.
      commencementDate: commencementOf(r),
      commencementSet: Boolean(r.commencement_date),
      endDate: r.end_date || null,
      status: statusOf(r, day),
      // The lease's own notice period in days (null: the usual one; 0: none), and where it stands on notice.
      noticeDays: r.notice_days ?? null,
      notice: notice && { ...notice, sent: raw.prepare("SELECT kind, sent_at AS at FROM lease_notices_sent WHERE lease_id = ? AND end_date = ? ORDER BY sent_at").all(r.id, r.end_date) },
      rentMode: r.rent_mode,
      // How its rent is worked out then, and at the latest: a MOD may have changed it from a day
      // on (rentSteps, oldest first; rentStep: the one in force then).
      rentModeNow: t.terms.rent_mode,
      rentModeLatest: steps.length ? (steps[steps.length - 1].mode === "flat" ? "fixed" : "rates") : r.rent_mode,
      rentStep: t.step ? stepOut(t.step) : null,
      rentSteps: steps.map(stepOut),
      monthlyRent: r.monthly_rent ?? null,
      classRates: facilities.leaseRates(r.id),
      escalationPct: r.escalation_pct ?? null,
      deposit: r.deposit ?? null,
      baseMonthly: monthlyAfter(r, offices, 0),
      currentMonthly,
      currentYearly: yearlyOf(currentMonthly),
      // The rate per square foot now, when its offices have just one.
      currentRate: t.terms.rent_mode === "rates" && rates.length === 1 ? rates[0] : null,
      increases,
      schedule: steps.length ? stepSchedule(r, all, asOf, steps, { over: Boolean(r.end_date && r.end_date < day) }) : scheduleOf(r, offices, asOf, { over: Boolean(r.end_date && r.end_date < day) }),
      offices: listed.map((o) => {
        const cost = costs.get(o.assignmentId);
        return {
          ...o, currentRate: cost.rate, currentMonthly: cost.monthly, currentYearly: yearlyOf(cost.monthly),
          // What those came from, before the yearly increases since: the lease's own at its start, or a MOD's from its day.
          baseRate: cost.baseRate, baseMonthly: cost.baseMonthly,
          // Its rent is as a MOD set it, not as the lease first gave it.
          rentSet: cost.set,
          // Set when a change made it differ from the lease: joins on a later day, or leaves before the end.
          joins: o.startDate > r.start_date ? o.startDate : null,
          leaves: o.endDate && o.endDate !== r.end_date ? o.endDate : null,
          upcoming: o.startDate > asOf
        };
      }),
      // Rooms that were in the lease and have left it.
      formerOffices: former.map((o) => ({ assignmentId: o.assignmentId, officeId: o.officeId, name: o.name, floorName: o.floorName, siteId: o.siteId, siteName: o.siteName, sqft: o.sqft, sharePct: o.sharePct, startDate: o.startDate, endDate: o.endDate })),
      sites: [...new Map(all.map((o) => [o.siteId, { id: o.siteId, name: o.siteName }])).values()],
      sqft: money(offices.reduce((n, o) => n + ((o.sqft || 0) * o.sharePct) / 100, 0)),
      // Months already invoiced (rent lines on invoices that aren't void).
      invoiced: raw.prepare(`SELECT DISTINCT l.period FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.lease_id = ? AND i.status <> 'void' ORDER BY l.period`).all(r.id).map((x) => x.period),
      // And months billed on the lease its office was in before it left for this one.
      invoicedBefore: raw.prepare(`SELECT DISTINCT c.period FROM lease_covered_periods c JOIN invoice_lines l ON l.lease_id = c.by_lease_id AND l.period = c.period
        JOIN invoices i ON i.id = l.invoice_id WHERE c.lease_id = ? AND i.status <> 'void' ORDER BY c.period`).all(r.id).map((x) => x.period),
      documents: documentsOf(r.id),
      notes: r.notes || null,
      createdBy: r.created_by || null,
      createdAt: r.created_at,
      updatedBy: r.updated_by || null,
      updatedAt: r.updated_at
    };
  }

  /** A lease's documents, without their contents: the agreement, then amendments, then the rest, oldest first. */
  function documentsOf(leaseId) {
    return raw.prepare(`SELECT d.id, d.lease_id AS leaseId, d.kind, d.description, d.mod_id AS modId, d.mod_stage AS modStage, d.created_by AS createdBy, d.created_at AS createdAt, f.ref, f.name, f.type, f.size
      FROM lease_documents d JOIN stored_files f ON f.id = d.file_id WHERE d.lease_id = ?
      ORDER BY CASE d.kind WHEN 'agreement' THEN 0 WHEN 'amendment' THEN 1 ELSE 2 END, d.created_at, d.id`).all(leaseId);
  }

  /** Whether a caller limited to `scope` sites sees a lease: one of its offices is at their sites; with no offices, its company is. */
  function visible(lease, scope) {
    if (!scope) return true;
    if (!lease.sites.length) return Boolean(directory.getCompany(lease.companyId, { sites: scope }));
    return lease.sites.some((s) => scope.has(s.id));
  }

  /** A lease, with its changes (oldest first, numbered). */
  function get(id, { scope = null } = {}) {
    const lease = leaseOut(raw.prepare(`${LEASE_SELECT} WHERE l.id = ?`).get(Number(id)));
    return lease && visible(lease, scope) ? { ...lease, changes: changesOf(lease.id) } : null;
  }

  // --- changes ---------------------------------------------------------------------------------------

  /** A lease's changes, oldest first: { id, number, kind, effectiveDate, summary, monthlyBefore, monthlyAfter, difference, note, by, at }. */
  function changesOf(leaseId) {
    return raw.prepare("SELECT * FROM lease_changes WHERE lease_id = ? ORDER BY created_at, id").all(Number(leaseId)).map((m, i) => ({
      id: m.id, number: i + 1, kind: m.kind, effectiveDate: m.effective_date || null, summary: m.summary,
      monthlyBefore: m.monthly_before ?? null, monthlyAfter: m.monthly_after ?? null,
      difference: m.monthly_before === null || m.monthly_after === null ? null : money(m.monthly_after - m.monthly_before),
      note: m.note || null, by: m.created_by || null, at: m.created_at
    }));
  }

  /**
   * The full monthly rent of a lease on a date, from the rooms in it then (a fixed rent: that).
   * 0 for a lease from the rates with no room in it then; null when a room's rent can't be worked out.
   */
  function monthlyAt(leaseId, date) {
    const r = raw.prepare(`${LEASE_SELECT} WHERE l.id = ?`).get(Number(leaseId));
    if (!r) return null;
    const offices = officesOf(r).filter((o) => inOn(o, date));
    const t = rentSteps.termsOn(r, date);
    if (t.terms.rent_mode !== "fixed" && !offices.length) return 0;
    return monthlyOn(r, offices, date, t);
  }

  /**
   * What a lease's rent would be on `date` with these rooms and a basis for each, changing
   * nothing: for a MOD still being written. rooms: [{ officeId, sharePct, basis, rate, monthly }],
   * the basis one of
   *   lease:    as the lease gives it (the room's own rate there, else the lease's rate for its
   *             classification, else the rate table's; or what a MOD has set for it since), with
   *             the yearly increases the lease has had by `increasesAsOf` (that date, unless
   *             another is given);
   *   standard: the rate table's rate as it stands, from that day;
   *   tenant:   `rate` a square foot a month, this tenant's own, from that day;
   *   room:     `rate` a square foot a month, or `monthly` for the whole room, from that day.
   * Returns { increases, monthly, rooms: [{ officeId, name, floorName, siteName, sqft, classKey,
   * className, sharePct, basis, rate, monthly, problem }] }: monthly is null when a room's can't
   * be worked out, and that room says why.
   */
  function quote(id, { date, rooms = [], increasesAsOf = null } = {}) {
    const r = raw.prepare(`${LEASE_SELECT} WHERE l.id = ?`).get(Number(id));
    if (!r) throw fail(404, "No such lease.");
    const t = rentSteps.termsOn(r, increasesAsOf || date);
    const held = raw.prepare("SELECT base_rate, base_monthly, share_pct FROM office_assignments WHERE lease_id = ? AND office_id = ? ORDER BY start_date DESC, id DESC LIMIT 1");
    const given = (v) => v !== null && v !== undefined && v !== "";
    const out = (Array.isArray(rooms) ? rooms : []).map((x) => {
      const o = facilities.getOffice(Number(x.officeId));
      if (!o) return { officeId: Number(x.officeId), name: "A room that is gone", floorName: "", siteName: "", sqft: null, classKey: 0, className: "Unclassified", sharePct: 100, basis: x.basis, rate: null, monthly: null, problem: "This room no longer exists." };
      const own = held.get(r.id, o.id) || null;
      const sharePct = given(x.sharePct) ? Number(x.sharePct) : own?.share_pct ?? 100;
      const basis = QUOTE_BASES.includes(x.basis) ? x.basis : "lease";
      const part = (monthly) => money((money(monthly) * sharePct) / 100);
      let rate = null;
      let monthly = null;
      let problem = null;
      if (basis === "lease") {
        if (t.terms.rent_mode === "fixed") {
          problem = "The lease has one flat rent, not a rent for each room: choose a rate for this room, or a flat rent for the lease.";
        } else {
          const base = facilities.rentOf(o, o.siteId, r.company_id, r, { baseRate: own?.base_rate, baseMonthly: own?.base_monthly, sharePct });
          const cost = rentSteps.roomOn(t, { officeId: o.id, rate: base.rate, monthly: base.monthly, sharePct });
          rate = cost.rate;
          monthly = cost.monthly;
          if (monthly === null) problem = "This room has no size or no rate, so its rent can't be worked out.";
        }
      } else if (basis === "standard") {
        const base = facilities.rentOf(o, o.siteId, r.company_id, null, { sharePct });
        rate = base.rate;
        monthly = base.monthly;
        if (monthly === null) problem = "No rate applies to this room in the rate table, or it has no size.";
      } else if (basis === "room" && given(x.monthly)) {
        monthly = part(Number(x.monthly));
        rate = o.sqft ? rate4(Number(x.monthly) / o.sqft) : null;
      } else if (!given(x.rate)) {
        problem = basis === "tenant" ? "Give this tenant's rate for the room." : "Give this room's rate, or its monthly rent.";
      } else if (o.sqft === null) {
        problem = "This room has no size, so a rate can't price it: give its monthly rent instead.";
      } else {
        rate = rate4(Number(x.rate));
        monthly = part(o.sqft * rate);
      }
      return {
        officeId: o.id, name: o.name, floorName: o.floorName, siteName: o.siteName, sqft: o.sqft, classKey: o.classId || 0, className: o.classification?.name || "Unclassified",
        sharePct, basis, rate, monthly, problem
      };
    });
    return { increases: t.up, rooms: out, monthly: out.length && out.every((x) => x.monthly !== null) ? money(out.reduce((total, x) => total + x.monthly, 0)) : null };
  }

  /** Keeps a change to a lease: what changed, from when (null: the whole lease), and the monthly rent before and after. */
  function noteChange(leaseId, { kind, effectiveDate = null, summary, before = null, after = null, note = null, by = null } = {}) {
    if (!CHANGE_KINDS.includes(kind)) throw fail(400, "Unknown kind of change.");
    const id = Number(raw.prepare("INSERT INTO lease_changes (lease_id, kind, effective_date, summary, monthly_before, monthly_after, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(Number(leaseId), kind, effectiveDate, String(summary).slice(0, 1000), before, after, text(note, 500), by, now()).lastInsertRowid);
    raw.prepare("UPDATE leases SET updated_by = ?, updated_at = ? WHERE id = ?").run(by, now(), Number(leaseId));
    return changesOf(leaseId).find((m) => m.id === id);
  }

  const roomWords = (o) => `${o.name} (${o.floorName})${o.sharePct < 100 ? `, ${o.sharePct}% of it` : ""}`;

  /** A date a change to a lease's rooms takes effect: given, else today (the lease's start, before it starts); within the lease. */
  function effectiveInput(value, lease, label = "date it takes effect") {
    const day = today();
    const date = value ? dateInput(value, label) : lease.startDate > day ? lease.startDate : day;
    if (date < lease.startDate) throw fail(400, `The lease starts on ${dayWords(lease.startDate)}; the ${label} can't be before that.`);
    if (lease.endDate && date > lease.endDate) throw fail(400, `The lease ends on ${dayWords(lease.endDate)}; the ${label} can't be after that.`);
    return date;
  }

  /**
   * Leases the caller sees: for a company, of a status (upcoming, active, ending, ended, or
   * current: active and ending), or matching words (company, reference, office).
   */
  function list({ scope = null, companyId = null, status = null, q = "" } = {}) {
    const where = [];
    const params = [];
    if (companyId) { where.push("l.company_id = ?"); params.push(Number(companyId)); }
    const rows = raw.prepare(`${LEASE_SELECT}${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY coalesce(c.name, l.company_name) COLLATE NOCASE, l.start_date DESC`).all(...params);
    const day = today();
    const terms = noticeTerms(db.readDoc);
    const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
    return rows.map((r) => leaseOut(r, { day, terms })).filter((l) => visible(l, scope)
      && (!status || (status === "current" ? ["active", "ending"].includes(l.status) : l.status === status))
      && words.every((w) => [l.companyName, l.reference, ...l.offices.map((o) => `${o.name} ${o.floorName} ${o.siteName}`)].some((s) => String(s || "").toLowerCase().includes(w))));
  }

  // --- writing ------------------------------------------------------------------------------------

  function clean(input, existing = null, scope = null) {
    const out = {};
    if (input.companyId !== undefined || !existing) {
      // A company at the caller's own sites, or the one the lease has already.
      const same = existing && Number(input.companyId) === existing.companyId;
      const company = directory.getCompany(Number(input.companyId), same ? {} : { sites: scope });
      if (!company) throw fail(400, "Choose the company.");
      out.company = company;
    }
    if (input.startDate !== undefined || !existing) out.startDate = dateInput(input.startDate, "start date");
    if (input.endDate !== undefined) out.endDate = dateInput(input.endDate, "end date", { optional: true });
    if (input.commencementDate !== undefined) out.commencementDate = dateInput(input.commencementDate, "commencement date", { optional: true });
    const start = out.startDate ?? existing?.startDate;
    const end = out.endDate !== undefined ? out.endDate : existing?.endDate ?? null;
    if (end && end < start) throw fail(400, "The end date is before the start date.");
    // Kept only when it differs from the start, so a lease that commences on its start follows it.
    if (out.commencementDate !== undefined || out.startDate !== undefined) {
      const given = out.commencementDate !== undefined ? out.commencementDate : existing?.commencementSet ? existing.commencementDate : null;
      out.commencementDate = given && given !== start ? given : null;
    }
    const commences = out.commencementDate !== undefined ? out.commencementDate : existing?.commencementSet ? existing.commencementDate : null;
    if (commences && end && commences > end) throw fail(400, "The commencement date is after the end date.");
    if (input.rentMode !== undefined || !existing) {
      const mode = input.rentMode || "rates";
      if (!RENT_MODES.includes(mode)) throw fail(400, "Rent comes from the rates, or is a fixed monthly amount.");
      out.rentMode = mode;
    }
    if (input.monthlyRent !== undefined) out.monthlyRent = amountInput(input.monthlyRent, "monthly rent");
    if (input.deposit !== undefined) out.deposit = amountInput(input.deposit, "deposit");
    if (input.classRates !== undefined) {
      if (!input.classRates || typeof input.classRates !== "object" || Array.isArray(input.classRates)) throw fail(400, "Give the rates by classification.");
      out.classRates = input.classRates;
    }
    if (input.escalationPct !== undefined) out.escalationPct = amountInput(input.escalationPct, "yearly increase", { max: 100 });
    if (input.noticeDays !== undefined) {
      if (input.noticeDays === null || input.noticeDays === "") out.noticeDays = null;
      else {
        const n = Number(input.noticeDays);
        if (!Number.isInteger(n) || n < 0 || n > MAX_NOTICE_DAYS) throw fail(400, `The notice period must be a whole number of days from 0 to ${MAX_NOTICE_DAYS}.`);
        out.noticeDays = n;
      }
    }
    if (input.reference !== undefined) out.reference = text(input.reference, 80);
    if (input.notes !== undefined) out.notes = text(input.notes, 2000);
    const mode = out.rentMode ?? existing?.rentMode;
    const rent = out.monthlyRent !== undefined ? out.monthlyRent : existing?.monthlyRent ?? null;
    if (mode === "fixed" && rent === null) throw fail(400, "Give the fixed monthly rent.");
    // A fixed rent has no rate to go by.
    if (mode === "fixed") out.classRates = {};
    return out;
  }

  function officeIdsInput(value) {
    if (value === undefined) return undefined;
    const ids = [...new Set((Array.isArray(value) ? value : []).map(Number))];
    if (ids.some((id) => !Number.isInteger(id) || id <= 0)) throw fail(400, "Choose the offices.");
    if (ids.length > 200) throw fail(400, "At most 200 offices in a lease.");
    return ids;
  }

  /** Each office's own rent at the start of the lease, as a Map of office id to { rate, monthly }; a monthly amount wins over a rate. */
  function officeRentsInput(value) {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) throw fail(400, "Give each office's rent as a list.");
    return new Map(value.map((r) => {
      const monthly = amountInput(r?.monthly, "office's monthly rent");
      return [Number(r?.officeId), { rate: monthly === null ? amountInput(r?.rate, "office's rate", { max: MAX_RATE, places: 4 }) : null, monthly }];
    }));
  }

  /** How much of each office a lease has, as a Map of office id to the percentage as given; checked when it is assigned. */
  function officeSharesInput(value) {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) throw fail(400, "Give each office's share as a list.");
    return new Map(value.map((r) => [Number(r?.officeId), r?.sharePct]));
  }

  /** Saves what a lease gives each of its offices (those not listed have none). A fixed rent has none; with no list they stay as they are. */
  function saveOfficeRents(leaseId, rents, mode) {
    if (mode !== "fixed" && !rents) return;
    const put = raw.prepare("UPDATE office_assignments SET base_rate = ?, base_monthly = ? WHERE id = ?");
    for (const a of raw.prepare("SELECT id, office_id FROM office_assignments WHERE lease_id = ?").all(leaseId)) {
      const own = mode === "fixed" ? null : rents.get(a.office_id);
      put.run(own?.rate ?? null, own?.monthly ?? null, a.id);
    }
  }

  /** Names the office in an error from assigning it. */
  function assignNamed(officeId, input, opts) {
    try {
      return facilities.assign(officeId, input, { ...opts, companyChecked: true });
    } catch (error) {
      const office = facilities.getOffice(officeId, { scope: opts.scope });
      if (office) error.message = `Office ${office.name} (${office.floorName}): ${error.message}`;
      throw error;
    }
  }

  /**
   * A new lease for a company: its offices (assigned to it for the lease's dates, the whole of each
   * unless officeShares says otherwise; none only for a fixed rent), dates, rent, deposit and notes.
   * All or nothing.
   */
  function create(input = {}, { scope = null, by = null } = {}) {
    const v = clean(input, null, scope);
    const officeIds = officeIdsInput(input.officeIds) || [];
    const officeRents = officeRentsInput(input.officeRents);
    const officeShares = officeSharesInput(input.officeShares);
    if (!officeIds.length && v.rentMode !== "fixed") throw fail(400, "Choose the offices the lease covers (a lease without offices needs a fixed rent).");
    let id;
    db.transaction(() => {
      const t = now();
      id = raw.prepare(`INSERT INTO leases (reference, company_id, company_name, start_date, commencement_date, end_date, notice_days, rent_mode, monthly_rent, deposit, escalation_pct, notes, created_by, created_at, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(v.reference ?? null, v.company.id, v.company.name, v.startDate, v.commencementDate ?? null, v.endDate ?? null, v.noticeDays ?? null, v.rentMode,
        v.monthlyRent ?? null, v.deposit ?? null, v.escalationPct ?? null, v.notes ?? null, by, t, by, t).lastInsertRowid;
      for (const officeId of officeIds) {
        const { assignment } = assignNamed(officeId, { companyId: v.company.id, startDate: v.startDate, endDate: v.endDate ?? null, sharePct: officeShares?.get(officeId) }, { scope, by });
        raw.prepare("UPDATE office_assignments SET lease_id = ? WHERE id = ?").run(id, assignment.id);
      }
      saveOfficeRents(id, officeRents, v.rentMode);
      if (v.classRates !== undefined) facilities.setLeaseRates(id, v.classRates);
    });
    return get(Number(id));
  }

  /**
   * Changes a lease: its company, dates and rent; and with officeIds, which offices it covers
   * (new ones are assigned for its dates, ones left out are taken off it); with officeShares, how
   * much of them it has. Its offices' assignments follow its company and dates. All or nothing.
   */
  function update(id, input = {}, { scope = null, by = null } = {}) {
    const existing = get(id, { scope });
    if (!existing) throw fail(404, "No such lease, or not at your sites.");
    const v = clean(input, existing, scope);
    const officeIds = officeIdsInput(input.officeIds);
    const officeRents = officeRentsInput(input.officeRents);
    const officeShares = officeSharesInput(input.officeShares);
    const next = {
      companyId: v.company ? v.company.id : existing.companyId,
      companyName: v.company ? v.company.name : existing.companyName,
      startDate: v.startDate ?? existing.startDate,
      endDate: v.endDate !== undefined ? v.endDate : existing.endDate
    };
    const mode = v.rentMode ?? existing.rentMode;
    if (officeIds && !officeIds.length && mode !== "fixed") throw fail(400, "A lease without offices needs a fixed rent.");
    db.transaction(() => {
      raw.prepare(`UPDATE leases SET reference = ?, company_id = ?, company_name = ?, start_date = ?, commencement_date = ?, end_date = ?, notice_days = ?, rent_mode = ?, monthly_rent = ?, deposit = ?, escalation_pct = ?, notes = ?, updated_by = ?, updated_at = ? WHERE id = ?`)
        .run(v.reference !== undefined ? v.reference : existing.reference, next.companyId, next.companyName, next.startDate,
          v.commencementDate !== undefined ? v.commencementDate : existing.commencementSet ? existing.commencementDate : null, next.endDate,
          v.noticeDays !== undefined ? v.noticeDays : existing.noticeDays, mode,
          v.monthlyRent !== undefined ? v.monthlyRent : existing.monthlyRent, v.deposit !== undefined ? v.deposit : existing.deposit,
          v.escalationPct !== undefined ? v.escalationPct : existing.escalationPct, v.notes !== undefined ? v.notes : existing.notes, by, now(), id);
      // Where a MOD moved the commencement date, the latest that did holds it from its day on: it follows this edit.
      if (v.commencementDate !== undefined && (v.commencementDate || next.startDate) !== existing.commencementDate) {
        const moved = raw.prepare("SELECT id FROM lease_rent_steps WHERE lease_id = ? AND commencement_date IS NOT NULL ORDER BY effective_date DESC LIMIT 1").get(id);
        if (moved) raw.prepare("UPDATE lease_rent_steps SET commencement_date = ? WHERE id = ?").run(v.commencementDate || next.startDate, moved.id);
      }
      // Notice was given for the term that ended on the old date: another end date starts over.
      if (next.endDate !== existing.endDate) raw.prepare("UPDATE leases SET notice_date = NULL, notice_intent = NULL, notice_by = NULL, notice_at = NULL WHERE id = ?").run(id);
      // Offices it no longer covers are taken off it; the rest follow its company and dates. A
      // room a change added later, or took off sooner, keeps those dates as far as the new ones allow.
      const fit = (o) => {
        let start = o.startDate === existing.startDate ? next.startDate : o.startDate;
        let end = (o.endDate || null) === (existing.endDate || null) ? next.endDate : o.endDate;
        if (start < next.startDate) start = next.startDate;
        if (next.endDate && (!end || end > next.endDate)) end = next.endDate;
        if (end && end < start) throw fail(400, `Office ${o.name} (${o.floorName}) is in the lease from ${dayWords(o.startDate)}${o.endDate ? ` to ${dayWords(o.endDate)}` : ""}, outside the new dates.`);
        return { startDate: start, endDate: end };
      };
      const keep = officeIds ? new Set(officeIds) : null;
      for (const o of existing.offices) {
        if (keep && !keep.has(o.officeId)) {
          raw.prepare("DELETE FROM office_assignments WHERE id = ?").run(o.assignmentId);
          continue;
        }
        try {
          facilities.updateAssignment(o.assignmentId, { ...fit(o), ...(officeShares?.has(o.officeId) ? { sharePct: officeShares.get(o.officeId) } : {}) }, { by });
        } catch (error) {
          if (!/^Office /.test(error.message)) error.message = `Office ${o.name} (${o.floorName}): ${error.message}`;
          throw error;
        }
        raw.prepare("UPDATE office_assignments SET company_id = ?, company_name = ? WHERE id = ?").run(next.companyId, next.companyName, o.assignmentId);
      }
      // Rooms that have left stay as they were, within the new dates.
      for (const o of existing.formerOffices) {
        const dates = fit(o);
        if (dates.startDate !== o.startDate || dates.endDate !== o.endDate) facilities.updateAssignment(o.assignmentId, dates, { by });
      }
      if (keep) {
        const had = new Set(existing.offices.map((o) => o.officeId));
        for (const officeId of officeIds.filter((x) => !had.has(x))) {
          const { assignment } = assignNamed(officeId, { companyId: next.companyId, startDate: next.startDate, endDate: next.endDate, sharePct: officeShares?.get(officeId) }, { scope, by });
          raw.prepare("UPDATE office_assignments SET lease_id = ? WHERE id = ?").run(id, assignment.id);
        }
      }
      saveOfficeRents(id, officeRents, mode);
      if (v.classRates !== undefined) facilities.setLeaseRates(id, v.classRates);
      // What the edit changed, kept as one change to the whole lease (its reference and notes aren't one).
      const after = get(id);
      const changes = editChanges(existing, after);
      if (changes.length) noteChange(id, { kind: "edited", summary: changes.join("; "), before: existing.currentMonthly, after: after.currentMonthly, note: input.changeNote, by });
    });
    return get(id);
  }

  /** What an edit changed in a lease's terms and rooms, in words; [] when nothing that matters did. */
  function editChanges(a, b) {
    const out = [];
    const term = (l) => `${dayWords(l.startDate)} to ${l.endDate ? dayWords(l.endDate) : "no end date"}`;
    if (a.companyId !== b.companyId) out.push(`Company: ${a.companyName} to ${b.companyName}`);
    if (term(a) !== term(b)) out.push(`Term: ${term(a)}, now ${term(b)}`);
    if (a.commencementDate !== b.commencementDate && (a.commencementSet || b.commencementSet)) out.push(`Commences: ${dayWords(a.commencementDate)}, now ${dayWords(b.commencementDate)}`);
    const basis = (l) => (l.rentMode === "fixed" ? `fixed at ${dollars(l.monthlyRent)} a month` : "from the rates");
    if (basis(a) !== basis(b)) out.push(`Rent: ${basis(a)}, now ${basis(b)}`);
    if ((a.escalationPct || 0) !== (b.escalationPct || 0)) out.push(`Yearly increase: ${a.escalationPct || 0}%, now ${b.escalationPct || 0}%`);
    const rates = (l) => l.classRates.map((c) => `${c.name} $${c.rate}`).join(", ") || "none of its own";
    if (rates(a) !== rates(b)) out.push(`Rates by classification: ${rates(a)}, now ${rates(b)}`);
    if ((a.deposit || 0) !== (b.deposit || 0)) out.push(`Deposit: ${dollars(a.deposit || 0)}, now ${dollars(b.deposit || 0)}`);
    const period = (l) => (l.noticeDays === null ? "the usual" : l.noticeDays === 0 ? "none" : `${l.noticeDays} ${l.noticeDays === 1 ? "day" : "days"}`);
    if (period(a) !== period(b)) out.push(`Notice period: ${period(a)}, now ${period(b)}`);
    const had = new Map(a.offices.map((o) => [o.officeId, o]));
    const has = new Map(b.offices.map((o) => [o.officeId, o]));
    const added = b.offices.filter((o) => !had.has(o.officeId));
    const gone = a.offices.filter((o) => !has.has(o.officeId));
    if (added.length) out.push(`Rooms added for the whole lease: ${added.map(roomWords).join(", ")}`);
    if (gone.length) out.push(`Rooms taken off the lease altogether: ${gone.map(roomWords).join(", ")}`);
    for (const o of b.offices) {
      const was = had.get(o.officeId);
      if (!was) continue;
      if (was.sharePct !== o.sharePct) out.push(`${o.name}: ${was.sharePct}% of the room, now ${o.sharePct}%`);
      const own = (x) => (x.ownMonthly !== null ? `${dollars(x.ownMonthly)} a month` : x.ownRate !== null ? `$${x.ownRate} a square foot` : "the lease's rate");
      if (own(was) !== own(o)) out.push(`${o.name}'s rent: ${own(was)}, now ${own(o)}`);
    }
    return out;
  }

  /**
   * Adds offices to a lease that hasn't ended, from a date (effectiveDate: today unless given,
   * the lease's start before it starts) to the lease's end: entries [{ officeId, sharePct }]
   * (the whole of each unless a share is given). All or nothing, and kept as one change. `companyId`,
   * when given, must be the lease's company. Returns { lease, done, change }. rentNoted false
   * leaves the rent off the change: for a MOD that sets the rent that day, in its own change.
   */
  function addOffices(id, entries, { scope = null, by = null, companyId = null, effectiveDate = null, note = null, rentNoted = true } = {}) {
    const existing = get(id, { scope });
    if (!existing) throw fail(404, "No such lease, or not at your sites.");
    const words = `${existing.companyName}'s lease${existing.reference ? ` ${existing.reference}` : ""}`;
    if (companyId && Number(companyId) !== existing.companyId) throw fail(400, `That lease is ${existing.companyName}'s, not this company's.`);
    if (existing.status === "ended") throw fail(409, `${words} ended on ${existing.endDate}; make a new lease.`);
    const list = (Array.isArray(entries) ? entries : []).map((e) => ({ officeId: Number(e?.officeId), sharePct: e?.sharePct }));
    if (!list.length || list.some((e) => !Number.isInteger(e.officeId) || e.officeId <= 0)) throw fail(400, "Choose at least one office.");
    if (existing.offices.length + list.length > 200) throw fail(400, "At most 200 offices in a lease.");
    const from = effectiveInput(effectiveDate, existing, "date the room joins");
    const done = [];
    let change;
    db.transaction(() => {
      const before = monthlyAt(id, from);
      for (const e of list) {
        const has = existing.offices.find((o) => o.officeId === e.officeId);
        if (has) throw fail(409, `Office ${has.name} (${has.floorName}) is in ${words} already.`);
        let made;
        try {
          made = assignNamed(e.officeId, { companyId: existing.companyId, startDate: from, endDate: existing.endDate, sharePct: e.sharePct }, { scope, by });
        } catch (error) {
          // Let to someone else for some of that time.
          if (error.status === 409 && /overlaps/.test(error.message)) error.message += ` It would join the lease from ${dayWords(from)}${existing.endDate ? ` to ${dayWords(existing.endDate)}` : ""}: choose a date when the room is free, or make a new lease.`;
          throw error;
        }
        raw.prepare("UPDATE office_assignments SET lease_id = ? WHERE id = ?").run(id, made.assignment.id);
        done.push({ office: made.office, assignment: { ...made.assignment, leaseId: Number(id) } });
      }
      const names = done.map((d) => roomWords({ name: d.office.name, floorName: d.office.floorName, sharePct: d.assignment.sharePct }));
      change = noteChange(id, { kind: "room_added", effectiveDate: from, summary: `Added ${names.join(", ")}`, before: rentNoted ? before : null, after: rentNoted ? monthlyAt(id, from) : null, note, by });
    });
    return { lease: get(id), done, change };
  }

  /** A lease that can take a change to its rooms, and the room in it (not one that has left). */
  function roomOf(id, officeId, scope) {
    const lease = get(id, { scope });
    if (!lease) throw fail(404, "No such lease, or not at your sites.");
    if (lease.status === "ended") throw fail(409, `This lease ended on ${dayWords(lease.endDate)}.`);
    const room = lease.offices.find((o) => o.officeId === Number(officeId));
    if (!room) throw fail(404, "That room isn't in this lease.");
    return { lease, room };
  }

  /**
   * Takes a room off a lease after a last day (today unless given): its assignment ends then, the
   * lease goes on with the rest, and it is kept among the lease's changes. Not the lease's last room (end
   * the lease instead). Returns { lease, change }. rentNoted false leaves the rent off the change.
   */
  function removeOffice(id, officeId, { lastDay = null, note = null, scope = null, by = null, rentNoted = true } = {}) {
    const { lease, room } = roomOf(id, officeId, scope);
    const last = lastDay ? dateInput(lastDay, "last day") : today();
    if (last < room.startDate) throw fail(400, `${room.name} joins the lease on ${dayWords(room.startDate)}; its last day can't be before that. To take off a room added by mistake, untick it when editing the lease.`);
    if (lease.endDate && last >= lease.endDate) throw fail(400, `The lease ends on ${dayWords(lease.endDate)}: ${room.name} leaves with it then.`);
    if (lease.rentModeLatest !== "fixed" && !lease.offices.some((o) => o.officeId !== room.officeId && (!o.endDate || o.endDate > last))) {
      throw fail(409, `${room.name} is the last room in this lease. Give the lease an end date instead.`);
    }
    const from = shiftDay(last, 1);
    let change;
    db.transaction(() => {
      const before = monthlyAt(id, from);
      facilities.updateAssignment(room.assignmentId, { endDate: last }, { by });
      change = noteChange(id, { kind: "room_removed", effectiveDate: from, summary: `Removed ${roomWords(room)}; its last day is ${dayWords(last)}`, before: rentNoted ? before : null, after: rentNoted ? monthlyAt(id, from) : null, note, by });
    });
    return { lease: get(id), change };
  }

  /**
   * The company moves from one of a lease's rooms to another from a date (today unless given): the
   * first ends the day before, the other joins then to the lease's end, as one change. Returns { lease, change }.
   */
  function moveOffice(id, fromOfficeId, toOfficeId, { effectiveDate = null, sharePct = undefined, note = null, scope = null, by = null } = {}) {
    const { lease, room } = roomOf(id, fromOfficeId, scope);
    const from = effectiveInput(effectiveDate, lease, "date of the move");
    if (from <= room.startDate) throw fail(400, `${room.name} joins the lease on ${dayWords(room.startDate)}; the move must be after that.`);
    if (room.endDate && from > room.endDate) throw fail(400, `${room.name} leaves the lease after ${dayWords(room.endDate)}; the move must be by then.`);
    if (lease.offices.some((o) => o.officeId === Number(toOfficeId))) throw fail(409, "That room is in this lease already.");
    let change;
    db.transaction(() => {
      const before = monthlyAt(id, from);
      facilities.updateAssignment(room.assignmentId, { endDate: shiftDay(from, -1) }, { by });
      let made;
      try {
        made = assignNamed(Number(toOfficeId), { companyId: lease.companyId, startDate: from, endDate: lease.endDate, sharePct }, { scope, by });
      } catch (error) {
        if (error.status === 409 && /overlaps/.test(error.message)) error.message += ` It would be in the lease from ${dayWords(from)}${lease.endDate ? ` to ${dayWords(lease.endDate)}` : ""}: choose a date when it is free.`;
        throw error;
      }
      raw.prepare("UPDATE office_assignments SET lease_id = ? WHERE id = ?").run(id, made.assignment.id);
      const to = roomWords({ name: made.office.name, floorName: made.office.floorName, sharePct: made.assignment.sharePct });
      change = noteChange(id, { kind: "room_moved", effectiveDate: from, summary: `Moved from ${roomWords(room)} to ${to}`, before, after: monthlyAt(id, from), note, by });
    });
    return { lease: get(id), change };
  }

  /**
   * Sets a lease's rent from a day on, as a MOD gives it, leaving the days before as they were:
   * { effectiveDate, mode, modId, commencementDate }. mode "rooms" takes rooms [{ officeId, rate,
   * monthly, sharePct }]: each room's monthly rent that day, for the share of it the lease has
   * (a room not named keeps the rent the lease gives it); "flat" takes flatMonthly, one rent for
   * the lease. With no mode the rent carries on from what it is the day before, which is for
   * commencementDate: it moves the commencement date from that day, so the yearly increases
   * follow the new one from the rent as it is. A later MOD takes effect after an earlier one.
   * Kept as one change, from the rent that day before it (`was`, when the MOD changed the
   * rooms that day too: the rent before those). Returns { lease, change }.
   */
  function setRent(id, input = {}, { scope = null, by = null, note = null, was: wasBefore = undefined } = {}) {
    const existing = get(id, { scope });
    if (!existing) throw fail(404, "No such lease, or not at your sites.");
    const r = rowOf(id);
    const day = dateInput(input.effectiveDate, "date the rent takes effect");
    if (day <= existing.startDate) throw fail(400, `The lease starts on ${dayWords(existing.startDate)}: a MOD's rent takes effect after that.`);
    if (existing.endDate && day > existing.endDate) throw fail(400, `The lease ends on ${dayWords(existing.endDate)}; its rent can't change after that.`);
    const steps = rentSteps.of(r.id);
    const last = steps[steps.length - 1];
    if (last && day <= last.effectiveDate) throw fail(409, `${last.modNumber ? `MOD ${last.modNumber}` : "A MOD"} set this lease's rent from ${dayWords(last.effectiveDate)}: a later one takes effect after that day.`);
    const moves = input.commencementDate ? dateInput(input.commencementDate, "commencement date") : null;
    if (moves && existing.endDate && moves > existing.endDate) throw fail(400, "The commencement date is after the end date.");
    const before = rentSteps.termsOn(r, shiftDay(day, -1), steps);
    const held = new Map(officesOf(r).filter((o) => !o.endDate || o.endDate >= day).map((o) => [o.officeId, o]));
    let mode = input.mode ?? null;
    let flat = null;
    let rooms = [];
    if (mode === null) {
      if (!moves) throw fail(400, "Say what the rent is from that day: each room's, or one flat rent.");
      mode = before.terms.rent_mode === "fixed" ? "flat" : "rooms";
      if (mode === "flat") flat = rentSteps.flatOn(before);
      else rooms = [...held.values()].map((o) => { const cost = rentSteps.roomOn(before, o); return { office: o, rate: cost.rate, monthly: cost.monthly, sharePct: o.sharePct }; });
    } else if (!STEP_MODES.includes(mode)) {
      throw fail(400, "A MOD sets each room's rent, or one flat rent for the lease.");
    } else if (mode === "flat") {
      flat = amountInput(input.flatMonthly, "flat monthly rent");
    } else {
      rooms = (Array.isArray(input.rooms) ? input.rooms : []).map((x) => {
        const office = held.get(Number(x?.officeId));
        if (!office) throw fail(409, "A room the MOD prices isn't in the lease then.");
        return { office, rate: amountInput(x.rate, "rate", { max: 100000, places: 4 }), monthly: amountInput(x.monthly, `monthly rent of ${office.name}`), sharePct: x.sharePct ?? office.sharePct };
      });
    }
    if (mode === "flat" && flat === null) throw fail(400, "Give the flat monthly rent.");
    if (mode === "rooms" && !rooms.length) throw fail(400, "Give each room's monthly rent.");
    const unpriced = rooms.find((x) => x.monthly === null);
    if (unpriced) throw fail(409, `${unpriced.office.name} has no size or no rate, so its rent can't be worked out.`);
    let change;
    db.transaction(() => {
      const was = wasBefore === undefined ? monthlyAt(id, day) : wasBefore;
      const stepId = Number(raw.prepare("INSERT INTO lease_rent_steps (lease_id, mod_id, effective_date, mode, flat_monthly, commencement_date, prior_commencement, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(r.id, input.modId ? Number(input.modId) : null, day, mode, flat, moves, moves ? r.commencement_date || null : null, by, now()).lastInsertRowid);
      const put = raw.prepare("INSERT OR REPLACE INTO lease_rent_step_rooms (step_id, office_id, rate, monthly, share_pct) VALUES (?, ?, ?, ?, ?)");
      for (const x of rooms) put.run(stepId, x.office.officeId, x.rate, x.monthly, x.sharePct);
      if (moves) raw.prepare("UPDATE leases SET commencement_date = ? WHERE id = ?").run(moves === r.start_date ? null : moves, r.id);
      const rent = input.mode ? (mode === "flat" ? `Rent from ${dayWords(day)}: ${dollars(flat)} a month for the lease` : `Rent from ${dayWords(day)}: ${rooms.map((x) => `${x.office.name} ${dollars(x.monthly)}`).join(", ")} a month`) : null;
      const commences = moves ? `Commences: ${dayWords(existing.commencementDate)}, now ${dayWords(moves)}${rent ? "" : "; the yearly increases follow it from the rent as it is"}` : null;
      change = noteChange(id, { kind: "rent", effectiveDate: day, summary: [rent, commences].filter(Boolean).join("; "), before: was, after: monthlyAt(id, day), note, by });
    });
    return { lease: get(id), change };
  }

  /**
   * Keeps a file (from readDocument) with a lease: kind is agreement, amendment or supporting.
   * A MOD's signed copy says which MOD (modId) and which copy (modStage: partial, executed).
   */
  function addDocument(leaseId, file, { kind, description, modId = null, modStage = null } = {}, { by = null } = {}) {
    if (!DOCUMENT_KINDS.includes(kind)) throw fail(400, "Say what the document is: the agreement, a mod or amendment, or a supporting document.");
    let id;
    db.transaction(() => {
      const stored = files.save(file, { by });
      id = Number(raw.prepare("INSERT INTO lease_documents (lease_id, file_id, kind, description, mod_id, mod_stage, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(leaseId, stored.id, kind, text(description, 200), modId, modStage, by, now()).lastInsertRowid);
    });
    return documentsOf(leaseId).find((d) => d.id === id);
  }

  /** A document (no contents) by its id, for the lease it belongs to. */
  function getDocument(id) {
    const r = raw.prepare("SELECT lease_id FROM lease_documents WHERE id = ?").get(Number(id));
    return r ? documentsOf(r.lease_id).find((d) => d.id === Number(id)) : null;
  }

  /** Removes a document. Not a MOD's fully executed copy: that stays with the lease. */
  function removeDocument(id) {
    const held = raw.prepare("SELECT d.mod_stage, m.number FROM lease_documents d LEFT JOIN mods m ON m.id = d.mod_id WHERE d.id = ?").get(Number(id));
    if (held?.mod_stage === "executed" && held.number) throw fail(409, `This is the fully executed copy of MOD ${held.number}: it stays with the lease.`);
    raw.prepare("DELETE FROM lease_documents WHERE id = ?").run(Number(id));
  }

  /** A document's file with its contents, and its lease, by the file's ref. Only a lease's documents are found this way. */
  function documentFile(ref) {
    if (typeof ref !== "string" || ref.length > 64) return null;
    return raw.prepare("SELECT d.lease_id AS leaseId, f.name, f.type, f.data FROM lease_documents d JOIN stored_files f ON f.id = d.file_id WHERE f.ref = ?").get(ref) || null;
  }

  /** Deletes a lease entered by mistake, with its office assignments; one that has been invoiced stays (end it instead). */
  function remove(id, { scope = null } = {}) {
    const existing = get(id, { scope });
    if (!existing) throw fail(404, "No such lease, or not at your sites.");
    if (existing.invoiced.length) throw fail(409, `This lease has been invoiced (${existing.invoiced.map(periodName).join(", ")}); give it an end date instead, so its history stays.`);
    if (raw.prepare("SELECT 1 FROM mods WHERE lease_id = ?").get(existing.id)) throw fail(409, "This lease has MODs. Delete them first, or give the lease an end date instead.");
    db.transaction(() => {
      raw.prepare("DELETE FROM office_assignments WHERE lease_id = ?").run(id);
      raw.prepare("DELETE FROM leases WHERE id = ?").run(id);
    });
    return existing;
  }

  /**
   * After an assignment changed outside a lease (Rooms, a company's page): a lease of one office
   * follows its dates; one whose last assignment went is removed, unless it has been invoiced or
   * holds documents.
   */
  function syncAfterAssignment(assignmentId, leaseId) {
    const lease = raw.prepare("SELECT * FROM leases WHERE id = ?").get(leaseId);
    if (!lease) return;
    const left = raw.prepare("SELECT * FROM office_assignments WHERE lease_id = ?").all(leaseId);
    if (!left.length) {
      const invoiced = raw.prepare("SELECT 1 FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.lease_id = ? AND i.status <> 'void'").get(leaseId);
      if (!invoiced && lease.rent_mode !== "fixed" && !documentsOf(leaseId).length) raw.prepare("DELETE FROM leases WHERE id = ?").run(leaseId);
      return;
    }
    if (left.length === 1) {
      raw.prepare("UPDATE leases SET start_date = ?, end_date = ?, updated_at = ? WHERE id = ?").run(left[0].start_date, left[0].end_date, now(), leaseId);
      return;
    }
    // The one room still in it (the others left by a change): the lease ends when it does.
    const a = left.find((x) => x.id === Number(assignmentId));
    if (a && left.every((x) => x.id === a.id || (x.end_date && x.end_date <= (a.end_date || "9999-12-31")))) {
      raw.prepare("UPDATE leases SET end_date = ?, updated_at = ? WHERE id = ?").run(a.end_date, now(), leaseId);
    }
  }

  /** Refuses an office leaving a fixed-rent lease on its own: that rent can't be split. */
  function mayLeave(leaseId) {
    const lease = raw.prepare("SELECT * FROM leases WHERE id = ?").get(leaseId);
    if (lease?.rent_mode === "fixed") throw fail(409, `This office is in ${lease.company_name}'s lease${lease.reference ? ` ${lease.reference}` : ""}, which has a fixed rent; change its offices and dates on the lease (Facilities > Leases).`);
  }

  /**
   * An office's assignment leaves its lease of several for a lease of its own (rent from the rates),
   * keeping the rates and yearly increase it had, counted from the same day. The months the lease
   * it leaves has invoiced had this office's rent in them: the new lease is told so
   * (lease_covered_periods), and isn't billed for them again while those invoices stand.
   */
  function leave(assignmentId, { by = null } = {}) {
    db.transaction(() => {
      const had = raw.prepare("SELECT l.* FROM office_assignments a JOIN leases l ON l.id = a.lease_id WHERE a.id = ?").get(Number(assignmentId));
      raw.prepare("UPDATE office_assignments SET lease_id = NULL WHERE id = ?").run(Number(assignmentId));
      adoptAssignments({ by });
      if (!had) return;
      const own = raw.prepare("SELECT lease_id FROM office_assignments WHERE id = ?").get(Number(assignmentId)).lease_id;
      const commences = commencementOf(had);
      raw.prepare("UPDATE leases SET escalation_pct = ?, commencement_date = CASE WHEN start_date = ? THEN NULL ELSE ? END WHERE id = ?").run(had.escalation_pct, commences, commences, own);
      raw.prepare(`INSERT OR REPLACE INTO lease_class_rates (lease_id, class_key, rate, updated_at)
        SELECT ?, class_key, rate, updated_at FROM lease_class_rates WHERE lease_id = ?`).run(own, had.id);
      // What the lease it leaves has invoiced, and what that lease was itself told when it was made this way.
      raw.prepare(`INSERT OR IGNORE INTO lease_covered_periods (lease_id, period, by_lease_id)
        SELECT DISTINCT ?, l.period, l.lease_id FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.lease_id = ? AND l.period IS NOT NULL AND i.status <> 'void'`).run(own, had.id);
      raw.prepare("INSERT OR IGNORE INTO lease_covered_periods (lease_id, period, by_lease_id) SELECT ?, period, by_lease_id FROM lease_covered_periods WHERE lease_id = ?").run(own, had.id);
    });
  }

  /** The lease an assignment belongs to, and how many offices it has. */
  function leaseOfAssignment(assignmentId) {
    const r = raw.prepare("SELECT a.lease_id, (SELECT count(*) FROM office_assignments x WHERE x.lease_id = a.lease_id) AS n FROM office_assignments a WHERE a.id = ?").get(Number(assignmentId));
    return r ? { leaseId: r.lease_id, offices: r.n } : null;
  }

  // --- notice -------------------------------------------------------------------------------------

  /**
   * Keeps the notice a tenant gave for this term: the day they gave it, and whether they are
   * renewing or leaving (null: they haven't said which). Only a lease with an end date and a
   * notice period has a notice to give.
   */
  function recordNotice(id, { date, intent = null } = {}, { scope = null, by = null } = {}) {
    const existing = get(id, { scope });
    if (!existing) throw fail(404, "No such lease, or not at your sites.");
    if (!existing.notice) throw fail(409, existing.endDate ? "This lease needs no notice." : "A lease with no end date has no notice to give.");
    const day = dateInput(date, "day they gave notice");
    if (day > today()) throw fail(400, "The day they gave notice can't be in the future.");
    const which = intent === null || intent === undefined || intent === "" ? null : String(intent);
    if (which !== null && !INTENTS.includes(which)) throw fail(400, "Say whether they are renewing or leaving, or leave it open.");
    raw.prepare("UPDATE leases SET notice_date = ?, notice_intent = ?, notice_by = ?, notice_at = ? WHERE id = ?").run(day, which, by, now(), id);
    return get(id);
  }

  /** Takes back the notice recorded for this term (recorded by mistake). */
  function clearNotice(id, { scope = null } = {}) {
    const existing = get(id, { scope });
    if (!existing) throw fail(404, "No such lease, or not at your sites.");
    if (!existing.notice?.received) throw fail(409, "No notice is recorded for this lease.");
    raw.prepare("UPDATE leases SET notice_date = NULL, notice_intent = NULL, notice_by = NULL, notice_at = NULL WHERE id = ?").run(id);
    return get(id);
  }

  /**
   * Leases whose notice date is near or has passed with no notice given, soonest first, at the
   * caller's sites. activeOnly: without those of a company marked inactive (it has left), as
   * the dashboard lists them.
   */
  function noticesDue({ scope = null, activeOnly = false } = {}) {
    return list({ scope }).filter((l) => l.notice && ["due", "past"].includes(l.notice.state) && (!activeOnly || l.companyActive)).sort((a, b) => a.notice.deadline.localeCompare(b.notice.deadline));
  }

  /** Records that a notice email of a kind went out for a lease's term. */
  function markNoticeSent(id, kind, endDate, recipients) {
    raw.prepare("INSERT OR REPLACE INTO lease_notices_sent (lease_id, kind, end_date, sent_at, recipients) VALUES (?, ?, ?, ?, ?)").run(Number(id), kind, endDate, now(), recipients);
  }

  // --- rent ------------------------------------------------------------------------------------------

  /**
   * A lease's rent for a month: null when it doesn't cover any of it, else the amount (for the
   * days it covers, when only part), the full monthly rent it comes from, and the words for it.
   */
  function rentFor(leaseId, period) {
    const r = raw.prepare(`${LEASE_SELECT} WHERE l.id = ?`).get(Number(leaseId));
    if (!r) return null;
    const { first, last, days } = monthBounds(periodInput(period));
    const from = r.start_date > first ? r.start_date : first;
    const to = r.end_date && r.end_date < last ? r.end_date : last;
    if (from > to) return null;
    const all = officesOf(r);
    // Each room for the days of the month it is in the lease (a change may have added or removed it part-way).
    const rooms = all.map((o) => ({ o, from: o.startDate > from ? o.startDate : from, to: o.endDate && o.endDate < to ? o.endDate : to })).filter((x) => x.from <= x.to);
    const covered = dayNumber(to) - dayNumber(from) + 1;
    const part = covered < days;
    const problem = { leaseId: r.id, period, amount: null, problem: r.rent_mode === "fixed" ? "it has no monthly rent" : "an office has no size or no rate (and no fixed monthly rent)" };
    // Named with its days when they aren't the lease's: "305 (from Dec 15)".
    const nameOf = ({ o, from: a, to: b }) => {
      const days_ = [a > from ? `from ${dayWords(a, { year: false })}` : null, b < to ? `to ${dayWords(b, { year: false })}` : null].filter(Boolean).join(" ");
      return `${o.name}${[o.sharePct < 100 ? `${o.sharePct}% share` : null, days_ || null].filter(Boolean).map((x) => ` (${x})`).join("")}`;
    };
    const where = rooms.length ? `: ${rooms.map(nameOf).join(", ")}${[...new Set(rooms.map((x) => x.o.siteName))].length === 1 ? ` (${rooms[0].o.siteName})` : ""}` : "";
    // The days it covers in spans: one, unless a MOD's rent takes effect part-way through them.
    const steps = rentSteps.of(r.id);
    const cuts = steps.map((s) => s.effectiveDate).filter((d) => d > from && d <= to);
    const starts = [from, ...cuts];
    let full = null;
    let total = 0;
    let any = false;
    for (let i = 0; i < starts.length; i += 1) {
      const a = starts[i];
      const b = i + 1 < starts.length ? shiftDay(starts[i + 1], -1) : to;
      const t = rentSteps.termsOn(r, a, steps);
      const span = dayNumber(b) - dayNumber(a) + 1;
      const inside = all.map((o) => ({ o, from: o.startDate > a ? o.startDate : a, to: o.endDate && o.endDate < b ? o.endDate : b })).filter((x) => x.from <= x.to);
      if (t.terms.rent_mode === "fixed" || !inside.some((x) => x.from !== a || x.to !== b)) {
        // Every room in for the whole span (or a fixed rent): the month's rent, for the days of the span.
        if (t.terms.rent_mode !== "fixed" && all.length && !inside.length) { full = 0; continue; }
        full = monthlyOn(r, inside.map((x) => x.o), a, t);
        if (full === null) return problem;
        total += span === days ? full : (full * span) / days;
      } else {
        const each = inside.map((x) => ({ ...x, monthly: rentSteps.roomOn(t, x.o).monthly, days: dayNumber(x.to) - dayNumber(x.from) + 1 }));
        if (each.some((x) => x.monthly === null)) return problem;
        total += each.reduce((sum, x) => sum + (x.monthly * x.days) / days, 0);
        // The full monthly rent as the span ends.
        full = money(each.filter((x) => x.to === b).reduce((sum, x) => sum + x.monthly, 0));
      }
      any = true;
    }
    if (!any) return null;
    const amount = money(total);
    return {
      leaseId: r.id,
      period,
      amount,
      monthly: full,
      days: covered,
      daysInMonth: days,
      description: `Rent, ${periodName(period)}${where}${r.reference ? `, lease ${r.reference}` : ""}${part ? ` (${covered} of ${days} days)` : ""}${cuts.length ? ` (new rent from ${cuts.map((d) => dayWords(d, { year: false })).join(", ")})` : ""}`
    };
  }

  /** The leases covering any of a month, for the caller's sites. */
  function coveringMonth(period, { scope = null } = {}) {
    const { first, last } = monthBounds(periodInput(period));
    const ids = raw.prepare("SELECT id FROM leases WHERE start_date <= ? AND (end_date IS NULL OR end_date >= ?)").all(last, first).map((r) => r.id);
    return ids.map((id) => get(id, { scope })).filter(Boolean);
  }

  /**
   * Leases ending (or that ended) within `days` of today, at the caller's sites, for the
   * dashboard. Not those of a company marked inactive: it has left, and there is nothing to
   * chase. (Its leases stay on the Leases page.)
   */
  function endingSoon({ scope = null, days = ENDING_DAYS } = {}) {
    const day = today();
    return list({ scope }).filter((l) => l.companyActive && l.endDate && dayNumber(l.endDate) - dayNumber(day) <= days && dayNumber(l.endDate) >= dayNumber(day) - 30)
      .sort((a, b) => a.endDate.localeCompare(b.endDate));
  }

  return { adoptAssignments, list, get, create, update, addOffices, removeOffice, moveOffice, changesOf, monthlyAt, modeOn, setRent, quote, noteChange, remove, recordNotice, clearNotice, noticesDue, markNoticeSent, addDocument, getDocument, removeDocument, documentFile, syncAfterAssignment, mayLeave, leave, leaseOfAssignment, rentFor, coveringMonth, endingSoon, today };
}

module.exports = { createLeases, RENT_MODES, CHANGE_KINDS, QUOTE_BASES, dayWords, shiftDay, periodInput, monthBounds, periodName, money, dateInput, amountInput, text, fail };

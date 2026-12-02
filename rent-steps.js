/**
 * Rent steps: the rent a MOD gives a lease from a date (lease_rent_steps). A lease's own terms
 * (rent from the rates or one fixed amount, each room's rate at its start, its commencement)
 * say what its rent is from its start; a step says what it is from a later day, leaving the
 * days before as they were: one flat rent for the lease, or a monthly rent for each room, as
 * the MOD gave them on that day. Yearly increases carry on from those figures: the increases
 * the lease had already had by the step's day are in them, so only later ones are added. A step
 * can also move the commencement date, which the increases then follow from that day on.
 *
 * Everything that works out rent asks termsOn for the terms in force on the day in question, so
 * a lease with no steps is worked out exactly as it always was.
 */
const { commencementOf, yearsBetween, increasesOn, factorAfter, escalate, roundMoney } = require("./rent-terms");

const STEP_MODES = ["rooms", "flat"];
const rate4 = (n) => Math.round(n * 10000) / 10000;

function createRentSteps(raw) {
  const stepRows = raw.prepare(`SELECT s.id, s.lease_id, s.mod_id, s.effective_date, s.mode, s.flat_monthly, s.commencement_date, s.prior_commencement, s.created_by, s.created_at, m.number AS mod_number
    FROM lease_rent_steps s LEFT JOIN mods m ON m.id = s.mod_id WHERE s.lease_id = ? ORDER BY s.effective_date, s.id`);
  const roomRows = raw.prepare("SELECT office_id, rate, monthly, share_pct FROM lease_rent_step_rooms WHERE step_id = ?");

  /** A lease's steps, oldest first, each with its rooms' figures by office id. */
  function of(leaseId) {
    return stepRows.all(Number(leaseId)).map((s) => ({
      id: s.id, leaseId: s.lease_id, modId: s.mod_id || null, modNumber: s.mod_number || null, effectiveDate: s.effective_date, mode: s.mode,
      flatMonthly: s.flat_monthly ?? null,
      // Set when this step moved the commencement date: what it became, and what it was (null: the lease's start).
      commencementDate: s.commencement_date || null, priorCommencement: s.prior_commencement || null,
      rooms: new Map(roomRows.all(s.id).map((r) => [r.office_id, { rate: r.rate ?? null, monthly: r.monthly, sharePct: r.share_pct ?? 100 }])),
      by: s.created_by || null, at: s.created_at
    }));
  }

  /**
   * The terms a lease's rent follows on `date`: { terms, step, increases, up }. terms is the
   * lease's row as it reads that day (rent_mode, monthly_rent and commencement_date as the step
   * in force gives them); step is that step, or null for the lease's own terms; increases is
   * how many yearly increases the lease has had by then; up is how many of them come on top of
   * the figures in force (all of them for the lease's own, those since the step for a step's).
   */
  function termsOn(lease, date, steps = of(lease.id)) {
    let step = null;
    for (const s of steps) {
      if (s.effectiveDate > date) break;
      step = s;
    }
    const moved = steps.filter((s) => s.commencementDate);
    const last = moved.filter((s) => s.effectiveDate <= date).pop();
    const commences = last ? last.commencementDate : moved.length ? moved[0].priorCommencement || lease.start_date : commencementOf(lease);
    const terms = { ...lease, commencement_date: commences };
    if (step) {
      terms.rent_mode = step.mode === "flat" ? "fixed" : "rates";
      terms.monthly_rent = step.mode === "flat" ? step.flatMonthly : null;
    }
    const increases = increasesOn(terms, date);
    const before = step ? Math.min(increases, yearsBetween(commences, step.effectiveDate)) : 0;
    return { terms, step, increases, up: increases - before };
  }

  /**
   * What a room costs under those terms: { rate, monthly, set }. `room` has what its lease
   * gives it at the start ({ officeId, rate, monthly, sharePct }: the rate a square foot and
   * the monthly rent for the lease's share of it); a step's own figure for the room wins (set),
   * for the share it was given for. Null where it can't be worked out.
   */
  function roomOn(t, room) {
    const own = t.step && t.step.mode === "rooms" ? t.step.rooms.get(room.officeId) : null;
    if (own) {
      const share = room.sharePct ?? 100;
      const base = own.sharePct === share ? own.monthly : roundMoney((own.monthly * share) / own.sharePct);
      return { rate: own.rate === null ? null : rate4(own.rate * factorAfter(t.terms, t.up)), monthly: escalate(base, t.terms, t.up), baseRate: own.rate, baseMonthly: base, set: true };
    }
    return {
      rate: room.rate === null || room.rate === undefined ? null : rate4(room.rate * factorAfter(t.terms, t.increases)),
      monthly: room.monthly === null || room.monthly === undefined ? null : escalate(room.monthly, t.terms, t.increases),
      baseRate: room.rate ?? null, baseMonthly: room.monthly ?? null, set: false
    };
  }

  /** The one rent of a lease whose terms that day are a fixed amount; null when it has none. */
  const flatOn = (t) => (t.terms.monthly_rent === null || t.terms.monthly_rent === undefined ? null : escalate(t.terms.monthly_rent, t.terms, t.up));

  return { of, termsOn, roomOn, flatOn };
}

module.exports = { createRentSteps, STEP_MODES };

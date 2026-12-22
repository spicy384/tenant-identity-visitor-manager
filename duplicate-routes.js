/**
 * Visitors who are, or become, people in the directory (duplicates.js): the possible duplicates,
 * merging a visitor into a person, moving one to People, and separating them again.
 *
 * For accounts that change both visitors and the directory: administrators and managers, and any
 * custom role that has both. What they compare and see is what the field access grid lets them,
 * at the sites they are limited to.
 */
const express = require("express");
const { identityChanges, PERSON_IDENTITY } = require("./audit-detail");

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

const positiveInt = (value) => {
  const n = Number(Array.isArray(value) ? value[0] : value);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// What of an existing person merging a visitor in may fill in. Not their name: that is who
// Security validated, and is changed on their record.
const FILLS = ["email", "workPhone", "mobile", "jobTitle", "notes", "active"];

function createDuplicateRoutes({ access, duplicates, directory, visitors, clearance, badges, writePlan, auditFrom, transaction }) {
  const router = express.Router();

  const both = (req, res, next) => (access.canEditDirectory(req.ctx) && access.canEditVisitors(req.ctx)
    ? next() : res.status(403).json({ error: "This needs an account that changes both visitors and the directory." }));
  const staffName = (req) => req.user?.displayName || req.user?.username || null;
  const fullName = (r) => `${r.firstName} ${r.lastName}`;
  const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  /** The fields the caller sees of each: { visitor: Set, person: Set, can } (can: what may be compared). */
  function sees(ctx) {
    const visitor = new Set(access.fieldsFor(ctx, "visitor").map((f) => f.key));
    const person = new Set(access.fieldsFor(ctx, "person").map((f) => f.key));
    return { visitor, person, can: {
      email: visitor.has("email") && person.has("email"),
      visitorPhone: visitor.has("phone"), workPhone: person.has("workPhone"), mobile: person.has("mobile"),
      organization: visitor.has("organization") && person.has("company")
    } };
  }

  const pick = (record, keys, visible) => Object.fromEntries(keys.filter((k) => visible.has(k)).map((k) => [k, record[k] ?? null]));
  const visitorOut = (v, s) => ({ id: v.id, firstName: v.firstName, lastName: v.lastName, lastVisitAt: v.lastVisitAt ?? null, ...pick(v, ["organization", "email", "phone", "blocked"], s.visitor) });
  function peopleOut(ctx, people, s) {
    const held = access.canReadBadges(ctx) ? badges.heldByPeople([...new Set(people.map((p) => p.id))]) : null;
    return people.map((p) => ({ id: p.id, firstName: p.firstName, lastName: p.lastName, active: p.active, ...(s.person.has("company") ? { companyName: p.companyName } : {}),
      ...pick(p, ["preferredName", "jobTitle", "email", "workPhone", "mobile"], s.person), ...(held ? { heldBadges: held.get(p.id) || [] } : {}) }));
  }

  function pairsOut(ctx, pairs, s) {
    const people = peopleOut(ctx, pairs.map((p) => p.person), s);
    return pairs.map((p, i) => ({ visitor: visitorOut(p.visitor, s), person: people[i], signs: p.signs, strength: p.strength }));
  }

  // --- possible duplicates ----------------------------------------------------------------------

  router.get("/api/duplicates", both, (req, res) => {
    const s = sees(req.ctx);
    const { pairs, total } = duplicates.find({ sites: req.ctx.sites, can: s.can });
    res.json({ pairs: pairsOut(req.ctx, pairs, s), total, different: duplicates.saidDifferent({ sites: req.ctx.sites }).length });
  });

  /** The pairs staff said are different people. */
  router.get("/api/duplicates/different", both, (req, res) => {
    const s = sees(req.ctx);
    const list = duplicates.saidDifferent({ sites: req.ctx.sites });
    const people = peopleOut(req.ctx, list.map((r) => r.person), s);
    res.json({ pairs: list.map((r, i) => ({ visitor: visitorOut(r.visitor, s), person: people[i], by: r.by, at: r.at })) });
  });

  router.post("/api/duplicates/different", both, (req, res) => {
    const { visitor, person } = duplicates.sayDifferent(positiveInt(req.body?.visitorId), positiveInt(req.body?.personId), { sites: req.ctx.sites, by: staffName(req) });
    auditFrom(req, "duplicate.different", fullName(visitor), `visitor #${visitor.id} is not ${fullName(person)}, ${person.companyName} (person #${person.id})`);
    res.json({ ok: true });
  });

  router.delete("/api/duplicates/different/:visitorId/:personId", both, (req, res) => {
    const { visitor, person } = duplicates.unsayDifferent(positiveInt(req.params.visitorId), positiveInt(req.params.personId), { sites: req.ctx.sites });
    auditFrom(req, "duplicate.undecided", fullName(visitor), `visitor #${visitor.id} may be ${fullName(person)}, ${person.companyName} (person #${person.id}) after all`);
    res.json({ ok: true });
  });

  // --- moving a visitor to People, or merging them into someone there ------------------------------

  /** Events at sites the caller doesn't see are counted, not named. */
  function planOut(ctx, p) {
    const events = p.events.filter((e) => access.siteVisible(ctx, e.siteId));
    return {
      blockers: p.blockers,
      visits: p.visits,
      reservedCount: p.reserved.length,
      reserved: access.canReadBadges(ctx) ? p.reserved : undefined,
      events: events.map((e) => ({ id: e.id, title: e.title, date: e.date })),
      eventsElsewhere: p.events.length - events.length,
      clearance: p.clearance,
      requestWaiting: p.requestWaiting
    };
  }

  /** What moving would do, and who in People they may be already. ?personId=: merging into that person. */
  router.get("/api/visitors/:id/to-person", both, (req, res) => {
    const id = positiveInt(req.params.id);
    const p = duplicates.plan(id, { personId: positiveInt(req.query.personId), sites: req.ctx.sites, security: access.isSecurity(req.ctx) });
    const s = sees(req.ctx);
    const matches = p.person || p.visitor.personId ? [] : pairsOut(req.ctx, duplicates.matchesFor(id, { sites: req.ctx.sites, can: s.can }), s);
    res.json({ plan: planOut(req.ctx, p), matches: matches.map(({ person, signs, strength }) => ({ person, signs, strength })) });
  });

  /**
   * { person } moves the visitor to People as someone new; { personId, person } merges them into
   * someone there, `person` then holding only what to fill in (FILLS). All or nothing.
   */
  router.post("/api/visitors/:id/to-person", both, (req, res) => {
    const id = positiveInt(req.params.id);
    const body = req.body || {};
    const intoId = positiveInt(body.personId);
    if (body.personId && !intoId) throw fail(400, "Choose the person to merge into.");
    const sites = req.ctx.sites;
    const by = staffName(req);
    const visitor = duplicates.mustBeMovable(id, { sites });
    let filled = null;
    const done = transaction(() => {
      let person;
      if (intoId) {
        const before = directory.getPerson(intoId, { sites });
        if (!before) throw fail(404, "No such person.");
        const patch = Object.fromEntries(FILLS.filter((k) => body.person?.[k] !== undefined).map((k) => [k, body.person[k]]));
        person = before;
        if (Object.keys(patch).length) {
          person = directory.updatePerson(intoId, patch, writePlan(req.ctx, "person", patch, intoId));
          filled = [Object.keys(patch).join(", "), identityChanges(before, person, PERSON_IDENTITY)].filter(Boolean).join("; ");
        }
      } else {
        person = directory.createPerson(body.person || {}, writePlan(req.ctx, "person", body.person));
      }
      return duplicates.move(id, person.id, { sites, by, security: access.isSecurity(req.ctx), created: !intoId });
    });

    const { person } = done;
    if (!intoId) auditFrom(req, "person.add", fullName(person), `${person.companyName}; moved from Visitors`);
    else if (filled) auditFrom(req, "person.update", fullName(person), `${filled}; from the visitor merged into them`);
    const also = [
      `${count(done.visits, "visit")} kept under the visitor's record`,
      done.reserved.length ? `reserved badge${done.reserved.length === 1 ? "" : "s"} released: ${done.reserved.join(", ")}` : null,
      done.events.length ? `taken off ${count(done.events.length, "event")} to come: ${done.events.map((e) => `${e.title} (${e.date})`).join(", ")}` : null,
      done.clearance === "carry" ? "their validated clearance moved with them, by the Security role" : null,
      done.clearance === "ask" ? "their clearance was not carried over" : null
    ].filter(Boolean).join("; ");
    auditFrom(req, intoId ? "visitor.merge_person" : "visitor.move_person", fullName(visitor), `visitor #${id} ${intoId ? "merged into" : "is now"} ${fullName(person)}, ${person.companyName} (person #${person.id}); ${also}`);
    if (done.asked) auditFrom(req, "clearance.request", fullName(person), "person; asked for as they came from Visitors");
    res.json({
      ok: true,
      personId: person.id,
      clearance: done.clearance,
      // Waiting for Security to validate them, by this or from before.
      requested: clearance.hasOpen("person", person.id),
      // For Security, who carried a clearance over: the person's own badges it doesn't match.
      badges: done.clearance === "carry" ? badges.outOfStep([person.id]) : [],
      level: done.clearance === "carry" ? clearance.level(person.clearanceLevel) : null
    });
  });

  /** Undoes it: an ordinary visitor again. The person stays in People. */
  router.post("/api/visitors/:id/separate", both, (req, res) => {
    const id = positiveInt(req.params.id);
    const { visitor, person } = duplicates.separate(id, { sites: req.ctx.sites, by: staffName(req) });
    auditFrom(req, "visitor.separate", fullName(visitor), `visitor #${id} is a visitor again, no longer ${fullName(person)}, ${person.companyName} (person #${person.id}), who stays in People`);
    res.json({ ok: true });
  });

  return router;
}

module.exports = { createDuplicateRoutes };

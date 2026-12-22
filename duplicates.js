/**
 * Visitors who are, or become, people in the directory: finding the ones who are in both,
 * merging a visitor into a person, and moving a visitor to People as someone new.
 *
 * A visitor who becomes a person isn't deleted: the security log's visits belong to that record.
 * It is stamped with who they are in People (visitors.person_id) and from then on is a visitor no
 * more: not listed, not found at a kiosk, not to be checked in, given a badge, expected at an
 * event or validated. It can be separated again, which makes it an ordinary visitor.
 *
 * What a caller may see decides what is compared and shown: `can` names the fields they see on
 * both sides, `sites` the sites they are limited to.
 */
const { createNameMatcher } = require("./name-match");
const { normalizeName } = require("./names");
const { today } = require("./clearance");

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

// How alike two names must be to be offered: a nickname, a shortened name or one typo; not just
// the same last name, and not a first initial.
const SIMILAR = 0.88;
// How much each sign says, and from where a pair is called very likely or likely.
const WEIGHT = { email: 40, phone: 30, name: 30, similar: 15, company: 15 };
const VERY_LIKELY = 55;
const LIKELY = 30;

const COMPANY_WORDS = new Set(["inc", "incorporated", "llc", "ltd", "limited", "corp", "corporation", "co", "company", "lp", "llp", "plc", "the"]);
/** A company's name to compare by: without Inc, LLC and the like. */
const companyKey = (name) => normalizeName(name).split(" ").filter((w) => w && !COMPANY_WORDS.has(w)).join(" ");
/** A phone number to compare by: its last ten digits, or null when it is too short to say anything. */
function phoneKey(phone) {
  // Without an extension: "703-555-0100 x12".
  const digits = String(phone || "").replace(/(?:ext\.?|x|#)\s*\d+\s*$/i, "").replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-10) : null;
}
const emailKey = (email) => String(email || "").trim().toLowerCase() || null;

function groupBy(list, keysOf) {
  const out = new Map();
  for (const item of list) for (const key of new Set(keysOf(item).filter(Boolean))) out.set(key, [...(out.get(key) || []), item]);
  return out;
}

const fullName = (r) => `${r.firstName} ${r.lastName}`;
const SEES_ALL = { email: true, visitorPhone: true, workPhone: true, mobile: true, organization: true };

function createDuplicates({ db, directory, visitors, clearance, badges, now = Date.now }) {
  const raw = db.raw;

  // --- finding ------------------------------------------------------------------------------

  /**
   * The pairs among `visitorList` and `people` that look like one person, best first:
   * [{ visitor, person, signs: ["email", "phone", "name", "similar", "company"], strength }].
   */
  function compare(visitorList, people, can, everyVisitor = visitorList) {
    const matcher = createNameMatcher(people);
    const personPhones = (p) => [can.workPhone ? phoneKey(p.workPhone) : null, can.mobile ? phoneKey(p.mobile) : null];
    const byEmail = can.email ? groupBy(people, (p) => [emailKey(p.email)]) : new Map();
    const byPhone = can.visitorPhone ? groupBy(people, personPhones) : new Map();
    const visitorsByEmail = can.email ? groupBy(everyVisitor, (v) => [emailKey(v.email)]) : new Map();
    const visitorsByPhone = can.visitorPhone ? groupBy(everyVisitor, (v) => [phoneKey(v.phone)]) : new Map();
    const pairs = [];
    for (const visitor of visitorList) {
      const found = new Map();
      const add = (person, sign) => {
        if (!found.has(person.id)) found.set(person.id, { person, signs: new Set() });
        found.get(person.id).signs.add(sign);
      };
      // Loosely alike names, which on their own aren't offered, are enough beside a shared number.
      const alike = new Set();
      for (const m of matcher.match(fullName(visitor))) {
        alike.add(m.person.id);
        if (m.exact) add(m.person, "name");
        else if (!m.weak && m.score >= SIMILAR) add(m.person, "similar");
      }
      // An address or number several people (or visitors) have, such as an office's main line,
      // says nothing by itself: only beside a name that is alike.
      const contact = (sign, key, theirs, others) => {
        const list = theirs.get(key) || [];
        const shared = list.length > 1 || (others.get(key) || []).length > 1;
        for (const p of list) if (!shared || alike.has(p.id)) add(p, sign);
      };
      if (can.email && visitor.email) contact("email", emailKey(visitor.email), byEmail, visitorsByEmail);
      if (can.visitorPhone && phoneKey(visitor.phone)) contact("phone", phoneKey(visitor.phone), byPhone, visitorsByPhone);
      const own = can.organization ? companyKey(visitor.organization) : "";
      for (const { person, signs } of found.values()) {
        if (own && own === companyKey(person.companyName)) signs.add("company");
        const score = [...signs].reduce((n, s) => n + WEIGHT[s], 0);
        pairs.push({ visitor, person, signs: Object.keys(WEIGHT).filter((s) => signs.has(s)), score, strength: score >= VERY_LIKELY ? "very likely" : score >= LIKELY ? "likely" : "possible" });
      }
    }
    return pairs.sort((a, b) => b.score - a.score || a.visitor.lastName.localeCompare(b.visitor.lastName) || a.visitor.firstName.localeCompare(b.visitor.firstName) || a.visitor.id - b.visitor.id || a.person.id - b.person.id);
  }

  const pairKey = (visitorId, personId) => `${visitorId}:${personId}`;

  /**
   * Visitors who look like someone active in People, best first, leaving out the pairs staff said
   * are different people. Returns { pairs, total } (at most `limit` pairs).
   */
  function find({ sites = null, can = SEES_ALL, limit = 300 } = {}) {
    const said = new Set(raw.prepare("SELECT visitor_id, person_id FROM not_duplicates").all().map((r) => pairKey(r.visitor_id, r.person_id)));
    const pairs = compare(visitors.forMatching({ sites }), directory.forMatching({ sites }), can).filter((p) => !said.has(pairKey(p.visitor.id, p.person.id)));
    return { pairs: pairs.slice(0, limit), total: pairs.length };
  }

  /** Who in People one visitor may be already, those who have left (inactive) included. */
  function matchesFor(visitorId, { sites = null, can = SEES_ALL } = {}) {
    return compare(visitors.forMatching({ sites, id: visitorId }), directory.forMatching({ sites, includeInactive: true }), can, visitors.forMatching({ sites })).slice(0, 10);
  }

  /** The visitor and the person, as the caller sees them; refused when either isn't there. */
  function both(visitorId, personId, sites) {
    const visitor = visitors.get(visitorId, { sites });
    if (!visitor) throw fail(404, "No such visitor.");
    const person = directory.getPerson(personId, { sites });
    if (!person) throw fail(404, "No such person.");
    return { visitor, person };
  }

  /** Staff say these two are different people: they aren't offered again. */
  function sayDifferent(visitorId, personId, { sites = null, by = null } = {}) {
    const pair = both(visitorId, personId, sites);
    raw.prepare("INSERT INTO not_duplicates (visitor_id, person_id, said_by, said_at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET said_by = excluded.said_by, said_at = excluded.said_at")
      .run(pair.visitor.id, pair.person.id, by, now());
    return pair;
  }

  /** Takes that back: they may be offered again. */
  function unsayDifferent(visitorId, personId, { sites = null } = {}) {
    const pair = both(visitorId, personId, sites);
    if (!raw.prepare("DELETE FROM not_duplicates WHERE visitor_id = ? AND person_id = ?").run(pair.visitor.id, pair.person.id).changes) throw fail(404, "Those two aren't marked as different people.");
    return pair;
  }

  /** The pairs said to be different people, the latest first: [{ visitor, person, by, at }]. */
  function saidDifferent({ sites = null } = {}) {
    const byVisitor = new Map(visitors.forMatching({ sites }).map((v) => [v.id, v]));
    const byPerson = new Map(directory.forMatching({ sites, includeInactive: true }).map((p) => [p.id, p]));
    return raw.prepare("SELECT * FROM not_duplicates ORDER BY said_at DESC").all()
      .map((r) => ({ visitor: byVisitor.get(r.visitor_id), person: byPerson.get(r.person_id), by: r.said_by, at: r.said_at }))
      .filter((r) => r.visitor && r.person);
  }

  // --- moving -------------------------------------------------------------------------------

  /** Why a visitor can't be moved to People yet: [] when they can. */
  function blockers(visitor) {
    const name = fullName(visitor);
    if (visitor.personId) return [`${name} is in People already.`];
    const out = [];
    // Moving would let someone the building turned away back in, by another door.
    if (visitor.blocked) out.push(`${name} is blocked. Unblock them first, if they are to be let in.`);
    if (raw.prepare("SELECT 1 FROM visits WHERE visitor_id = ? AND checked_out_at IS NULL").get(visitor.id)) out.push(`${name} is still checked in. Check them out first.`);
    const held = badges.openForHolder("visitor", visitor.id);
    if (held.length) out.push(`${name} still has badge${held.length === 1 ? "" : "s"} ${held.join(", ")}. Take ${held.length === 1 ? "it" : "them"} back first.`);
    return out;
  }

  /** The events still to come (today's included) that a visitor is expected at and hasn't arrived for. */
  function eventsToCome(visitorId) {
    return raw.prepare(`SELECT e.id, e.title, e.date, e.site_id AS siteId, s.time_zone FROM event_guests g JOIN visitor_events e ON e.id = g.event_id JOIN sites s ON s.id = e.site_id
      WHERE g.visitor_id = ? AND g.visit_id IS NULL ORDER BY e.date`).all(visitorId)
      .filter((e) => e.date >= today(e.time_zone, now()))
      .map(({ time_zone: _, ...e }) => e);
  }

  /**
   * What happens to a visitor's clearance as they become `person` (null for someone new):
   * "carry": it goes with them. Only when the Security role does it, only a validation that
   *   counts today (a visitor's runs out, a person's doesn't), and never over anything Security
   *   has already decided about the person.
   * "ask": Security is asked to validate the person, as what the two records say differs.
   * "none": there is nothing to carry.
   */
  function clearancePlan(visitor, person, security) {
    if (!visitor.clearanceValidatedAt && !visitor.clearanceDebriefed) return "none";
    const decided = Boolean(person && (person.clearanceValidatedAt || person.clearanceDebriefed));
    const counts = Boolean(clearance.effectiveLevel({ kind: "visitor", clearanceLevelId: visitor.clearanceLevel, clearanceValidatedAt: visitor.clearanceValidatedAt }));
    if (security && !decided && counts && !visitor.clearanceDebriefed) return "carry";
    if (person?.clearanceValidatedAt && (person.clearanceLevel ?? null) === (visitor.clearanceLevel ?? null) && (!visitor.clearanceDebriefed || person.clearanceDebriefed)) return "none";
    // Checked, and found to have no clearance: a new record says no more than that by itself.
    if (!visitor.clearanceLevel && !visitor.clearanceDebriefed && !person?.clearanceValidatedAt) return "none";
    return "ask";
  }

  /**
   * What moving a visitor would do, for the page to say before it is done: { visitor, person,
   * blockers, visits, reserved, events, clearance, requestWaiting }.
   */
  function plan(visitorId, { personId = null, sites = null, security = false } = {}) {
    const visitor = visitors.get(visitorId, { sites });
    if (!visitor) throw fail(404, "No such visitor.");
    const person = personId ? directory.getPerson(personId, { sites }) : null;
    if (personId && !person) throw fail(404, "No such person.");
    return {
      visitor,
      person,
      blockers: blockers(visitor),
      visits: raw.prepare("SELECT count(*) AS n FROM visits WHERE visitor_id = ?").get(visitor.id).n,
      reserved: visitor.reservedBadges.map((b) => b.label),
      events: eventsToCome(visitor.id),
      clearance: clearancePlan(visitor, person, security),
      requestWaiting: clearance.hasOpen("visitor", visitor.id)
    };
  }

  /** Refuses, with the reasons, when a visitor can't be moved. */
  function mustBeMovable(visitorId, { sites = null } = {}) {
    const visitor = visitors.get(visitorId, { sites });
    if (!visitor) throw fail(404, "No such visitor.");
    const why = blockers(visitor);
    if (why.length) throw fail(409, why.join(" "));
    return visitor;
  }

  /**
   * Makes a visitor the person `personId`, who is in the directory already (created just before,
   * for someone new). Their visits stay with the visitor's record, which is a visitor no more.
   * `created`: the person was made for this. Returns the plan carried out, and whether Security
   * was asked to validate the person.
   */
  function move(visitorId, personId, { sites = null, by = null, security = false, created = false } = {}) {
    mustBeMovable(visitorId, { sites });
    const p = plan(visitorId, { personId, sites, security });
    const { visitor, person } = p;
    let asked = false;
    db.transaction(() => {
      raw.prepare("DELETE FROM visitor_reserved_badges WHERE visitor_id = ?").run(visitor.id);
      for (const e of p.events) raw.prepare("DELETE FROM event_guests WHERE event_id = ? AND visitor_id = ?").run(e.id, visitor.id);
      raw.prepare("DELETE FROM not_duplicates WHERE visitor_id = ?").run(visitor.id);
      if (p.clearance === "carry") {
        raw.prepare("UPDATE people SET clearance_level_id = ?, clearance_granted = ?, clearance_validated_at = ?, clearance_validated_by = ?, updated_at = ? WHERE id = ?")
          .run(visitor.clearanceLevel, visitor.clearanceGranted, visitor.clearanceValidatedAt, visitor.clearanceValidatedBy, now(), person.id);
      }
      // Whatever became of it, the visitor's own clearance is over: nobody looks after it here.
      raw.prepare(`UPDATE visitors SET person_id = ?, moved_at = ?, moved_by = ?, verified = 1, clearance_level_id = NULL, clearance_granted = NULL, clearance_validated_at = NULL,
        clearance_validated_by = NULL, clearance_debriefed = NULL, clearance_debriefed_by = NULL, updated_at = ? WHERE id = ?`).run(person.id, now(), by, now(), visitor.id);
      // Last, as it wipes digits held in memory, which a rollback wouldn't bring back.
      const waiting = clearance.requestsToPerson(visitor.id, person.id, by);
      if (p.clearance === "ask" && !waiting) {
        clearance.requestValidation({ kind: "person", id: person.id, by, note: noteFor(visitor, created) });
        asked = true;
      }
    });
    return { ...p, asked, person: directory.getPerson(person.id) };
  }

  /** What Security is told, asked to validate someone who was a visitor. Only Security reads it. */
  function noteFor(visitor, created) {
    const words = (s) => String(s ?? "").replace(/\d/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
    const day = (ms) => new Date(ms).toISOString().slice(0, 10);
    const had = visitor.clearanceDebriefed
      ? `debriefed on ${visitor.clearanceDebriefed}${visitor.clearanceLevelName ? `, left with ${visitor.clearanceLevelName}` : ""}`
      : `${visitor.clearanceLevelName || "no clearance"}, validated ${day(visitor.clearanceValidatedAt)}`;
    return `${created ? "Moved here from Visitors" : `Merged with the visitor ${words(fullName(visitor))}`}. The visitor record had: ${had}. It was not carried over.`;
  }

  /**
   * Undoes a move: the record is an ordinary visitor again, with its visits, and the two are noted
   * as different people. The person stays in People. What the move ended (reserved badges, events,
   * the clearance) doesn't come back.
   */
  function separate(visitorId, { sites = null, by = null } = {}) {
    const visitor = visitors.get(visitorId, { sites });
    if (!visitor) throw fail(404, "No such visitor.");
    if (!visitor.personId) throw fail(409, `${fullName(visitor)} is a visitor already.`);
    const person = directory.getPerson(visitor.personId);
    db.transaction(() => {
      raw.prepare("UPDATE visitors SET person_id = NULL, moved_at = NULL, moved_by = NULL, updated_at = ? WHERE id = ?").run(now(), visitor.id);
      raw.prepare("INSERT OR REPLACE INTO not_duplicates (visitor_id, person_id, said_by, said_at) VALUES (?, ?, ?, ?)").run(visitor.id, person.id, by, now());
    });
    return { visitor: visitors.get(visitor.id, { sites }), person };
  }

  /** The visitor records that are this person now, the latest moved first, as the caller sees them. */
  function recordsOf(personId, { sites = null } = {}) {
    return raw.prepare("SELECT id FROM visitors WHERE person_id = ? ORDER BY moved_at DESC, id DESC").all(Number(personId))
      .map((r) => visitors.get(r.id, { sites })).filter(Boolean);
  }

  return { find, matchesFor, sayDifferent, unsayDifferent, saidDifferent, plan, mustBeMovable, move, separate, recordsOf };
}

module.exports = { createDuplicates, phoneKey, companyKey };

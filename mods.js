/**
 * MODs: the formal modifications to a lease that Contracts issues. A MOD is written as a draft
 * by a Manager or Contracts, then sent for review: Operations and Contracts each approve it, and
 * Finance too when it changes the rent (unless Finance's review is turned off in Settings). A
 * change made during review clears the approvals of the others, who review it again; with every
 * approval it needs, it is approved.
 *
 * An approved MOD goes out as a PDF (mod-pdf.js), written from the document template kept here:
 * the heading, the lines around the MOD's wording, who signs for the landlord, a footer and a
 * logo. From there it is followed by stage: sent to the client, their signed copy back (partly
 * signed), and fully executed, each signed copy kept with the lease's documents. A fully
 * executed MOD is applied to its lease: its term, its rooms from their dates, its commencement
 * date, and its rent from the day the MOD gives (leases.setRent), each kept among the lease's
 * changes under the MOD's number. Until then a MOD changes nothing on its lease.
 *
 * A MOD is made of sections, added one at a time from section templates (Extend the term, Add
 * a room, Remove a room, Change the commencement date, Other, and any others staff make), so
 * one MOD can do several things: a renewal that also adds a room is those two sections. Each
 * template has a kind, which decides what the section asks for, and wording with places in
 * braces ({new end date}, {room}) that the lease and the section's answers fill in. A section
 * keeps the wording it was added with, so a template changed later leaves MODs already written
 * alone, and its finished wording can be written by hand instead.
 *
 * Pricing is its own block, apart from the sections: from a date, each room the lease will have
 * is priced as the lease gives it (with its yearly increases), at the rate table's rate, at a
 * rate for this tenant, or at a rate of its own; or the whole lease has one flat rent. The rent
 * line is written from it (the monthly rent the day before, and from that day), with wording
 * from a template of the kind "rent".
 *
 * What a draft says is worked out from the lease each time it is read (compose), so it follows
 * the lease while it is being written; once sent, what it said then is kept.
 */
const { fail, text, dateInput, amountInput, shiftDay, QUOTE_BASES } = require("./leases");
const { buildModPdf, readLogo, DEFAULT_DOCUMENT, DOCUMENT_PLACES, LIST_STYLES, ALIGNS, FACES } = require("./mod-pdf");
const { decodeFile } = require("./stored-files");

const SECTION_KINDS = ["term", "add_room", "remove_room", "commencement", "text"];
const KINDS = [...SECTION_KINDS, "rent"];
const KIND_NAMES = { term: "Extends the term", add_room: "Adds a room", remove_room: "Removes a room", commencement: "Changes the commencement date", text: "Other (wording only)", rent: "The rent line" };
const STATUSES = ["draft", "review", "approved"];
// Where a MOD stands: its status, and for an approved one how far its signing has got.
const STAGES = ["draft", "review", "approved", "sent", "partial", "executed"];
const COPY_STAGES = ["partial", "executed"];
// Who reviews a MOD: Operations and Contracts always, Finance when it changes the rent.
const PARTIES = ["operations", "contracts", "finance"];
const PARTY_NAMES = { operations: "Operations", contracts: "Contracts", finance: "Finance" };
const TAGS = ["renewal", "rate", "rooms", "other"];
const PRICING_MODES = ["rooms", "flat"];
// The places a template's wording can have, by kind; every kind has {company} and {lease} too.
const PLACES = {
  term: ["old end date", "new end date"],
  add_room: ["room", "floor", "size", "from date"],
  remove_room: ["room", "floor", "last day"],
  commencement: ["old commencement date", "new commencement date"],
  text: [],
  rent: ["old rent", "new rent", "escalation rate", "effective date"]
};
const COMMON_PLACES = ["company", "lease"];
const MAX_SECTIONS = 30;

const DEFAULT_TEMPLATES = [
  { name: "Extend the term", kind: "term", wording: "Update Clause 2. Term (A) expiration date from {old end date} to {new end date}." },
  { name: "Add a room", kind: "add_room", wording: "Update Clause 1. Demised Premises (A) to add Office {room}." },
  { name: "Remove a room", kind: "remove_room", wording: "Update Clause 1. Demised Premises (A) to remove Office {room}." },
  { name: "Change the commencement date", kind: "commencement", wording: "Update the Commencement Date from {old commencement date} to {new commencement date}." },
  { name: "Other", kind: "text", wording: "" },
  { name: "Rent, with the annual escalation", kind: "rent", wording: "Update Clause 3. Payments (B) from {old rent}/month to {new rent}/month to reflect the addition of the Annual Escalation Rate of {escalation rate}%. This rate will be effective as of {effective date}." },
  { name: "Rent, at a new rate", kind: "rent", wording: "Update Clause 3. Payments (B) from {old rent}/month to {new rent}/month. This rate will be effective as of {effective date}." }
];

const longDate = (d) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }) : null);
const shortDate = (d) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : null);
const usd = (n) => (n === null || n === undefined ? null : `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const sqft = (n) => (n === null || n === undefined ? null : `${Number(n).toLocaleString("en-US")} sq ft`);

/**
 * Wording with its places filled in: { text, unknown (places it names that this kind doesn't
 * have) }. A place with nothing to fill it yet shows as its name in brackets: "(new end date)".
 */
function fill(wording, values, known) {
  const unknown = [];
  const out = String(wording || "").replace(/\{([^{}]{1,40})\}/g, (whole, name) => {
    const key = name.trim().toLowerCase();
    if (!known.includes(key)) { unknown.push(key); return whole; }
    const value = values[key];
    return value === null || value === undefined || value === "" ? `(${key})` : String(value);
  });
  return { text: out.trim(), unknown };
}

function createMods({ db, leases, facilities, files, now = Date.now }) {
  const raw = db.raw;

  // --- section templates --------------------------------------------------------------------------

  const templateOut = (r) => r && {
    id: r.id, name: r.name, kind: r.kind, kindName: KIND_NAMES[r.kind], wording: r.wording || "", position: r.position,
    places: [...PLACES[r.kind], ...COMMON_PLACES], updatedBy: r.updated_by || null, updatedAt: r.updated_at
  };

  // The ones the app starts with, once: staff change, add to and remove them as they like.
  if (!db.getSetting("mods.templates_seeded")) {
    db.transaction(() => {
      if (!raw.prepare("SELECT 1 FROM mod_templates").get()) {
        DEFAULT_TEMPLATES.forEach((t, i) => raw.prepare("INSERT INTO mod_templates (name, kind, wording, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(t.name, t.kind, t.wording, (i + 1) * 10, now(), now()));
      }
      db.setSetting("mods.templates_seeded", "1");
    });
  }

  /** The section templates, in their order: the sections first, then the rent lines. */
  function listTemplates() {
    return raw.prepare("SELECT * FROM mod_templates ORDER BY (kind = 'rent'), position, id").all().map(templateOut);
  }

  const getTemplate = (id) => templateOut(raw.prepare("SELECT * FROM mod_templates WHERE id = ?").get(Number(id)));

  function cleanTemplate(input = {}, existing = null) {
    const name = input.name !== undefined ? text(input.name, 80) : existing?.name;
    if (!name) throw fail(400, "Give the template a name.");
    const kind = input.kind !== undefined ? input.kind : existing?.kind;
    if (!KINDS.includes(kind)) throw fail(400, "Say what the section does: choose its kind.");
    const wording = input.wording !== undefined ? String(input.wording ?? "").trim().slice(0, 2000) : existing?.wording || "";
    if (!wording && kind !== "text") throw fail(400, "Give the wording.");
    const known = [...PLACES[kind], ...COMMON_PLACES];
    const { unknown } = fill(wording, {}, known);
    if (unknown.length) throw fail(400, `This kind of section has no {${unknown[0]}}. It has: ${known.map((k) => `{${k}}`).join(", ")}.`);
    const same = raw.prepare("SELECT id FROM mod_templates WHERE lower(name) = lower(?)").get(name);
    if (same && same.id !== existing?.id) throw fail(409, `There is a template called ${name} already.`);
    return { name, kind, wording };
  }

  function createTemplate(input, { by = null } = {}) {
    const v = cleanTemplate(input);
    const last = raw.prepare("SELECT max(position) AS p FROM mod_templates").get().p || 0;
    return getTemplate(raw.prepare("INSERT INTO mod_templates (name, kind, wording, position, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(v.name, v.kind, v.wording, last + 10, by, now(), by, now()).lastInsertRowid);
  }

  function updateTemplate(id, input, { by = null } = {}) {
    const existing = getTemplate(id);
    if (!existing) throw fail(404, "No such template.");
    const v = cleanTemplate(input, existing);
    raw.prepare("UPDATE mod_templates SET name = ?, kind = ?, wording = ?, updated_by = ?, updated_at = ? WHERE id = ?").run(v.name, v.kind, v.wording, by, now(), existing.id);
    return getTemplate(existing.id);
  }

  /** Removes a template. MODs written with it keep the wording they took from it. */
  function removeTemplate(id) {
    const existing = getTemplate(id);
    if (!existing) throw fail(404, "No such template.");
    raw.prepare("DELETE FROM mod_templates WHERE id = ?").run(existing.id);
    return existing;
  }

  // --- what a MOD holds ---------------------------------------------------------------------------

  const optionalDate = (value, label) => dateInput(value, label, { optional: true });
  const officeId = (value) => { const n = Number(value); return Number.isInteger(n) && n > 0 ? n : null; };
  const share = (value) => {
    if (value === null || value === undefined || value === "") return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0 || n > 100) throw fail(400, "A share of a room is more than 0 and at most 100 (%).");
    return Math.round(n * 100) / 100;
  };
  const wordingOf = (value) => String(value ?? "").trim().slice(0, 2000);
  const custom = (value) => String(value ?? "").trim().slice(0, 4000) || null;

  function cleanSection(s = {}, i = 0) {
    if (!SECTION_KINDS.includes(s.kind)) throw fail(400, "A section has no kind: add it again from a template.");
    const f = s.fields || {};
    const fields = s.kind === "term" ? { endDate: optionalDate(f.endDate, "new end date") }
      : s.kind === "add_room" ? { officeId: officeId(f.officeId), from: optionalDate(f.from, "date the room joins"), sharePct: share(f.sharePct) }
        : s.kind === "remove_room" ? { officeId: officeId(f.officeId), lastDay: optionalDate(f.lastDay, "room's last day") }
          : s.kind === "commencement" ? { date: optionalDate(f.date, "new commencement date") }
            : { text: String(f.text ?? "").trim().slice(0, 4000) };
    return { key: text(s.key, 40) || `s${i + 1}`, templateId: officeId(s.templateId), kind: s.kind, name: text(s.name, 80) || KIND_NAMES[s.kind], wording: wordingOf(s.wording), fields, custom: s.kind === "text" ? null : custom(s.custom) };
  }

  function cleanPricing(p) {
    if (!p) return null;
    const mode = PRICING_MODES.includes(p.mode) ? p.mode : "rooms";
    const rooms = {};
    for (const [id, choice] of Object.entries(p.rooms && typeof p.rooms === "object" ? p.rooms : {}).slice(0, 200)) {
      if (!officeId(id)) continue;
      const basis = QUOTE_BASES.includes(choice?.basis) ? choice.basis : "lease";
      rooms[officeId(id)] = {
        basis,
        rate: ["tenant", "room"].includes(basis) ? amountInput(choice.rate, "rate", { max: 100000, places: 4 }) : null,
        monthly: basis === "room" ? amountInput(choice.monthly, "room's monthly rent") : null
      };
    }
    return {
      effectiveDate: optionalDate(p.effectiveDate, "date the rent takes effect"), mode,
      flatMonthly: mode === "flat" ? amountInput(p.flatMonthly, "flat monthly rent") : null,
      rooms: mode === "rooms" ? rooms : {},
      templateId: officeId(p.templateId), name: text(p.name, 80) || KIND_NAMES.rent, wording: wordingOf(p.wording), custom: custom(p.custom)
    };
  }

  /** A MOD's content as given by a caller limited to `scope` sites: a room it adds must be one at their sites. */
  function contentWithin(input, scope) {
    const content = cleanContent(input);
    if (scope) {
      for (const s of content.sections) {
        if (s.kind === "add_room" && s.fields.officeId && !facilities.getOffice(s.fields.officeId, { scope })) throw fail(404, "A room this MOD adds doesn't exist, or isn't at your sites.");
      }
    }
    return content;
  }

  function cleanContent(input = {}) {
    const list = Array.isArray(input.sections) ? input.sections : [];
    if (list.length > MAX_SECTIONS) throw fail(400, `At most ${MAX_SECTIONS} sections in a MOD.`);
    const sections = list.map(cleanSection);
    const keys = new Set();
    for (const s of sections) {
      while (keys.has(s.key)) s.key = `${s.key}x`;
      keys.add(s.key);
    }
    return { sections, pricing: cleanPricing(input.pricing) };
  }

  /**
   * What a MOD says and does, worked out against its lease as it stands: each section with its
   * finished wording, what is missing or wrong (issues), a few words for lists (brief) and the
   * day it takes effect; the pricing with the rent before and after; the rooms the lease would
   * have; what it covers (tags), in a line (summary); and whether it is ready to send.
   */
  function compose(lease, content) {
    const common = { company: lease.companyName, lease: lease.reference || `#${lease.id}` };
    const newEnd = content.sections.find((s) => s.kind === "term" && s.fields.endDate)?.fields.endDate || lease.endDate;
    const moved = content.sections.find((s) => s.kind === "commencement" && s.fields.date)?.fields.date || null;
    // The rooms the lease would have: those it has (one may leave), and those sections add.
    const rooms = lease.offices.map((o) => ({ officeId: o.officeId, name: o.name, floorName: o.floorName, sqft: o.sqft, sharePct: o.sharePct, existing: true, joins: o.startDate, leaves: o.leaves || null }));
    const seen = { term: 0, commencement: 0, add: new Set(), remove: new Set() };

    const sections = content.sections.map((s) => {
      const f = s.fields;
      const issues = [];
      const values = { ...common };
      let brief = null;
      let date = null;
      if (s.kind === "term") {
        seen.term += 1;
        if (seen.term > 1) issues.push("A MOD extends the term once: take this section out.");
        values["old end date"] = lease.endDate ? longDate(lease.endDate) : "no end date";
        values["new end date"] = longDate(f.endDate);
        if (!f.endDate) issues.push("Give the new end date.");
        else if (lease.endDate && f.endDate <= lease.endDate) issues.push(`The new end date must be after the lease's end, ${shortDate(lease.endDate)}.`);
        else if (f.endDate <= lease.startDate) issues.push(`The new end date must be after the lease starts, ${shortDate(lease.startDate)}.`);
        brief = f.endDate ? `Term to ${shortDate(f.endDate)}` : "Extends the term";
        date = lease.endDate ? shiftDay(lease.endDate, 1) : null;
      } else if (s.kind === "add_room") {
        const office = f.officeId ? facilities.getOffice(f.officeId) : null;
        const sharePct = f.sharePct ?? 100;
        values.room = office?.name ?? null;
        values.floor = office?.floorName ?? null;
        values.size = sqft(office?.sqft);
        values["from date"] = longDate(f.from);
        if (!f.officeId) issues.push("Choose the room.");
        else if (!office) issues.push("That room no longer exists: choose another.");
        else if (rooms.some((r) => r.officeId === office.id && r.existing)) issues.push(`${office.name} is in the lease already.`);
        else if (seen.add.has(office.id)) issues.push(`${office.name} is added by another section.`);
        if (!f.from) issues.push("Give the day the room joins the lease.");
        else if (f.from < lease.startDate) issues.push(`The room can't join before the lease starts, ${shortDate(lease.startDate)}.`);
        else if (newEnd && f.from > newEnd) issues.push(`The room can't join after the lease ends, ${shortDate(newEnd)}.`);
        if (office && f.from && !issues.length) {
          const until = newEnd || "9999-12-31";
          const others = office.assignments.filter((a) => a.startDate <= until && (!a.endDate || a.endDate >= f.from));
          const taken = others.reduce((n, a) => n + (a.sharePct ?? 100), 0);
          if (taken + sharePct > 100) issues.push(`${office.name} is let to ${[...new Set(others.map((a) => a.companyName))].join(", ")} for some of that time${taken < 100 ? `: ${Math.round((100 - taken) * 100) / 100}% of it is free` : ""}.`);
        }
        if (office && !seen.add.has(office.id) && !rooms.some((r) => r.officeId === office.id)) {
          seen.add.add(office.id);
          rooms.push({ officeId: office.id, name: office.name, floorName: office.floorName, sqft: office.sqft, sharePct, existing: false, joins: f.from, leaves: null });
        }
        brief = office ? `Adds ${office.name}` : "Adds a room";
        date = f.from;
      } else if (s.kind === "remove_room") {
        const room = f.officeId ? rooms.find((r) => r.officeId === f.officeId && r.existing) : null;
        values.room = room?.name ?? null;
        values.floor = room?.floorName ?? null;
        values["last day"] = longDate(f.lastDay);
        if (!f.officeId) issues.push("Choose the room.");
        else if (!room) issues.push("That room isn't in the lease.");
        else if (seen.remove.has(room.officeId)) issues.push(`${room.name} is removed by another section.`);
        if (!f.lastDay) issues.push("Give the room's last day in the lease.");
        else if (room && f.lastDay < room.joins) issues.push(`${room.name} joins the lease on ${shortDate(room.joins)}; its last day can't be before that.`);
        else if (newEnd && f.lastDay >= newEnd) issues.push(`The lease ends on ${shortDate(newEnd)}: the room leaves with it then.`);
        if (room && !seen.remove.has(room.officeId)) {
          seen.remove.add(room.officeId);
          if (f.lastDay) room.leaves = f.lastDay;
          room.removed = true;
        }
        brief = room ? `Removes ${room.name}` : "Removes a room";
        date = f.lastDay ? shiftDay(f.lastDay, 1) : null;
      } else if (s.kind === "commencement") {
        seen.commencement += 1;
        if (seen.commencement > 1) issues.push("A MOD changes the commencement date once: take this section out.");
        values["old commencement date"] = longDate(lease.commencementDate);
        values["new commencement date"] = longDate(f.date);
        if (!f.date) issues.push("Give the new commencement date.");
        else if (f.date === lease.commencementDate) issues.push("That is the commencement date already.");
        brief = f.date ? `Commences ${shortDate(f.date)}` : "Changes the commencement date";
        date = f.date;
      } else {
        if (!f.text) issues.push("Write what this section says.");
        brief = s.name;
      }
      const known = [...PLACES[s.kind], ...COMMON_PLACES];
      const filled = fill(s.kind === "text" ? f.text : s.wording, values, known);
      for (const name of filled.unknown) issues.push(`The wording has {${name}}, which this kind of section can't fill in.`);
      if (s.kind !== "text" && !s.wording && !s.custom) issues.push("This section has no wording: write it, or add the section again from a template.");
      return { ...s, kindName: KIND_NAMES[s.kind], places: known, generated: filled.text, text: s.custom || filled.text, issues, brief, date };
    });
    if (rooms.length && rooms.every((r) => r.removed) && (lease.rentModeLatest || lease.rentMode) !== "fixed") {
      const last = sections.filter((s) => s.kind === "remove_room").pop();
      last?.issues.push("That would leave the lease with no rooms. End the lease instead.");
    }

    let pricing = null;
    if (content.pricing) {
      const p = content.pricing;
      const issues = [];
      const day = p.effectiveDate;
      const pct = lease.escalationPct ? Number(lease.escalationPct) : null;
      const values = { ...common, "effective date": longDate(day), "escalation rate": pct === null ? null : pct.toFixed(3), "old rent": null, "new rent": null };
      let before = null;
      let after = null;
      let priced = rooms.map((r) => ({ ...r, basis: p.rooms[r.officeId]?.basis || "lease", rate: null, monthly: null, counted: false, problem: null }));
      if (!day) issues.push("Give the day the rent takes effect.");
      else if (day <= lease.startDate) issues.push(`The rent takes effect after the lease starts, ${shortDate(lease.startDate)}.`);
      else {
        // The day before, as the lease stands (its last day, for a term that has run out).
        const prior = lease.endDate && shiftDay(day, -1) > lease.endDate ? lease.endDate : shiftDay(day, -1);
        before = leases.monthlyAt(lease.id, prior);
        // A new commencement date starts the yearly increases over from the rent as it is.
        const increasesAsOf = moved ? prior : day;
        if (p.mode === "flat") {
          after = p.flatMonthly ?? (leases.modeOn(lease.id, increasesAsOf) === "fixed" ? leases.monthlyAt(lease.id, increasesAsOf) : null);
          if (after === null) issues.push("Give the flat monthly rent.");
        } else {
          const q = leases.quote(lease.id, { date: day, increasesAsOf, rooms: rooms.map((r) => ({ officeId: r.officeId, sharePct: r.sharePct, ...(p.rooms[r.officeId] || { basis: "lease" }) })) });
          priced = rooms.map((r, i) => {
            const counted = r.joins <= day && (!r.leaves || r.leaves >= day);
            return { ...r, basis: q.rooms[i].basis, rate: q.rooms[i].rate, monthly: q.rooms[i].monthly, className: q.rooms[i].className, counted, problem: q.rooms[i].problem, choice: p.rooms[r.officeId] || null };
          });
          const counted = priced.filter((r) => r.counted);
          for (const r of counted) if (r.problem) issues.push(`${r.name}: ${r.problem}`);
          if (!counted.length) issues.push("No room is in the lease on that day.");
          else if (counted.every((r) => r.monthly !== null)) after = Math.round(counted.reduce((n, r) => n + Math.round(r.monthly * 100), 0)) / 100;
        }
        values["old rent"] = usd(before);
        values["new rent"] = usd(after);
      }
      const known = [...PLACES.rent, ...COMMON_PLACES];
      const filled = fill(p.wording, values, known);
      for (const name of filled.unknown) issues.push(`The wording has {${name}}, which the rent line can't fill in.`);
      if (!p.wording && !p.custom) issues.push("Choose the wording for the rent line.");
      if (/\{escalation rate\}/i.test(p.wording) && !p.custom && pct === null) issues.push("The wording gives the yearly escalation rate, and this lease has none: choose other wording, or set the rate on the lease.");
      pricing = {
        effectiveDate: day, mode: p.mode, flatMonthly: p.flatMonthly, choices: p.rooms, templateId: p.templateId, name: p.name, wording: p.wording, custom: p.custom, places: known,
        before, after, difference: before === null || after === null ? null : Math.round((after - before) * 100) / 100, escalationPct: pct,
        rooms: priced, generated: filled.text, text: p.custom || filled.text, issues
      };
    }

    const kinds = new Set(sections.map((s) => s.kind));
    const tags = [];
    if (kinds.has("term")) tags.push("renewal");
    if (pricing && (pricing.before === null || pricing.after === null || pricing.before !== pricing.after)) tags.push("rate");
    if (kinds.has("add_room") || kinds.has("remove_room")) tags.push("rooms");
    if (kinds.has("text") || kinds.has("commencement") || !tags.length) tags.push("other");
    const dates = [pricing?.effectiveDate, ...sections.map((s) => s.date)].filter(Boolean).sort();
    const problems = [...sections.flatMap((s) => s.issues.map((message) => ({ where: s.name, message }))), ...(pricing?.issues || []).map((message) => ({ where: "Pricing", message }))];
    if (!sections.length && !pricing) problems.push({ where: "MOD", message: "Add at least one section." });
    const rent = pricing && pricing.before !== null && pricing.after !== null ? `Rent ${usd(pricing.before)} to ${usd(pricing.after)} a month` : pricing ? "Rent" : null;
    return {
      sections, pricing,
      rooms: rooms.map((r) => ({ officeId: r.officeId, name: r.name, floorName: r.floorName, sqft: r.sqft, sharePct: r.sharePct, existing: r.existing, joins: r.joins, leaves: r.leaves, removed: Boolean(r.removed) })),
      tags, effectiveDate: dates[0] || null,
      summary: [...sections.map((s) => s.brief), rent].filter(Boolean).join("; "),
      language: [...sections.map((s) => s.text), pricing?.text].filter(Boolean),
      problems, ready: !problems.length
    };
  }

  // --- MODs ---------------------------------------------------------------------------------------

  /** The number a lease's next MOD would have: one more than the highest it has. A suggestion; staff can give another. */
  function nextNumber(leaseId) {
    const used = raw.prepare("SELECT number FROM mods WHERE lease_id = ?").all(Number(leaseId)).map((r) => Number(/\d+/.exec(r.number)?.[0] || 0));
    return String(Math.max(0, ...used) + 1);
  }

  const signedFor = raw.prepare("SELECT party, signed_by, signed_at FROM mod_reviews WHERE mod_id = ?");
  /** Whether Finance reviews MODs that change the rent: on unless turned off (Settings > MOD review). */
  const financeReviews = () => db.getSetting("mods.finance_review") !== "0";
  const neededFor = (said) => PARTIES.filter((p) => p !== "finance" || (financeReviews() && said.tags.includes("rate")));
  const partyList = (list) => list.map((p) => PARTY_NAMES[p]).join(", ").replace(/, ([^,]*)$/, " and $1");

  /**
   * Who reviews a MOD, who has approved it, and who is still to. An approved MOD was reviewed
   * by those who approved it, whatever the setting for Finance has become since.
   */
  function reviewOf(r, said) {
    const given = r.status === "draft" ? [] : signedFor.all(r.id);
    const needed = r.status === "approved" ? PARTIES.filter((p) => given.some((s) => s.party === p)) : neededFor(said);
    const signed = given.filter((s) => needed.includes(s.party))
      .map((s) => ({ party: s.party, by: s.signed_by || null, at: s.signed_at })).sort((a, b) => PARTIES.indexOf(a.party) - PARTIES.indexOf(b.party));
    return { needed, signed, missing: needed.filter((p) => !signed.some((s) => s.party === p)) };
  }

  function noteEvent(modId, kind, { party = null, note = null, by = null } = {}) {
    raw.prepare("INSERT INTO mod_events (mod_id, kind, party, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(modId, kind, party, note, by, now());
  }
  const eventsOf = (modId) => raw.prepare("SELECT kind, party, note, created_by, created_at FROM mod_events WHERE mod_id = ? ORDER BY id").all(modId)
    .map((e) => ({ kind: e.kind, party: e.party || null, note: e.note || null, by: e.created_by || null, at: e.created_at }));

  const stageOf = (r) => (r.status !== "approved" ? r.status : r.executed_at ? "executed" : r.partial_at ? "partial" : r.sent_at ? "sent" : "approved");
  const copiesOf = raw.prepare(`SELECT d.id, d.mod_stage AS stage, d.created_by AS "by", d.created_at AS at, f.ref, f.name, f.type, f.size
    FROM lease_documents d JOIN stored_files f ON f.id = d.file_id WHERE d.mod_id = ? ORDER BY d.created_at, d.id`);

  /** What applying a MOD does to its lease, in words, from what it says. */
  function effectsOf(said) {
    const out = [];
    const nameOf = (id) => said.rooms.find((r) => r.officeId === id)?.name || "A room";
    for (const s of said.sections) {
      if (s.kind === "term") out.push(`The lease's term runs to ${longDate(s.fields.endDate)}.`);
      else if (s.kind === "add_room") out.push(`${nameOf(s.fields.officeId)} joins the lease on ${longDate(s.fields.from)}${s.fields.sharePct && s.fields.sharePct < 100 ? ` (${s.fields.sharePct}% of it)` : ""}.`);
      else if (s.kind === "remove_room") out.push(`${nameOf(s.fields.officeId)} leaves the lease after ${longDate(s.fields.lastDay)}.`);
      else if (s.kind === "commencement") out.push(`The commencement date becomes ${longDate(s.fields.date)}: the yearly increases follow it from the rent as it is.`);
    }
    const p = said.pricing;
    if (p) {
      const rooms = p.rooms.filter((r) => r.counted).map((r) => `${r.name} ${usd(r.monthly)}`).join(", ");
      out.push(`From ${longDate(p.effectiveDate)} the rent is ${usd(p.after)} a month${p.mode === "flat" ? ", one flat rent for the lease" : rooms ? `: ${rooms}` : ""}. The days before keep the rent they had.`);
    }
    return out;
  }

  function modOut(r, lease) {
    const content = JSON.parse(r.content);
    const said = r.status !== "draft" && r.snapshot ? JSON.parse(r.snapshot) : compose(lease, content);
    return {
      id: r.id, leaseId: r.lease_id, number: r.number, status: r.status, notes: r.notes || null,
      // How far it has got: its status, and once approved: sent, partial (the client's signed copy is back), executed.
      stage: stageOf(r),
      sentAt: r.sent_at || null, sentBy: r.sent_by || null, partialAt: r.partial_at || null, executedAt: r.executed_at || null, executedBy: r.executed_by || null,
      appliedAt: r.applied_at || null, appliedBy: r.applied_by || null,
      // Its signed copies, kept with the lease's documents; and what it does to the lease when applied.
      copies: r.status === "approved" ? copiesOf.all(r.id) : [],
      effects: effectsOf(said),
      companyId: lease.companyId, companyName: lease.companyName, leaseReference: lease.reference, leaseStatus: lease.status, leaseEndDate: lease.endDate, sites: lease.sites || [],
      ...said,
      createdBy: r.created_by || null, createdAt: r.created_at, updatedBy: r.updated_by || null, updatedAt: r.updated_at,
      submittedBy: r.submitted_by || null, submittedAt: r.submitted_at || null,
      review: reviewOf(r, said), approvedAt: r.approved_at || null
    };
  }

  /** A MOD, with what has happened to it since it was sent, when the caller sees its lease. */
  function get(id, { scope = null } = {}) {
    const r = raw.prepare("SELECT * FROM mods WHERE id = ?").get(Number(id));
    const lease = r && leases.get(r.lease_id, { scope });
    return lease ? { ...modOut(r, lease), events: eventsOf(r.id) } : null;
  }

  /**
   * MODs the caller sees, the latest changed first: by stage (draft, review, approved: waiting
   * to go out, sent, partial, executed), what they cover (tag), lease, company, or words; with
   * awaiting (a list of parties), those in review that one of them has still to approve.
   */
  function list({ scope = null, status = null, tag = null, leaseId = null, companyId = null, q = "", awaiting = null } = {}) {
    const where = [];
    const params = [];
    if (leaseId) { where.push("m.lease_id = ?"); params.push(Number(leaseId)); }
    if (companyId) { where.push("l.company_id = ?"); params.push(Number(companyId)); }
    const rows = raw.prepare(`SELECT m.* FROM mods m JOIN leases l ON l.id = m.lease_id ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY m.updated_at DESC, m.id DESC`).all(...params);
    const seen = new Map();
    const leaseOf = (id) => { if (!seen.has(id)) seen.set(id, leases.get(id, { scope })); return seen.get(id); };
    const words = String(q || "").trim().toLowerCase();
    return rows.map((r) => { const lease = leaseOf(r.lease_id); return lease ? modOut(r, lease) : null; }).filter(Boolean)
      .filter((m) => !STAGES.includes(status) || m.stage === status)
      .filter((m) => !TAGS.includes(tag) || m.tags.includes(tag))
      .filter((m) => !awaiting || (m.status === "review" && m.review.missing.some((p) => awaiting.includes(p))))
      .filter((m) => !words || [m.number, `mod ${m.number}`, m.companyName, m.leaseReference, m.summary, m.notes, ...m.language].some((v) => String(v || "").toLowerCase().includes(words)));
  }

  function leaseFor(leaseId, scope) {
    const lease = leases.get(leaseId, { scope });
    if (!lease) throw fail(404, "No such lease, or not at your sites.");
    return lease;
  }

  function numberInput(value, leaseId, exceptId = null) {
    const number = text(value, 20);
    if (!number) throw fail(400, "Give the MOD its number.");
    const same = raw.prepare("SELECT id FROM mods WHERE lease_id = ? AND lower(number) = lower(?)").get(Number(leaseId), number);
    if (same && same.id !== exceptId) throw fail(409, `This lease has a MOD ${number} already.`);
    return number;
  }

  /** What a MOD would say, without keeping it: for the page while one is being written. */
  function preview(leaseId, input, { scope = null } = {}) {
    return compose(leaseFor(leaseId, scope), contentWithin(input, scope));
  }

  /** Starts a MOD on a lease as a draft: { number, sections, pricing, notes }. */
  function create(leaseId, input = {}, { scope = null, by = null } = {}) {
    const lease = leaseFor(leaseId, scope);
    const number = numberInput(input.number ?? nextNumber(lease.id), lease.id);
    const content = contentWithin(input, scope);
    const id = raw.prepare("INSERT INTO mods (lease_id, number, status, content, notes, created_by, created_at, updated_by, updated_at) VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?)")
      .run(lease.id, number, JSON.stringify(content), text(input.notes, 1000), by, now(), by, now()).lastInsertRowid;
    return get(id);
  }

  function mustGet(id, scope) {
    const mod = get(id, { scope });
    if (!mod) throw fail(404, "No such MOD, or not at your sites.");
    return mod;
  }

  /** Approved once every party that reviews it has approved. Returns whether this made it so. */
  function settle(id) {
    const mod = get(id);
    if (mod.status !== "review" || mod.review.missing.length) return false;
    raw.prepare("UPDATE mods SET status = 'approved', approved_at = ? WHERE id = ?").run(now(), id);
    return true;
  }

  // --- settings -------------------------------------------------------------------------------------

  const settings = () => ({ financeReview: financeReviews() });

  /**
   * Turns Finance's review of MODs that change the rent on or off: { financeReview }. Turned
   * off, a MOD in review that waited only for Finance is approved with the approvals it has
   * (approved: how many). Turned on, MODs still in review that change the rent wait for
   * Finance; ones already approved stay approved.
   */
  function saveSettings(input = {}, { by = null } = {}) {
    const on = input.financeReview !== false && input.financeReview !== "false" && input.financeReview !== 0;
    const was = financeReviews();
    let approved = 0;
    db.transaction(() => {
      db.setSetting("mods.finance_review", on ? "1" : "0");
      if (was && !on) {
        for (const r of raw.prepare("SELECT id FROM mods WHERE status = 'review'").all()) {
          if (!settle(r.id)) continue;
          noteEvent(r.id, "released", { by });
          approved += 1;
        }
      }
    });
    return { ...settings(), approved };
  }

  /**
   * Changes a MOD. A draft is simply changed. One in review can be changed by its reviewers
   * while it stays ready: what it says is kept anew, and every approval but the changer's own
   * is cleared, so the other parties review it again. An approved one is sent back to draft first.
   */
  function update(id, input = {}, { scope = null, by = null } = {}) {
    const mod = mustGet(id, scope);
    if (mod.stage === "executed") throw fail(409, `MOD ${mod.number} is fully executed and can't be changed: write another MOD.`);
    if (mod.status === "approved") throw fail(409, `MOD ${mod.number} is approved. Send it back to draft to change it.`);
    const number = input.number !== undefined ? numberInput(input.number, mod.leaseId, mod.id) : mod.number;
    const content = input.sections !== undefined || input.pricing !== undefined ? contentWithin(input, scope) : null;
    const notes = input.notes !== undefined ? text(input.notes, 1000) : mod.notes;
    if (mod.status === "draft") {
      raw.prepare("UPDATE mods SET number = ?, content = coalesce(?, content), notes = ?, updated_by = ?, updated_at = ? WHERE id = ?").run(number, content ? JSON.stringify(content) : null, notes, by, now(), mod.id);
      return get(mod.id);
    }
    const r = raw.prepare("SELECT * FROM mods WHERE id = ?").get(mod.id);
    const next = content ? JSON.stringify(content) : r.content;
    if (number === mod.number && next === r.content) {
      // Its notes only: nothing anyone approved has changed.
      raw.prepare("UPDATE mods SET notes = ?, updated_by = ?, updated_at = ? WHERE id = ?").run(notes, by, now(), mod.id);
      return get(mod.id);
    }
    const said = compose(leases.get(mod.leaseId), JSON.parse(next));
    if (!said.ready) throw fail(409, `MOD ${mod.number} is in review, and this would leave it unfinished. ${said.problems[0].where}: ${said.problems[0].message}`);
    db.transaction(() => {
      raw.prepare("UPDATE mods SET number = ?, content = ?, snapshot = ?, notes = ?, updated_by = ?, updated_at = ? WHERE id = ?").run(number, next, JSON.stringify(said), notes, by, now(), mod.id);
      const needed = neededFor(said);
      const cleared = signedFor.all(mod.id).filter((s) => !needed.includes(s.party) || s.signed_by !== by);
      for (const s of cleared) raw.prepare("DELETE FROM mod_reviews WHERE mod_id = ? AND party = ?").run(mod.id, s.party);
      const again = cleared.map((s) => s.party).filter((p) => needed.includes(p));
      noteEvent(mod.id, "changed", { by, note: again.length ? `${partyList(PARTIES.filter((p) => again.includes(p)))} ${again.length === 1 ? "reviews" : "review"} it again.` : null });
      settle(mod.id);
    });
    return get(mod.id);
  }

  function remove(id, { scope = null } = {}) {
    const mod = mustGet(id, scope);
    if (mod.status !== "draft") throw fail(409, `MOD ${mod.number} is ${mod.status === "approved" ? "approved" : "in review"}. Send it back to draft to delete it.`);
    raw.prepare("DELETE FROM mods WHERE id = ?").run(mod.id);
    return mod;
  }

  /** Sends a draft for review, once nothing in it is missing: what it says then is kept. */
  function submit(id, { scope = null, by = null } = {}) {
    const mod = mustGet(id, scope);
    if (mod.status !== "draft") throw fail(409, `MOD ${mod.number} has been sent for review already.`);
    if (!mod.ready) throw fail(409, `MOD ${mod.number} isn't ready to send. ${mod.problems[0].where}: ${mod.problems[0].message}`);
    const r = raw.prepare("SELECT * FROM mods WHERE id = ?").get(mod.id);
    const said = compose(leases.get(mod.leaseId), JSON.parse(r.content));
    db.transaction(() => {
      raw.prepare("DELETE FROM mod_reviews WHERE mod_id = ?").run(mod.id);
      raw.prepare("UPDATE mods SET status = 'review', snapshot = ?, submitted_by = ?, submitted_at = ?, approved_at = NULL, updated_by = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(said), by, now(), by, now(), mod.id);
      noteEvent(mod.id, "sent", { by });
    });
    return get(mod.id);
  }

  /** One party's approval of a MOD in review. With the last one it needs, the MOD is approved. */
  function approve(id, party, { scope = null, by = null } = {}) {
    const mod = mustGet(id, scope);
    if (!PARTIES.includes(party)) throw fail(400, "Say whose approval this is: Operations, Contracts or Finance.");
    if (mod.status === "draft") throw fail(409, `MOD ${mod.number} is a draft: send it for review first.`);
    if (mod.status === "approved") throw fail(409, `MOD ${mod.number} is approved already.`);
    if (!mod.review.needed.includes(party)) throw fail(409, financeReviews() ? `MOD ${mod.number} doesn't change the rent, so Finance doesn't review it.` : "Finance's review of MODs is turned off.");
    if (mod.review.signed.some((s) => s.party === party)) throw fail(409, `${PARTY_NAMES[party]} has approved MOD ${mod.number} already.`);
    db.transaction(() => {
      raw.prepare("INSERT INTO mod_reviews (mod_id, party, signed_by, signed_at) VALUES (?, ?, ?, ?)").run(mod.id, party, by, now());
      noteEvent(mod.id, "approved", { party, by });
      settle(mod.id);
    });
    return get(mod.id);
  }

  /** Takes one party's approval back: an approved MOD is in review again. */
  function unapprove(id, party, { scope = null, by = null } = {}) {
    const mod = mustGet(id, scope);
    if (!PARTIES.includes(party) || !mod.review.signed.some((s) => s.party === party)) throw fail(409, `${PARTY_NAMES[party] || "That party"} hasn't approved MOD ${mod.number}.`);
    if (mod.stage === "executed") throw fail(409, `MOD ${mod.number} is fully executed and can't be changed: write another MOD.`);
    if (["sent", "partial"].includes(mod.stage)) throw fail(409, `MOD ${mod.number} has gone to the client. Send it back to draft to change it.`);
    db.transaction(() => {
      raw.prepare("DELETE FROM mod_reviews WHERE mod_id = ? AND party = ?").run(mod.id, party);
      if (mod.status === "approved") raw.prepare("UPDATE mods SET status = 'review', approved_at = NULL WHERE id = ?").run(mod.id);
      noteEvent(mod.id, "unapproved", { party, by });
    });
    return get(mod.id);
  }

  /** Sends a MOD in review, or an approved one, back to draft to be changed: its approvals are cleared. note: why. */
  function withdraw(id, { scope = null, by = null, note = null } = {}) {
    const mod = mustGet(id, scope);
    if (mod.status === "draft") throw fail(409, `MOD ${mod.number} is a draft already.`);
    if (mod.stage === "executed") throw fail(409, `MOD ${mod.number} is fully executed and can't be changed: write another MOD.`);
    db.transaction(() => {
      raw.prepare("DELETE FROM mod_reviews WHERE mod_id = ?").run(mod.id);
      raw.prepare("UPDATE mods SET status = 'draft', snapshot = NULL, submitted_by = NULL, submitted_at = NULL, approved_at = NULL, sent_at = NULL, sent_by = NULL, partial_at = NULL, partial_by = NULL, updated_by = ?, updated_at = ? WHERE id = ?").run(by, now(), mod.id);
      noteEvent(mod.id, "returned", { by, note: text(note, 500) });
    });
    return get(mod.id);
  }

  /** How many MODs are in review, among those the caller sees. */
  const waiting = ({ scope = null } = {}) => list({ scope, status: "review" }).length;

  // --- the document -----------------------------------------------------------------------------------

  const savedDocument = () => db.readDoc("mod_document", {}) || {};

  /** The document template a MOD's PDF is written from: what staff have saved over what the app starts with, and its logo. */
  function documentTemplate() {
    const { logoFileId, ...saved } = savedDocument();
    const logo = logoFileId ? files.info(logoFileId) : null;
    return { ...DEFAULT_DOCUMENT, ...saved, logo: logo ? { ref: logo.ref, name: logo.name, type: logo.type, size: logo.size } : null, places: DOCUMENT_PLACES };
  }

  /**
   * Saves the document template: { landlord, agreement, heading, opening, listStyle, closing,
   * witness, signerName, signerTitle, footer, typeface, fontSize, logoAlign }; what isn't given
   * stays. Its wording can have the places {number}, {agreement}, {landlord}, {tenant}, {lease}.
   */
  function saveDocument(input = {}, { by = null } = {}) {
    const was = savedDocument();
    const current = { ...DEFAULT_DOCUMENT, ...was };
    const words = (key, max) => (input[key] === undefined ? current[key] : String(input[key] ?? "").replace(/\r\n/g, "\n").trim().slice(0, max));
    const pick = (key, list) => (input[key] === undefined ? current[key] : list.includes(input[key]) ? input[key] : current[key]);
    const size = input.fontSize === undefined ? current.fontSize : Number(input.fontSize);
    if (!Number.isFinite(size) || size < 9 || size > 13) throw fail(400, "The type size is from 9 to 13 points.");
    const next = {
      landlord: words("landlord", 120), agreement: words("agreement", 120), heading: words("heading", 600), opening: words("opening", 400), listStyle: pick("listStyle", LIST_STYLES),
      closing: words("closing", 800), witness: words("witness", 800), signerName: words("signerName", 80), signerTitle: words("signerTitle", 80), footer: words("footer", 300),
      typeface: pick("typeface", Object.keys(FACES)), fontSize: Math.round(size * 2) / 2, logoAlign: pick("logoAlign", ALIGNS)
    };
    if (!next.heading) throw fail(400, "Give the heading: the lines at the top of the MOD.");
    for (const key of ["heading", "opening", "closing", "witness", "footer"]) {
      const unknown = fill(next[key], {}, DOCUMENT_PLACES).unknown;
      if (unknown.length) throw fail(400, `The document has no {${unknown[0]}}. It has: ${DOCUMENT_PLACES.map((k) => `{${k}}`).join(", ")}.`);
    }
    db.writeDoc("mod_document", { ...next, logoFileId: was.logoFileId || null, updatedBy: by, updatedAt: now() });
    return documentTemplate();
  }

  /** Gives the document its logo, from a data: URL of a PNG or JPEG (null takes it away). */
  function setLogo(dataUrl, name, { by = null } = {}) {
    const was = savedDocument();
    let file = null;
    if (dataUrl) {
      file = decodeFile(dataUrl, name, "The logo");
      if (file.type === "application/pdf") throw fail(400, "The logo must be a PNG or JPEG image.");
      readLogo(file);
    }
    db.transaction(() => {
      const stored = file ? files.save(file, { by }) : null;
      db.writeDoc("mod_document", { ...was, logoFileId: stored ? stored.id : null, updatedBy: by, updatedAt: now() });
      if (was.logoFileId) files.remove(was.logoFileId);
    });
    return documentTemplate();
  }

  /** The logo's file with its contents, by its ref: only the one the document has now. */
  function logoFile(ref) {
    const { logoFileId } = savedDocument();
    const file = logoFileId ? files.byRef(ref) : null;
    return file && file.id === logoFileId ? file : null;
  }

  const logoData = () => {
    const { logoFileId } = savedDocument();
    return logoFileId ? raw.prepare("SELECT type, data FROM stored_files WHERE id = ?").get(logoFileId) || null : null;
  };
  const fileName = (s) => String(s).replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 150);

  /**
   * A MOD as a PDF, from the document template: { data, name, draft, mod }. An approved one has
   * its signature fields; before that it is marked DRAFT.
   */
  function pdf(id, { scope = null } = {}) {
    const mod = mustGet(id, scope);
    const draft = mod.status !== "approved";
    const data = buildModPdf({ document: savedDocument(), logo: logoData(), number: mod.number, tenant: mod.companyName, lease: mod.leaseReference || "", language: mod.language, draft, at: now() });
    return { data, draft, mod, name: `${fileName(`MOD ${mod.number} - ${mod.companyName}${draft ? " (draft)" : ""}`)}.pdf` };
  }

  /** The document template tried out on a made-up MOD. */
  function samplePdf() {
    return buildModPdf({
      document: savedDocument(), logo: logoData(), number: "1", tenant: "Sample Tenant, Inc.", lease: "L-0000", at: now(),
      language: [
        "Update Clause 2. Term (A) expiration date from December 31, 2026 to December 31, 2027.",
        "Update Clause 1. Demised Premises (A) to add Office 305.",
        "Update Clause 3. Payments (B) from $2,400.00/month to $3,100.00/month to reflect the addition of the Annual Escalation Rate of 3.000%. This rate will be effective as of January 1, 2027."
      ]
    });
  }

  // --- signing, and the lease ----------------------------------------------------------------------------

  /** Marks an approved MOD as sent to the client (sent: false takes that back, before any copy is in). */
  function markSent(id, { scope = null, by = null, sent = true, note = null } = {}) {
    const mod = mustGet(id, scope);
    if (mod.status !== "approved") throw fail(409, `MOD ${mod.number} goes to the client once it is approved.`);
    if (sent && mod.stage !== "approved") throw fail(409, `MOD ${mod.number} is marked as sent already.`);
    if (!sent && mod.stage !== "sent") throw fail(409, mod.stage === "approved" ? `MOD ${mod.number} isn't marked as sent.` : `MOD ${mod.number} has a signed copy: it has been to the client.`);
    db.transaction(() => {
      raw.prepare("UPDATE mods SET sent_at = ?, sent_by = ? WHERE id = ?").run(sent ? now() : null, sent ? by : null, mod.id);
      noteEvent(mod.id, sent ? "sent_client" : "unsent", { by, note: text(note, 500) });
    });
    return get(mod.id);
  }

  /**
   * Keeps a signed copy of an approved MOD with its lease's documents: stage "partial" (signed
   * by the client) or "executed" (signed by both: fully executed). With apply, a fully executed
   * MOD is applied to its lease then; when that can't be done as the lease stands the copy is
   * kept all the same, and notApplied says why. Returns { mod, notApplied }.
   */
  function addCopy(id, stage, file, { scope = null, by = null, apply: applyNow = false } = {}) {
    const mod = mustGet(id, scope);
    if (!COPY_STAGES.includes(stage)) throw fail(400, "Say which copy this is: signed by the client, or fully executed.");
    if (mod.status !== "approved") throw fail(409, `MOD ${mod.number} isn't approved yet: its signed copies are kept once it is.`);
    if (mod.stage === "executed") throw fail(409, `MOD ${mod.number} is fully executed already.`);
    if (!["application/pdf", "image/png", "image/jpeg"].includes(file.type)) throw fail(400, "A signed copy is a PDF, or a PNG or JPEG scan.");
    db.transaction(() => {
      const description = stage === "partial" ? `MOD ${mod.number}, signed by ${mod.companyName}` : `MOD ${mod.number}, fully executed`;
      leases.addDocument(mod.leaseId, file, { kind: "amendment", description: description.slice(0, 200), modId: mod.id, modStage: stage }, { by });
      if (stage === "partial") raw.prepare("UPDATE mods SET partial_at = ?, partial_by = ? WHERE id = ?").run(now(), by, mod.id);
      else raw.prepare("UPDATE mods SET executed_at = ?, executed_by = ? WHERE id = ?").run(now(), by, mod.id);
      noteEvent(mod.id, stage, { by, note: file.name });
    });
    let notApplied = null;
    if (stage === "executed" && applyNow) {
      try {
        apply(mod.id, { scope, by });
      } catch (error) {
        if (!error.status || error.status >= 500) throw error;
        notApplied = error.message;
      }
    }
    return { mod: get(mod.id), notApplied };
  }

  /**
   * Applies a fully executed MOD to its lease, all or nothing: the new end date; rooms leaving
   * after their last day and joining from their date; and the rent from its day (with the
   * commencement date, when it moves), as the MOD said when it was approved. Each is kept
   * among the lease's changes under the MOD's number.
   */
  function apply(id, { scope = null, by = null } = {}) {
    const mod = mustGet(id, scope);
    if (mod.stage !== "executed") throw fail(409, `MOD ${mod.number} is applied to its lease once it is fully executed.`);
    if (mod.appliedAt) throw fail(409, `MOD ${mod.number} has been applied to its lease already.`);
    const note = `MOD ${mod.number}`;
    const of = (kind) => mod.sections.filter((s) => s.kind === kind);
    try {
      db.transaction(() => {
        const term = of("term")[0];
        if (term) leases.update(mod.leaseId, { endDate: term.fields.endDate, changeNote: note }, { by });
        const moved = of("commencement")[0]?.fields.date || null;
        const p = mod.pricing;
        // Rooms that change on the day the MOD sets the rent are part of that one change of rent;
        // the others come first, each with the rent it changes.
        const leaves = of("remove_room").map((s) => ({ s, withRent: Boolean(p) && shiftDay(s.fields.lastDay, 1) === p.effectiveDate }));
        const joins = of("add_room").map((s) => ({ s, withRent: Boolean(p) && s.fields.from === p.effectiveDate }));
        const leave = ({ s, withRent }) => leases.removeOffice(mod.leaseId, s.fields.officeId, { lastDay: s.fields.lastDay, note, by, rentNoted: !withRent });
        const join = ({ s, withRent }) => leases.addOffices(mod.leaseId, [{ officeId: s.fields.officeId, sharePct: s.fields.sharePct ?? undefined }], { effectiveDate: s.fields.from, note, by, rentNoted: !withRent });
        leaves.filter((x) => !x.withRent).forEach(leave);
        joins.filter((x) => !x.withRent).forEach(join);
        const was = p ? leases.monthlyAt(mod.leaseId, p.effectiveDate) : null;
        leaves.filter((x) => x.withRent).forEach(leave);
        joins.filter((x) => x.withRent).forEach(join);
        if (p) {
          // Each room as the MOD priced it that day; one that has left by then, or isn't priced yet, has no figure.
          const rooms = p.rooms.filter((r) => (!r.leaves || r.leaves >= p.effectiveDate) && r.monthly !== null).map((r) => ({ officeId: r.officeId, rate: r.rate, monthly: r.monthly, sharePct: r.sharePct }));
          leases.setRent(mod.leaseId, { effectiveDate: p.effectiveDate, mode: p.mode, flatMonthly: p.mode === "flat" ? p.after : null, rooms, commencementDate: moved, modId: mod.id }, { by, note, was });
        } else if (moved) {
          // Only the commencement date: from that day when the lease has started by then, else for the whole lease.
          if (moved > leases.get(mod.leaseId).startDate) leases.setRent(mod.leaseId, { effectiveDate: moved, commencementDate: moved, modId: mod.id }, { by, note });
          else leases.update(mod.leaseId, { commencementDate: moved, changeNote: note }, { by });
        }
        raw.prepare("UPDATE mods SET applied_at = ?, applied_by = ? WHERE id = ?").run(now(), by, mod.id);
        noteEvent(mod.id, "applied", { by });
      });
    } catch (error) {
      if (!error.status || error.status >= 500) throw error;
      throw fail(409, `MOD ${mod.number} can't be applied to the lease as it stands. ${error.message}`);
    }
    return get(mod.id);
  }

  return {
    listTemplates, getTemplate, createTemplate, updateTemplate, removeTemplate, nextNumber, preview, list, get, create, update, remove, submit, approve, unapprove, withdraw, waiting, settings, saveSettings,
    documentTemplate, saveDocument, setLogo, logoFile, pdf, samplePdf, markSent, addCopy, apply
  };
}

module.exports = { createMods, KINDS, SECTION_KINDS, KIND_NAMES, STATUSES, STAGES, COPY_STAGES, TAGS, PARTIES, PARTY_NAMES, PLACES, DEFAULT_TEMPLATES, fill };

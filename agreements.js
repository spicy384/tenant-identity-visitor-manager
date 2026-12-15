/**
 * Agreements with companies other than leases, each with the papers kept with it
 * (stored-files.js).
 *
 * A facilities use agreement (kind "rental") is signed each time a company rents a room by the
 * hour, with or without a lease: the day, the room, the times, the hours between them and the
 * hourly rate. An agreement may set a minimum number of hours charged: a shorter rental is
 * charged for the minimum. Its amount (the hours charged at the rate) is billed by a charge (billing.js), logged from the agreement; until
 * that charge is on an invoice it follows the agreement, and after that what was rented stays as
 * it is. A room is rented to one company at a time.
 *
 * Any other agreement (kind "other") has a title and the dates it runs: from its start to its
 * end, or on if it has none.
 *
 * Status: unsigned until it has a signed date; then upcoming, active (a rental: today) or ended.
 */
const { dateInput, amountInput, text, money, fail } = require("./leases");

const KINDS = ["rental", "other"];
const RENTAL_TITLE = "Facilities Use Agreement";
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MAX_HOURLY_RATE = 100000;
const MAX_MIN_HOURS = 24;
// Home lists the rentals of today and this many days after.
const UPCOMING_DAYS = 30;

const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** A time of day in words: "9:00 am", "1:30 pm". */
function timeWords(time) {
  const m = TIME_RE.exec(String(time || ""));
  if (!m) return "";
  const hour = Number(m[1]);
  return `${hour % 12 || 12}:${m[2]} ${hour < 12 ? "am" : "pm"}`;
}

function timeInput(value, label) {
  if (!TIME_RE.test(String(value ?? ""))) throw fail(400, `Give the ${label} (as 09:00 or 13:30).`);
  return String(value);
}

/** The fewest hours a rental is charged for: none, or more than 0 and no more than a day, to the hundredth. */
function minHoursInput(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_MIN_HOURS) throw fail(400, `The minimum hours must be a number above 0, up to ${MAX_MIN_HOURS}. Leave it empty for no minimum.`);
  return Math.round(n * 100) / 100;
}

function createAgreements({ db, facilities, directory, files, billing, today, now = Date.now }) {
  const raw = db.raw;

  const SELECT = `SELECT a.*, c.name AS live_name, c.active AS company_active, o.name AS live_room, f.name AS floor_name, f.site_id AS site_id, s.name AS site_name,
      ch.amount AS charge_amount, ch.invoice_id AS charge_invoice_id, i.number AS invoice_number
    FROM agreements a
    LEFT JOIN companies c ON c.id = a.company_id
    LEFT JOIN offices o ON o.id = a.office_id
    LEFT JOIN floors f ON f.id = o.floor_id
    LEFT JOIN sites s ON s.id = f.site_id
    LEFT JOIN charges ch ON ch.id = a.charge_id
    LEFT JOIN invoices i ON i.id = ch.invoice_id`;

  function statusOf(r, day = today()) {
    if (!r.signed_date) return "unsigned";
    if (r.start_date > day) return "upcoming";
    const last = r.kind === "rental" ? r.start_date : r.end_date;
    return last && last < day ? "ended" : "active";
  }

  function documentsOf(agreementId) {
    return raw.prepare(`SELECT d.id, d.agreement_id AS agreementId, d.description, d.created_by AS createdBy, d.created_at AS createdAt, f.ref, f.name, f.type, f.size
      FROM agreement_documents d JOIN stored_files f ON f.id = d.file_id WHERE d.agreement_id = ? ORDER BY d.created_at, d.id`).all(agreementId);
  }

  function out(r, day = today()) {
    if (!r) return null;
    const rental = r.kind === "rental";
    // Charged for the time rented, or for the agreement's minimum when that is longer.
    const billedHours = rental ? Math.max(r.hours, r.min_hours || 0) : null;
    return {
      id: r.id,
      kind: r.kind,
      title: r.title,
      reference: r.reference || null,
      companyId: r.company_id || null,
      companyName: r.live_name || r.company_name,
      // false once the company is marked inactive; its agreements stay on record.
      companyActive: r.company_active !== 0,
      signedDate: r.signed_date || null,
      startDate: r.start_date,
      endDate: rental ? r.start_date : r.end_date || null,
      status: statusOf(r, day),
      // A rental: where and when, and what it comes to.
      room: rental ? { id: r.office_id || null, name: r.live_room || r.room_name || "A room no longer on the plan", floorName: r.floor_name || null, siteId: r.site_id || null, siteName: r.site_name || null } : null,
      startTime: rental ? r.start_time : null,
      endTime: rental ? r.end_time : null,
      hours: rental ? r.hours : null,
      minHours: rental ? r.min_hours ?? null : null,
      billedHours,
      hourlyRate: rental ? r.hourly_rate : null,
      amount: rental ? money(billedHours * r.hourly_rate) : null,
      itemId: rental ? r.item_id || null : null,
      // Its charge, once logged: billed once an invoice holds it.
      charge: r.charge_id ? { id: r.charge_id, amount: r.charge_amount, billed: Boolean(r.charge_invoice_id), invoiceId: r.charge_invoice_id || null, invoiceNumber: r.invoice_number || null } : null,
      notes: r.notes || null,
      documents: documentsOf(r.id),
      createdBy: r.created_by || null,
      createdAt: r.created_at,
      updatedBy: r.updated_by || null,
      updatedAt: r.updated_at
    };
  }

  /** Whether a caller who sees `companies` (a Set of ids, or null for every one) sees an agreement: its company is one of them. */
  const visible = (agreement, companies) => Boolean(agreement) && (!companies || companies.has(agreement.companyId));

  function get(id, { companies = null } = {}) {
    const agreement = out(raw.prepare(`${SELECT} WHERE a.id = ?`).get(Number(id)));
    return visible(agreement, companies) ? agreement : null;
  }

  /** Whether an agreement is of a status: one of its own, open (not over, or with something still to do), or unbilled (a rental with an amount and no charge). */
  function ofStatus(a, status) {
    const unbilled = a.kind === "rental" && a.amount > 0 && !a.charge;
    if (status === "unbilled") return unbilled;
    if (status === "open") return a.status !== "ended" || unbilled;
    return a.status === status;
  }

  /**
   * Agreements the caller sees, soonest first for those to come and latest first for the rest:
   * of a kind, of a status (ofStatus), for one company, or matching words.
   */
  function list({ companies = null, kind = null, status = null, companyId = null, q = "" } = {}) {
    const day = today();
    const where = [];
    const params = [];
    if (KINDS.includes(kind)) { where.push("a.kind = ?"); params.push(kind); }
    if (companyId) { where.push("a.company_id = ?"); params.push(Number(companyId)); }
    const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
    return raw.prepare(`${SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY a.start_date DESC, a.start_time DESC, a.id DESC`).all(...params)
      .map((r) => out(r, day))
      .filter((a) => visible(a, companies) && (!status || ofStatus(a, status))
        && words.every((w) => [a.companyName, a.title, a.reference, a.room?.name].some((s) => String(s || "").toLowerCase().includes(w))))
      .sort((a, b) => {
        const ahead = (x) => (x.startDate >= day ? 0 : 1);
        if (ahead(a) !== ahead(b)) return ahead(a) - ahead(b);
        const order = `${a.startDate} ${a.startTime || ""}`.localeCompare(`${b.startDate} ${b.startTime || ""}`);
        return ahead(a) === 0 ? order : -order;
      });
  }

  /**
   * Rooms rented today and in the days after, soonest first, for Home: those the caller sees,
   * at one site if asked (the room's).
   */
  function upcomingRentals({ companies = null, siteId = null, days = UPCOMING_DAYS } = {}) {
    const day = today();
    const last = new Date(Date.parse(`${day}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
    return raw.prepare(`${SELECT} WHERE a.kind = 'rental' AND a.start_date >= ? AND a.start_date <= ? ORDER BY a.start_date, a.start_time, a.id`).all(day, last)
      .map((r) => out(r, day))
      .filter((a) => visible(a, companies) && (!siteId || a.room.siteId === Number(siteId)));
  }

  /** Another company's rental of the same room at an overlapping time that day, if any. */
  function clash(officeId, date, startTime, endTime, exceptId = null) {
    return raw.prepare(`SELECT a.id, a.start_time, a.end_time, coalesce(c.name, a.company_name) AS company FROM agreements a LEFT JOIN companies c ON c.id = a.company_id
      WHERE a.kind = 'rental' AND a.office_id = ? AND a.start_date = ? AND a.id != ? AND a.start_time < ? AND a.end_time > ? ORDER BY a.start_time LIMIT 1`)
      .get(officeId, date, exceptId || 0, endTime, startTime) || null;
  }

  /** What was sent, checked: the whole of a new agreement, or the fields given of an existing one. scope: the caller's sites, for the room. */
  function clean(input, existing, scope) {
    const kind = existing ? existing.kind : KINDS.includes(input.kind) ? input.kind : null;
    if (!kind) throw fail(400, "Say what kind of agreement it is: a facilities use agreement for renting a room, or another agreement.");
    const rental = kind === "rental";
    const v = { kind };
    if (input.companyId !== undefined || !existing) {
      const company = directory.getCompany(Number(input.companyId));
      if (!company) throw fail(400, "Choose the company.");
      v.company = company;
    }
    if (input.title !== undefined || !existing) {
      v.title = text(input.title, 120) || (rental ? RENTAL_TITLE : null);
      if (!v.title) throw fail(400, "Give the agreement a title: what it is.");
    }
    if (input.reference !== undefined) v.reference = text(input.reference, 60);
    if (input.signedDate !== undefined) v.signedDate = dateInput(input.signedDate, "date it was signed", { optional: true });
    if (input.notes !== undefined) v.notes = text(input.notes, 2000);
    if (!rental) {
      if (input.startDate !== undefined || !existing) v.startDate = dateInput(input.startDate, "date it starts");
      if (input.endDate !== undefined) v.endDate = dateInput(input.endDate, "date it ends", { optional: true });
      const starts = v.startDate ?? existing?.startDate;
      const ends = v.endDate !== undefined ? v.endDate : existing?.endDate;
      if (ends && ends < starts) throw fail(400, "The agreement ends before it starts.");
      return v;
    }
    if (input.date !== undefined || !existing) v.startDate = dateInput(input.date, "day of the rental");
    if (input.officeId !== undefined || !existing) {
      const office = facilities.getOffice(Number(input.officeId), { scope });
      if (!office) throw fail(400, "Choose the room being rented.");
      if (office.unavailable) throw fail(400, `${office.name} is marked unavailable.`);
      v.office = office;
    }
    if (input.startTime !== undefined || !existing) v.startTime = timeInput(input.startTime, "time it starts");
    if (input.endTime !== undefined || !existing) v.endTime = timeInput(input.endTime, "time it ends");
    if (input.hourlyRate !== undefined || !existing) v.hourlyRate = amountInput(input.hourlyRate, "hourly rate", { optional: false, max: MAX_HOURLY_RATE });
    if (input.minHours !== undefined) v.minHours = minHoursInput(input.minHours);
    if (input.itemId !== undefined) {
      v.itemId = input.itemId === null || input.itemId === "" ? null : Number(input.itemId);
      if (v.itemId !== null && !raw.prepare("SELECT 1 FROM charge_items WHERE id = ?").get(v.itemId)) throw fail(400, "That isn't on the price list.");
    }
    const startTime = v.startTime ?? existing.startTime;
    const endTime = v.endTime ?? existing.endTime;
    if (minutesOf(endTime) <= minutesOf(startTime)) throw fail(400, "The rental ends before it starts. A rental is within one day.");
    v.hours = Math.round(((minutesOf(endTime) - minutesOf(startTime)) / 60) * 100) / 100;
    const officeId = v.office ? v.office.id : existing.room.id;
    const other = officeId ? clash(officeId, v.startDate ?? existing.startDate, startTime, endTime, existing?.id) : null;
    if (other) throw fail(409, `${v.office ? v.office.name : existing.room.name} is already rented then: ${timeWords(other.start_time)} to ${timeWords(other.end_time)}, by ${other.company}.`);
    return v;
  }

  /** The charge a rental is billed by: the hours charged (its own, or its minimum) at its hourly rate, on its day. */
  function chargeOf(a) {
    const what = `${a.title}${a.reference ? ` ${a.reference}` : ""}${a.billedHours > a.hours ? `, ${a.minHours}-hour minimum` : ""}`;
    return {
      companyId: a.companyId,
      date: a.startDate,
      itemId: a.itemId,
      description: `${a.room.name}, ${timeWords(a.startTime)} to ${timeWords(a.endTime)} (${what})`.slice(0, 200),
      quantity: a.billedHours,
      unit: "hour",
      rate: a.hourlyRate
    };
  }

  /** A new agreement. scope: the caller's sites, for the room of a rental. */
  function create(input = {}, { scope = null, by = null } = {}) {
    const v = clean(input, null, scope);
    const t = now();
    const id = Number(raw.prepare(`INSERT INTO agreements (kind, title, reference, company_id, company_name, signed_date, start_date, end_date, office_id, room_name, start_time, end_time, hours, min_hours, hourly_rate, item_id, notes, created_by, created_at, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(v.kind, v.title, v.reference ?? null, v.company.id, v.company.name, v.signedDate ?? null, v.startDate, v.endDate ?? null,
      v.office?.id ?? null, v.office?.name ?? null, v.startTime ?? null, v.endTime ?? null, v.hours ?? null, v.minHours ?? null, v.hourlyRate ?? null, v.itemId ?? null, v.notes ?? null, by, t, by, t).lastInsertRowid);
    return get(id);
  }

  /**
   * Changes an agreement. A rental's charge follows it until an invoice holds the charge; after
   * that its company, day, room, times, minimum and rate stay as they were billed.
   */
  function update(id, input = {}, { scope = null, by = null } = {}) {
    const existing = get(id);
    if (!existing) throw fail(404, "No such agreement.");
    const v = clean(input, existing, scope);
    const next = {
      title: v.title ?? existing.title,
      reference: v.reference !== undefined ? v.reference : existing.reference,
      companyId: v.company ? v.company.id : existing.companyId,
      companyName: v.company ? v.company.name : existing.companyName,
      signedDate: v.signedDate !== undefined ? v.signedDate : existing.signedDate,
      startDate: v.startDate ?? existing.startDate,
      endDate: existing.kind === "rental" ? null : v.endDate !== undefined ? v.endDate : existing.endDate,
      officeId: v.office ? v.office.id : existing.room?.id ?? null,
      roomName: v.office ? v.office.name : existing.room?.name ?? null,
      startTime: v.startTime ?? existing.startTime,
      endTime: v.endTime ?? existing.endTime,
      hours: v.hours ?? existing.hours,
      minHours: v.minHours !== undefined ? v.minHours : existing.minHours,
      hourlyRate: v.hourlyRate ?? existing.hourlyRate,
      itemId: v.itemId !== undefined ? v.itemId : existing.itemId,
      notes: v.notes !== undefined ? v.notes : existing.notes
    };
    const billedAs = (a) => [a.companyId, a.startDate, a.officeId ?? a.room?.id ?? null, a.startTime, a.endTime, a.minHours ?? "", a.hourlyRate].join("|");
    const rebilled = existing.charge && billedAs(next) !== billedAs(existing);
    if (rebilled && existing.charge.billed) throw fail(409, `Its charge is on invoice ${existing.charge.invoiceNumber || "(a draft)"}; take the charge off the invoice first to change what was rented.`);
    db.transaction(() => {
      raw.prepare(`UPDATE agreements SET title = ?, reference = ?, company_id = ?, company_name = ?, signed_date = ?, start_date = ?, end_date = ?, office_id = ?, room_name = ?, start_time = ?, end_time = ?, hours = ?, min_hours = ?, hourly_rate = ?, item_id = ?, notes = ?, updated_by = ?, updated_at = ? WHERE id = ?`)
        .run(next.title, next.reference, next.companyId, next.companyName, next.signedDate, next.startDate, next.endDate, next.officeId, next.roomName, next.startTime, next.endTime, next.hours, next.minHours, next.hourlyRate, next.itemId, next.notes, by, now(), existing.id);
      // The charge says what the agreement says, while it can still be changed.
      if (existing.charge && !existing.charge.billed) billing.updateCharge(existing.charge.id, chargeOf(get(existing.id)));
    });
    return get(existing.id);
  }

  /** Logs the charge a rental is billed by, for Finance to invoice. */
  function logCharge(id, { by = null } = {}) {
    const a = get(id);
    if (!a) throw fail(404, "No such agreement.");
    if (a.kind !== "rental") throw fail(400, "Only a facilities use agreement is billed by the hour.");
    if (a.charge) throw fail(409, "Its charge is already logged.");
    if (!a.companyId) throw fail(409, "Its company is no longer in the directory.");
    if (!(a.amount > 0)) throw fail(400, "There is nothing to bill: its hourly rate is $0.");
    db.transaction(() => {
      const charge = billing.createCharge(chargeOf(a), { by });
      raw.prepare("UPDATE agreements SET charge_id = ? WHERE id = ?").run(charge.id, a.id);
    });
    return get(a.id);
  }

  /** Takes a rental's charge away again: not one an invoice holds. */
  function removeCharge(id) {
    const a = get(id);
    if (!a) throw fail(404, "No such agreement.");
    if (!a.charge) throw fail(409, "It has no charge.");
    db.transaction(() => {
      billing.removeCharge(a.charge.id);
      raw.prepare("UPDATE agreements SET charge_id = NULL WHERE id = ?").run(a.id);
    });
    return get(a.id);
  }

  /** Deletes an agreement with its documents, and its charge if no invoice holds it; one that has been invoiced stays. */
  function remove(id) {
    const a = get(id);
    if (!a) throw fail(404, "No such agreement.");
    if (a.charge?.billed) throw fail(409, `Its charge is on invoice ${a.charge.invoiceNumber || "(a draft)"}: an agreement that has been invoiced stays on record.`);
    const fileIds = raw.prepare("SELECT file_id FROM agreement_documents WHERE agreement_id = ?").all(a.id).map((r) => r.file_id);
    db.transaction(() => {
      if (a.charge) billing.removeCharge(a.charge.id);
      raw.prepare("DELETE FROM agreements WHERE id = ?").run(a.id);
      for (const fileId of fileIds) files.remove(fileId);
    });
    return a;
  }

  // --- its documents ------------------------------------------------------------------------------

  /** Keeps a paper with an agreement: the signed agreement, or anything that goes with it. */
  function addDocument(agreementId, file, { description } = {}, { by = null } = {}) {
    let id;
    db.transaction(() => {
      const stored = files.save(file, { by });
      id = Number(raw.prepare("INSERT INTO agreement_documents (agreement_id, file_id, description, created_by, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(agreementId, stored.id, text(description, 200), by, now()).lastInsertRowid);
    });
    return documentsOf(agreementId).find((d) => d.id === id);
  }

  /** A document (no contents) by its id, for the agreement it belongs to. */
  function getDocument(id) {
    const r = raw.prepare("SELECT agreement_id FROM agreement_documents WHERE id = ?").get(Number(id));
    return r ? documentsOf(r.agreement_id).find((d) => d.id === Number(id)) : null;
  }

  /** Removes a document and its file. */
  function removeDocument(id) {
    const r = raw.prepare("SELECT file_id FROM agreement_documents WHERE id = ?").get(Number(id));
    if (!r) return;
    db.transaction(() => {
      raw.prepare("DELETE FROM agreement_documents WHERE id = ?").run(Number(id));
      files.remove(r.file_id);
    });
  }

  /** A document's file with its contents, and its agreement, by the file's ref. Only an agreement's documents are found this way. */
  function documentFile(ref) {
    if (typeof ref !== "string" || ref.length > 64) return null;
    return raw.prepare("SELECT d.agreement_id AS agreementId, f.name, f.type, f.data FROM agreement_documents d JOIN stored_files f ON f.id = d.file_id WHERE f.ref = ?").get(ref) || null;
  }

  /** Rooms a rental can be for, at the caller's sites: those shared by everyone (conference rooms) first. */
  function rooms({ scope = null } = {}) {
    return facilities.listOffices({ scope })
      .filter((o) => !o.unavailable)
      .map((o) => ({ id: o.id, name: o.name, floorName: o.floorName, siteId: o.siteId, siteName: o.siteName, type: o.roomType?.name || null, shared: !o.assignable }))
      .sort((a, b) => Number(b.shared) - Number(a.shared) || String(a.siteName).localeCompare(String(b.siteName)) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  }

  return { list, upcomingRentals, get, create, update, remove, logCharge, removeCharge, addDocument, getDocument, removeDocument, documentFile, rooms, statusOf };
}

module.exports = { createAgreements, timeWords, KINDS, RENTAL_TITLE, UPCOMING_DAYS };

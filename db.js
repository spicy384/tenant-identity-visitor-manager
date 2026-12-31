/**
 * The encrypted database. One SQLCipher file (AES-256 pages, HMAC-SHA512) opened with
 * a key that lives outside the data directory (db-key.js). Everything the app keeps is
 * in here: the directory, custom fields, roles and field access, sites and their logos,
 * accounts, sessions, settings and the audit log. Its WAL file is encrypted the same
 * way, and temporary tables stay in memory, so nothing readable is written to disk.
 *
 * Accounts, sessions and the Entra settings are JSON documents in the `documents`
 * table rather than tables of their own: they were JSON files in the apps this one
 * grew from, and keeping their shape keeps the sign-in code the same.
 */
const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3-multiple-ciphers");

const DB_FILE = "identity.db";
// 1: directory, fields, roles, sites. 2: visitors, their links, visits, kiosk devices.
// 3: API clients. 4: badges, clearances, building staff, visitor events. 5: clearance validation.
// 6: badge template images, and which roles see clearance levels. 7: kiosk visits waiting for a badge.
// 8: facilities (floors, offices, office assignments, rates) and the roles that reach them.
// 9: room types and classified subcategories, each with a color.
const SCHEMA_VERSION = 10;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/** Applies the cipher and key to a freshly opened connection. */
function applyKey(db, key) {
  db.pragma("cipher = 'sqlcipher'");
  db.pragma("legacy = 4");
  db.pragma(`key = "x'${key}'"`);
}

/** Opens `file` with `key`, failing with a clear message when the key does not fit. */
function openEncrypted(file, key) {
  const db = new Database(file);
  applyKey(db, key);
  try {
    db.prepare("SELECT count(*) FROM sqlite_master").get();
  } catch (error) {
    db.close();
    if (/not a database|encrypted/i.test(error.message)) {
      throw fail(500, `The database key does not open ${file}. Use the key this database was created with; without it the data cannot be read.`);
    }
    throw error;
  }
  return db;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS documents (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  username TEXT,
  ip TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS audit_at ON audit(at);

CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  kiosk_name TEXT,
  welcome TEXT,
  address TEXT,
  time_zone TEXT NOT NULL DEFAULT 'UTC',
  end_of_day TEXT,
  logo BLOB,
  logo_type TEXT,
  logo_updated_at INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- The installation's own logo, in place of the standard mark (branding.js): "light", and
-- optionally "dark" for dark pages.
CREATE TABLE IF NOT EXISTS app_logos (
  slot TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  data BLOB NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  phone TEXT,
  email TEXT,
  website TEXT,
  address TEXT,
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS company_sites (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  suite TEXT,
  PRIMARY KEY (company_id, site_id)
);
CREATE INDEX IF NOT EXISTS company_sites_site ON company_sites(site_id);

-- A company's points of contact (PoCs): who to reach there and what for, as free text, in the
-- order added. Not people in the directory: a PoC may be anyone, anywhere.
CREATE TABLE IF NOT EXISTS company_contacts (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role TEXT,
  name TEXT,
  email TEXT,
  phone TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  -- Left out of the email to all PoCs (Tenants > PoCs).
  no_group_email INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS company_contacts_company ON company_contacts(company_id);

CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  site_id INTEGER REFERENCES sites(id),
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  preferred_name TEXT,
  job_title TEXT,
  email TEXT,
  work_phone TEXT,
  mobile TEXT,
  can_host INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS people_company ON people(company_id);
CREATE INDEX IF NOT EXISTS people_updated ON people(updated_at);

CREATE TABLE IF NOT EXISTS field_definitions (
  id INTEGER PRIMARY KEY,
  entity TEXT NOT NULL,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  type TEXT NOT NULL,
  choices TEXT,
  required INTEGER NOT NULL DEFAULT 0,
  record_id INTEGER,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (entity, key)
);

CREATE TABLE IF NOT EXISTS field_values (
  field_id INTEGER NOT NULL REFERENCES field_definitions(id) ON DELETE CASCADE,
  record_id INTEGER NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (field_id, record_id)
);
CREATE INDEX IF NOT EXISTS field_values_record ON field_values(record_id);

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  kind TEXT NOT NULL DEFAULT 'user',
  built_in INTEGER NOT NULL DEFAULT 0,
  directory TEXT NOT NULL DEFAULT 'read',
  visitors TEXT NOT NULL DEFAULT 'none',
  position INTEGER NOT NULL DEFAULT 100,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS field_policies (
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  entity TEXT NOT NULL,
  field TEXT NOT NULL,
  access TEXT NOT NULL,
  PRIMARY KEY (role_id, entity, field)
);

CREATE TABLE IF NOT EXISTS visitors (
  id INTEGER PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  organization TEXT,
  email TEXT,
  phone TEXT,
  notes TEXT,
  verified INTEGER NOT NULL DEFAULT 0,
  blocked INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'staff',
  last_visit_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS visitors_verified ON visitors(verified);

CREATE TABLE IF NOT EXISTS visitor_links (
  visitor_id INTEGER NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  host_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
  notes TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (visitor_id, company_id)
);
CREATE INDEX IF NOT EXISTS visitor_links_company ON visitor_links(company_id);

CREATE TABLE IF NOT EXISTS kiosks (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  token_hash TEXT UNIQUE,
  pairing_hash TEXT UNIQUE,
  pairing_expires_at INTEGER,
  paired_at INTEGER,
  last_seen_at INTEGER,
  last_ip TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  visitor_id INTEGER NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  company_name TEXT,
  host_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
  host_name TEXT,
  purpose TEXT,
  checked_in_at INTEGER NOT NULL,
  checked_in_by TEXT,
  kiosk_id INTEGER REFERENCES kiosks(id) ON DELETE SET NULL,
  checked_out_at INTEGER,
  checkout_method TEXT,
  checked_out_by TEXT
);
CREATE INDEX IF NOT EXISTS visits_open ON visits(site_id, checked_out_at);
CREATE INDEX IF NOT EXISTS visits_in ON visits(checked_in_at);
CREATE INDEX IF NOT EXISTS visits_visitor ON visits(visitor_id);

-- Corrections to when a visitor arrived or left, each with why and who made it.
-- field: 'in' or 'out'; from_at is null when a visit still open was given its check-out.
CREATE TABLE IF NOT EXISTS visit_time_changes (
  id INTEGER PRIMARY KEY,
  visit_id INTEGER NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  field TEXT NOT NULL,
  from_at INTEGER,
  to_at INTEGER NOT NULL,
  reason TEXT NOT NULL,
  changed_by TEXT,
  changed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS visit_time_changes_visit ON visit_time_changes(visit_id);

-- What staff note against a visit in the log, each with who wrote it and when.
CREATE TABLE IF NOT EXISTS visit_comments (
  id INTEGER PRIMARY KEY,
  visit_id INTEGER NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS visit_comments_visit ON visit_comments(visit_id);

-- What was changed on a visit's entry after it was recorded (times apart, which are in
-- visit_time_changes): field is site, company, contact, purpose, id (the ID shown), comment (one
-- removed) or badge (one entered later, or its number corrected); what it was, what it became, why, who changed it and when.
CREATE TABLE IF NOT EXISTS visit_changes (
  id INTEGER PRIMARY KEY,
  visit_id INTEGER NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  field TEXT NOT NULL,
  from_text TEXT,
  to_text TEXT,
  reason TEXT,
  changed_by TEXT,
  changed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS visit_changes_visit ON visit_changes(visit_id);

CREATE TABLE IF NOT EXISTS api_clients (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  role_id TEXT NOT NULL REFERENCES roles(id),
  sites TEXT,
  can_write INTEGER NOT NULL DEFAULT 0,
  key_hash TEXT UNIQUE,
  key_hint TEXT,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  last_ip TEXT
);
CREATE INDEX IF NOT EXISTS companies_updated ON companies(updated_at);

CREATE TABLE IF NOT EXISTS clearance_levels (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  rank INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- No longer used: a badge's clearance level says it all, none being Uncleared. Kept
-- so older databases open as they were; badges.classification_id with it.
CREATE TABLE IF NOT EXISTS badge_classifications (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  requires_clearance INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- A badge is its facility code (optional, 2-3 digits, as in CCURE 9000) and its number; the
-- same number may be under several facility codes. Unique together (badgeKeyIndex below).
CREATE TABLE IF NOT EXISTS badges (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL COLLATE NOCASE,
  facility_code TEXT,
  type TEXT NOT NULL,
  classification_id INTEGER REFERENCES badge_classifications(id),
  clearance_level_id INTEGER REFERENCES clearance_levels(id),
  site_id INTEGER REFERENCES sites(id),
  status TEXT NOT NULL DEFAULT 'active',
  notes TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- The sites a badge is valid at; none listed means every site.
CREATE TABLE IF NOT EXISTS badge_sites (
  badge_id INTEGER NOT NULL REFERENCES badges(id) ON DELETE CASCADE,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  PRIMARY KEY (badge_id, site_id)
);
CREATE INDEX IF NOT EXISTS badge_sites_site ON badge_sites(site_id);

CREATE TABLE IF NOT EXISTS badge_assignments (
  id INTEGER PRIMARY KEY,
  badge_id INTEGER NOT NULL REFERENCES badges(id) ON DELETE CASCADE,
  holder_kind TEXT NOT NULL,
  holder_id INTEGER NOT NULL,
  holder_name TEXT NOT NULL,
  holder_company TEXT,
  visit_id INTEGER REFERENCES visits(id) ON DELETE SET NULL,
  assigned_at INTEGER NOT NULL,
  assigned_by TEXT,
  returned_at INTEGER,
  returned_by TEXT,
  outcome TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS badge_assignments_badge ON badge_assignments(badge_id, assigned_at);
CREATE INDEX IF NOT EXISTS badge_assignments_holder ON badge_assignments(holder_kind, holder_id);
CREATE UNIQUE INDEX IF NOT EXISTS badge_assignments_one_open ON badge_assignments(badge_id) WHERE returned_at IS NULL;

CREATE TABLE IF NOT EXISTS visitor_events (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  start_time TEXT,
  end_time TEXT,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  host_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
  notes TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS visitor_events_day ON visitor_events(site_id, date);

-- The visitor badges kept for a visitor, in the order reserved. A visitor may have several, and
-- one badge may be kept for several visitors (a badge that opens more doors, say).
CREATE TABLE IF NOT EXISTS visitor_reserved_badges (
  visitor_id INTEGER NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  badge_id INTEGER NOT NULL REFERENCES badges(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (visitor_id, badge_id)
);
CREATE INDEX IF NOT EXISTS visitor_reserved_badges_badge ON visitor_reserved_badges(badge_id);

-- A visitor and a person in the directory who look alike, and staff said are different people
-- (duplicates.js): not offered as duplicates again.
CREATE TABLE IF NOT EXISTS not_duplicates (
  visitor_id INTEGER NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  said_by TEXT,
  said_at INTEGER NOT NULL,
  PRIMARY KEY (visitor_id, person_id)
);

CREATE TABLE IF NOT EXISTS event_guests (
  event_id INTEGER NOT NULL REFERENCES visitor_events(id) ON DELETE CASCADE,
  visitor_id INTEGER NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  visit_id INTEGER REFERENCES visits(id) ON DELETE SET NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (event_id, visitor_id)
);
CREATE INDEX IF NOT EXISTS event_guests_visitor ON event_guests(visitor_id);

-- People in the directory on an event's list (visitor_events.include_people): where it is, even
-- they need a visitor badge. badge_id is the one picked ahead; assignment_id the badge lent to
-- them for it, which says whether they've come (it isn't a visit).
CREATE TABLE IF NOT EXISTS event_people (
  event_id INTEGER NOT NULL REFERENCES visitor_events(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  badge_id INTEGER REFERENCES badges(id) ON DELETE SET NULL,
  assignment_id INTEGER REFERENCES badge_assignments(id) ON DELETE SET NULL,
  added_by TEXT,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (event_id, person_id)
);
CREATE INDEX IF NOT EXISTS event_people_person ON event_people(person_id);

-- An event's points of contact, in the order given. The first is also visitor_events.host_id.
CREATE TABLE IF NOT EXISTS event_contacts (
  event_id INTEGER NOT NULL REFERENCES visitor_events(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id, person_id)
);
CREATE INDEX IF NOT EXISTS event_contacts_person ON event_contacts(person_id);

-- A visit's points of contact, in the order given. The first is also visits.host_id, and
-- visits.host_name keeps all their names as they were, so the log still reads after someone leaves.
CREATE TABLE IF NOT EXISTS visit_contacts (
  visit_id INTEGER NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (visit_id, person_id)
);
CREATE INDEX IF NOT EXISTS visit_contacts_person ON visit_contacts(person_id);

-- Requests for the Security role to validate someone's clearance. The last four of an SSN
-- given with one is never stored here (clearance.js keeps it in memory only); had_digits
-- just says some were given.
CREATE TABLE IF NOT EXISTS clearance_requests (
  id INTEGER PRIMARY KEY,
  holder_kind TEXT NOT NULL,
  holder_id INTEGER NOT NULL,
  requested_by TEXT,
  requested_at INTEGER NOT NULL,
  note TEXT,
  had_digits INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  resolved_by TEXT,
  resolved_at INTEGER,
  level_id INTEGER REFERENCES clearance_levels(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS clearance_requests_open ON clearance_requests(status, holder_kind, holder_id);

-- What a badge of each clearance level looks like, for staff who may not see level names:
-- one image for tenant (and personnel) badges and one for visitor badges per level, and a
-- pair for uncleared badges (level_key 0). ref is random and changes with each upload, so
-- an image's address says nothing about its level.
CREATE TABLE IF NOT EXISTS badge_templates (
  level_key INTEGER NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL UNIQUE,
  image BLOB NOT NULL,
  image_type TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (level_key, kind)
);

-- Facilities (facilities.js): each site's floors with a floor plan image, the offices drawn
-- on them (points: their outline as [x, y] fractions of the plan; x, y, w, h: the box around it),
-- the plan's size in pixels and its scale (scale_feet: how many feet its full width spans,
-- from a line of known length, scale_line), which company has each office and when
-- (dates are YYYY-MM-DD; end_date is the last day, NULL for no end), and rates per square
-- foot per month: a site's default, an office's own, and a company's, which wins.
CREATE TABLE IF NOT EXISTS floors (
  id INTEGER PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id),
  name TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  plan BLOB,
  plan_type TEXT,
  plan_ref TEXT UNIQUE,
  plan_width INTEGER,
  plan_height INTEGER,
  scale_feet REAL,
  scale_line TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS floors_name ON floors(site_id, name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS offices (
  id INTEGER PRIMARY KEY,
  floor_id INTEGER NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sqft REAL,
  rate REAL,
  unavailable INTEGER NOT NULL DEFAULT 0,
  x REAL,
  y REAL,
  w REAL,
  h REAL,
  points TEXT,
  notes TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS offices_name ON offices(floor_id, name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS office_assignments (
  id INTEGER PRIMARY KEY,
  office_id INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT,
  notes TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS office_assignments_office ON office_assignments(office_id, start_date);
CREATE INDEX IF NOT EXISTS office_assignments_company ON office_assignments(company_id);

-- No longer used: rates go by classification now (site_class_rates, company_class_rates), these
-- having been copied to each. Kept so older databases open as they were; company_rates with it.
CREATE TABLE IF NOT EXISTS site_rates (
  site_id INTEGER PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  rate REAL NOT NULL,
  updated_at INTEGER NOT NULL
);

-- A site's and a company's rate for each classification (class_key: a room class's id, or 0 for
-- unclassified rooms).
CREATE TABLE IF NOT EXISTS site_class_rates (
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  class_key INTEGER NOT NULL,
  rate REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (site_id, class_key)
);

CREATE TABLE IF NOT EXISTS company_class_rates (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  class_key INTEGER NOT NULL,
  rate REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, class_key)
);

-- A lease's own rate for each classification, as it was at the start of the lease.
CREATE TABLE IF NOT EXISTS lease_class_rates (
  lease_id INTEGER NOT NULL REFERENCES leases(id) ON DELETE CASCADE,
  class_key INTEGER NOT NULL,
  rate REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (lease_id, class_key)
);

-- Kinds of room (Office, Conference Room, ...), each with a color for the plan and whether it
-- is assigned to companies; and the subcategories of a classified room (SCAR, SCIF). A room with
-- no subcategory is unclassified (its color is the setting facilities.unclassified_color).
CREATE TABLE IF NOT EXISTS room_types (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  color TEXT NOT NULL,
  assignable INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS room_classes (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  color TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- A lease: a company's agreement for offices from a start date to an end date (none: it runs
-- on). Its offices are its office assignments (office_assignments.lease_id), which carry the
-- same company and dates. Rent comes from the rates (each office's square feet times its rate)
-- or is a fixed monthly amount, which goes up by escalation_pct on each anniversary.
CREATE TABLE IF NOT EXISTS leases (
  id INTEGER PRIMARY KEY,
  reference TEXT,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT,
  rent_mode TEXT NOT NULL DEFAULT 'rates',
  monthly_rent REAL,
  deposit REAL,
  escalation_pct REAL,
  notes TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS leases_company ON leases(company_id);

-- The price list of things billed to tenants (After-hours HVAC, per hour; Key replacement, each).
CREATE TABLE IF NOT EXISTS charge_items (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  unit TEXT NOT NULL DEFAULT 'each',
  rate REAL NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- A charge to a tenant: from the price list or one-off. Billed once an invoice holds it.
CREATE TABLE IF NOT EXISTS charges (
  id INTEGER PRIMARY KEY,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  date TEXT NOT NULL,
  item_id INTEGER REFERENCES charge_items(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit TEXT,
  rate REAL NOT NULL,
  amount REAL NOT NULL,
  notes TEXT,
  invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS charges_company ON charges(company_id, date);
CREATE INDEX IF NOT EXISTS charges_invoice ON charges(invoice_id);

-- Invoices: a draft until issued, when it gets its number; void ones stay, numbered, as history.
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY,
  number TEXT UNIQUE,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  period TEXT,
  issue_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  total REAL NOT NULL DEFAULT 0,
  notes TEXT,
  qbo_id TEXT,
  qbo_synced_at INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  issued_by TEXT,
  issued_at INTEGER,
  voided_by TEXT,
  voided_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS invoices_company ON invoices(company_id, status);

-- An invoice's lines: rent for a lease and a month, a charge, or an adjustment typed in.
CREATE TABLE IF NOT EXISTS invoice_lines (
  id INTEGER PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  description TEXT NOT NULL,
  quantity REAL NOT NULL DEFAULT 1,
  unit TEXT,
  rate REAL NOT NULL,
  amount REAL NOT NULL,
  lease_id INTEGER REFERENCES leases(id) ON DELETE SET NULL,
  period TEXT,
  charge_id INTEGER REFERENCES charges(id) ON DELETE SET NULL,
  item_name TEXT,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS invoice_lines_invoice ON invoice_lines(invoice_id);
CREATE INDEX IF NOT EXISTS invoice_lines_lease ON invoice_lines(lease_id, period);

-- A lease made by an office leaving a lease of several (its dates changed in Rooms): the months
-- that lease (by_lease_id) had invoiced with the office in it, which are not billed again on
-- this one for as long as those invoices stand.
CREATE TABLE IF NOT EXISTS lease_covered_periods (
  lease_id INTEGER NOT NULL REFERENCES leases(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  by_lease_id INTEGER NOT NULL REFERENCES leases(id) ON DELETE CASCADE,
  PRIMARY KEY (lease_id, period)
);

-- Payments against issued invoices; from QuickBooks too (qbo_id) when it is connected.
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  date TEXT NOT NULL,
  amount REAL NOT NULL,
  method TEXT NOT NULL,
  reference TEXT,
  notes TEXT,
  source TEXT NOT NULL DEFAULT 'app',
  qbo_id TEXT UNIQUE,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_invoice ON payments(invoice_id);

CREATE TABLE IF NOT EXISTS company_rates (
  company_id INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  rate REAL NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Files people upload (stored-files.js): certificates of insurance and lease documents. Kept in
-- here, so they are encrypted and backed up with everything else. ref is random and is the
-- file's address, which says nothing about what it is.
CREATE TABLE IF NOT EXISTS stored_files (
  id INTEGER PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL
);

-- The papers kept with a lease (leases.js): its agreement, amendments and supporting documents.
CREATE TABLE IF NOT EXISTS lease_documents (
  id INTEGER PRIMARY KEY,
  lease_id INTEGER NOT NULL REFERENCES leases(id) ON DELETE CASCADE,
  file_id INTEGER NOT NULL REFERENCES stored_files(id),
  kind TEXT NOT NULL,
  description TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS lease_documents_lease ON lease_documents(lease_id);

-- What changed in a lease after it was made: a room added, removed or swapped from a date
-- (effective_date: the first day of the change), its dates changed, or its terms edited
-- (no date: the whole lease), each with the monthly rent before and after.
CREATE TABLE IF NOT EXISTS lease_changes (
  id INTEGER PRIMARY KEY,
  lease_id INTEGER NOT NULL REFERENCES leases(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  effective_date TEXT,
  summary TEXT NOT NULL,
  monthly_before REAL,
  monthly_after REAL,
  note TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS lease_changes_lease ON lease_changes(lease_id);

-- MODs (mods.js): the formal modifications to a lease that Contracts issues. A MOD is made of
-- sections, each from a section template (its wording with places for the lease's own dates,
-- rooms and rents), and one pricing block; all of it is the JSON in content. Once sent on from
-- draft, what it said then is kept in snapshot.
CREATE TABLE IF NOT EXISTS mod_templates (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  wording TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mods (
  id INTEGER PRIMARY KEY,
  lease_id INTEGER NOT NULL REFERENCES leases(id) ON DELETE CASCADE,
  number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  content TEXT NOT NULL,
  snapshot TEXT,
  notes TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_by TEXT,
  updated_at INTEGER NOT NULL,
  submitted_by TEXT,
  submitted_at INTEGER,
  approved_at INTEGER
);
CREATE INDEX IF NOT EXISTS mods_lease ON mods(lease_id);
-- The approvals a MOD in review has: one for each party that has given its own (operations,
-- contracts, finance). And what has happened to a MOD since it was first sent, for its history.
CREATE TABLE IF NOT EXISTS mod_reviews (
  mod_id INTEGER NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
  party TEXT NOT NULL,
  signed_by TEXT,
  signed_at INTEGER NOT NULL,
  PRIMARY KEY (mod_id, party)
);
CREATE TABLE IF NOT EXISTS mod_events (
  id INTEGER PRIMARY KEY,
  mod_id INTEGER NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  party TEXT,
  note TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mod_events_mod ON mod_events(mod_id);
-- The rent a MOD gives a lease from a date (rent-steps.js): one flat rent, or a monthly rent for
-- each room (lease_rent_step_rooms: for the share of the room the lease has), as they were on
-- that day; yearly increases carry on from them. commencement_date is set when the step moved
-- the commencement date, with what it was before (null: the lease's start).
CREATE TABLE IF NOT EXISTS lease_rent_steps (
  id INTEGER PRIMARY KEY,
  lease_id INTEGER NOT NULL REFERENCES leases(id) ON DELETE CASCADE,
  mod_id INTEGER REFERENCES mods(id) ON DELETE SET NULL,
  effective_date TEXT NOT NULL,
  mode TEXT NOT NULL,
  flat_monthly REAL,
  commencement_date TEXT,
  prior_commencement TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (lease_id, effective_date)
);
CREATE TABLE IF NOT EXISTS lease_rent_step_rooms (
  step_id INTEGER NOT NULL REFERENCES lease_rent_steps(id) ON DELETE CASCADE,
  office_id INTEGER NOT NULL,
  rate REAL,
  monthly REAL NOT NULL,
  share_pct REAL NOT NULL DEFAULT 100,
  PRIMARY KEY (step_id, office_id)
);
-- A document's file goes with it, however it goes (a lease's removal takes its documents).
CREATE TRIGGER IF NOT EXISTS lease_documents_file AFTER DELETE ON lease_documents BEGIN
  DELETE FROM stored_files WHERE id = OLD.file_id;
END;

-- The notice emails sent about a lease (lease-notices.js): one of each kind (before: the notice
-- date is coming; after: it has passed) for a term, the term being the end date it was sent for,
-- so a renewed lease is written about again.
CREATE TABLE IF NOT EXISTS lease_notices_sent (
  lease_id INTEGER NOT NULL REFERENCES leases(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  end_date TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  recipients INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (lease_id, kind, end_date)
);

-- A company's certificates of insurance (insurance.js): the insurer, when the cover starts and
-- runs out (expires_on: the earliest policy on the certificate, its last day), what it covers,
-- and a copy of the certificate.
CREATE TABLE IF NOT EXISTS insurance_certificates (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  insurer TEXT,
  effective_date TEXT,
  expires_on TEXT NOT NULL,
  coverage TEXT,
  notes TEXT,
  file_id INTEGER REFERENCES stored_files(id) ON DELETE SET NULL,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS insurance_certificates_company ON insurance_certificates(company_id, expires_on);

-- Agreements with companies other than leases (agreements.js), each with the papers kept with
-- it. A facilities use agreement (kind 'rental') is signed each time a company rents a room by
-- the hour: its day (start_date), room, times, hours and hourly rate, the fewest hours it is
-- charged for if it has a minimum (min_hours), and the charge it is billed by once that is
-- logged (charge_id). Any other kind runs from start_date to end_date
-- (none: it runs on). signed_date: none until it is signed.
CREATE TABLE IF NOT EXISTS agreements (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'other',
  title TEXT NOT NULL,
  reference TEXT,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  company_name TEXT NOT NULL,
  signed_date TEXT,
  start_date TEXT NOT NULL,
  end_date TEXT,
  office_id INTEGER REFERENCES offices(id) ON DELETE SET NULL,
  room_name TEXT,
  start_time TEXT,
  end_time TEXT,
  hours REAL,
  min_hours REAL,
  hourly_rate REAL,
  item_id INTEGER REFERENCES charge_items(id) ON DELETE SET NULL,
  charge_id INTEGER REFERENCES charges(id) ON DELETE SET NULL,
  notes TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS agreements_company ON agreements(company_id, start_date);
CREATE INDEX IF NOT EXISTS agreements_room ON agreements(office_id, start_date);

CREATE TABLE IF NOT EXISTS agreement_documents (
  id INTEGER PRIMARY KEY,
  agreement_id INTEGER NOT NULL REFERENCES agreements(id) ON DELETE CASCADE,
  file_id INTEGER NOT NULL REFERENCES stored_files(id),
  description TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS agreement_documents_agreement ON agreement_documents(agreement_id);

-- The tenant badges a company may hold (badge-allotments.js), as a ledger that only grows
-- unless a badge is lost: desks (an office's desks, once for each office the company has had,
-- topped up if the office gains desks while it has it), paid (an extra badge, billed by
-- charge_id), lost (a lost badge still counts, so it takes one away) and adjust (by hand, with a note).
CREATE TABLE IF NOT EXISTS badge_allotments (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  office_id INTEGER REFERENCES offices(id) ON DELETE SET NULL,
  office_name TEXT,
  badge_label TEXT,
  holder_name TEXT,
  charge_id INTEGER REFERENCES charges(id) ON DELETE SET NULL,
  note TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS badge_allotments_company ON badge_allotments(company_id, kind, office_id);

-- Security's mail (security-reports.js): the monitoring center's alarm notices and the guard
-- company's daily activity reports, as read (data: JSON), each once (message_key: the email's
-- Message-ID, else a hash of it), with who first read it.
CREATE TABLE IF NOT EXISTS security_alarms (
  id INTEGER PRIMARY KEY,
  message_key TEXT NOT NULL UNIQUE,
  received_at INTEGER NOT NULL,
  account TEXT,
  account_name TEXT,
  event TEXT,
  zone TEXT,
  zone_name TEXT,
  data TEXT NOT NULL,
  source TEXT NOT NULL,
  read_at INTEGER,
  read_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS security_alarms_received ON security_alarms(received_at);

CREATE TABLE IF NOT EXISTS guard_reports (
  id INTEGER PRIMARY KEY,
  message_key TEXT NOT NULL UNIQUE,
  received_at INTEGER NOT NULL,
  report_date TEXT,
  site_name TEXT,
  company TEXT,
  data TEXT NOT NULL,
  pdf BLOB,
  pdf_name TEXT,
  source TEXT NOT NULL,
  read_at INTEGER,
  read_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS guard_reports_received ON guard_reports(received_at);

-- Which site an alarm account, or a guard report's site name, is at (Settings > Security
-- mail): kind 'alarm' (key: the account number) or 'guard' (key: the site name).
CREATE TABLE IF NOT EXISTS security_sources (
  kind TEXT NOT NULL,
  key TEXT NOT NULL COLLATE NOCASE,
  label TEXT,
  site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL,
  first_seen INTEGER NOT NULL,
  PRIMARY KEY (kind, key)
);
`;

// Columns added after a table first shipped: [table, column, definition]. CREATE TABLE IF NOT
// EXISTS leaves an older table as it was, so these are added when missing.
const ADDED_COLUMNS = [
  ["company_contacts", "no_group_email", "INTEGER NOT NULL DEFAULT 0"],
  ["companies", "building_staff", "INTEGER NOT NULL DEFAULT 0"],
  ["people", "clearance_level_id", "INTEGER REFERENCES clearance_levels(id)"],
  ["people", "clearance_granted", "TEXT"],
  ["people", "clearance_expires", "TEXT"],
  ["visitors", "clearance_level_id", "INTEGER REFERENCES clearance_levels(id)"],
  ["visitors", "clearance_granted", "TEXT"],
  ["visitors", "clearance_expires", "TEXT"],
  ["roles", "badges", "TEXT NOT NULL DEFAULT 'none'"],
  // Temporary badges, lent for a day to someone who forgot theirs.
  ["badges", "temporary", "INTEGER NOT NULL DEFAULT 0"],
  ["badges", "facility_code", "TEXT"],
  // Repeating visitor events: each date is an event of its own, sharing the first one's id.
  ["visitor_events", "series_id", "INTEGER"],
  ["visitor_events", "series_rule", "TEXT"],
  // Held where even people in the directory need a visitor badge: they can be on its list too (event_people).
  ["visitor_events", "include_people", "INTEGER NOT NULL DEFAULT 0"],
  // A room let for a fixed amount a month rather than by the square foot.
  ["offices", "monthly_rent", "REAL"],
  // Finance: a role area, and the lease each office assignment belongs to.
  ["roles", "finance", "TEXT NOT NULL DEFAULT 'none'"],
  ["office_assignments", "lease_id", "INTEGER REFERENCES leases(id) ON DELETE CASCADE"],
  ["badge_assignments", "temporary", "INTEGER NOT NULL DEFAULT 0"],
  // The event a badge was lent to someone in the directory for, by name: kept if the event is deleted.
  ["badge_assignments", "event_title", "TEXT"],
  ["badge_assignments", "replaces_badge_id", "INTEGER REFERENCES badges(id) ON DELETE SET NULL"],
  ["badge_assignments", "due_at", "INTEGER"],
  // Clearance validation by the Security role.
  ["people", "clearance_validated_at", "INTEGER"],
  ["people", "clearance_validated_by", "TEXT"],
  ["visitors", "clearance_validated_at", "INTEGER"],
  ["visitors", "clearance_validated_by", "TEXT"],
  // A debrief: the day Security removed a clearance (or lowered it), and who did. The
  // clearance_expires columns above are no longer used: clearances don't expire.
  ["people", "clearance_debriefed", "TEXT"],
  ["people", "clearance_debriefed_by", "TEXT"],
  ["visitors", "clearance_debriefed", "TEXT"],
  ["visitors", "clearance_debriefed_by", "TEXT"],
  // Which roles see clearance level names (the rest see badge template images).
  ["roles", "clearances", "INTEGER NOT NULL DEFAULT 0"],
  // A kiosk visit staff marked as needing no badge (it then leaves the "needs a badge" banner).
  ["visits", "badge_waived_at", "INTEGER"],
  ["visits", "badge_waived_by", "TEXT"],
  // Facilities: none, read or edit.
  ["roles", "facilities", "TEXT NOT NULL DEFAULT 'none'"],
  // Offices outlined with any number of points, and a floor's scale.
  ["offices", "points", "TEXT"],
  ["floors", "plan_width", "INTEGER"],
  ["floors", "plan_height", "INTEGER"],
  ["floors", "scale_feet", "REAL"],
  ["floors", "scale_line", "TEXT"],
  // Roles that add and change custom fields (Settings > Roles).
  ["roles", "fields", "INTEGER NOT NULL DEFAULT 0"],
  // Roles that read Security's alarms and guard reports (Security always does).
  ["roles", "alarms", "INTEGER NOT NULL DEFAULT 0"],
  // Roles that do Contracts' work: record a tenant's notice on a lease (the Contracts role always does).
  ["roles", "contracts", "INTEGER NOT NULL DEFAULT 0"],
  // How many days before a lease's end its tenant must say whether they are staying (null: the
  // usual number, from Settings > Lease notices; 0: none), and the notice they gave for this term.
  ["leases", "notice_days", "INTEGER"],
  ["leases", "notice_date", "TEXT"],
  ["leases", "notice_intent", "TEXT"],
  ["leases", "notice_by", "TEXT"],
  ["leases", "notice_at", "INTEGER"],
  ["mods", "approved_at", "INTEGER"],
  // A MOD after it is approved: sent to the client, their signed copy back, fully executed, applied to its lease.
  ["mods", "sent_at", "INTEGER"],
  ["mods", "sent_by", "TEXT"],
  ["mods", "partial_at", "INTEGER"],
  ["mods", "partial_by", "TEXT"],
  ["mods", "executed_at", "INTEGER"],
  ["mods", "executed_by", "TEXT"],
  ["mods", "applied_at", "INTEGER"],
  ["mods", "applied_by", "TEXT"],
  // A lease's document that is a MOD's signed copy: which MOD, and which copy (partial, executed).
  ["lease_documents", "mod_id", "INTEGER REFERENCES mods(id) ON DELETE SET NULL"],
  ["lease_documents", "mod_stage", "TEXT"],
  // A room's type and, when classified, its subcategory.
  ["offices", "room_type_id", "INTEGER REFERENCES room_types(id)"],
  ["offices", "class_id", "INTEGER REFERENCES room_classes(id)"],
  // Checking visitors in: their type, citizenship (an ISO country code; US for a U.S.
  // citizen) and a visitor badge reserved for a regular; each visit's stage (id: waiting for
  // the desk to check their ID; badge: waiting for a badge; done) and the ID check; and a
  // badge picked for an expected guest.
  ["visitors", "visitor_type", "TEXT NOT NULL DEFAULT 'Guest'"],
  ["visitors", "citizenship", "TEXT"],
  ["visitors", "reserved_badge_id", "INTEGER REFERENCES badges(id) ON DELETE SET NULL"],
  ["visits", "visitor_type", "TEXT"],
  ["visits", "checkin_stage", "TEXT"],
  ["visits", "id_type", "TEXT"],
  ["visits", "id_verified_at", "INTEGER"],
  ["visits", "id_verified_by", "TEXT"],
  // What an "Other government ID" was, as the desk wrote it.
  ["visits", "id_other", "TEXT"],
  // A visitor who is in the directory now (duplicates.js): who they are there, when and by whom
  // they were moved. The record stays, holding their visits, and is a visitor no more. With the
  // person deleted it is an ordinary visitor again.
  ["visitors", "person_id", "INTEGER REFERENCES people(id) ON DELETE SET NULL"],
  ["visitors", "moved_at", "INTEGER"],
  ["visitors", "moved_by", "TEXT"],
  // A badge's expiry date (YYYY-MM-DD, optional): good through that day, then it can't be given out.
  ["badges", "expires_on", "TEXT"],
  ["event_guests", "badge_id", "INTEGER REFERENCES badges(id) ON DELETE SET NULL"],
  // An expected guest who needs no badge (escorted, say), and who said so.
  ["event_guests", "no_badge", "INTEGER NOT NULL DEFAULT 0"],
  ["event_guests", "no_badge_by", "TEXT"],
  // How many desks an office has: each gives its company a tenant badge without charge.
  ["offices", "desks", "INTEGER"],
  // When a lease's term commences, when not its start (null: the same); its yearly increases count from it.
  ["leases", "commencement_date", "TEXT"],
  // No longer used: a lease's rates go by classification now (lease_class_rates), these having been copied to each.
  ["leases", "base_rate", "REAL"],
  // An office's own rent at the start of its lease: per square foot, or a monthly amount.
  ["office_assignments", "base_rate", "REAL"],
  ["office_assignments", "base_monthly", "REAL"],
  // The part of a room its company holds and pays for, as a percentage (empty: all of it).
  ["office_assignments", "share_pct", "REAL"],
  // The site a visitor was added for at the desk: staff there can find them, whoever they're visiting.
  ["visitors", "added_site_id", "INTEGER REFERENCES sites(id) ON DELETE SET NULL"],
  // A price list item the app itself acts on: tenant_badge adds badges to the company charged.
  ["charge_items", "kind", "TEXT"],
  // A company's own color on a plan colored by tenant (#rrggbb); empty: one is given out (tenant-colors.js).
  ["companies", "plan_color", "TEXT"]
];

/**
 * Names spelled the British way at first, renamed once to the American: the visitors'
 * company column (and its row in the field access grid), and canceled clearance requests.
 */
function americanSpellings(db) {
  const old = "organisation";
  if (db.prepare("PRAGMA table_info(visitors)").all().some((c) => c.name === old)) {
    db.transaction(() => {
      db.exec(`ALTER TABLE visitors RENAME COLUMN ${old} TO organization`);
      db.prepare("UPDATE OR REPLACE field_policies SET field = 'organization' WHERE entity = 'visitor' AND field = ?").run(old);
    })();
  }
  db.prepare("UPDATE clearance_requests SET status = 'canceled' WHERE status = ?").run("cancel" + "led");
}

function addColumns(db) {
  americanSpellings(db);
  for (const [table, column, definition] of ADDED_COLUMNS) {
    const have = db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
    if (!have) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
  // Badges first had one site (badges.site_id); now a list in badge_sites. Moved once.
  db.exec("INSERT OR IGNORE INTO badge_sites (badge_id, site_id) SELECT id, site_id FROM badges WHERE site_id IS NOT NULL; UPDATE badges SET site_id = NULL WHERE site_id IS NOT NULL;");
  rebuildBadges(db);
  db.exec(BADGE_KEY_INDEX);
  // A visitor first had one reserved badge (visitors.reserved_badge_id); now a list. Moved once.
  db.exec(`INSERT OR IGNORE INTO visitor_reserved_badges (visitor_id, badge_id, created_at)
      SELECT v.id, v.reserved_badge_id, v.updated_at FROM visitors v WHERE v.reserved_badge_id IS NOT NULL AND EXISTS (SELECT 1 FROM badges b WHERE b.id = v.reserved_badge_id);
    UPDATE visitors SET reserved_badge_id = NULL WHERE reserved_badge_id IS NOT NULL;`);
  db.exec("CREATE INDEX IF NOT EXISTS visitor_events_series ON visitor_events(series_id, date)");
  db.exec("CREATE INDEX IF NOT EXISTS visitors_person ON visitors(person_id)");
  // Events and visits first had one point of contact (host_id); now a list, of which host_id is
  // always the first. One with a host_id and no list yet is from before: its list starts with it.
  db.exec(`INSERT OR IGNORE INTO event_contacts (event_id, person_id, position)
      SELECT e.id, e.host_id, 0 FROM visitor_events e WHERE e.host_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM event_contacts c WHERE c.event_id = e.id);
    INSERT OR IGNORE INTO visit_contacts (visit_id, person_id, position)
      SELECT x.id, x.host_id, 0 FROM visits x WHERE x.host_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM visit_contacts c WHERE c.visit_id = x.id);`);
}

// A badge's number is unique within its facility code (no code counts as one code of its own).
const BADGE_KEY_INDEX = "CREATE UNIQUE INDEX IF NOT EXISTS badges_facility_number ON badges (ifnull(facility_code, ''), number COLLATE NOCASE)";

/**
 * Badge numbers were first unique on their own (number ... UNIQUE). SQLite can't drop that
 * from a table, so a table that still has it is rebuilt as the schema now has it, ids kept,
 * once. Foreign keys are off meanwhile (the tables pointing at badges keep pointing at the
 * rebuilt one by name), and checked before the change is kept.
 */
function rebuildBadges(db) {
  const oldUnique = db.prepare("PRAGMA index_list(badges)").all()
    .some((i) => i.origin === "u" && db.prepare(`PRAGMA index_info("${i.name.replace(/"/g, '""')}")`).all().map((c) => c.name).join() === "number");
  if (!oldUnique) return;
  const create = SCHEMA.match(/CREATE TABLE IF NOT EXISTS badges \(([\s\S]*?)\n\);/);
  const columns = db.prepare("PRAGMA table_info(badges)").all().map((c) => c.name);
  const list = columns.map((c) => `"${c}"`).join(", ");
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      // The schema's columns, then any added later (ADDED_COLUMNS) that it doesn't list.
      const schemaColumns = create[1].split("\n").map((l) => l.trim().split(/\s+/)[0]).filter((c) => /^[a-z_]+$/.test(c));
      const extra = db.prepare("PRAGMA table_info(badges)").all().filter((c) => !schemaColumns.includes(c.name))
        .map((c) => `, ${c.name} ${c.type}${c.notnull ? " NOT NULL" : ""}${c.dflt_value !== null ? ` DEFAULT ${c.dflt_value}` : ""}`).join("");
      db.exec(`CREATE TABLE badges_rebuilt (${create[1]}${extra}\n)`);
      db.exec(`INSERT INTO badges_rebuilt (${list}) SELECT ${list} FROM badges`);
      db.exec("DROP TABLE badges");
      db.exec("ALTER TABLE badges_rebuilt RENAME TO badges");
      const broken = db.prepare("PRAGMA foreign_key_check").all();
      if (broken.length) throw fail(500, `Rebuilding the badges table left ${broken.length} broken reference(s); nothing was changed.`);
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

function openDatabase({ dataDir, key, file = DB_FILE }) {
  if (!key) throw fail(500, "No database key was given.");
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = path.join(dataDir, file);
  const db = openEncrypted(filePath, key);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("temp_store = MEMORY");
  db.pragma("busy_timeout = 5000");

  const version = db.pragma("user_version", { simple: true });
  if (version > SCHEMA_VERSION) {
    db.close();
    throw fail(500, `${filePath} was written by a newer version of this app (schema ${version}, this version knows ${SCHEMA_VERSION}).`);
  }
  db.exec(SCHEMA);
  addColumns(db);
  if (version < SCHEMA_VERSION) db.pragma(`user_version = ${SCHEMA_VERSION}`);

  const transaction = (fn) => db.transaction(fn)();

  // --- documents (accounts, sessions, Entra settings) ---------------------------

  const getDoc = db.prepare("SELECT value FROM documents WHERE name = ?");
  const putDoc = db.prepare("INSERT INTO documents (name, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at");

  /**
   * The JSON document `name`, or `fallback` when there is none. A document that is
   * there but unreadable is an error, not "empty": unreadable accounts must block
   * sign-in rather than reopen first-run setup.
   */
  function readDoc(name, fallback) {
    const row = getDoc.get(name);
    if (!row) return fallback;
    try {
      const value = JSON.parse(row.value);
      return value === null || value === undefined ? fallback : value;
    } catch (error) {
      throw fail(503, `The stored ${name} document is not valid JSON: ${error.message}. Restore a backup; the application will not start over.`);
    }
  }

  function writeDoc(name, value) {
    putDoc.run(name, JSON.stringify(value), Date.now());
  }

  // --- settings --------------------------------------------------------------------

  const getSettingStmt = db.prepare("SELECT value FROM settings WHERE key = ?");
  const setSettingStmt = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const getSetting = (k) => getSettingStmt.get(k)?.value ?? null;
  const setSetting = (k, v) => setSettingStmt.run(k, v === null || v === undefined ? null : String(v));

  // --- audit -----------------------------------------------------------------------

  const auditStmt = db.prepare("INSERT INTO audit (at, username, ip, action, target, detail) VALUES (?, ?, ?, ?, ?, ?)");
  function audit({ username = null, ip = null, action, target = null, detail = null }) {
    auditStmt.run(Date.now(), username, ip, String(action), target === null ? null : String(target).slice(0, 300), detail === null ? null : String(detail).slice(0, 2000));
  }

  /**
   * The audit log, newest first, a page at a time (before: the last id of the page before).
   * action: those starting with it (an exact action, or "badge." for every badge one);
   * username: that account's; ip: from addresses starting with it; signins: "only" for
   * sign-ins (auth.*), "hide" for everything but; from and to: timestamps.
   */
  function auditLog({ limit = 100, before = null, action = null, username = null, ip = null, signins = null, from = null, to = null } = {}) {
    const where = [];
    const params = [];
    const like = (s) => `${String(s).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    if (before) { where.push("id < ?"); params.push(before); }
    if (action) { where.push("action LIKE ? ESCAPE '\\'"); params.push(like(action)); }
    if (username) { where.push("username = ?"); params.push(username); }
    if (ip) { where.push("ip LIKE ? ESCAPE '\\'"); params.push(like(ip)); }
    if (signins === "only") where.push("action LIKE 'auth.%'");
    if (signins === "hide") where.push("action NOT LIKE 'auth.%'");
    if (from) { where.push("at >= ?"); params.push(from); }
    if (to) { where.push("at < ?"); params.push(to); }
    const rows = db.prepare(`SELECT * FROM audit ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`).all(...params, limit + 1);
    return { entries: rows.slice(0, limit), more: rows.length > limit };
  }

  /** The accounts and actions in the audit log, for its filters. */
  function auditFacets() {
    return {
      users: db.prepare("SELECT DISTINCT username FROM audit WHERE username IS NOT NULL ORDER BY username COLLATE NOCASE").all().map((r) => r.username),
      actions: db.prepare("SELECT DISTINCT action FROM audit ORDER BY action").all().map((r) => r.action)
    };
  }

  // --- backup ------------------------------------------------------------------------

  /**
   * A consistent copy of the database at `target`, encrypted with the same key (VACUUM
   * INTO keeps the cipher), so a backup is as unreadable without the key as the original.
   */
  function backupTo(target) {
    fs.rmSync(target, { force: true });
    db.prepare("VACUUM INTO ?").run(target);
  }

  return {
    raw: db,
    file: filePath,
    transaction,
    readDoc,
    writeDoc,
    auditFacets,
    getSetting,
    setSetting,
    audit,
    auditLog,
    backupTo,
    close: () => db.close()
  };
}

/**
 * Changes the key of the database at `filePath` from `oldKey` to `newKey`. The app must
 * be stopped first. Returns nothing; throws when the old key does not open the file.
 */
function rekeyDatabase(filePath, oldKey, newKey) {
  const db = openEncrypted(filePath, oldKey);
  try {
    db.pragma("wal_checkpoint(TRUNCATE)");
    db.pragma(`rekey = "x'${newKey}'"`);
  } finally {
    db.close();
  }
  // Prove the new key opens it before anyone throws the old one away.
  openEncrypted(filePath, newKey).close();
}

module.exports = { openDatabase, openEncrypted, rekeyDatabase, DB_FILE, SCHEMA_VERSION };

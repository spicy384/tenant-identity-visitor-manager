# Identity and Visitor Manager

[![Container image](https://img.shields.io/badge/ghcr.io-spicy384%2Ftenant--identity--visitor--manager-blue)](https://github.com/spicy384/tenant-identity-visitor-manager/pkgs/container/tenant-identity-visitor-manager)

A directory of the companies in one or more buildings and the people who work for them,
and of their visitors, kept in an encrypted database, with control over which fields each
role can see. Visitors check themselves in and out on an iPad kiosk in each lobby, badges and
clearances are tracked and validated, offices are drawn on floor plans and assigned to
companies, and Equipment Checkout takes its people from here.
The design and decisions are in [PLAN.md](PLAN.md).

## Finding your way

- **Sections.** The header has Home, Tenants (companies, people, their badges, temporary badges), Visitors (in
  the building, expected, visitors, the visit log, visitor badges), Facilities (floor plans,
  offices, rates, leases and agreements, insurance and charges: for roles given facilities access, and Finance), Finance
  (invoices, balances, payments, billing settings: for roles given finance access), Security (the clearance queue,
  re-checks and expiry, alarms and guard reports, all badges: for Security and administrators,
  alarms and guard reports for Security only) and Settings
  (administrators). The pages of the chosen section are in the bar under the header; a
  section or page the account can't open isn't shown.
- **Home** has a search box at the top for those who see the directory: as you type it lists the
  people and companies that match (at the chosen site), and choosing one opens it. Below it is each
  person's dashboard. **Customize** adds and removes modules, and they can be dragged into
  any order, and those with nothing to show fold into one **All clear** line beneath: who
  is in the building, who is expected today, visitors whose check-in the desk must finish, visitors to
  check, badges out past their time (each with **Return**, to take it back there), the temporary badges out
  (who has each and when it is due back, those overdue first, each with **Return** too), a quick list of tenants, offices by status with the space
  let and the monthly rent (for those who see facilities), leases ending soon, room rentals coming up, insurance to renew, COIs expiring or expired, overdue invoices
  (for those who see the books), and for Security the clearance
  queue, visitor re-checks, recent debriefs and recent validations (administrators get
  all but the queue). Only modules the role can see are offered, every role starts with a
  layout that suits it, and the choice is kept with the account, on any device. The cards
  stand in columns (as many as fit), so a long one only moves the cards below it in its column.
- **Sites.** The site button in the header switches site at once:
  every page, count and module follows it, or "All sites". Signing in starts at All sites, and each
  person can change that on **Your account**: the site they chose last, or one particular site. That
  is kept with the account too, so it follows them to another desk. Reloading the page stays on the
  site in use, and a new tab starts as a sign-in does.
- **Settings** has a grouped menu down the side: Building, Directory, Security, Accounts and
  Records. **General** sets the app's name, shown at the top left, on the sign-in page and in
  the browser's tab, and the line under it (shown when no single site is chosen; otherwise the
  line shows the chosen site). It also takes **a logo of your own**, shown in place of the
  standard mark at the top left and on the sign-in page, and as the browser tab's icon when it
  is about square. There is room for a second version **for dark pages** (a logo in dark ink
  disappears on one); without it, dark pages show the same logo. When the logo spells the
  name out, untick **Show the name beside the logo**. PNG, JPEG, SVG or WebP; like a site's
  logo it is resized, turned into a plain image and kept in the encrypted database.
- **Light or dark.** The moon/sun button in the header switches at once; Account > Appearance
  also offers "Match this device" (the default). The choice is kept with the account, so it
  follows you, and applied before the page draws.
- **Themes.** A theme is a look of its own (colors, corners, anything on the page), in light
  and in dark; each person picks theirs under Account > Appearance, beside light or dark, and
  it follows them like the rest. One ships beside the standard look: **Evergreen**, green
  accents on warm paper. A theme is one CSS file, in
  `public/themes` (shipped with the app) or in a `themes` folder inside the data folder (your
  own, no rebuild; one there replaces a shipped theme of the same name), read when the server
  starts. `public/themes/_template.css` is where to start one: copy it to a name of your own
  (`harbor.css`) and restart. The file's name is the theme's id, its first comment gives the name and a line
  about it, and everything in it goes under `:root`: `:root { }` for both light and dark,
  `:root[data-appearance="light"] { }` and `:root[data-appearance="dark"] { }` for one, and
  `:root .anything { }` where the design tokens at the top of `public/styles.css` aren't
  enough. The server makes each theme apply only to those who chose it, and leaves out (with
  the reason in its log) a file that styles anything outside `:root` or loads anything. The
  kiosk keeps its own look.
- **The seasonal look.** From December 1 to January 2 the app is dressed for Christmas: snow
  behind the page and on Home's cards, lights under the header, a village at the foot of the
  page, and a few small pixel characters in it who answer when clicked. A present opens when a
  visitor's check-in is finished. It comes and goes by itself, by the date where each person is.
  **Anyone can turn it off for themselves**: "Turn off the Christmas look" at the foot of every
  page, or Account > Appearance, kept with the account. **Settings > Seasonal look**
  (administrators) says when it shows (in its season, now, or never), how much snow, and turns
  the characters, the lights, the movement (for remote desktops) and the visitor kiosks on or
  off. Its colors stand in for a theme's while it shows. It stays out of the way: it is drawn
  behind the page, waits while a window is open, is a still picture with "reduce motion", never
  prints, and leaves the alarm, guard report and clearance pages plain but for the colors. On
  the kiosk the village shows at the start and the end; the screens with questions have only the
  sky and the snow.
- **Motion.** Buttons and rows respond the moment they are pressed; dialogs, menus and messages
  leave the way they came; the header is a translucent layer the page scrolls under. On a
  phone, dialogs are sheets from the bottom: drag the top down (or flick it) to put one away.
  The check-in steps and the kiosk screens slide the way the visit is going, and a dragged floor
  plan glides on when let go. The device's "reduce motion" (fades only), "reduce transparency"
  (solid surfaces) and "increase contrast" settings are followed.

## The directory

- **Sites.** One or more buildings, each with its own name and logo (for its kiosk), time
  zone and end-of-day check-out time. With a single site, nothing asks which.
- **Companies** with contact details, placed at one or more sites with a suite or floor at each.
- **Points of Contact (PoCs)** for a company: **Add PoC** on the company's panel adds one, with a
  **PoC Role** (Billing, After hours, Office manager, ...), **Name**, **Email** and **Phone**.
  Each box takes any text ("ask for Jane, or billing@acme.example"; "555-0101 ext 4, after
  9"), and one at least must be filled in. A company can have many (up to 50), listed on its
  panel in the order added, each with **Edit** and **Remove**; an email that is one opens a
  message and a phone number dials. When the company has people, the dialog lists them
  first: choose one and their name, email and phone (work, else mobile) are filled in, leaving
  only the role to give. What was filled in can still be changed, and the PoC is a copy: it
  doesn't change when the person's record does. They are separate from the people in the company and
  from a visit's points of contact: a PoC needn't be in the directory. Whoever reads the
  directory sees them, whoever changes it changes them, and each change is in the audit log.
  Merged companies' PoCs move to the company kept.
- **Tenants > PoCs** lists every active company's PoCs in one place, each company with its own under
  it, for roles that change the directory (Manager and Administrator to start with). **Copy
  email** copies a PoC's address. **Email all PoCs** at the top starts one message to everyone
  listed (the search and the site chosen narrow it), with the addresses in Bcc so tenants don't
  see each other's. Untick **In email to all** at the right of a PoC to leave them out of it: this
  is kept with the PoC, for everyone, until ticked again. **Email invoicing** beside a company
  starts a message to that company's invoicing PoCs, ticked or not: those whose PoC Role mentions
  invoices, billing or accounts payable (or AP), tagged so. Messages open in the computer's own
  mail program; with too many addresses for that, they are copied to paste instead. Companies with
  no PoC yet are named at the foot of the list.
- **People** in a company: names, job title, email, phones, the site they work at, whether they
  can host visitors.
- **Inactive** companies and people stay on record but are left out of the lists: Companies,
  People and a company's own people each have **Show inactive** to bring them back (on a
  company's page it says how many, and the choice is kept in that browser).
- **Several at once.** On Companies, **Select** turns the list into tick boxes: **Merge** the
  chosen companies into one (choose which to keep, then edit its name and details, with each
  other company's different value offered under its field; its sites become everywhere any of
  them was), make them inactive or active, or delete them (administrators). A merge moves their
  people, visitors' links, visits and visitor events, and fields added to one company alone,
  then deletes the others. On People, tick boxes beside each row (and one for the whole page)
  choose people across pages: **Edit** sets the ticked fields, custom ones included, the same
  for all of them (a ticked field left empty is cleared), or make them inactive or active, or
  delete them (administrators). Each is all or nothing, and audited.
- **Custom fields** for companies and people: text, long text, number, date, yes/no, choice
  list, email, phone, web address. A field is either on every record (and can be required) or
  added to one record only, and can later be made a field for every record. Administrators
  manage them, and so does any role with **Manages custom fields** (Settings > Roles; Manager and
  Security to start with): it adds fields and changes their names, choices and whether they're
  required, for the records that role can change, and badge fields if it issues or manages
  badges (Security: badge fields only). Filling in a badge's fields stays with the roles that
  manage badges. Deleting a field (and
  every value in it) and the field access grid stay with administrators; such a role sees
  Settings with the Fields page only.
- **Field access.** A grid of roles × fields, each cell hidden, read only or can change. The
  server leaves hidden fields out of every response, CSV export and search: searching for a
  value in a field you can't see finds nothing.
- **Roles.** Administrator, Manager, Front desk, Security, Viewer, Finance, Contracts, Alarm responder,
  and any you add. Each role reaches
  the directory and visitors separately (none, read, or read and change). Equipment
  Checkout has a column in the grid already, for phase 3.
- **Site limits.** An account can be limited to some sites. It then sees only the companies at
  those sites, and their people who work there (or at any site).
- **Encryption.** The whole database is encrypted with SQLCipher (AES-256, with HMAC-SHA512
  page authentication), including its WAL file, accounts, sessions, settings and logos.
  The key is kept outside the data directory.
- **Sign-in** carried over from Equipment Checkout: local accounts with password, authenticator
  code and passkeys (adding a passkey or an authenticator asks for the password again), plus
  Microsoft Entra ID. App roles in Entra match role names (`Manager`,
  `FrontDesk`, ...); every one that matches is given, and an account whose roles came from
  app roles loses them when the app roles are taken away in Entra: at its next sign-in it drops
  to the default role, or is refused when there is none (roles an administrator set here stay,
  and the last administrator is never taken away this way). Five wrong passwords or authenticator
  codes lock a local account for 15 minutes; while it is locked the right password is answered
  like a wrong one, so a guess isn't confirmed (the audit log says which it was), and a passkey
  still signs in. **Reset 2FA** under Settings > Users clears an account's authenticator, recovery
  codes and passkeys; an administrator changes their own password under Account, which asks for
  the current one. Once Microsoft sign-in is set up and
  ready, the sign-in page shows its button alone, with local accounts and passkeys folded away
  behind **Sign in with a local account**; a browser that last signed in with a local account
  opens with that form showing. Without Microsoft sign-in, the local form is all there is.
- **Several roles on one account.** Under Settings > Users, tick any number of roles for an
  account. It can do whatever any of them can: the highest level of each area (directory,
  visitors, badges, facilities), and every field that any of its roles sees in the field access
  grid, each role's own limits applied first (a role that doesn't see clearance levels still
  adds nothing about clearances). With Security among its roles it validates clearances.
  Administrator covers everything, so it is never combined. Site limits stay with the account.
  Removing a role takes it from the accounts that have others too, and is refused while it is
  someone's only role.
- **Entra with a certificate instead of a client secret.** Under Settings > Microsoft Entra ID,
  choose how the app proves who it is to Microsoft:
  - **Make a certificate** creates a key and a self-signed certificate (1, 2 or 3 years). The
    private key stays in the encrypted database and never leaves the server. Upload the
    downloaded `.cer` file to the app registration (Certificates & secrets > Certificates).
  - **Upload a certificate** takes your own, as a PFX/P12 file with its password (modern AES
    ones and older 3DES/RC2 ones, from Windows or OpenSSL) or as PEM files (the key may be
    encrypted). It must be RSA, 2048 bits or more. The password isn't kept.
  - Each sign-in request is signed with the key (a PS256 client assertion), so no secret is sent.
  - **Test with Microsoft** asks Entra for a token with the saved settings, or with one
    certificate, and shows whether it is accepted (and Microsoft's reason if not).
  - Settings shows each certificate's thumbprint (as the Entra admin center shows it) and
    expiry date, and warns 30 days before the one in use expires; the server log warns too.
  - To renew without a gap: make a new certificate, add it in Entra, test it, choose **Use this
    one**, then remove the old one here and in Entra. Up to 5 can be kept.
- **CSV import and export**, an **encrypted backup download** and an **audit log** that
  says who a person, visitor or company was and now is when a change renames them or moves them
  (name, company, organization, email), lists every cell of a field-access change, and notes each
  time a lease document, an agreement's document, a certificate's copy or a guard report's PDF is opened. For every
  other field it records which changed, never the value. Settings > Audit log filters it by user,
  action (or a group of them, such as every badge action), sign-ins (only, or none), the start
  of an IP address, and dates; click a user or an address in it to see only theirs.
  Sign-ins include failed ones (`auth.login_failed`): a wrong password (and when it locks the
  account), the right password while locked, a wrong or reused authenticator code, a wrong
  recovery code, and a passkey that doesn't check out, each against the account tried, with
  its address. Never what was typed: a username that matches no account is recorded only as
  "unknown account" (people type their password into the username box). An address blocked
  for too many failures is recorded once per block (`auth.address_blocked`).
- **Logs and retention** (Settings, administrators) sets how long each record is kept, in one
  place: the audit log's changes and its sign-ins (each for ever, or a number of days: at least
  30 for changes, 7 for sign-ins), visits (months), alarms and guard reports (days), and how
  many hours a clearance validation request's SSN digits are held (1 to 168). It shows what
  the next daily run would delete before you save. Old audit entries are deleted once a day,
  and the run is itself recorded; every change to these settings is in the audit log.

## Visitors

- **Visitors** are kept apart from tenant people. Each can be linked to any number of
  companies, with a usual host at each. They have their own fields in the field access grid,
  custom fields included, governed by each role's visitor access. Besides name and company,
  a visitor has a **type** (Guest, or Service Technician: someone who comes to do work or
  maintenance, not tied to a tenant) and a **citizenship** (U.S. citizen, or which country,
  picked from a list).
- **In the building** lists everyone checked in (per site, with the header's site picker),
  with check-out buttons, a desk check-in, and a print-friendly evacuation list. A visitor's
  own page offers **Check in**, or **Check out** while they're in the building.
- **Checking out with a badge**: every **Check out** button (In the building, Home, a visitor's
  page) first asks, of each badge the visitor has, whether it was **Returned** or **Not
  returned**; with two or more, each is answered for. A returned badge is taken back with the
  check-out. One not returned stays out with them, among the badges out past their time and
  noted in the audit log, until it is taken back. Closing the question leaves them checked in.
  The server asks too, so nothing checks a badge holder out without an answer, except the
  visitor's own check-out at a kiosk and the end-of-day check-out, which leave the badge out for
  the desk to take back, and an account that can't take badges back. A corrected time that
  checks someone out asks the same question straight after.
- **Visitors** lists everyone, with those who registered themselves at a kiosk marked "To
  check": staff confirm them, correct them, or merge them into an existing visitor (a clearance
  only the merged-away record had moves across only when Security merges). A visitor
  can be blocked: the kiosk then sends them to reception, and the desk needs a manager's say-so.
- **Duplicates** (Visitors > Duplicates, or **Find duplicates** on the Visitors and People
  pages): visitors who look like someone active in People, the likeliest first, with why: the
  same email or phone, the same name or one like it (a nickname, a shortened name, a typo), the
  same company. A phone or email that several people have counts only beside a like name.
  **Merge** keeps the person and offers to add what only the visitor's record has (phone, email,
  notes); **Different people** stops the two being offered, and can be undone. For accounts that
  change both visitors and the directory: managers and administrators, and custom roles with
  both. Each compares only the records at its sites and the fields its role sees.
- **Moving a visitor to People** (**More > Move to People** in their window, same accounts):
  someone who starts working here becomes a person, with a form filled in from their visitor
  record, and can then be given a tenant or personnel badge. If they look like someone in People
  already, active or not, merging is offered first. Either way:
  - The visitor's record isn't deleted. It keeps their visits, in the visit log as before, and
    they show on the person's page too. But it is a visitor no more: not in the Visitors list,
    not found at a kiosk, and not to be checked in, given a badge or expected at an event.
  - Badges reserved for them are released, and they come off the guest lists of events to come.
  - A clearance goes with them only when someone with the Security role moves them, only while
    their validation counts, and never over what Security decided about the person. Otherwise it
    isn't carried over and Security is asked to validate the person. A validation request
    already waiting follows them, with its digits still held in memory only.
  - It is refused for a blocked visitor, one checked in, and one who still has a badge.
  - **Put back in Visitors** (in the old record's window) undoes it; the person stays in People.
    Deleting the person puts it back too. The badges, events and clearance don't come back.
- **Notes.** A visitor's dialog shows their notes (or None), with **Add notes** or **Edit
  notes** for those who may change visitors and the notes field (field access grid).
- **Checking in at the desk** (Check in a visitor, on Home and In the building; Check in
  beside an expected guest) walks through one step per page:
  1. **Find** them in the visitor list, or add them: name, company, type, citizenship, the
     point of contact they're visiting, picked by typing their name (their company comes with
     them, and the site too when none is chosen and it can only be one). The point of contact
     can be anyone in the directory, at any site, even for an account limited to some sites, so
     a tenant can use a room at another site. Someone not assigned to the visit's site gets a
     warning, but can still be used. Changing the site keeps the point of contact. A visit can
     have several points of contact (up to ten), all at the first one's company: after the
     first, the search adds more people of that company, each shown with their details and
     **Remove**. In the building, the visit log and its export list all their names, and the
     log is found by any of them. An expected guest starts with all of their event's.
  2. **Confirm**: what is on record is shown to read (name, company, visitor type,
     citizenship, who they're visiting and the point of contact with their phone numbers),
     not as boxes to fill in. Only what check-in still needs is asked for, in a highlighted
     box at the top: a missing company or citizenship, the site, a point of contact, the
     purpose of the visit. For a regular visitor that is usually just the purpose. **Edit**
     opens everything to change (what was typed so far is kept), with the point of contact's
     job title, phones and email as the role's field access shows them.
  3. **ID**: which ID they showed (driver's license, passport, CAC, state ID or another
     government ID, with what it was, such as a military ID) and that its name and photo match
     them. Only the type (and what an other government ID was), who checked it and when are
     kept: never the ID's number.
  4. **Badge**: a badge kept for them (picked for the event they're expected at, or reserved
     for a regular visitor) is shown large, with **Badge handed over** and **Can't find it?
     Issue a different badge**. With several kept for them, it is the first that is free;
     the others are offered beside it (**Hand over ... instead**), and one that can't be given
     says why. Otherwise the step shows two things, always. **The image of the kind of badge
     they get**, large, with its name under it: the uncleared visitor badge while their
     clearance doesn't count, else the visitor badge at the level Security validated, whether
     or not one of them is free; where no image has been set for that kind yet, a blank badge
     says so. And **every visitor badge of that kind** at the site, each with its image, under
     a box that narrows the list as a number is typed ("40001" finds 101-40001): the free ones
     first, to pick from, then the rest, each marked with why it can't be given (With Jane Doe,
     Lost, Retired, Expired) and not to be picked. The desk picks
     the badge in its hand, or types its number, and presses **Give V-012** (the button names the badge; Enter does too).
     Nothing is picked for it: typing chooses a badge only when the number is exactly one of
     them, or leaves just one. It must be an active visitor badge, valid at the site, that the
     visitor may hold.
     The free badges listed are only those weighted as the visitor's own clearance (at the
     level Security validated or any other level given the same order; uncleared ones while
     their clearance doesn't count). A lower badge
     their clearance covers isn't listed, but can still be given by typing its whole number.
     A visitor whose clearance doesn't count (not validated by Security, or due a re-check)
     has a note saying so, and can be
     sent to Security from here (**Request validation**). **No badge needed**
     (audited) finishes without one.

  Until the badge is given, **Back** (or the Confirm and ID steps at the top) goes back to
  change the point of contact or purpose, or to check the ID again; the audit log notes an ID
  checked again and what it was before. Once the badge is given the check-in stands.

  **Cancel check-in**, at the bottom left of every step, stops it. Before the ID is confirmed
  nothing is on record yet, so it just closes. Once their visit has begun (past the ID step,
  or someone who checked in at a kiosk) and until it is finished, it asks first, with an
  optional reason, then takes the visit off the record: they aren't shown as in the building,
  the visit isn't in the log, and an event they were expected at expects them again. The audit
  log keeps who canceled it and why. A finished check-in can't be canceled; check them out.
- **Complete check-in**: a visitor who checks themselves in at a kiosk is told to show their ID
  at the desk. A bright banner at the top of every page (and the Complete check-in module, which
  Customize adds to Home) shows them to staff who give badges out at that site (and the site chosen in the
  header): who and, with more than one site, at which one; pointing at a name adds which kiosk,
  when, whom they are visiting and why. **Check ID** opens the
  check-in at the ID step (at Confirm first if something is missing, such as the point of
  contact), and **Give badge** at the badge step once their ID is checked. It clears once
  they have a badge, need none, or check out. Pages check every 15 seconds.
- **Reserved badges**: a regular visitor can have visitor badges kept for them (their visitor
  page, **Reserve a badge**, by the badge's number). A visitor can have several, and one badge
  can be kept for several visitors: a badge that opens more doors than the ordinary ones, say,
  shared by a tenant's regular guests. Each badge kept for them that they don't have is shown
  at the top of their page, large, with a picture of the badge, so it isn't missed; further
  down, **Reserved badges** lists them all with where each is now, **Release** and **Reserve
  another badge**. Check-in tells the desk to hand them the first of theirs that is free; it
  goes back into stock when they leave and stays theirs. If one is out (with another of the
  visitors it is kept for, or anyone else), check-in says who has it and offers the next, or
  asks for another badge. While they're away a reserved badge can be given to anyone (another
  visitor, a tenant who forgot theirs, or picked for an event's guest) with nothing more
  asked: it is listed last among the badges on offer, marked **Reserved for** with the names,
  and the audit log notes whose it is. To those it is kept for it is listed first, whatever
  its clearance level, as long as their clearance covers it. The Expected page shows the
  first usable at the event's site beside the guest; Change picks another for that event alone.
- **The badge a visitor has now** is shown the same way at the top of their page: a picture
  of the badge, its number large, since when and who gave it, with **Take back** and **Lost**
  for those who take badges back. The pictures are the badge images set under Settings >
  Badges and clearances; a kind of badge with no image shows none.
- **Visit log**: every visit with filters and a CSV export (administrators), with who on the
  staff checked each visitor in and out (or the kiosk they used, and who checked their ID), and
  the visitor badge each visitor had (for those who see badges; a badge given from a visitor's page goes
  with the visit they're on). **Add badge** enters one that wasn't recorded at the time, with the reason: for a
  visit that has ended it is recorded as theirs from arrival to departure, shown as "entered
  later" and in the badge's history and the audit log, and refused if the badge was with
  someone else then; for someone still here it is given to them now. Staff who check visitors
  in and give badges out can, and so can Security.
- **Comments on a visit**: the Visit log's Comments column (and a visitor's visits) shows each
  visit's latest comment, with who wrote it and when. **Add comment**, or the comment itself,
  opens them all, oldest first, with a box to add another (up to 1,000 characters). Staff who
  check visitors in add them, and so does Security; everyone who sees visits reads them. A
  comment can't be edited; an administrator can remove one, and what it said stays in the audit
  log. The log's search also finds a visit by what a comment says, and the CSV export has them.
- **A visit's entry, in its own window**: click a visit (in the Visit log, or a visitor's
  visits; **Edit** at the end of the row does the same, and **Edit entry** under In the
  building) to open it: what is on record, its comments, and at the foot **Changes to this
  entry**, every change made since it was recorded: what was changed, what it was before and
  after, who changed it and when (and why, when they said). Staff who check visitors in
  (the front desk, managers, administrators), and Security (which otherwise only reads
  visitors), correct it there: the site it was at (with more than one site; an open one the
  account sees), who was visited (choose the points of contact, and their company comes with
  them), when they arrived and left, the ID they showed (once it has been checked), the badge
  number, and the purpose. Each has a box of its own in the window. The **badge number** is
  for those who also give badges out: with none on record, a number records the badge they
  had (or gives it to them now, if they are still here); with one on record, changing it
  corrects a number recorded wrong, and the visit then had the other badge all along, for the
  same time. A badge that was with someone else then is refused. **A badge handed on** is the
  exception: a visitor left, was checked out hours late, and their badge had gone to the next
  visitor by then. Correcting when the first visitor left moves the return of the badge
  handed in at their check-out (taken back within a quarter of an hour of it) to the
  corrected time, so the badge is free from then. A badge on record with them for longer
  than the log says they stayed (taken back later still, or still out) is asked about when
  it is entered for the next visitor: **was it back when they left?** Yes moves its return to
  when they left and enters the badge; no changes nothing. A corrected time that checks a
  visitor out, with the badge then said to be returned, has it back as of that time, not as
  of now. Each moved return is in the audit log. Everyone else who sees visits opens it
  to read. A visit moved to another site is noted against the events its visitor was expected
  at there that day, and no longer against the old site's; someone still in the building
  can't be moved to a site where another visit of theirs is open. Every change needs a reason (comments are the exception: they are added without one). Each change is in the
  audit log too. A comment an administrator removed, and a badge entered after the fact, are
  listed among the changes as well. The visitor can't be changed.
- **Correcting arrival and departure times**: when a visitor didn't check in or out as they
  should have, the visit's window changes
  when they arrived and left. A reason is required. Each
  correction is kept with the visit (who, when, the times before and after, and why: the
  "Changed" badge beside each corrected time shows the latest reason, and opens the entry;
  the same badge beside who they visited says that, or the purpose, was changed) and
  in the audit log, and the CSV export counts them. **Times changed only** in the Visit log
  lists just the corrected visits. "Here since" and In the building use the corrected times. Giving a
  visit still open a time they left checks them out then; a visit that has ended can't be
  opened again. Times can't be in the future, nor leaving before arriving.
- **End of day**: at each site's end-of-day time, in its own time zone, anyone still checked
  in is checked out automatically, at that time, even if the server was down then.
- **Retention**: Settings > Visits sets how many months of visits to keep (off by default),
  with a count of what a change would delete before you save it. A visitor who registered at
  a kiosk and was never checked by staff goes with their last visit, unless something still
  waits on them: a badge out or kept for them, a clearance request, or an event to come that
  they are a guest of.

## Badges and clearances

- **Badges** have a number, a type (personnel, tenant or visitor), a clearance level
  (Uncleared, or one of the levels), and the sites it is valid at (any number, or every site). Add them one at a time
  or as a numbered range (B-0001 to B-0050). Statuses: active, lost, retired.
- **Expiry dates.** Any badge (personnel, tenant, visitor, temporary) can have an expiry date,
  set when it is added, edited, changed with others, or imported. It is good through that day;
  after it the badge can't be given out (it isn't offered, and the app refuses it), and one in
  stock shows Expired. One already out stays with its holder until taken back. **Security >
  Re-checks and expiry** lists, first, the expired badges (with who has each) and those expiring
  in the next 30 days; the Badges page has an Expires column and shows either list on its own.
  Clear the date, or give a later one, to renew a badge.
- **Facility codes.** A badge can also have a facility code (2 or 3 digits), kept apart from
  its number as CCURE 9000 keeps it. It is optional, Security sets it (one at a time, for a
  range, by changing several badges at once, or from an import's facility code column), and
  everyone who sees badges sees it, in a column of its own. The same number can be under
  several facility codes; a number is unique within its code (no code counts as a code of its
  own). Elsewhere a badge is written with its code: 101-12345. Where someone types a badge's
  number (giving a visitor their badge at check-in, reserving one), the code can be left out
  while the number is unique, given in its own box, or written in (101-12345); when the number
  is under several codes, the app names them and asks for the code.
- **In the people tables** (a company's page, and Tenants > People), a **Badge** column shows
  the badge each person holds, for those who see badges, with any lent for the day marked. **Assign badge**
  there picks one for someone with no badge of their own, asking first when it would be an extra one.
- **Who may hold what.** Personnel badges go to people of companies marked **Building
  staff**, tenant badges to everyone else's people, visitor badges to visitors. A badge with
  a clearance level goes only to someone whose clearance covers it. A badge can be given to
  anyone, whatever site they work at. The app refuses anything else, whoever asks, and that
  includes a badge reserved for a visitor or picked ahead for an expected guest: Pick badge lists,
  with a filter by number, only the ones weighted as that guest's own clearance (their level, or
  another given the same order under Settings > Badges), as does giving a
  visitor a badge from their record or at check-in. A badge kept for someone whose clearance later
  no longer covers it can't be handed over; check-in says so and asks for another. Staff
  limited to some sites see the badges valid at any of their sites.
- **Clearance levels** are an ordered list under Settings > Badges and clearances: Secret <
  TS < TS//SCI < TS//SCI CI < TS//SCI FSP to start with; a higher level covers every level
  below it. **Uncleared** is built in, below them all: an Uncleared badge can go to anyone of
  the right type. It can't be renamed or deleted, and no level can take its name. (Badges had a
  separate classification, Cleared or Uncleared, before; the level now says it all.)
- **People and visitors** have a clearance level and the date it was granted. A clearance has
  no expiry date: it stands until Security debriefs its holder (below). Clearance fields go through the field access
  grid and start hidden from roles that only read the directory (or visitors) and from API
  clients, but nobody can change them in a record, administrators included.
- **Validation.** Only the **Security** role sets a clearance, by validating it, and only a
  validated clearance counts for badges. Every person and visitor carries a tag: Not
  validated, Validation requested, Validated, or (visitors) Re-check due. Anyone who may
  change the record asks with **Request validation** on its dialog, optionally giving the
  last four of the person's SSN. Security works through the **Clearances** page (only
  Security sees it), shows the digits when needed (one request at a time, for 30 seconds),
  chooses the level and validates. The digits are held in the server's memory only: never in
  the database, a log, the audit trail or a URL, and wiped when Security validates or
  cancels, when the person is deleted, after the hours set under Settings > Logs and retention (36 to start with, at most 168; a shorter time applies to digits held already), or when the server stops (a restart
  loses them, and the request then shows "Wiped"; ask again). The audit trail records that
  digits were given or viewed, never what they were.
- **The badge follows the clearance, if Security says so.** When Security validates a person
  who holds a badge of their own at a different clearance level, it is asked whether the badge
  should change to the level just validated. Yes changes it (each in the audit log); No leaves
  it. Only the Security role is asked (it can also change the level by editing the badge). It
  never applies to a visitor's validation, a visitor badge, or a badge lent
  for the day. Validating several people at once asks once, for all their badges.
- **Validating several at once.** For people already checked outside the app, Security ticks
  them on **People** or **Visitors** (one box for the whole page; picks carry across pages and
  searches) and chooses **Validate clearance**: one level (or no clearance), and optional
  granted date, the same for each, up to 1,000 at a time. It is all or nothing:
  if one of them can't be validated, none are. Waiting requests for them close and their digits
  are wiped; the audit trail gets an entry for each person, as when validated one at a time.
- **Visitor re-checks.** A visitor's validation lasts 90 days, then shows Re-check due and
  counts as none until Security validates it again. Change the period under Settings >
  Badges and clearances. People's validations don't lapse.
- **Renamed.** Security validates a clearance for a name. On the record of someone whose
  clearance it has validated, the Security role has **Correct name**: it changes the first and
  last name and the clearance stays validated, since Security is confirming it is the same
  person (Security changes nothing else on a record this way, and the audit log notes it,
  `clearance.rename`). An account that holds the Security role along with one that edits the
  directory or visitors keeps the validation on an ordinary save too. When anyone else renames
  a person or visitor with a validated clearance (more than capitals, accents or punctuation),
  an import included, the validation is taken off: the level stays on record but no longer
  counts, they go in Security's queue with who they were and now are, and whoever saved the
  change is told. Security validates it again under the new name. A request already waiting
  for them is left as it was. The audit log records it (`clearance.validation_cleared`).
- **Debrief.** A clearance ends when its holder is debriefed: they leave, or fail a periodic
  investigation. On anyone whose clearance it has validated, the **Security** role (and only
  it) chooses **Debrief**, gives the date, and says what they are left with: Uncleared most
  often, or a lower level they keep, never the same or a higher one. That counts for badges
  from then on. The date and who did it stay on the record, shown only to roles that see
  clearances, and the audit log has both levels. If they still hold a badge that needs more
  than they have now, Security is told which, to take it back. Someone debriefed can be
  validated again later at any level, a higher one included; that takes the debrief off their
  record (the audit log keeps it). **Security > Re-checks and expiry** lists the debriefs of
  the last 30 days. A database from before this had expiry dates: any still on record are
  removed at start-up, and a clearance whose date had already passed stays removed (each is in
  the audit log) until Security validates it again.
- **History.** Every assignment is kept: to whom, when, by whom, and when and how it came back
  (returned or lost). Visitor badges stay out until someone takes them back; the Badges page
  and In the building show those still out with visitors who have left. Someone who holds a
  badge can't be deleted until it comes back.
- **Temporary badges.** For a tenant who forgot theirs: **Assign Temporary Badge** on Home
  and on the Badges pages finds them by name, offers the badges they may have for the day, and
  lists the temporary badges out, each with **Take back**. Any free visitor badge can be
  assigned this way, as can a badge Security marks temporary (a stock kept at the desk, of the
  type the person wears, offered first). The same is under "Forgot their badge today?" on the
  person's dialog. It records the badge it stands in for, when one is on record, and is due
  back by midnight where they work; one at a time, and the clearance rule still applies. Their
  own badge stays theirs. One not back in time shows as overdue on the Badges page and in the
  navigation until someone takes it back.
- **Temporary badges tracker** (Tenants > Temporary badges, for those who see badges). **Out now**
  lists every temporary badge someone has: who has it and their company, the badge it stands
  in for, when it was given and by whom, and when it is due back, those overdue first, each
  with **Return** for those who take badges back. **Assign Temporary Badge** is there too. The
  **Log** below is every time a temporary badge was lent, the latest first: the same details,
  when it came back and who took it back, how it ended (out, overdue, returned, back late, or
  lost) and the note made then. Search it by badge, person or company, and filter it by how
  it ended and by the days it was lent. A row opens the badge. The page's count in the
  navigation is the temporary badges overdue, and the Home panel's title opens the page.
- **Several badges at once** (Security): tick boxes on the Badges page, then **Change** to move
  them to another type (visitor, tenant or personnel), clearance level, the sites they are
  valid at, temporary, expiry date, status or notes, or **Retire** or **Delete** them. A badge that is out
  can't change type or temporary until it is taken back, and one that
  has been given out can only be retired. Its clearance level can change while a person holds
  it, for the **Security** role only and never above what that person's validated clearance
  covers; a badge a visitor holds, and a visitor badge lent to a person, keep their level until
  taken back. The audit log has both levels and who held it; if any chosen badge can't take the change, none does.
- **Access.** Each role has a badge level as well as directory and visitor levels: read to
  look; issue and return to give badges out and take them back (Front desk and Manager to
  start with); or issue, return and manage, which also adds, changes, retires and removes
  badges (Security and Administrator). Only those who manage badges keep the stock.
- **Who sees clearance levels.** Each role has a **Sees clearance levels** switch under
  Settings > Roles: on for Administrator, Manager and Security to start with (Security
  always), off for Front desk, Viewer, new roles, kiosks and API clients. Roles without it
  never receive a level's name or id from the server: not on people or visitors (their
  clearance details stay hidden whatever the field access grid says), not on badges, not in
  the level list, not in the reason a badge is refused. They still see the validation tag.
- **Badge images.** Under Settings > Badges and clearances an administrator uploads what
  each level's badges look like: a tenant image (personnel badges use it too) and a visitor
  image per level, and a pair for uncleared badges. Roles that don't see clearance levels
  see these instead: beside each badge in the list and wherever one is offered, and large,
  as "Give them this badge", when they give someone a badge or check a visitor in. That large
  image is of the highest badge on offer that the person may hold, which is listed first. They
  add a cleared badge by picking its image rather than a level name. Images are PNG or JPEG up
  to 1 MB (other formats are converted in the browser), served under a random address that
  changes with each upload and says nothing about the level.
- **Custom badge fields.** Settings > Fields has Badge fields alongside the others (a lanyard
  color, a locker number, a cost center). They show on the badge's dialog, in the add, range
  and edit forms, in Change for several badges and in the badge import. Like the badges
  themselves, only roles that manage badges (Security and Administrator to start with) change
  them; roles that issue or read badges can be given read-only or hidden under Field access.

## Alarms and guard reports

Two kinds of email reach Security's shared mailbox: the monitoring center's alarm notices (the
DMP intrusion panel's events, as the monitoring center sends them) and the guard company's
daily activity report (a PDF). The app brings them in and shows them, to the Security role
and alarm responders only, as easy-to-read reports under **Security > Alarms** and **Security >
Guard reports**.

- **Finding them.** Alarms search by account, zone, event or name, and filter by the kind of alarm,
  dates and unread. Guard reports search by site, officer or what they wrote, and filter by dates,
  unread, and whether they have incidents, missed checkpoints or questions answered No. The log inside
  an alarm and the entries inside a guard report have a search of their own. The **Clearance queue**
  and each panel of **Re-checks and expiry** have a search box and dropdowns too; what's typed there
  stays in the browser, and the digits of an SSN are never among what's searched. **Print
  list** on the Clearance queue prints the names waiting to be validated, as searched and
  filtered: each with their company, the clearance on record, who asked and when, and the
  note. Nothing of an SSN is printed: the digits are never sent to that page, the column
  saying whether any were given is left off the paper, and they are hidden from any printout
  even while the validation window is showing them. Printed pages are always light, whatever
  appearance or theme is on screen.
- **Alarm responders.** The built-in **Alarm responder** role reads the alarms and guard reports
  and nothing else: no directory, visitors, badges or clearances. Their Home starts with the
  alarms and guard reports no one has opened. Opening one marks it read for everyone, as it does
  for Security. Only Security adds them from a file or checks the mailbox. Any other staff role
  can be given **Reads alarms and guard reports** under Settings > Roles (Security always has
  it), and an account with several roles, Front desk and Alarm responder say, can do both.
  Site limits apply as they do for Security.

- **Unread until opened.** A new alarm or report is in bold, with a dot, and counted beside
  Alarms (and on Security) until someone opens it, like mail. Who first opened it, and when,
  is kept; **Mark unread** puts it back.
- **An alarm** shows what it was, the zone and area, the account and its address, and **What
  happened**, oldest first: what the panel signaled, each call the monitoring center made and how
  it went (voicemail, verified with a passcode or not, with the operator's note), who disarmed it
  (with their panel user number), whether dispatch was asked for, and when it was cleared.
  Every step the monitoring center logged is underneath.
- **A guard report** shows the site, the time it covers and its totals; who was on duty (clock
  in to clock out); what the officers wrote; incidents; each patrol with its checkpoints and
  summary; missed checkpoints; and checkpoint questions answered No (a SCIF not armed, say).
  Every entry is underneath, and **Open the original PDF** shows the report as it came, photos
  and all.
- **From the mailbox.** Under Settings > Security mail an administrator gives the mailbox's
  address and how often to check it (every 5 minutes to start with). The app reads it through
  Microsoft Graph as itself, with the app registration under Settings > Microsoft Entra ID, and
  only reads: nothing is moved, marked or deleted. Other mail in the mailbox is passed over, and so
  is a message that can't be read (the check says how many, and carries on with the rest). An
  attached PDF is read within limits, so an odd one is refused rather than tying up the server.
  Mail, and an email file dropped in, is read on a thread of its own with a time and a memory
  limit: anyone can send to the mailbox, and a message made to keep the reader busy is passed
  over without the staff pages or the kiosks waiting on it.
  **Allowed senders** (same page, off to start with) holds each kind to who may send it: tick
  **Keep alarm notices only from allowed senders** (and the same for guard reports) and list them,
  one on a line, as an address (`alerts@example.com`) or a whole domain (`@example.com`). Mail
  that reads like a notice or a report from anyone else isn't kept, and a stranger's attachments
  aren't fetched at all. An address can be faked, so with a list on the app also asks Microsoft
  whether the message passed its sender checks, and turns away one that failed (`dmarc=fail` or
  `compauth=fail`); untick that only if a real sender's mail fails them. Each check says how
  many were turned away, and the last five are listed with who sent them (never what they said),
  so a real sender left off the list is easy to add. Files Security adds by hand aren't held to
  the lists. The
  registration needs Microsoft Graph's Mail.Read application permission (with admin consent),
  limited to that mailbox by an Exchange application access policy; the page shows the
  PowerShell command with the app's client ID filled in. It says how each check went (how many
  emails, alarms and reports came), never what was in them: administrators aren't Security.
- **From a file.** **Add from a file** on either page takes an alarm or report email dragged out
  of Outlook (.msg) or saved as .eml, or the guard report's PDF on its own. Each email is kept
  once, by its Message-ID, so the mailbox and a file of the same email don't make two.
- **Sites.** Under Settings > Security mail, **Alarm accounts** ties each monitoring account
  number (Account: K1234567 at the top of its emails) to one of the app's sites; a site may have
  any number of accounts. Add an account ahead of its first alarm (with a name, such as the wing it
  covers), or place it when it first comes in: every account seen is listed. Rename or remove one
  there too (removing it leaves its alarms, no longer at a site). Each site named on a guard report
  is listed the same way. With only one site, everything is at it. Security limited to some sites
  sees what is at theirs; what isn't placed yet, only Security who sees every site.
- **Kept for a year** (Settings > Security mail), then deleted, however it came in.
- The emails are read by what is in them, not by who sent them: the alarm notice by its log's
  header line, the guard report by its PDF's title. The PDF is read by the app itself (its text
  and where each piece sits on the page), so nothing is sent elsewhere to be read.

## Facilities

For roles given **facilities** access under Settings > Roles: Administrator and Manager to
start with (read and change), and any custom role, with read only or read and change. Nobody
else sees the Facilities section, the offices on a company's page, or the Offices module on
Home.

- **Floor plans.** Each site has floors; each floor has a plan, a PNG or JPEG (other image
  formats are converted in the browser; export a PDF plan as an image first). **Draw offices**
  turns on drawing, with three tools. **Rectangle**: drag on the plan. **Outline**, for offices of
  any shape: click each corner in turn, then click the first point (or double-click, or press
  Enter) to finish; Backspace takes back a point, Escape starts again. With either tool, click an
  office to reshape it: drag it to move it, drag a point to move that point, drag a + halfway
  along a side to add a point, right-click a point (or click it and press Delete) to remove it;
  double-click an office to open it. An office's outline is kept as shares of the plan, so it
  stays put at any size and when the plan is replaced. Offices can also be added without
  drawing and placed later.
- **Zoom and pan.** The − and + buttons on the plan zoom in and out (up to 800%), and the
  percentage between them fits the whole plan again; Ctrl or Cmd with the mouse wheel, or a
  trackpad pinch, zooms where the pointer is. Drag the plan to move around it; while drawing,
  hold Space and drag, or drag with the middle mouse button. Each floor keeps its zoom while you
  work on it.
- **A floor's layout as a PDF or a PNG.** **Download** on a floor plan (anyone who sees
  Facilities) saves the plan with every room outlined and, over each room, its name and the tenants that
  have it today; a room let from a later day shows who is coming and from when. Choose the
  paper (Letter, Tabloid 11 x 17, or large format 24 x 36), what colors the rooms (availability,
  room type, classification, tenant, or outlines only), and whether rooms show their own names. The
  page is turned whichever way shows the plan larger. The outlines and names are drawn, not
  pictures, so they stay sharp at any zoom or print size, each set as large as fits inside
  its room; the plan itself goes in exactly as it was uploaded, so it is as sharp as that
  picture is. A key under the plan says what the colors mean, and names any tenant whose
  room isn't drawn on the plan. Text is Windows Latin 1 (as in a MOD's PDF). Each download is
  in the audit log. **Save as** chooses a **PDF** or a **PNG image** of the same layout, for a
  slide, an email or a document. The PNG has the page's shape at 300 dots an inch, or fewer
  on the larger papers: a picture is kept to 16 million dots, which is about 290 an inch on
  Tabloid and 135 on the large format. It is drawn in the browser, in its Helvetica or Arial.
- **Scale (optional).** **Set scale**: click the two ends of something whose real length you
  know (a wall, a dimension line) and give its length in feet. Each office's area is then
  measured from its outline and offered as a suggestion: it fills in the size of a new office
  (change it if you know the real size), shows beside the size you entered, and **Fill in
  missing sizes** uses it for offices that have none. The size you enter is always the one used
  for costs; a measurement never overwrites it. Replacing the plan keeps the scale when the new
  plan has the same shape, and clears it otherwise.
- **Room types and classification.** Each room has a type (Office, Conference Room, Meeting
  Room, Storage, IT Room to start with) and is **Unclassified** or **Classified** with a
  subcategory (SCAR or SCIF to start with). Facilities > Room types renames them, adds more,
  sets each one's color, and removes those no room uses; each type also says whether its rooms
  are assigned to companies (Office and Storage) or **shared** (the others: no company, no
  rent). Everyone who sees Facilities sees a room's type and classification.
- **Colors.** **Color by** above the plan colors the rooms by **Availability** (as below), by
  **Room type** or by **Classification**, in the colors set for them, or by **Tenant**; the key
  beside the plan follows, with how many rooms on the floor have each. The choice is kept in
  this browser.
- **By tenant.** Each company with a room on the floor today has its own color, given out by
  the tool: the same one on every floor, on screen and in the PDF, and from one day to the
  next. Those who edit Facilities can choose a company's color instead: with the plan colored
  by tenant, click the company's name in the key beside the plan and pick the color (**Use the
  automatic color** goes back). The choice is the company's on every floor, and is in the
  audit log. A room more than one company has is dark gray (**Several tenants**), and a room nobody
  has today is light gray on screen and an outline only in the PDF (**No tenant**), also when
  it is let from a later day. There are 18 colors; a floor with more companies than that has
  some twice, and the names over the rooms tell them apart.
- **Status.** Each room's status today: **available**, **occupied**, **upcoming** (free now,
  assigned to a company from a later date), **shared** (a type that isn't assigned to companies)
  or **unavailable** (marked so, e.g. under renovation, and can't be assigned). The key beside
  the plan counts them, with the floor's space, the space let and free, and the rent.
- **Assigning.** Click an office to see it and **Assign to a company** from a date, to an end
  date (its last day) or with no end. Companies can **share a room**: each has a share of it, and
  on any day their shares can't come to more than 100%. **End** sets the last day, and ended assignments stay as the office's history.
  **Remove** is for one made by mistake. Dates are days at the site.
- **Size and cost.** Each office has its size in square feet. Rates are dollars per square
  foot a month, one for each classification (Unclassified, SCAR, SCIF, and any added under Room
  types): a **company's** rate for the room's classification wins, else the **office's** own,
  else the **site's** for that classification (Facilities > Rates, and Set rates on a company's
  page). A classification added later has no rates until they are set. An office's monthly cost
  is its size times that rate; a free office shows what it would cost. A room can instead be
  priced at a **fixed amount a month** (Priced on its form), which then wins over every rate.
- **Desks.** Each office can say how many desks it has. Each desk gives the company that leases
  it a tenant badge without charge (see Tenant badge allotments below). Set it on the office's
  form, or for several rooms at once.
- **Rooms** lists every room at the chosen site with its floor, type, classification, size,
  status, company, when it's available, rate and monthly cost, totals underneath; filter by type
  or status, or search. **Available** is the day a let room comes free if its tenant doesn't
  renew: the day after its lease ends, or after any lease already following straight on (with
  the date a later lease starts, if there's a gap). A lease with no end date says so, and a free
  room says Now.
- **Several rooms at once.** Tick rooms on the Rooms page, or choose **Select rooms** on a
  floor plan and click them (or Choose all on this floor), then **Change** to set the room type,
  classification, rate, desks, unavailable or notes the same on all of them, or **Delete** them. If any
  room can't take the change (an assigned room can't become a shared type or unavailable, or
  be deleted), none does, and the message names it.
- **On a company's page:** its offices now, upcoming and before, the rates it pays, and its
  space and rent now. **Assign offices** gives it offices from there: choose the dates, then
  click free offices on a floor's plan (taken ones are greyed out) or tick them in the list,
  across any floors, with their total size and monthly cost shown as you go; all of them are
  assigned, or none if one can't be. A company that has an office now or later can't be deleted until those
  assignments end; merging companies moves their offices and history to the one kept.

## Leases, charges and invoices

- **Who does what.** Managers keep leases and charges, and read invoices, payments and
  balances. The built-in **Finance** role sees every financial detail (leases, rates, charges)
  and keeps the books: it logs charges, makes and issues invoices, records payments, and keeps
  the billing settings and the QuickBooks connection. Administrators can do it all. Settings >
  Roles gives any role finance access (none, read, or read and change). The built-in
  **Contracts** role reads the tenants and their leases, records the notice a tenant
  gives on one, and keeps the agreements other than leases; Settings > Roles gives any other role that with **Does Contracts' work**.
- **Leases** (Facilities > Leases & Agreements, also under Finance, and the Leases panel on a company's page): a company's agreement for offices, from a start date to an
  end date (none: month to month), with a reference, a deposit and notes. Rent comes from the
  rates or is a fixed amount a month. A lease has its own **rates by classification** (Unclassified,
  SCAR, SCIF and so on), as they were when it began, and a room ticked **Custom rate** has its own
  rate per square foot or monthly amount instead. A room with neither goes by its rate from Rates,
  or the office's own fixed monthly rent. Either can go up by a
  percentage, compounding, on each anniversary of its **commencement**, so a lease that began
  years ago is entered with the rent it began with: the form works out what that comes to today,
  and the lease shows its rent and rate now, its next increase and its rent by the month and the
  year, year by year. A lease in the last year of its term lists the year after too, marked
  **If renewed**: what the rent would be if it carried on at the same yearly increase. Each office's rent is rounded to the cent every year and the lease's rent is
  their sum, so it agrees to the cent with a spreadsheet that does the same (half a cent goes up,
  as it does there: 101 sq ft at $2.675 is $270.18). Rooms,
  a company's page, Home and invoices all use that same figure. An office let for a fixed amount
  keeps it (with the increases) unless the lease gives it a custom rate, and an office in a lease with a fixed rent shows its share of
  that rent, by size. A lease commences on its start unless you give another commencement
  date; rent is billed from the start either way, and only the yearly increases count from the
  commencement. A commencement left the same as the start moves with it. Making a lease assigns its offices to the
  company for its dates, and changing its dates or offices changes those assignments. Offices assigned from Rooms, a floor plan or a company's page get
  a lease of their own (the ones assigned together share one); the assignments made before
  leases became leases the same way. **When the company has a lease running** (active, or
  ending soon), assigning a room asks first: add it to that lease, or make a new one. Added to
  the lease, the room joins from the From date you give (not before the lease starts) to the
  lease's end, and its rent is added from that day. With several leases running, each is
  offered. A room someone else has for some of that time can't join until it is free.
- **Agreements** (the **Agreements** tab of Facilities > Leases & Agreements, and the
  Agreements panel on a company's page): the agreements with a company other than its leases,
  each with its papers. A **facilities use agreement** is for a company that rents a room by
  the hour, with or without a lease, and is signed each time: the room (conference and other
  shared rooms come first in the list), the day, the times and the hourly rate, typed or taken
  from a price list item charged by the hour. Its hours are the time between the two, and its
  amount the hours at the rate. An agreement can set its own **minimum hours charged**: a
  rental shorter than that is still made, and is charged for the minimum (one hour rented
  under a two-hour minimum is charged as two). A room is rented to one company at a time: a rental that
  overlaps another of the same room is refused, and says who has it. **Another agreement**
  (parking, storage, anything else) has a title and the dates it runs, or no end date. Either
  has an optional reference and the date it was signed; until that is filled in it shows
  **Not signed**. **Add documents** keeps the signed agreement and anything that goes with it
  (PDF, Word, Excel, PNG or JPEG, up to 25 MB each), and can mark the agreement signed at the
  same time. A company that only rents a room is added under Tenants > Companies like any other.
  - **Billing a rental.** **Log charge** (or the box ticked when the agreement is added) puts
    the rental on the Charges page as the hours charged at the hourly rate (saying so when that is the minimum), for Finance to invoice with
    the company's other charges. Until an invoice holds that charge it follows the agreement:
    change the times or the rate and the charge changes with them. Once it is invoiced, the
    company, room, day, times, minimum and rate stay as billed (the notes, reference and signed date
    still change), and the agreement can't be deleted. A rental with an amount and no charge
    shows **Not billed**, and the list can show only those.
  - **On Home.** The **Room rentals coming up** panel lists the rooms rented today and in
    the next 30 days, soonest first, with those not signed yet marked. Managers, Contracts
    and administrators start with it; anyone who sees leases can add it.
  - **Who does what.** Anyone who sees leases sees agreements. Those who change leases
    (Managers), and Contracts, add and change them and their documents. Managers and Finance
    log a rental's charge and take it away. Each account sees the agreements of the companies
    at its sites, and rents out the rooms at its sites. The audit log records each one added,
    changed or deleted, and each time one of its documents is opened.
- **Changes to a lease.** A lease keeps every change made after it began, numbered in order, on its
  page under **Changes**: the date it took effect, what changed, the monthly rent before and
  after with the difference, who recorded it and when, and a note (the MOD's number or the
  date it was signed, say; the signed paper goes under Documents). On a running lease,
  **Add room** adds one from a date, **Remove** takes one off after its last day (the lease
  goes on with the rest, and the room is free from the next day), and **Swap** moves the
  tenant from one room to another from a date, as one change. A room has its own dates within
  the lease, shown beside it ("from Jun 1, 2026"), and rooms that have left are listed under
  **Rooms that have left** with the dates they were in. **Rent follows the dates**: a month a
  room joins or leaves part-way is charged for that room's days, and the invoice line says so
  ("305 (from Dec 15)"). Editing the lease itself (its dates, rent, rates, yearly increase,
  deposit, notice period, rooms ticked or unticked, shares) is kept as one change to the whole
  lease, with what changed; its reference and notes aren't. Giving one of a lease's rooms a last day from
  Rooms is the same as Remove. A lease's last room can't be removed: end the lease instead.
  Changes are in the audit log too.
- **MODs.** A MOD is the formal modification to a lease that Contracts issues. **Create MOD**
  (on a lease's page, or on **MODs** under Facilities and Finance) opens a blank one with the
  lease's next number, which you can change. You build it from **sections**, one for each thing
  it does, so one MOD can do several: a renewal that also adds a room is two sections. Each
  section comes from a **section template** (Extend the term, Add a room, Remove a room, Change
  the commencement date, Other) and asks only for what it needs: the new end date, the room and
  the day it joins, the room and its last day. Its wording is written for you from the template,
  with the lease's own dates and rooms filled in, and shown as you go; **Write the wording by
  hand** replaces it for that MOD. An Other section is free text: bullets are fine. **Pricing**
  is always its own choice, added when the rent changes: the day the rent takes effect, and for
  each room the lease will have, **As the lease has it** (with its yearly increases), the
  **Standard room rate**, a **Custom tenant rate**, or a **Custom room rate** (a rate, or a
  monthly rent); or one **flat rate for the whole lease**. It works out the monthly rent the
  day before and from that day, and writes the rent line from them, with or without the annual
  escalation rate. **How it reads** shows the whole MOD, and what is still missing. A draft is
  saved at any point and follows its lease until it is sent; **Send for review** is offered
  once nothing is missing, and what the MOD says then is kept as it is. The MODs page lists
  them all, by status and by what they cover (Renewal, Rate change, Room change, Other).
  **Section templates** there holds the wording: change it, or add templates of your own, using
  the places in braces each kind has ({new end date}, {room}, {new rent}); MODs already written
  keep the wording they were given. Managers and Contracts write MODs and keep the templates;
  everyone who sees leases reads them. A lease with MODs can't be deleted.
- **Reviewing a MOD.** A MOD sent for review is approved by each party to it: **Operations**
  (those who change leases: Managers), **Contracts** (the Contracts role), and **Finance**
  (those who keep the books) when the MOD changes the rent. Its page shows who has approved,
  when, and who it still waits for; **Approve** is offered for the party you answer for, and
  **Take back** withdraws that approval. On the MODs page, **Waiting for my review** lists the
  ones still waiting for you, with their number. A reviewer can **Change** a MOD in review: what
  it then says is kept, and the approvals of the other parties are cleared, so they review it
  again (your own stays; its notes alone clear nothing). A change that takes the rent change
  out of it takes Finance out of its review. With every approval it needs, the MOD is
  **Approved** and can no longer be changed. **Send back to draft**, with the reason, takes one
  in review or approved back to be rewritten: its approvals are cleared, and it is sent for
  review again when it is ready. Its **History** lists each step with who took it. An
  administrator answers for all three parties. **Finance's review can be turned off** under
  Settings > MOD review (administrators): then no MOD waits for Finance, and one in review that
  waited only for Finance is approved with the approvals it has. Turned on again, MODs still in
  review that change the rent wait for Finance; ones already approved stay approved. A MOD
  changes nothing on its lease until it is fully executed and applied (below).
- **A MOD's PDF.** Every MOD can be opened as a PDF, on one Letter page when it fits: the logo,
  the centred heading (MODIFICATION 3 / TO / the agreement / BETWEEN / the landlord / AND / the
  tenant), the opening line, the MOD's wording as a numbered list, the closing line, the
  witness clause, and a signature block for each party side by side, with the footer on every
  page. Before it is approved the PDF is a preview marked DRAFT. Once approved, **PDF for
  signing** has a signature field and a date field for each party, and name and title fields
  for the tenant, which a PDF reader or a signing service fills in; the landlord's name and
  title are printed when the template gives them. **Document template**, on the MODs page
  (Managers and Contracts), is where all of that is written, in the tool: the landlord's name
  as it signs, the agreement's name, each line of the heading, the opening and closing lines,
  the witness clause, who signs for the landlord, the footer, the logo (a PNG or JPEG) and
  where it sits, the list style, the type (Times or Helvetica) and its size. The wording can
  use the places {number}, {agreement}, {landlord}, {tenant} and {lease}. **Save and preview**
  shows it on a made-up MOD. The PDF is written by the tool itself, in the standard PDF fonts,
  so its text is limited to the Western European characters those have.
- **Signing a MOD, and the lease.** An approved MOD is followed through its signing on its
  page, under **Signing**: **Mark as sent** when the PDF has gone to the client (nothing is
  emailed from here; a note says how it went), **Client's signed copy** keeps the copy the
  client sent back, and **Fully executed copy** keeps the one both parties have signed. Each
  copy is a PDF or a scan (PNG, JPEG), kept with the lease's documents as well, under
  Mod/Amendments; the fully executed copy can't be removed. A step can be passed over (a fully
  executed copy straight after approval), and reads as not recorded. The MODs page lists them
  by where they stand: approved and to send, with the client, signed by the client, fully
  executed. Until it is fully executed a MOD can still be sent back to draft; after that it
  can't be changed. **Applying it** is what changes the lease, offered with the fully executed
  copy (ticked unless you untick it) or afterwards as **Apply to the lease**: the new end
  date, each room leaving after its last day or joining from its date, and the rent from the
  day the MOD gives, exactly as the MOD said when it was approved, all together or not at all.
  The MOD's page says in words what it will change before, and what it changed after. Each
  part is kept among the lease's **Changes** under the MOD's number, with one rent line: the
  monthly rent before the MOD to the rent it set. **The rent a MOD sets takes effect on its
  day and leaves the days before as they were**: months already past are billed as they were,
  and a month the rent changes part-way is charged for each part at its own rent. From that
  day each room has the monthly rent the MOD gave it (or the lease the flat rent), and the
  yearly increase carries on from those figures on each anniversary after; a short-term
  renewal still gets its increase on the anniversary. A MOD that moves the **commencement
  date** moves the anniversaries with it from its day. The lease's page shows the rent as it
  is today, the next change with the MOD's number, and **Rent by date**: its start, each
  anniversary and each MOD's day. A later MOD's rent takes effect after an earlier one's; one
  that can't be applied to the lease as it stands (a room let to someone else since, say)
  says why, keeps its signed copy, and can be applied once that is put right. Applying can't
  be undone from the tool: what follows is another MOD, or an edit of the lease, and editing
  the lease's own rent afterwards changes only the days before the MOD's. Managers and
  Contracts keep the document template, record the signing and apply MODs; every PDF made,
  each step of the signing and each MOD applied is in the audit log.
- **A lease of its own.** Moving one office of several to dates outside its lease's on Rooms gives
  it a lease of its own, with the same rates and yearly increase (not for a fixed rent: change
  that on the lease), which the lease it left notes among its changes. The months already invoiced with that office in the lease it left aren't
  billed again on its own lease, which lists them, unless that invoice is voided. A lease that has been
  invoiced can't be deleted, only ended; Home shows the leases ending within 90 days and the lease notices that are due (neither for a company marked inactive: it has left, and its leases stay on the Leases page). **A room shared
  between companies** has a lease for each, giving its **share of the room** (50%, say). Each company
  pays that part of the room's rent, with its own rates and yearly increase, and is invoiced for it
  alone, rounded to the cent every year, so two shares can come to a cent or so more or less than the
  whole room would. A custom monthly amount is for the whole room. A fixed rent is the company's own
  and isn't divided. Rooms and the floor plan show who shares it and any part still free, the space
  let counts only the part let, and each company has its share of the room's desks, rounded down to
  whole desks (3 desks at 50% is 1 each; add any more by hand to suit the agreement). To split a room a company already has, lower its share on its lease, then add the
  other company's lease. A lease
  also keeps its **documents**: the agreement, mods and amendments, and supporting documents (PDF, Word, Excel,
  PNG or JPEG, up to 25 MB each), encrypted with the rest of the database. Whoever sees the lease
  sees them, and whoever changes leases adds and removes them, each in the audit log.
- **Notice dates.** A tenant must say whether they are staying a number of days before
  their lease ends: its **notice period**. Every lease with an end date therefore has a
  **notice date**, the last day to give notice. The period is the usual one (Settings > Lease
  notices, 60 days to begin with) unless the lease has its own (**Notice period** on the
  lease; 0 for none). The lease's page says where it stands, and Leases and a company's page
  mark it: **Notice due** in the days before the date, **Notice overdue** once it has passed
  with nothing recorded. **Record notice** (Managers and Contracts) keeps the day the tenant
  gave notice and whether they are **renewing** or **leaving**; it can be changed or taken
  back. Notice is for one term: a new end date starts over. The **Lease notices due** module
  on Home lists the leases waiting, and all of it is in the audit log.
- **Lease notices** (Settings > Lease notices, administrators). The app emails your Contracts
  and Operations people about a notice date, so someone writes to the tenant: once when the
  date is **10 days away** (or nearer, for a lease first seen late), and once more when it
  passed **5 days ago** and still no notice is recorded. Each email names the company, its
  lease (reference, rooms, term, notice period and date, rent now) and the company's **points
  of contact** with their email addresses, and links to the lease when `APP_URL` is set. Each
  goes once for a term and stops when the tenant's notice is recorded. Set who gets them (one
  address to a line; a group's address works), the usual notice period and the two numbers
  of days. **Waiting to go** shows what would be sent, which is worth reading before turning
  the notices on: every lease already past its notice date with nothing recorded gets its
  overdue email on the first run. The app checks every hour; **Send what is waiting now**
  doesn't wait. The app writes to staff only: writing to the tenant stays with you.
- **Outgoing mail** (Settings > Outgoing mail, administrators). The app sends from one
  mailbox, through Microsoft Graph, as the app registration under Settings > Microsoft Entra
  ID. That registration needs Microsoft Graph's **Mail.Send** application permission (with
  admin consent), and an Exchange application access policy should limit it to that mailbox;
  the page gives the steps. If the app also reads Security's mailbox, make the policy's scope
  a mail-enabled security group holding both. A shared mailbox is best: a copy of everything
  sent stays in its Sent Items. **Send a test** sends a short message to an address you give.
  The page's log says what kind of message went and to how many addresses, never to whom.
  Nothing is sent until this is turned on.
- **Insurance** (Facilities > Insurance, and the Insurance panel on a company's page): each
  company's certificates of insurance, with the insurer, what it covers, when the cover starts
  and when it expires (the earliest policy on the certificate), and a copy (a PDF, or a PNG or
  JPEG scan, up to 3 MB), kept in the encrypted database. A company's cover is its certificate
  that runs latest: current, expiring (within 30 days), expired, or none on file. The page lists
  every active company, needing attention first; **Insurance to renew** on Home lists tenants
  with an office now whose cover has expired, expires within 30 days, or isn't on file, and
  **COIs expiring or expired** (on a Manager's Home from the start, for others under Customize)
  lists just the certificates running out within 30 days or that ran out in the last 30, earliest
  date first. Seen by
  those who see facilities or the books, kept by Managers and Finance. Merging companies moves
  their certificates; deleting a company deletes them and their copies.
- **Tenant badge allotments** (the Tenant badges panel on a company's page). Each desk in the
  offices a company leases gives it a tenant badge without charge. Past those, each tenant badge
  given to one of its people is an **extra badge**: whoever gives it is told so first, and on
  their word the badge is given and a charge for it (the **Extra tenant badge** price in Billing
  settings, $20 to start with) goes on the company's next invoice. What a company has received
  or paid for it keeps: giving up an office takes nothing away, and a badge handed back can go to
  anyone else at the company without a charge. Each office counts once for a company, so a
  renewal adds nothing, but a different office adds its desks, and an office that gains desks
  adds them. A lost badge still counts, so its replacement is an extra badge. Badges lent for
  the day don't count, nor do building staff's personnel badges. **Buying badges ahead:** **Add badges**
  on the panel (Managers and Finance) asks how many and charges for them, or log a
  charge for **Additional tenant badge**, built into the price list, which is the same thing: its quantity is added to
  what the company may hold as soon as it's logged, so those badges are given out without being
  asked. Changing the charge changes the number; moving it to another company moves them; deleting it takes
  them away, and if the company holds more than that the panel shows how many it is over. Voiding
  an invoice doesn't: the charge stands. The item's rate is the Extra tenant badge price, and it
  can't be turned off or removed. A company isn't counted until
  one of its offices has desks or it has bought badges; until then its badges are given out as before. **Adjust** (Managers
  and Finance) adds badges, such as ones paid for before allotments were counted, or takes some
  away, with a reason; the panel's **History** lists every change.
- **Charges** (Facilities > Charges, also under Finance > Charges): billable items and hours logged against a company: from
  the **price list** (say After-hours HVAC at $75 an hour, its rate filled in) or one-off. A
  charge can be changed or deleted until it is on an invoice.
- **Invoices** (Finance > Invoices): **Invoice a month** drafts an invoice for each company
  with its leases' rent for that month (a part month for the days the lease covers) and its
  charges not invoiced yet up to the month's end. A month's rent is invoiced once; running it
  again adds only what is new. A draft can take more lines (anything else, or a credit as a
  negative amount; a charge; another month's rent) and lose lines; **Issue** gives it the next
  number (Billing settings sets the prefix and where numbers start), and its lines are then
  fixed. **Void** keeps an issued invoice's number on record and frees its charges and rent to
  be invoiced again (not once it has payments). **Print** opens the invoice as a page to print
  or save as PDF, with who to pay and the footer from Billing settings. No tax.
- **Payments** are recorded against issued invoices (date, amount, method, reference), in
  part or in full but never more than is owed: an invoice is open, partly paid, paid, or
  overdue past its due date (the payment terms in Billing settings). **Balances** shows what
  each company owes, by how late: not due yet, 1-30, 31-60, 61-90 and over 90 days.
- **QuickBooks.** **Export** downloads issued invoices or payments for a date range: CSV in
  QuickBooks Online's import layout, or IIF for QuickBooks Desktop (with the customers and items
  they use). Billing settings names the QuickBooks accounts and items. Or connect **QuickBooks
  Online** directly (Billing settings): register an app at developer.intuit.com (Accounting
  scope), add the redirect URI shown to it, enter its client ID and secret, and Connect. Then
  **Sync now** sends issued invoices (making their customers and items when missing) and
  payments recorded here, and brings back payments made in QuickBooks against those invoices.
  The secret and tokens stay in the encrypted database. Intuit wants https:// for a real
  company, so set `APP_URL`.
- Merging companies moves their leases, charges, invoices, certificates of insurance and badge
  allotments too; an issued invoice keeps the name it was billed to.

## Expected visitors

**Expected** lists a day's visitor events: a name, and under it, set apart, its time and its
Point of Contact (PoC), or Points of Contact when it has several, each a link to that person's
record for those who see the directory, with their company; then the site and the guests
expected. Each guest shows as expected, arrived but not yet through the desk, here (since
when) or left. Staff who give badges out can pick the visitor badge to hand each guest
(Badge column): check-in then shows that badge. Or they can say **No badge necessary** there
(an escorted guest, say): once that guest's ID is checked, at the desk or after the kiosk, their
check-in is done with no badge step, they never wait among those needing a badge, the kiosk
doesn't promise them one, and the visit log shows "Not needed". Add guest has a tick box that
marks the guests being added the same way. It is set per guest (on a repeating event, for
that date or that and the later ones), until they arrive; picking a badge for them, or
Clear, takes it back. Guests are picked from
visitors on record, or typed in under Someone new: **Add guest** (or Enter)
looks the name and email up, offers the visitor on record when there is one, and otherwise
asks before adding them as a new visitor; the boxes then clear for the next guest, so as many
as are coming can be added one after another, straight after a new event is saved or later
with Add guest. Done adds anyone still typed in and closes. Guests are linked to the event's company and first point of contact,
so the kiosk recognizes them. For an event still to come (a later date, or today before its start
time, or today with no start time), Pick badge also lists badges out now, marked as such, as
they should be back by then; if one isn't, check-in says so and asks for another. **Check in**, here or on Home's Expected today card, starts the
check-in with the event's company, points of contact and purpose (its name) filled in. **Remove** takes a guest
off (Add guest lists the event's guests too, each with Remove). A guest who came stays on
that date, their visit with it; on a repeating event they can be taken off its later dates.
At the kiosk an expected guest is offered their event's company and first point of contact; if
they choose that company, the event's other points of contact go on their visit too. Checking
in, at the kiosk or the desk, marks them arrived. The navigation counts guests expected
today who haven't arrived.

**Include People, not just Visitors** (a tick box on the event form, off unless ticked) is for an
event in a space with its own badges, where even people in the directory need a visitor badge.
Add guest then finds both Visitors and People, each marked, and a name typed under Someone new
is looked up in both. People on the list don't check in and have no visit in the log. Instead,
on the day, **Give badge** (there or on Home's Expected today card) lends them a visitor badge
until the end of that day: the one picked for them in the Badge column, or another. If they
have a visitor badge on loan already, it is offered as the one they're using. The list shows
when the badge was given and when it came back (**Take back badge**), and it is among the
temporary badges until then, not as standing in for a badge they forgot. Who had which badge,
from when to when, given and taken back by whom, stays in the badge's history, on the person's
own page and in the temporary badges' log, with the event it was for. Finding people needs
an account that sees the directory; giving badges, one that gives them out. On a repeating
event the choice can be made for one date, or that and the later ones. Unticking it later
stops more people being added; those on the list stay.

A guest coming twice in a day: someone who leaves before a later event of that day begins shows
as expected at it again, with **Check in**, on Expected and on Home, and the kiosk and the
count expect them again. Someone who leaves an event that is still on (its end time not
reached, or an event with no times, which lasts the day) shows as left with **Check in
again**; checking in again, there or anywhere, shows them as here. An event that has ended, or
one with only a start time that they came to, stays as left.

An event's **points of contact** are picked by typing a name: the first person comes with their
company (type a company's name instead for no one in particular), across every site the
account sees. More people of that company can then be added, up to ten, each shown as a chip
with a remove button; the first is the one the kiosk offers and a new guest's usual host. On a
repeating event a change to them can reach the later dates too. Every site is offered, and the company needn't be at the event's site: a tenant
may use another site's conference room. On the event's date the company counts as at that site,
so its guests check in there (the kiosk offers it, with the event's host). On a new event,
picking the point of contact moves the site to one of their company's until a site is chosen
by hand.

An event can **repeat**: every day, every weekday, weekly on chosen days (every week or every
other week), or monthly (on the same date, or the same weekday such as the second Tuesday;
a month without the date is skipped), until a date at most a year after the first. Each date
is an event of its own. Guests added when it's made are expected on every date; later, a
guest can be added to or taken off one date, or that date and the later ones. Editing or
canceling works the same way (later dates keep their own dates).

Each event has **notes**, shown under its name. **Add notes** or **Edit notes** changes them
without opening the whole event form; for a repeating event, on that date or on it and the
later dates.

## The kiosk

An iPad in Safari at the kiosk address, saved to the Home Screen and locked with Guided
Access.

**Its own port.** With `KIOSK_PORT` set (docker-compose sets 3001), the kiosk has a port of its
own that serves the kiosk page and its API and nothing else: no staff pages, no staff
sign-in, no `/api`. The main port then has no `/kiosk` at all. In Nginx Proxy Manager give
each its own host (say `visitors.example.com` to port 3001, `directory.example.com` to
3000), set `KIOSK_URL=https://visitors.example.com` so Settings > Kiosks shows the right
address, and keep port 3000 off the lobby network. Without `KIOSK_PORT`, the kiosk is at
`/kiosk/` on the main port.
 Settings > Kiosks adds one for a site and gives a one-time pairing code; the
iPad keeps a device token. A new code, or removing the kiosk, signs the iPad out at once.

1. **Welcome**: the site's logo and name, one box for the visitor's full name, Check in and
   Check out.
2. **Who are you visiting?** They pick the company (type a few letters when there are many).
   The kiosk asks this; it never shows it.
3. **Found you**: for someone that company knows (they have visited it before, or are expected
   there today), "Welcome back, Jane", the company and her usual host there, to confirm or
   change.
4. **A few details**, for anyone else: first and last name, their company, email or phone
   (optional), whether they're visiting someone or here to do work or maintenance, and the
   host (or "I'm not sure"). The company they chose is already filled in.
5. **About your visit**: what brings them in, and for someone new (or a visitor on record
   without them) whether they're a U.S. citizen, and if not, their country, typed and picked
   from a list, and their company.
6. **Done**: they're asked to show their photo ID at the front desk, who will give them their
   visitor badge. Then back to the start. Every screen goes back to the start after a set idle
   time.

**Checking out** asks the same two things: their name, then **Who did you visit?** The open
visit under that name to that company is offered to confirm. Anything else (no such visit, the
wrong company) gets one answer, "Please see reception".

A name alone gets nothing from the kiosk: not whether the person is on record, in the building,
or whom they see. Only someone who gives the name and the company is shown anything, and then
only the visitor's first name and their host there: never an email, a phone number, a
citizenship or a visit history. Someone on record who sees a company for the first time goes
through as someone new; when the name and their own company (or email or phone) match their
record, the visit goes on that record, which is left as it was, and otherwise the desk has a
new visitor to look at and merge. A name tried against one company after another (three
misses in ten minutes, however it is spelled) is given up on for a while, and a visitor
caught by that is sent to the desk. The kiosk asks a visitor on record only for what their
record lacks, and never changes what it has. It answers only to a full name (two words),
tolerating case, accents, word order and one typo per name. Lookups, check-ins and check-outs
are rate-limited per kiosk, and a returning visitor's check-in can only be for someone a
lookup just found.

## Equipment Checkout and other systems

Other systems read the directory through `/api/v1` with a key. **Settings > API clients**
adds one, with:

- the **sites** it sees (it gets only the companies there and their people who work there
  or at any site),
- whether it **can add people and companies** (Equipment Checkout's New person button),
- the **fields** it receives, as a checklist. Each client has its own column in the field
  access grid; a new one starts from the built-in Equipment Checkout column (name, company,
  job title, email, work phone).

The key is shown once and stored only as a hash; a new key stops the old one at once.
Nothing about visitors is ever shared.

| Request | What it does |
|---|---|
| `GET /api/v1/whoami` | The client's name, sites, write access and fields |
| `GET /api/v1/sync?since=<ms>` | Companies and people changed since then, the ids of everyone visible now, and a fields version that changes when its fields do |
| `GET /api/v1/companies`, `/people`, `/people/:id` | Lists, with `q`, `updated_since` and `companyId` |
| `POST /api/v1/people`, `/companies` | Adds one (write access); `match: true` returns the one already there instead |

Send the key as `Authorization: Bearer ivm_...`. Equipment Checkout's side is described in
its README (Settings > Directory).

## The database key

The key is 64 hex characters (32 random bytes). **Without it the data cannot be read**, and it
is not in backups. Keep a copy in your password manager from the start.

```bash
npm run new-key
```

The app reads the key from `DB_KEY_FILE` or `DB_KEY` (or, with neither, the Docker secret
`/run/secrets/db_key`). With `DB_KEY_CREATE=true`, as the compose file sets, a fresh install
makes its own key in `DB_KEY_FILE`; it never makes one for a database that already exists. It
refuses to start without a key, and refuses a key file inside the data directory.

To change the key, stop the app, make a new key and run:

```bash
DB_KEY_FILE=/path/old-key DATA_DIR=/path/data npm run rekey -- /path/new-key
```

Backups made before the change still need the old key.

On a Debian or Ubuntu host the key can instead be sealed to the machine's TPM, so it is
never on disk in readable form: see "Database key sealed to the TPM" under Docker.

## Running it locally

```bash
npm install
npm run new-key -- .db-key
DB_KEY_FILE=.db-key npm start
```

Then open http://localhost:3000 and create the first administrator. For demo data, run
`DB_KEY_FILE=.db-key node scripts/seed-demo.js` on an empty data directory before starting;
the sign-ins are written to `data/demo-login.txt`.

## Docker

Every push to `main` publishes `ghcr.io/spicy384/tenant-identity-visitor-manager:latest`
for amd64 and arm64 (GitHub Actions, `.github/workflows/docker-image.yml`). A server needs
only Docker and the compose file:

```bash
mkdir -p ~/identity-visitor-manager && cd ~/identity-visitor-manager
curl -fsSLO https://raw.githubusercontent.com/spicy384/tenant-identity-visitor-manager/main/docker-compose.yml
docker compose up -d
```

Then open https://<host>:3000 (the certificate is self-signed until a proxy is in front)
and create the first administrator.

**The database key.** The first start makes one in the `identity-keys` volume, separate from
the data in `identity-data`. Copy it into your password manager straight away; without it
the data can't be read, and it isn't in backups:

```bash
docker compose exec identity cat /keys/db_key
```

To seal it to the TPM instead (below), clone the repository rather than fetching the compose
file alone: the service needs `deploy/tpm/`.

**Updating:** `docker compose pull && docker compose up -d`. The data volume carries over.
**Versions:** a tag such as `v1.2.0` also publishes `:1.2.0` and `:1.2`, and every build
is reachable as `:sha-<commit>`; change the tag in the compose file to pin one. Bump
`version` in `package.json` in the same commit as the tag.
**From source:** in a clone, `docker compose up -d --build` builds the image locally under the
same name.

Nginx Proxy Manager on another host terminates HTTPS and connects to the container over
HTTPS with the self-signed certificate the app makes (`TLS_ENABLED=true`), as with Equipment
Checkout. Set `APP_URL` to the public address for Microsoft sign-in.

**When Microsoft sign-in fails for everyone.** The last step of a Microsoft sign-in is the
server itself calling `login.microsoftonline.com`, so it needs DNS and outbound HTTPS from
inside the container. A call that gets no answer is tried up to three times; after that the
sign-in page, the audit log (`auth.entra_failed`) and `docker compose logs` all give the
reason as a code: `ENOTFOUND` or `EAI_AGAIN` is DNS, `ECONNREFUSED`, `ENETUNREACH` or
`ETIMEDOUT` is the route out or a firewall, a certificate code is a proxy inspecting the
connection. To test from the container:

```bash
docker compose exec identity node -e "fetch('https://login.microsoftonline.com/common/discovery/v2.0/keys').then(r=>console.log(r.status),e=>console.log(e.cause))"
```

A container keeps the DNS servers and network rules it was given when it started. If the
host's DNS servers change, or its firewall or Docker itself is reloaded, a running container
can lose its way out while still answering browsers; `docker compose up -d --force-recreate`
gives it a fresh start. Where the host's DNS can change, name the servers in the compose
file (`dns: ["10.0.0.2", "10.0.0.3"]` under the service). Keep one local administrator
account: **Sign in with a local account** needs nothing outside the server.

### Settings in the environment

The compose file sets what most installs need. Anything else goes in a `.env` file next to
it (one `NAME=value` per line), which reaches the container as it is; values there also
override the compose file's defaults.

| Setting | Default | What it does |
| --- | --- | --- |
| `APP_URL` | from each request | The public address (https://directory.example.com); needed for Microsoft sign-in |
| `KIOSK_PORT` | `3001` | The kiosks' own port; empty serves the kiosk at /kiosk/ on port 3000 |
| `KIOSK_URL` | from the request | The kiosks' public address, shown on Settings > Kiosks |
| `TLS_ENABLED` | `true` | HTTPS with a self-signed certificate the app makes in /data/tls |
| `TLS_HOSTS` | | Extra names or IPs for that certificate, comma separated |
| `TLS_CERT`, `TLS_KEY` | | Your own certificate and key files instead (mount them read-only) |
| `COOKIE_SECURE` | `true` | Marks the session cookie Secure; false only for plain http:// (a request that arrives over HTTPS through the proxy gets a Secure cookie either way) |
| `TRUST_PROXY` | private networks | Which proxies may set X-Forwarded-For: `false`, a hop count, or addresses |
| `TZ` | `UTC` | The server's time zone (each site has its own for visits) |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` | | Microsoft Entra sign-in; or set it up in the app under Settings |
| `ENTRA_DEFAULT_ROLE` | `none` | The role a new Entra user gets |
| `ENTRA_CERT_FILE`, `ENTRA_KEY_FILE`, `ENTRA_KEY_PASSPHRASE` | | Sign in to Entra with a certificate (PEM files) instead of `ENTRA_CLIENT_SECRET`; they win over a secret |
| `ENTRA_PFX_FILE`, `ENTRA_PFX_PASSWORD` (or `ENTRA_PFX_PASSWORD_FILE`) | | The same from one PFX/P12 file |
| `CLEARANCE_DIGITS_HOURS` | `36` | Hours SSN digits given for clearance validation stay in memory (at most 168), until Settings > Logs and retention sets it |
| `LOGIN_RATE_LIMIT` | `20` | Failed sign-ins allowed before a pause; `0` turns the limit off |
| `PASSKEY_RP_ID`, `PASSKEY_ORIGIN` | from the request | The passkey domain and origin, if the proxy hides them |
| `DB_KEY_FILE`, `DB_KEY_CREATE` | `/keys/db_key`, `true` | Where the database key is, and whether a fresh install makes one |

### Host hardening (Debian or Ubuntu)

The database is encrypted, but the server's memory is not: the SSN digits given with a
clearance validation request live there (never on disk) until they are wiped. The server
keeps them as bytes it can overwrite, never as JavaScript strings (which can't be wiped):
the request is read raw, the digits are copied out and blanked before the rest is parsed,
and the answer showing them to Security is written as bytes. Node's networking and TLS may
still hold copies briefly in buffers the app doesn't own. Keep that memory from being
written out or read:

- **No swap for the container.** docker-compose.yml sets `memswap_limit` equal to
  `mem_limit`. Check it took: `docker inspect identity-visitor-manager --format
  '{{.HostConfig.Memory}} {{.HostConfig.MemorySwap}}'` shows the same number twice, and
  `docker info` shows no "No swap limit support" warning. Debian 11+ and Ubuntu 22.04+ use
  cgroup v2, where this works out of the box; on older hosts add
  `cgroup_enable=memory swapaccount=1` to `GRUB_CMDLINE_LINUX` in /etc/default/grub, run
  `sudo update-grub` and reboot.
- **Host swap encrypted, or none.** As a second line, either install the host with
  full-disk encryption (LUKS; the installer's "encrypt" option puts swap inside it), or turn
  swap off (`sudo swapoff -a` and remove the swap line from /etc/fstab; Ubuntu's is
  `/swap.img`), or give swap a random key at each boot in /etc/crypttab.
- **No crash dumps.** The compose file sets the container's core limit to 0. On the host,
  also stop crash handlers keeping dumps: on Ubuntu `sudo systemctl disable --now apport`;
  where systemd-coredump is installed set `Storage=none` and `ProcessSizeMax=0` in
  /etc/systemd/coredump.conf. Leave the `--heapsnapshot*` and `--report*` Node options unset.
- **Who can read process memory.** Anyone in the `docker` group, or with sudo, can
  `docker exec` into the container and read its memory: treat both as root and keep them to
  the people who run the server. The container drops every capability (no ptrace inside it);
  on Debian also set `kernel.yama.ptrace_scope = 2` in /etc/sysctl.d/ (Ubuntu defaults to 1).
- **Encrypted on the wire.** Keep `TLS_ENABLED=true` (the default), so the hop from Nginx
  Proxy Manager to the container is HTTPS too.

### Database key sealed to the TPM (optional)

Instead of a key file in the `identity-keys` volume, the key can be sealed to the host's TPM with
`systemd-creds`: on disk it is then encrypted by a key that never leaves the TPM chip, so a
stolen disk, a copied VM image or a backup of the host's files doesn't give it away. A
systemd service asks the TPM to unseal it as the app starts and hands it to the container
in memory; it is never written to disk in plain form. It doesn't protect against root on
the running machine, who can unseal it as the service does.

Needs systemd 250 or later (**Debian 12 or later, Ubuntu 24.04 or later**; Ubuntu 22.04 is
too old), a TPM 2.0 (on a VM, a virtual TPM: Proxmox, Hyper-V Gen 2 and VMware all offer
one), Docker Compose v2 and rootful Docker.

```bash
sudo bash deploy/tpm/setup.sh check                  # what the host has, and what's missing
sudo bash deploy/tpm/setup.sh seal                   # seals the key the app made; checks it unseals
sudo bash deploy/tpm/setup.sh install                # installs and starts identity-visitor-manager.service
docker volume rm identity-visitor-manager_identity-keys   # once the app runs, drop the plain copy
```

What it does:

- `seal` encrypts the key with `systemd-creds encrypt --with-key=tpm2 --tpm2-pcrs=7` into
  `/etc/identity-visitor-manager/db_key.cred`, and checks it unseals to the same key before
  replacing anything. `--pcrs 7` (the default) also ties it to the Secure Boot state, so
  booting another system or turning Secure Boot off gets nothing; `--pcrs none` ties it to
  the TPM chip alone. By default it reads the key the app made, straight out of the
  `identity-keys` volume; `seal FILE` takes a key file instead (`--remove` deletes it once
  sealed), and `seal -` reads it from the keyboard.
- `install` stops containers started the plain way, installs the service from
  `deploy/tpm/identity-visitor-manager.service.in` and starts it. The service unseals the
  key (`LoadCredentialEncrypted`), copies it into `/run/identity-visitor-manager/db_key`
  (memory, owned by the container's uid 1000, mode 0400, removed when the service stops),
  and runs `docker compose` with `deploy/tpm/docker-compose.tpm.yml`, which points the
  `db_key` secret there, stops the app making a key of its own, puts an empty in-memory
  /keys in place of the `identity-keys` volume (so the volume can go), and turns Docker's
  own restart off so systemd starts and restarts the container. Logs: `journalctl -u identity-visitor-manager -f`.
- After updating the app: `docker compose pull && sudo systemctl restart identity-visitor-manager`
  (or `docker compose build` in place of the pull, to build from the clone).
  Use `systemctl`, not `docker compose up`, to start and stop it from now on.
- `status` shows the service and whether the key still unseals; `uninstall` removes the
  service and leaves the sealed key.

**Keep the key in your password manager.** A firmware update, especially the Secure Boot
revocation (dbx) updates Debian and Ubuntu ship, can change what PCR 7 measures, and then
the key no longer unseals and the app doesn't start. Seal it again from your copy and
restart:

```bash
sudo bash deploy/tpm/setup.sh seal -             # paste the key; it isn't shown
sudo systemctl restart identity-visitor-manager
```

A new machine or motherboard has a different TPM: the `.cred` file is useless there.
Restore the data, seal the key from your copy on the new host, and install the service.
To change the key, stop the service, unseal the current key into a file in `/run`
(`sudo systemd-creds decrypt --name=db_key /etc/identity-visitor-manager/db_key.cred /run/old-key`),
run the rekey above with it, seal the new key, delete both files and start the service.

**Backups:** Settings > Import, export and backup > Download backup gives a consistent copy of
the database, still encrypted. To restore, stop the container, put the file in the volume as
`identity.db` (removing any `identity.db-wal` and `identity.db-shm`), and start it with the key
that was in use when the backup was made.

## Importing (Access or CSV)

**Import** on the People, Visitors and Badges pages (and Settings > Import, export and backup)
takes an Access database (.accdb or .mdb, up to 100 MB) or a CSV file, of people, companies,
visitors or badges. Each account is offered only what it may change: people and companies
need directory change access, visitors visitor change access, and badges the badge manage
level (Security).

1. Choose the file, and what it holds. A password-protected Access
   database needs its password (some newer Access encryption can't be read: export that table
   to CSV from Access instead).
2. Pick the table (the best fit is chosen for you), then match each field to one of its
   columns, or give one value for every row (handy for the company or site). Matches are
   suggested from the column names: `Surname` for Last name, `Firm` for Company, and so on.
   A preview shows the first rows as they'll be imported, and which columns are left out.
3. Import. The same rules as before apply: only fields the account can change, and someone
   already on record is updated rather than added twice. Rows with nothing in them are passed
   over. By default, if any row has a problem (a required field left empty, a company that
   doesn't exist, ...) nothing is imported and the problems are listed by row; from there,
   **Import the rest, skipping these rows** imports the others. Or tick **Skip rows with
   problems** before importing. Either way you get the skipped rows with the reason for each,
   and can download them as a CSV with a problem column, to fix and import again. Each row is
   saved on its own, so one that fails part-way (say after adding its new company) leaves
   nothing behind. When some rows updated records already here, or were empty, the result
   accounts for every row of the file (so many added, so many updated, so many passed over).

The file is read on the server and held in its memory only, for 15 minutes or until the
import is done or canceled, by the account that sent it; it is never written to disk. Yes/no
columns become yes or no, and dates become YYYY-MM-DD. At most 20,000 rows at a time. A CSV
file may use commas, or semicolons or tabs (as some spreadsheets save it); a quote that opens
a cell and is never closed (a stray " for inches, say) is refused with its line, rather than
the rest of the file read as one cell. Problems name the line of the file a row starts on.

A company's site can come from one column (a site's name) and its suite from another.

- **Visitors**: first and last name (required), their organization, email, phone, notes,
  blocked (yes/no), the company they visit and their host there (by name), and custom fields.
  A visitor with the same email, else exactly the same name, is already on record, and
  **Visitors already on record** on the import says what happens to them: **Update them from
  the file** (as it was), or **Skip them**, which adds only the new visitors and leaves the
  others exactly as they are, whatever their rows say (a skipped row's mistakes aren't
  problems, and its clearance columns aren't used); the result counts them as already here,
  left as they were. Imported visitors
  count as checked by staff. Clearance level, date validated (empty for today) and granted
  come only from an account with the Security role (and visitor change access, Security
  plus Front desk say): each visitor with a level is validated by them on the date given, unless
  validated more recently here. Anyone else's file with a clearance in it is refused.
- **Badges**: number and type (personnel or staff, tenant, visitor) required; clearance level
  (a level's name or Uncleared; empty is Uncleared for a new badge and leaves an existing one's
  as it is; a level's name only from roles that see clearance levels; a column called
  Classification is matched to it too), the sites it
  is valid at (names separated by ;, empty for every site), temporary (yes/no), expires
  (YYYY-MM-DD or M/D/YYYY; empty leaves an existing badge's as it is), status
  (active, lost, retired), notes and custom badge fields. A badge with the same facility code
  and number is updated. A file that gives the same badge twice is refused, naming both lines
  (most often the facility code column was left out, or a spreadsheet shortened long numbers),
  and so is a number in scientific notation (1.23457E+11: Excel did that, and the real number is
  lost; format the column as Text).
- **Clearances** (Security only, from **Import validated clearances** on Security > Clearance
  queue): clearances already validated outside this system, onto people and visitors already
  on record; nobody is added. Who: a Name column, its words in any order ("First Last", "Last,
  First", "Last First"), or first and last name columns. Middle names, initials, a rank in front
  and Jr/Sr needn't match what is on record. To tell apart two with the same name: a Person or
  visitor column (or one value for the whole file), a company (a person's company, or a
  visitor's own company or the tenant they visit), or an email. Then the clearance level (a
  level's name, or Uncleared; required), the date validated (empty for today), and when it was
  granted. Each is validated as Security would, on the date given, by the person
  importing, and each is in the audit log; a visitor's re-check is due counting from that date.
  Someone validated more recently in the app is left as they are. A name that matches nobody
  (with the nearest names on record), or more than one, or the same one twice, is a problem row,
  listed with its line. Tick **Add visitors who aren't on record yet** to add anyone the file
  names who isn't found as a visitor, with their clearance: the first and last name (from those
  columns, else the name: "Last, First", or the last word as the last name), their own company,
  email, phone, citizenship, visitor type and notes, and the tenant they visit (which an account
  limited to some sites must give). Never a person in the directory.
- **Tenant badges, assigned to people by name** (Security, or any role with the badge manage level
  and directory read access): tenant badges people already hold, from a file with a name and a
  badge number, onto people already on record; nobody is added. The name is one column ("First
  Last", "Last, First" or "Last First") or first and last name columns; a facility code, a company
  (to tell apart two with the same name) and a clearance level (for badges not on record yet) are
  optional. **Match the names** then shows each row and who it was matched to, before anything is
  saved:
  - **Same name**: the same words in any order, leaving out initials and Jr, Sr, II. Chosen for you.
  - **Close: check**: one person with a name like it (Bob or Rob for Robert, Chris for Christopher,
    Jonh or Smyth for a typo, a middle name or initial). Chosen for you to check.
  - **Choose**: several people it could be, or only someone with the same last name (Moe for
    Maurice, a nickname nothing can know); pick one. With a company in the file, people there come
    first and a single match there is chosen.
  - **Not found**: **Someone else...** searches the directory, as it does on any row.
  - **Already theirs**: that person holds that badge already, so importing a file again is safe.
  - **Problem**: the badge is with someone else, isn't a tenant badge, is given twice in the file,
    or its number was shortened by a spreadsheet.

  Only current people of tenant companies are matched: not visitors, people who have left, or
  building staff, who wear personnel badges. A row with nobody chosen, or one that can't be done
  (a person's clearance doesn't cover a cleared badge, say), is left out and listed with the
  reason, to download, fix and import again; the others are assigned. A number not on record is
  added as a tenant badge, valid at every site (an account limited to some sites: at those sites),
  and Uncleared unless the file gives a level. A badge can't change level once it is out, so give
  the level, or add the badges with their levels first. Nothing is charged, since tenants hold these
  already: when a company is being counted, a badge past what it may hold is added to what it may
  hold, with a note on its ledger, so it can be handed on later at no charge. Each badge given, and
  each one added, is in the audit log. Import after setting the desks on a company's offices: its
  badges aren't counted before that, so any past its desks would then be over its allotment.

The CSV column names below are what a CSV file is matched to automatically, and what the CSV import
API takes.

### CSV columns

People: `first_name`, `last_name`, `company` (required); `preferred_name`, `job_title`,
`email`, `work_phone`, `mobile`, `site`, `can_host`, `notes`, `active`, and custom field keys
(shown under Settings > Fields). Someone in the same company with the same email (or, without
one, the same name) is updated.

Companies: `name` (required); `sites` (`Harbor Point: Suite 100; Riverside`), `phone`,
`email`, `website`, `address`, `notes`, `active`, and custom field keys. A company with the same
name is updated.

Clearances: `level` (required); `name`, or `first_name` and `last_name`; `kind` (person or visitor), `company`, `email`, `visiting`, `phone`, `citizenship`, `visitor_type`, `notes`,
`validated`, `granted`.

Companies may also give `site` and `suite` instead of `sites`. If any line has a problem, nothing
is imported. Columns for fields the importer can't change are skipped and listed.

## Tests

```bash
npm test
```

Twenty-five suites: the encrypted database (nothing readable on disk, wrong key refused, rekey),
field access and site limits (the most important), visitors (name matching, end of day across
time zones and daylight-saving changes, retention, merging), Entra sign-in against a fake
Microsoft, the HTTP API end to end, the kiosk and visitor routes end to end, the API for other
systems, badges, clearances and visitor events (rules and routes), and clearance validation (who
sees the queue, and that the SSN digits never reach the database, the audit trail or the
log, and are wiped on time), and badge images (that roles without clearance levels never
receive a level name, pick levels by image, and are shown the right badge), importing from Access and CSV (against a small Access
database in test/fixtures, made by make-access-fixture.ps1), merging and bulk changes (custom badge fields too), visitors who are or become people (which are offered as duplicates, what moving them carries over and ends, that a moved visitor is one nowhere, putting them back, who may), and facilities
(floors and plans, offices, overlapping dates refused, which rate wins, who may see and change them), accounts with several roles, and Security's mail (alarm notices and guard report PDFs made
up in the real ones' shapes, the .msg and .eml files they come in, unread until opened, by site,
and the mailbox check against a stand-in for Microsoft Graph), lease notices (a lease's notice date, the mail the app sends against a stand-in
for Microsoft Graph, the two emails going once each for a term and stopping when notice is recorded, the Contracts role), MODs (the section templates, what a draft says against its lease, the rent before and after for each way of pricing a room, its number, its review by Operations, Contracts and Finance, a change during review clearing the others' approvals, sending it back, Finance's review turned off and on, its PDF and the document template with a logo, the signed copies, applying it to its lease and the rent by date that follows, who may do what), themes (a theme file applies only to those who chose it, one that
styles anything else is left out, and each person's choice is kept beside light or dark), and the
seasonal look (its days, who may change it, each person's own switch, and the kiosk's). Equipment Checkout's own tests run its directory mode against this app.

## Not yet tried

- Running the published image on a real host (Docker isn't running on the development
  machine), including the compose file's memory, swap and core-dump limits
- Sealing the database key to a TPM (deploy/tpm/): the script's logic was run against a
  stand-in for systemd-creds, not on a real Debian or Ubuntu host with a TPM
- Microsoft Entra sign-in against a real tenant (only a fake Microsoft), including signing in
  with a certificate and the Test button
- Reading Security's mailbox through Microsoft Graph against a real tenant (only a stand-in),
  with the Mail.Read permission and the application access policy; and guard reports or alarm
  notices in layouts other than the two examples they were built from
- Sending mail through Microsoft Graph against a real tenant (only a stand-in), with the
  Mail.Send permission and the application access policy; so no lease notice has yet
  reached a real inbox
- Passkeys on a real device
- The kiosk on a real iPad (only a desktop browser at iPad sizes): the on-screen keyboard,
  Home Screen mode, Guided Access
- Drawing offices on a touch screen (an iPad): drawing uses pointer events, tried only with a
  mouse (touch has larger points to grab, but right-click to remove a point needs the Delete key
  or a mouse there)
- A large directory: lists are paged, but nothing has been measured beyond a few hundred people
- The phone sheets' drag on a real phone (tried with pointer events in a desktop browser at
  phone size)
- QuickBooks Online against a real company (only a fake QuickBooks), and the CSV and IIF
  exports imported into real QuickBooks Online and Desktop

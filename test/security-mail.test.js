/**
 * Security's mail: reading the monitoring center's alarm notices and the guard company's
 * daily activity report PDFs (made-up ones in the real shapes: test/helpers/mail-fixtures.js),
 * the .msg and .eml files they may be dropped in as, keeping each once, unread until opened,
 * by site; the mailbox check through Microsoft Graph (against a stand-in); and over HTTP, that
 * only Security reads them and administrators only set the mailbox up.
 */
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { createChecker } = require("./helpers/assert");
const { openDatabase } = require("../db");
const { generateKey } = require("../db-key");
const { createSites } = require("../sites");
const { pdfText, pdfLines, parseCMap } = require("../pdf-text");
const { readMailFile } = require("../mail-files");
const { classify, parseAlarm, parseGuardReport, htmlLines } = require("../security-mail");
const { createSecurityReports } = require("../security-reports");
const { createSecurityMailbox, senderAllowed, failedSenderChecks } = require("../security-mailbox");
const fx = require("./helpers/mail-fixtures");

const { check, report } = createChecker("Security mail: alarms and guard reports");
const throwsStatus = (fn, status) => {
  try { fn(); return false; } catch (error) { return error.status === status; }
};

const ALARM_SUBJECT = "Account Z9990001 Example Co - Wing A - event #77 BURGLARY ALARM";
const alarmHtml = fx.alarmHtml({ log: fx.SAMPLE_LOG });
// Enough checkpoints that the report runs over pages, an entry's officer falling on the next.
const longDays = [{ ...fx.SAMPLE_DAYS[0], entries: [
  ...fx.SAMPLE_DAYS[0].entries.slice(0, 3),
  ...Array.from({ length: 30 }, (_, i) => ({ time: "5:12 PM EST", type: "Checkpoint", status: "Scanned", checkpoint: `Door ${i + 1}`, answers: i % 3 ? [] : ["Is this SCIF Armed? Yes/No: Y"], officer: "Jo Guard" })),
  ...fx.SAMPLE_DAYS[0].entries.slice(6)
] }, { date: "Jan 5th, 2027", entries: [
  { time: "12:00 AM EST", type: "Clock-in", title: "Max Watch clocked in at the Example Site - Night post", officer: "Max Watch" },
  { time: "6:59 AM EST", type: "Clock-out", officer: "Max Watch" }
] }];
const guardPdf = fx.guardPdf({ days: fx.SAMPLE_DAYS });
const longPdf = fx.guardPdf({ days: longDays });

// --- reading PDFs ----------------------------------------------------------------------------------

const pages = pdfText(guardPdf);
const lines = pdfLines(pages);
check("pdf: its text, through the font's ToUnicode map", pages.length === 1 && pages[0].items.some((i) => i.text === "Example Guard Co"));
check("pdf: where it sits, the page flipped as Chrome draws it", Math.round(pages[0].items.find((i) => i.text === "Example Guard Co").y) === 792 - 90);
check("pdf: a heading set one letter at a time reads as words", lines[0][0].items[0].text === "Daily Activity Report" && lines[0].some((l) => l.items[0].text === "Jan 4th, 2027"));
check("pdf: columns stay apart", lines[0].find((l) => l.items.some((i) => i.text === "Site name:")).items.map((i) => i.text).join("|") === "Site name:|Example Site");
check("pdf: and runs either side of a column edge aren't joined, however close", pdfLines(pages)[0].some((l) => /PM EST Clock-in/.test(l.items[0]?.text))
  && !pdfLines(pages, { columns: [110] })[0].some((l) => /PM EST Clock-in/.test(l.items[0]?.text)));
// A file can't take the server down or keep it busy: what it says about itself isn't believed past
// what it holds, and it gets only so many steps. (A 103-byte PDF used to end the process.)
const refusedSoon = (pdf) => { const t = Date.now(); let status = null; try { pdfText(Buffer.from(pdf, "latin1")); } catch (e) { status = e.status; } return status === 400 && Date.now() - t < 5000; };
check("pdf: a count the file has no room for isn't believed", refusedSoon("%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /N 9999999999 /First 4 /Length 8 >>\nstream\n5 0 true\nendstream\nendobj\n"));
check("pdf: a form that draws itself over and over is refused", refusedSoon("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /XObject << /F 4 0 R >> >> /Contents 5 0 R >>\nendobj\n4 0 obj\n<< /Type /XObject /Subtype /Form /Resources << /XObject << /F 4 0 R >> >> /Length 60 >>\nstream\n/F Do /F Do /F Do /F Do /F Do /F Do /F Do /F Do /F Do /F Do\nendstream\nendobj\n5 0 obj\n<< /Length 5 >>\nstream\n/F Do\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n"));
check("pdf: so is a page tree that lists itself", refusedSoon("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [2 0 R 2 0 R 2 0 R] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n"));
check("pdf: a character map is followed only so far", (() => { const t = Date.now(); parseCMap(Buffer.from("beginbfrange " + "<0000> <FFFF> <0000> ".repeat(20000) + "endbfrange")); parseCMap(Buffer.from("beginbfchar ".repeat(200000))); return Date.now() - t < 5000; })());
check("html: a character number that is no character doesn't stop the reading", htmlLines("<p>a&#99999999;b &#65;&#xA0;c</p>")[0] === "a\ufffdb A c" && classify({ html: "<p>&#99999999;</p>", attachments: [] }).kind === null);
// Files made to keep the reader busy or to use all the memory (found in a security review).
check("pdf: objects that never close, each running to the end of the file, are given up on", refusedSoon(`%PDF-1.4\n${"1 0 obj<<".repeat(16000)}`));
check("pdf: an object stream naming one large object hundreds of times is given up on", (() => {
  let pairs = "";
  for (let i = 0; i < 300; i += 1) pairs += `${1000 + i} 0 `;
  const packed = zlib.deflateSync(Buffer.from(`${pairs}[${"1 ".repeat(400000)}]`, "latin1"));
  const pdf = Buffer.concat([Buffer.from(`%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /N 300 /First ${pairs.length} /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`, "latin1"), packed, Buffer.from("\nendstream\nendobj\n", "latin1")]);
  const t = Date.now();
  let status = null;
  try { pdfText(pdf); } catch (e) { status = e.status; }
  return status === 400 && Date.now() - t < 5000;
})());
const soon = (fn, ms = 2000) => { const t = Date.now(); try { fn(); } catch { /* refused is fine too */ } return Date.now() - t < ms; };
check("pdf: a long run of spaces inside a line is joined without delay", soon(() => pdfLines([{ items: [{ x: 0, end: 10, y: 100, size: 10, text: `${" ".repeat(80000)}x` }, { x: 15, end: 20, y: 100, size: 10, text: "b" }] }])));
check("alarm: a line of spaces that isn't the end of the line is read without delay", soon(() => classify({ subject: "s", html: `<html><body><pre>Center 555-555-0100<br>Date...  Event/Operator Action...  Phone...  Point/User...<br>${" ".repeat(80000)}x<br></pre></body></html>`, text: "", attachments: [] })));
check("alarm: a comment of endless lines stops growing", (() => {
  const many = Array.from({ length: 20000 }, () => "more words here").join("<br>");
  let alarm = null;
  const quick = soon(() => { alarm = parseAlarm({ subject: ALARM_SUBJECT, html: fx.alarmHtml({ log: fx.SAMPLE_LOG }).replace("</pre>", `<br>${many}</pre>`) }); }, 4000);
  return quick && (!alarm || alarm.log.every((e) => (e.comment || "").length < 9000));
})());
check(".eml: a header of thousands of parameters is read without delay", soon(() => readMailFile(Buffer.from(`From: a@b.example\r\nSubject: s\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment${";filename*=a".repeat(20000)}\r\n\r\nbody\r\n--x--\r\n`, "latin1"))));
check(".eml: an encoded file name, a stray % in one included", (() => {
  const eml = (name) => readMailFile(Buffer.from(`From: a@b.example\r\nSubject: s\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename*=UTF-8''${name}\r\n\r\nbody\r\n--x--\r\n`, "latin1"));
  return eml("r%C3%A9sum%C3%A9.pdf").attachments[0].name === "résumé.pdf" && eml("100%.pdf").attachments[0].name === "100%.pdf";
})());
check(".msg: a list of sectors that names itself as its own next is refused, not followed", (() => {
  const buf = Buffer.alloc(512 * 3, 0);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(buf, 0);
  buf.writeUInt16LE(9, 0x1e);
  buf.writeUInt16LE(6, 0x20);
  buf.writeUInt32LE(0xfffffffe, 0x30);
  buf.writeUInt32LE(4096, 0x38);
  buf.writeUInt32LE(0xfffffffe, 0x3c);
  buf.writeUInt32LE(0, 0x44);
  for (let i = 0; i < 109; i += 1) buf.writeUInt32LE(0xffffffff, 0x4c + i * 4);
  const t = Date.now();
  return throwsStatus(() => readMailFile(buf), 400) && Date.now() - t < 2000;
})());
check(".msg: a sector size the format doesn't have is refused", (() => {
  const buf = Buffer.alloc(1024, 0);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(buf, 0);
  buf.writeUInt16LE(30, 0x1e);
  buf.writeUInt16LE(6, 0x20);
  return throwsStatus(() => readMailFile(buf), 400);
})());
check("html: scripts and styles left out, blocks and breaks as lines", htmlLines("<html><BODY class=x><style>p{}</style><p>One &amp; two</p><div>A <b>bold</b><br/>line\r\nwrapped</div><SCRIPT>bad()</script>end</body></html>").join("|") === "One & two|A bold|linewrapped|end");
check("html: thousands of tags that never close take no time", (() => { const t = Date.now(); htmlLines("<script>".repeat(300000)); htmlLines("<".repeat(300000)); htmlLines("<body ".repeat(300000)); return Date.now() - t < 5000; })());
check("pdf: a ToUnicode range counts up", parseCMap(Buffer.from("1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfrange <41> <43> <0061> endbfrange")).map.get(0x43) === "c");
check("pdf: not a PDF is refused", throwsStatus(() => pdfText(Buffer.from("hello")), 400));
const digitsStart = Date.now();
try { pdfText(Buffer.from(`%PDF-1.4\n${"7".repeat(200000)} obj\n`)); } catch { /* no pages: only the time matters */ }
check("pdf: a long run of digits is read in linear time", Date.now() - digitsStart < 2000, `${Date.now() - digitsStart} ms`);
check("pdf: an encrypted one says so", throwsStatus(() => pdfText(Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R /Encrypt 2 0 R >>\n")), 400));
check("pdf: several pages, in order", pdfText(longPdf).length >= 2);

// --- alarm notices -----------------------------------------------------------------------------------

const alarm = parseAlarm({ subject: ALARM_SUBJECT, html: alarmHtml });
check("alarm: the account, its name and address", alarm.account === "Z9990001" && alarm.accountName === "Example Co - Wing A" && alarm.address.join(" / ") === "1 Example Way / Springfield, ST 00000");
check("alarm: what, where and when", alarm.event === "BURGLARY ALARM" && alarm.zone === "120" && alarm.zoneName === "Lobby Door" && alarm.area === "1" && alarm.when === "Jan 3, 2027 09:15" && alarm.reference === "1000001" && alarm.eventNumber === "77");
check("alarm: the monitoring center and its link", alarm.center === "Example Monitoring" && alarm.centerPhone === "800-555-0100" && alarm.link === "https://monitoring.example/");
check("alarm: the log, oldest first, in its columns", alarm.log.length === 12 && alarm.log[0].action === "DMPBA - BURGLARY ALARM" && alarm.log[0].who === "120 Lobby Door"
  && alarm.log[alarm.log.length - 1].action === "EmailSent - Email Sent" && alarm.log.find((e) => e.action === "Call" && e.phone === "5550000002").disposition === "Answering Machine/Voicemail - Message Left");
check("alarm: dates with the year", alarm.log[0].date === "2027-01-03" && alarm.log[0].time === "09:12:10");
const s = alarm.summary;
check("alarm: when the panel signaled, and who disarmed it (their user number too)", s.signalAt === "09:12:10" && s.signal === "BURGLARY ALARM" && s.disarmedBy === "LEE EXAMPLE" && s.disarmUser === "42");
check("alarm: each call, with how its passcode check went", s.calls.length === 3 && s.calls[0].verified === false && s.calls[0].note === "SPOKE TO ALEX, UNSURE"
  && s.calls[1].verified === null && s.calls[2].verified === true && s.calls[2].who === "Pat Example");
check("alarm: the dispatch decision, and when it was cleared", s.dispatch === "No dispatch requested" && s.clearedAt === "09:15:40");
const newYear = parseAlarm({ html: fx.alarmHtml({ when: "Jan 1, 2027 00:02", log: [["01/01 00:02:00", "DMPBA - BURGLARY ALARM"], ["12/31 23:59:00", "DMPCL - CLOSING", "", "LEE"]] }) });
check("alarm: a log reaching back over the new year", newYear.log[0].date === "2026-12-31" && newYear.log[1].date === "2027-01-01");
check("alarm: other mail isn't one", parseAlarm({ html: "<p>Hello</p>" }) === null);

// --- guard reports -----------------------------------------------------------------------------------

const g = parseGuardReport(guardPdf);
check("guard: the summary at the top", g.company === "Example Guard Co" && g.site === "Example Site" && g.range === "Mon Jan 4 7:00 AM - Tue Jan 5 6:59 AM EST" && g.date === "2027-01-04"
  && g.counts["Activity Reports"] === 3 && g.counts["High Severity Incidents"] === 1, JSON.stringify(g.counts));
check("guard: every entry, with its time", g.entries.length === 9 && g.entries[0].time === "5:00 PM EST" && g.entries[0].at === Date.UTC(2027, 0, 4, 22, 0));
const duty = g.entries.find((e) => e.headline === "Report for Duty");
check("guard: a written report: title, text over several lines, location, status, officer", duty.type === "Activity Report" && duty.status === "Filed" && duty.officer === "Jo Guard"
  && duty.body === "On duty as patrol officer from 1700hrs to midnight. Spoke with the building manager about the loading dock." && duty.fields.Location === "Suite 100");
check("guard: a sentence wrapped over lines is one", g.entries[0].headline === "Jo Guard clocked in at the Example Site - Evening post");
const lab = g.entries.find((e) => e.checkpoint?.name === "Lab - Entrance");
check("guard: a checkpoint, scanned, with its question and answer", lab.checkpoint.completed && lab.status === "Scanned" && lab.answers[0].question === "Is this SCIF Armed? Yes/No" && lab.answers[0].answer === "N");
check("guard: a tour's summary over two lines", g.entries.find((e) => e.type === "Tour Ended").fields.Summary === "All secure, lab left open by a late worker.");
check("guard: an incident is flagged", g.entries.find((e) => e.type === "Incident Report").flagged === true);
check("guard: what it comes to", g.summary.shifts[0].officer === "Jo Guard" && g.summary.shifts[0].in === "5:00 PM EST" && g.summary.shifts[0].out === "11:58 PM EST"
  && g.summary.tours.length === 1 && g.summary.tours[0].scanned === 3 && g.summary.reports.length === 1 && g.summary.incidents.length === 1 && g.summary.answeredNo.length === 1);
const long = parseGuardReport(longPdf);
check("guard: over pages, an entry's officer on the next page stays with it", long.entries.filter((e) => e.type === "Checkpoint").length === 30 && long.entries.every((e) => e.officer)
  && long.summary.tours[0].scanned === 30, JSON.stringify(long.entries.filter((e) => !e.officer)));
check("guard: the next day's heading moves the date on", long.entries.find((e) => e.officer === "Max Watch").date === "2027-01-05" && long.summary.shifts.length === 2);
check("guard: another PDF isn't one", parseGuardReport(fx.makePdf([[{ x: 50, y: 50, text: "An invoice" }]])) === null);

// --- telling them apart, and files ----------------------------------------------------------------------

check("classify: an alarm notice", classify({ subject: ALARM_SUBJECT, html: alarmHtml }).kind === "alarm");
check("classify: a report by its PDF, whatever the PDF is called", classify({ html: "<p>Activity Report provided by Example</p>", attachments: [{ name: "x.bin", type: "", data: guardPdf }] }).kind === "guard");
check("classify: other mail, with why", classify({ html: "<p>Lunch?</p>", attachments: [{ name: "menu.pdf", type: "application/pdf", data: fx.makePdf([[{ x: 50, y: 50, text: "Menu" }]]) }] }).reason === "Its PDF isn't a daily activity report.");

const when = Date.UTC(2027, 0, 4, 12, 30);
const msg = readMailFile(fx.msgFile({ subject: "Activity Report for Example Site", html: "<p>Attached</p>", from: "reports@guards.example", messageId: "<r1@guards.example>", receivedAt: when, attachments: [{ name: "daily_activity_report.pdf", type: "application/pdf", data: guardPdf }] }));
check(".msg: subject, sender, Message-ID and when it came", msg.subject === "Activity Report for Example Site" && msg.from === "reports@guards.example" && msg.messageId === "<r1@guards.example>" && msg.receivedAt === when);
check(".msg: the attachment whole (a large stream in sectors of its own)", msg.attachments.length === 1 && msg.attachments[0].name === "daily_activity_report.pdf" && msg.attachments[0].data.equals(guardPdf));
check(".msg: the HTML body (a small stream in the mini stream)", msg.html === "<p>Attached</p>");
const eml = readMailFile(fx.emlFile({ subject: "Alarm – Wing A", html: alarmHtml, from: "notify@monitoring.example", messageId: "<a1@monitoring.example>" }));
check(".eml: the encoded subject, the quoted-printable HTML", eml.subject === "Alarm – Wing A" && eml.html === alarmHtml && eml.receivedAt === Date.UTC(2027, 0, 4, 12));
check(".eml: an attachment in base64", readMailFile(fx.emlFile({ subject: "r", html: "<p>r</p>", attachments: [{ name: "r.pdf", type: "application/pdf", data: guardPdf }] })).attachments[0].data.equals(guardPdf));
check("files: anything else is refused", throwsStatus(() => readMailFile(Buffer.from("just some text")), 400) && throwsStatus(() => readMailFile(Buffer.alloc(0)), 400));

// --- keeping them ----------------------------------------------------------------------------------

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ivm-secmail-"));
const db = openDatabase({ dataDir: tmp, key: generateKey() });
const sites = createSites({ db });
let clockNow = Date.UTC(2027, 0, 4, 13);
const reports = createSecurityReports({ db, now: () => clockNow });
const site1 = sites.list()[0] || sites.create({ name: "Main", timeZone: "UTC" });
const one = reports.ingest({ subject: ALARM_SUBJECT, html: alarmHtml, messageId: "<a1@x>", receivedAt: Date.UTC(2027, 0, 3, 14, 16) });
check("keep: an alarm", one.kind === "alarm" && !one.duplicate);
check("keep: the same email again is the same alarm", reports.ingest({ subject: ALARM_SUBJECT, html: alarmHtml, messageId: "<a1@x>" }).duplicate === true && reports.list("alarm").total === 1);
check("keep: without a Message-ID, by what it holds", reports.ingest({ subject: "x", html: alarmHtml }).duplicate === false && reports.ingest({ subject: "x", html: alarmHtml }).duplicate === true);
const rep = reports.ingest({ subject: "Report", messageId: "<g1@x>", attachments: [{ name: "r.pdf", type: "application/pdf", data: guardPdf }] });
check("keep: a guard report, with its PDF", rep.kind === "guard" && reports.pdf(rep.id).data.equals(guardPdf));
check("keep: other mail isn't", reports.ingest({ subject: "Lunch", html: "<p>Lunch?</p>" }).kind === null);
check("keep: with one site, what comes in is at it", reports.sources().every((x) => x.siteId === site1.id) && reports.sources().length === 2);

const listed = reports.list("alarm").items[0];
check("list: unread, newest first, what it came to", listed.read === false && listed.event === "BURGLARY ALARM" && listed.outcome.disarmedBy === "LEE EXAMPLE" && listed.outcome.dispatch === "No dispatch requested");
check("list: found by a word in it", reports.list("alarm", { q: "lobby" }).total === 2 && reports.list("alarm", { q: "nowhere" }).total === 0);
const oneAt = Date.UTC(2027, 0, 3, 14, 16);
const hasOne = (filters) => reports.list("alarm", filters).items.some((a) => a.id === one.id);
check("filter: an alarm from a time", hasOne({ fromAt: oneAt }) && !hasOne({ fromAt: oneAt + 1 }));
check("filter: to a time, not including it", hasOne({ toAt: oneAt + 1 }) && !hasOne({ toAt: oneAt }));
check("filter: an alarm's kind", reports.list("alarm", { event: "BURGLARY ALARM" }).total > 0 && reports.list("alarm", { event: "BURGLARY ALARM" }).items.every((a) => a.event === "BURGLARY ALARM") && reports.list("alarm", { event: "Nothing like it" }).total === 0);
check("filter: the kinds that have come in", reports.alarmEvents().includes("BURGLARY ALARM"));
check("filter: a guard report by the day it covers", reports.list("guard", { fromDate: "2027-01-04" }).total === 1 && reports.list("guard", { fromDate: "2027-01-05" }).total === 0 && reports.list("guard", { toDate: "2027-01-04" }).total === 1 && reports.list("guard", { toDate: "2027-01-03" }).total === 0);
const guardRow = reports.list("guard").items[0];
check("filter: a guard report with incidents, or questions answered No", guardRow.incidents > 0 && guardRow.answeredNo > 0 && reports.list("guard", { needs: "incidents" }).total === 1 && reports.list("guard", { needs: "answeredNo" }).total === 1);
check("filter: with missed checkpoints, only if it has any", reports.list("guard", { needs: "missed" }).total === (guardRow.missed > 0 ? 1 : 0));
check("filter: asking for what isn't one goes nowhere near the SQL", reports.list("guard", { needs: "incidents') > 0 OR ('1" }).total === 1 && reports.list("guard", { needs: "constructor" }).total === 1);
check("unread: counted", reports.unread().alarms === 2 && reports.unread().reports === 1);
clockNow += 1000;
reports.setRead("alarm", one.id, true, { by: "Sam" });
clockNow += 1000;
reports.setRead("alarm", one.id, true, { by: "Kim" });
const opened = reports.get("alarm", one.id);
check("read: who first opened it is kept", opened.read && opened.readBy === "Sam" && reports.unread().alarms === 1);
check("read: and it can be made unread again", reports.setRead("alarm", one.id, false).read === false && reports.unread().alarms === 2);
check("read: the whole alarm and report", opened.alarm.log.length === 12 && reports.get("guard", rep.id).report.entries.length === 9 && reports.get("guard", rep.id).hasPdf);

// Sites: a second site, and an account seen after it, not placed until Settings says.
const site2 = sites.create({ name: "Annex", timeZone: "UTC" });
const other = reports.ingest({ subject: "x", html: fx.alarmHtml({ account: "Z9990002", name: "Annex - Door", log: fx.SAMPLE_LOG }), messageId: "<a3@x>" });
const limited = new Set([site1.id]);
check("sites: limited staff see what is at their sites", reports.list("alarm", { sites: limited }).total === 2 && !reports.get("alarm", other.id, { sites: limited }));
check("sites: what isn't placed only staff who see every site", reports.list("alarm").total === 3 && reports.unread({ sites: new Set([site2.id]) }).alarms === 0);
reports.placeSource("alarm", "Z9990002", site2.id);
check("sites: placed, staff of that site see it", reports.get("alarm", other.id, { sites: new Set([site2.id]) })?.siteName === "Annex" && reports.list("alarm", { siteId: site2.id }).total === 1);
check("sites: an unknown account or site is refused", throwsStatus(() => reports.placeSource("alarm", "nope", null), 404) && throwsStatus(() => reports.placeSource("alarm", "Z9990002", 999), 400));

// Accounts added ahead of their first alarm; a site with several.
check("accounts: a number as the monitoring center writes it", throwsStatus(() => reports.addSource({ key: "K 12" }), 400) && throwsStatus(() => reports.addSource({ key: "" }), 400)
  && throwsStatus(() => reports.addSource({ key: "Z9990003", siteId: 999 }), 400));
const wingB = reports.addSource({ key: "Z9990003", label: "Annex - Wing B", siteId: site2.id });
reports.addSource({ key: "Z9990004", label: "Annex - Garage", siteId: site2.id });
check("accounts: added ahead, at their site", wingB.siteName === "Annex" && wingB.count === 0 && reports.sources().filter((x) => x.kind === "alarm" && x.siteId === site2.id).length === 3);
check("accounts: once only (whatever the case)", throwsStatus(() => reports.addSource({ key: "z9990003" }), 409));
const wingAlarm = reports.ingest({ subject: "x", html: fx.alarmHtml({ account: "Z9990003", name: "Wing B per the monitoring center", log: fx.SAMPLE_LOG }), messageId: "<a4@x>" });
const garageAlarm = reports.ingest({ subject: "x", html: fx.alarmHtml({ account: "z9990004", name: "Garage", log: fx.SAMPLE_LOG }), messageId: "<a5@x>" });
check("accounts: their first alarm is at the site already, from either account", reports.get("alarm", wingAlarm.id, { sites: new Set([site2.id]) })?.siteName === "Annex"
  && reports.get("alarm", garageAlarm.id, { sites: new Set([site2.id]) })?.siteName === "Annex" && reports.list("alarm", { siteId: site2.id }).total === 3);
check("accounts: the name given stays when alarms come in", reports.sources().find((x) => x.key === "Z9990003").label === "Annex - Wing B");
check("accounts: renamed", reports.updateSource("alarm", "Z9990003", { label: "  Wing   B " }).label === "Wing B" && reports.updateSource("alarm", "Z9990003", { label: "" }).label === null);
reports.removeSource("alarm", "z9990004");
check("accounts: taken off the list, its alarms stay but aren't at the site", reports.get("alarm", garageAlarm.id)?.siteName === null && !reports.get("alarm", garageAlarm.id, { sites: new Set([site2.id]) })
  && throwsStatus(() => reports.removeSource("alarm", "Z9990004"), 404));
reports.ingest({ subject: "x", html: fx.alarmHtml({ account: "Z9990004", name: "Garage", log: fx.SAMPLE_LOG }), messageId: "<a6@x>" });
check("accounts: listed again, not placed, when another alarm comes", reports.sources().find((x) => x.key === "Z9990004").siteId === null);
clockNow += 400 * 86400000;
const swept = reports.sweep(365);
check("sweep: deleted after the days they are kept", swept.alarms === 6 && swept.reports === 1 && reports.list("alarm").total === 0);

// --- the mailbox, against a stand-in for Microsoft Graph ------------------------------------------------

async function mailboxTests() {
  const docs = new Map();
  const store = { read: (k, d) => (docs.has(k) ? JSON.parse(JSON.stringify(docs.get(k))) : d), write: (k, v) => docs.set(k, v) };
  const db2 = openDatabase({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "ivm-secmail2-")), key: generateKey() });
  createSites({ db: db2 });
  const reports2 = createSecurityReports({ db: db2 });
  const calls = [];
  let refuse = 0;
  const messages = [
    { id: "m1", internetMessageId: "<a1@x>", subject: ALARM_SUBJECT, from: { emailAddress: { address: "notify@monitoring.example" } }, receivedDateTime: "2027-01-03T14:16:00Z", hasAttachments: false, body: { contentType: "html", content: alarmHtml } },
    { id: "m2", internetMessageId: "<l1@x>", subject: "Lunch", receivedDateTime: "2027-01-03T15:00:00Z", hasAttachments: false, body: { contentType: "html", content: "<p>Lunch?</p>" } },
    { id: "m3", internetMessageId: "<g1@x>", subject: "Activity Report", receivedDateTime: "2027-01-04T12:30:00Z", hasAttachments: true, body: { contentType: "html", content: "<p>Activity Report provided by Example</p>" } }
  ];
  const fetchImpl = async (url, init) => {
    calls.push({ url, auth: init.headers.authorization });
    if (refuse) return { ok: false, status: refuse, json: async () => ({ error: { message: "Access is denied." } }) };
    const u = new URL(url);
    if (u.pathname.endsWith("/attachments")) {
      return { ok: true, status: 200, json: async () => ({ value: [{ "@odata.type": "#microsoft.graph.fileAttachment", name: "daily_activity_report.pdf", contentType: "application/pdf", size: guardPdf.length, contentBytes: guardPdf.toString("base64") }] }) };
    }
    const since = /receivedDateTime ge (\S+)/.exec(u.searchParams.get("$filter"))[1];
    const all = messages.filter((m) => m.receivedDateTime >= since);
    const skip = Number(u.searchParams.get("$skip") || 0);
    const page = all.slice(skip, skip + 2);
    return { ok: true, status: 200, json: async () => ({ value: page, ...(skip + 2 < all.length ? { "@odata.nextLink": `${u.origin}${u.pathname}?${u.searchParams}&$skip=${skip + 2}` } : {}) }) };
  };
  const mailbox = createSecurityMailbox({ store, reports: reports2, token: async () => "TOKEN", graphBase: () => "https://graph.example", fetchImpl, now: () => Date.UTC(2027, 0, 5), log: { warn: () => {} } });
  check("mailbox: an address to check is needed", throwsStatus(() => mailbox.save({ enabled: true }), 400) && throwsStatus(() => mailbox.save({ mailbox: "not an address" }), 400));
  check("mailbox: how often and how long, within reason", throwsStatus(() => mailbox.save({ pollMinutes: 0 }), 400) && throwsStatus(() => mailbox.save({ keepDays: 5 }), 400));
  mailbox.save({ enabled: true, mailbox: "Security@Example.com", pollMinutes: 5, firstDays: 7 });
  const first = await mailbox.check({ by: "Sam" });
  check("mailbox: checked, oldest first over pages, as the app (its token)", first.ok && first.fetched === 3 && first.alarms === 1 && first.reports === 1 && first.ignored === 1 && calls.every((c) => c.auth === "Bearer TOKEN"), JSON.stringify(first));
  check("mailbox: the first time, looking back the days set", decodeURIComponent(calls[0].url).includes("receivedDateTime ge 2026-12-29T00:00:00.000Z") && calls[0].url.includes("/users/security%40example.com/mailFolders/inbox/messages"));
  check("mailbox: attachments fetched only for mail that isn't an alarm", calls.filter((c) => c.url.includes("/attachments")).map((c) => /messages\/(\w+)\/attachments/.exec(c.url)[1]).join() === "m3");
  check("mailbox: where it got to is kept", mailbox.settings().since === "2027-01-04T12:30:00Z" && mailbox.settings().log[0].by === "Sam");
  calls.length = 0;
  const again = await mailbox.check();
  check("mailbox: next time from there, what it had already is skipped", again.fetched === 1 && again.duplicates === 1 && decodeURIComponent(calls[0].url).includes("ge 2027-01-04T12:30:00Z"));
  refuse = 403;
  let err = null;
  try { await mailbox.check({ by: "Sam" }); } catch (error) { err = error; }
  check("mailbox: refused by Microsoft, it says what to set up", /Mail\.Read application permission/.test(err?.message || "") && mailbox.settings().lastError === err.message && mailbox.settings().log[0].ok === false);
  const scheduled = await mailbox.check();
  check("mailbox: on schedule, a refusal is noted, not thrown", scheduled.ok === false && /Mail\.Read/.test(scheduled.error));
  refuse = 0;
  const [x, y] = await Promise.all([mailbox.check(), mailbox.check()]);
  check("mailbox: one check at a time", x === y);
  check("mailbox: another mailbox starts over", mailbox.save({ mailbox: "other@example.com" }).since === null);
  check("mailbox: its log never holds what came in", !JSON.stringify(mailbox.settings()).includes("BURGLARY") && !JSON.stringify(mailbox.settings()).includes("Lunch"));
  // A message that can't be read is passed over: the ones after it still come in, and the next
  // check doesn't meet it again. (One used to stop every check from then on.)
  refuse = 0;
  const warned = [];
  const picky = { ...reports2, ingest: (m, o) => { if (m.subject === "Lunch") throw new Error("unreadable"); return reports2.ingest(m, o); } };
  const mailbox3 = createSecurityMailbox({ store, reports: picky, token: async () => "TOKEN", graphBase: () => "https://graph.example", fetchImpl, now: () => Date.UTC(2027, 0, 5), log: { warn: (w) => warned.push(w) } });
  const past = await mailbox3.check({ by: "Sam" });
  check("mailbox: a message that can't be read is passed over, and the rest come in", past.ok && past.fetched === 3 && past.failed === 1 && past.duplicates === 2 && mailbox3.settings().since === "2027-01-04T12:30:00Z", JSON.stringify(past));
  check("mailbox: it is noted, without what it said", warned.length === 1 && /couldn't be read/.test(warned[0]) && !warned[0].includes("Lunch"));
  // Read on a thread of its own, with a time limit: a message that would keep the reader busy
  // costs that message, not the server.
  const { createMailReader } = require("../mail-reader");
  const reader = createMailReader();
  const sorted = await reader.classify({ subject: "Activity Report", html: "<p>Activity Report provided by Example</p>", text: "", attachments: [{ name: "daily.pdf", type: "application/pdf", data: guardPdf }] });
  check("reader: a message sorted on its own thread, its PDF whole", sorted.kind === "guard" && Buffer.isBuffer(sorted.pdf) && sorted.pdf.equals(guardPdf) && sorted.report.site === "Example Site");
  const file = await reader.readFile(fx.emlFile({ subject: "Alarm – Wing A", html: alarmHtml, from: "notify@monitoring.example", messageId: "<a9@monitoring.example>" }));
  check("reader: an email file taken apart and sorted there too", file.found.kind === "alarm" && file.message.messageId === "<a9@monitoring.example>" && file.message.html === alarmHtml);
  let refusedFile = null;
  try { await reader.readFile(Buffer.from("just some text")); } catch (error) { refusedFile = error; }
  check("reader: a file that is no email is refused as before", refusedFile && refusedFile.status === 400);
  reader.stop();
  const hasty = createMailReader({ timeoutMs: 1 });
  let gaveUp = null;
  try { await hasty.classify({ subject: "s", html: "<p>x</p>", text: "", attachments: [] }); } catch (error) { gaveUp = error; }
  check("reader: one that takes too long is given up on", gaveUp && gaveUp.status === 400 && /too long/.test(gaveUp.message));
  hasty.stop();
  const threaded = createSecurityMailbox({ store, reports: reports2, reader: { classify: async (m) => { if (m.subject === "Lunch") throw new Error("took too long"); return classify(m); } }, token: async () => "TOKEN", graphBase: () => "https://graph.example", fetchImpl, now: () => Date.UTC(2027, 0, 5), log: { warn: () => {} } });
  threaded.save({ mailbox: "third@example.com" });
  const viaReader = await threaded.check({ by: "Sam" });
  check("mailbox: with a reader, one given up on is passed over and the rest come in", viaReader.ok && viaReader.fetched === 3 && viaReader.failed === 1 && viaReader.duplicates === 2, JSON.stringify(viaReader));
  // The next page of mail is Microsoft's own address, or it isn't followed (the app's token goes with it).
  const stray = [];
  const elsewhere = createSecurityMailbox({ store, reports: reports2, token: async () => "TOKEN", graphBase: () => "https://graph.example", now: () => Date.UTC(2027, 0, 5), log: { warn: () => {} },
    fetchImpl: async (url) => { stray.push(url); return { ok: true, status: 200, json: async () => ({ value: [], "@odata.nextLink": "https://elsewhere.example/next" }) }; } });
  elsewhere.save({ mailbox: "fourth@example.com" });
  await elsewhere.check({ by: "Sam" });
  check("mailbox: a next page somewhere else isn't followed", stray.length === 1 && stray[0].startsWith("https://graph.example/"));
}

// --- over HTTP ----------------------------------------------------------------------------------------

const PORT = Number(process.env.TEST_SECMAIL_PORT) || 3996;
const BASE = `http://127.0.0.1:${PORT}`;
const password = () => crypto.randomBytes(12).toString("base64url");

function client() {
  const jar = {};
  let csrf = null;
  async function call(method, url, body, { raw = false } = {}) {
    const h = {};
    if (body !== undefined) h["content-type"] = raw ? "application/octet-stream" : "application/json";
    if (csrf && method !== "GET") h["x-csrf-token"] = csrf;
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) h.cookie = cookie;
    const res = await fetch(BASE + url, { method, headers: h, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const i = pair.indexOf("=");
      jar[pair.slice(0, i)] = pair.slice(i + 1);
    }
    const type = res.headers.get("content-type") || "";
    const buf = Buffer.from(await res.arrayBuffer());
    const data = type.includes("json") ? JSON.parse(buf.toString("utf8") || "{}") : {};
    if (data.csrfToken) csrf = data.csrfToken;
    return { status: res.status, data, buf, headers: res.headers };
  }
  return {
    get: (u) => call("GET", u),
    post: (u, b = {}) => call("POST", u, b),
    put: (u, b = {}) => call("PUT", u, b),
    del: (u) => call("DELETE", u),
    upload: (u, buf) => call("POST", u, buf, { raw: true })
  };
}

async function waitFor(fn) {
  for (let i = 0; i < 80; i += 1) {
    try { if (await fn()) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

let server;
// Allowed senders: anyone can send to the mailbox, so each kind can be held to who may send it.
async function senderTests() {
  const docs = new Map();
  const store = { read: (k, d) => (docs.has(k) ? JSON.parse(JSON.stringify(docs.get(k))) : d), write: (k, v) => docs.set(k, v) };
  const db3 = openDatabase({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "ivm-secmail3-")), key: generateKey() });
  createSites({ db: db3 });
  const reports3 = createSecurityReports({ db: db3 });
  const alarm = (id, from, at) => ({ id, internetMessageId: `<${id}@x>`, subject: ALARM_SUBJECT, from: { emailAddress: { address: from } }, receivedDateTime: at, hasAttachments: false, body: { contentType: "html", content: alarmHtml } });
  const guard = (id, from, at) => ({ id, internetMessageId: `<${id}@x>`, subject: "Activity Report", from: { emailAddress: { address: from } }, receivedDateTime: at, hasAttachments: true, body: { contentType: "html", content: "<p>Activity Report provided by Example</p>" } });
  let messages = [];
  const verdicts = { forged: "spf=fail smtp.mailfrom=elsewhere.example; dkim=none; dmarc=fail action=none header.from=monitoring.example; compauth=fail reason=000", fine: "spf=pass smtp.mailfrom=monitoring.example; dkim=pass; dmarc=pass action=none header.from=monitoring.example; compauth=pass reason=100" };
  const headersOf = {};
  const calls = [];
  let headersDown = false;
  const fetchImpl = async (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.pathname.endsWith("/attachments")) return { ok: true, status: 200, json: async () => ({ value: [{ "@odata.type": "#microsoft.graph.fileAttachment", name: "daily.pdf", contentType: "application/pdf", size: guardPdf.length, contentBytes: guardPdf.toString("base64") }] }) };
    if (u.searchParams.get("$select") === "internetMessageHeaders") {
      if (headersDown) return { ok: false, status: 503, json: async () => ({}) };
      const id = decodeURIComponent(u.pathname.split("/").pop());
      return { ok: true, status: 200, json: async () => ({ internetMessageHeaders: headersOf[id] || [] }) };
    }
    const since = /receivedDateTime ge (\S+)/.exec(u.searchParams.get("$filter"))[1];
    return { ok: true, status: 200, json: async () => ({ value: messages.filter((m) => m.receivedDateTime >= since) }) };
  };
  const mailbox = createSecurityMailbox({ store, reports: reports3, token: async () => "TOKEN", graphBase: () => "https://graph.example", fetchImpl, now: () => Date.UTC(2027, 0, 5), log: { warn: () => {} } });
  const kept = () => ({ alarms: db3.raw.prepare("SELECT count(*) AS n FROM security_alarms").get().n, reports: db3.raw.prepare("SELECT count(*) AS n FROM guard_reports").get().n });
  const headersAsked = () => calls.filter((c) => c.includes("internetMessageHeaders")).map((c) => /messages\/(\w+)\?/.exec(c)[1]).join();
  const attachmentsAsked = () => calls.filter((c) => c.includes("/attachments")).map((c) => /messages\/(\w+)\/attachments/.exec(c)[1]).join();

  check("senders: an address, or a whole domain; of the sender's own domain only", senderAllowed(["alerts@monitoring.example"], "Alerts@Monitoring.Example") && senderAllowed(["@monitoring.example"], "anyone@monitoring.example")
    && !senderAllowed(["@monitoring.example"], "alerts@evil-monitoring.example") && !senderAllowed(["@monitoring.example"], "alerts@monitoring.example.evil.example") && !senderAllowed(["@monitoring.example"], "alerts@sub.monitoring.example")
    && !senderAllowed(["alerts@monitoring.example"], "") && !senderAllowed(["@monitoring.example"], "@monitoring.example"));
  check("senders: forged is what the mail system that took it in said, not what came with the message", failedSenderChecks([{ name: "Received", value: "x" }, { name: "Authentication-Results", value: verdicts.forged }])
    && !failedSenderChecks([{ name: "Authentication-Results", value: verdicts.fine }, { name: "Authentication-Results", value: verdicts.forged }])
    && failedSenderChecks([{ name: "authentication-results", value: verdicts.forged }, { name: "Authentication-Results", value: verdicts.fine }]) && !failedSenderChecks([]) && !failedSenderChecks(undefined));
  mailbox.save({ enabled: true, mailbox: "security@example.com" });
  let s = mailbox.settings();
  check("senders: off to start with", s.alarmSendersOn === false && s.guardSendersOn === false && s.alarmSenders.length === 0 && s.verifySenders === true && s.turnedAway.length === 0);
  check("senders: a list can't be on with nobody in it", throwsStatus(() => mailbox.save({ alarmSendersOn: true }), 400, /alarm notices/) && throwsStatus(() => mailbox.save({ guardSendersOn: true, guardSenders: " " }), 400, /guard reports/));
  check("senders: each is an address or an @domain", throwsStatus(() => mailbox.save({ alarmSenders: "not-an-address" }), 400) && throwsStatus(() => mailbox.save({ alarmSenders: "@" }), 400) && throwsStatus(() => mailbox.save({ alarmSenders: "@nodot" }), 400)
    && throwsStatus(() => mailbox.save({ alarmSenders: Array.from({ length: 51 }, (_, i) => `a${i}@x.example`) }), 400, /At most 50/));
  s = mailbox.save({ alarmSendersOn: true, alarmSenders: "Alerts@Monitoring.Example\n@central.example, alerts@monitoring.example" });
  check("senders: saved as typed, one on a line or with commas, each once and in small letters", s.alarmSendersOn && s.alarmSenders.join() === "alerts@monitoring.example,@central.example" && s.guardSendersOn === false);

  // Alarm notices held to a list; guard reports from anyone still.
  messages = [alarm("a1", "alerts@monitoring.example", "2027-01-03T10:00:00Z"), alarm("a2", "someone@elsewhere.example", "2027-01-03T11:00:00Z"), alarm("a3", "alerts@monitoring.example", "2027-01-03T12:00:00Z"), guard("g1", "stranger@elsewhere.example", "2027-01-03T13:00:00Z")];
  headersOf.a1 = [{ name: "Authentication-Results", value: verdicts.fine }];
  headersOf.a3 = [{ name: "Authentication-Results", value: verdicts.forged }, { name: "Authentication-Results", value: verdicts.fine }];
  let r = await mailbox.check({ by: "Sam" });
  check("senders: a notice from an allowed sender is kept; one from anyone else, or with a forged sender, isn't", r.ok && r.fetched === 4 && r.alarms === 1 && r.refused === 1 && r.unverified === 1 && kept().alarms === 1, JSON.stringify(r));
  check("senders: a kind without a list comes from anyone", r.reports === 1 && kept().reports === 1);
  check("senders: Microsoft is asked about a sender only when it is an allowed one", headersAsked() === "a1,a3", headersAsked());
  s = mailbox.settings();
  check("senders: the last turned away are listed, newest first: who from and why, never what it said", s.turnedAway.length === 2 && s.turnedAway[0].from === "alerts@monitoring.example" && s.turnedAway[0].why === "unverified" && s.turnedAway[1].from === "someone@elsewhere.example"
    && s.turnedAway[1].why === "refused" && s.turnedAway[1].kind === "alarm" && !JSON.stringify(s).includes("BURGLARY"), JSON.stringify(s.turnedAway));
  check("senders: and not met again", (await mailbox.check()).fetched === 1 && mailbox.settings().since === "2027-01-03T13:00:00Z");

  // Guard reports held to a list too: a stranger's attachments aren't fetched at all.
  mailbox.save({ guardSendersOn: true, guardSenders: ["@guards.example"], mailbox: "security2@example.com" });
  mailbox.save({ mailbox: "security@example.com" });
  messages = [guard("g2", "stranger@elsewhere.example", "2027-01-04T09:00:00Z"), guard("g3", "reports@guards.example", "2027-01-04T10:00:00Z"), alarm("a4", "reports@guards.example", "2027-01-04T11:00:00Z")];
  calls.length = 0;
  r = await mailbox.check({ by: "Sam" });
  check("senders: a report from an allowed sender is kept, a stranger's attachment never fetched", r.fetched === 3 && r.reports === 1 && r.ignored === 1 && kept().reports === 2 && attachmentsAsked() === "g3", `${JSON.stringify(r)} ${attachmentsAsked()}`);
  check("senders: each kind has its own list (a guard company can't send alarm notices)", r.refused === 1 && r.alarms === 0 && kept().alarms === 1);

  // Not asking Microsoft: the address alone.
  mailbox.save({ verifySenders: false, mailbox: "security3@example.com" });
  messages = [alarm("a5", "alerts@monitoring.example", "2027-01-04T12:00:00Z")];
  headersOf.a5 = [{ name: "Authentication-Results", value: verdicts.forged }];
  calls.length = 0;
  r = await mailbox.check({ by: "Sam" });
  check("senders: without the forgery check, the address alone decides", r.alarms === 1 && headersAsked() === "");

  // Microsoft not answering about a sender stops the check, loudly: the notice is met again.
  mailbox.save({ verifySenders: true, mailbox: "security4@example.com" });
  messages = [alarm("a6", "alerts@monitoring.example", "2027-01-04T13:00:00Z")];
  headersDown = true;
  r = await mailbox.check();
  check("senders: if Microsoft can't be asked, the check fails and says so; nothing is passed over", r.ok === false && /HTTP 503/.test(r.error) && mailbox.settings().since === null && kept().alarms === 2);
  headersDown = false;
  r = await mailbox.check();
  check("senders: and the notice comes in at the next one", r.ok && r.alarms === 1 && kept().alarms === 3);

  // A file Security adds by hand isn't held to the lists.
  check("senders: a file added by hand is a person's choice", reports3.ingest({ messageId: "<hand@x>", subject: ALARM_SUBJECT, from: "anyone@elsewhere.example", receivedAt: Date.UTC(2027, 0, 4), html: alarmHtml, text: "", attachments: [] }).kind === "alarm");
  db3.close?.();
}

async function httpTests() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ivm-secmail-http-"));
  server = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, PORT: String(PORT), KIOSK_PORT: "", DATA_DIR: dataDir, DB_KEY: crypto.randomBytes(32).toString("hex"), DB_KEY_FILE: "", LOGIN_RATE_LIMIT: "0", ENTRA_TENANT_ID: "", ENTRA_CLIENT_ID: "", TZ: "UTC" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let log = "";
  server.stdout.on("data", (d) => { log += d; });
  server.stderr.on("data", (d) => { log += d; });
  if (!(await waitFor(async () => (await fetch(`${BASE}/api/auth/me`)).ok))) {
    console.error(log);
    throw new Error("server did not start");
  }
  const admin = client();
  await admin.post("/api/auth/setup", { username: "admin", password: password(), siteName: "Main" });
  const annex = (await admin.post("/api/sites", { name: "Annex", timeZone: "UTC" })).data.site;
  const pw = { sec: password(), annexsec: password(), manny: password(), resp: password(), deskresp: password() };
  await admin.post("/api/users", { username: "sec", password: pw.sec, role: "security" });
  await admin.post("/api/users", { username: "annexsec", password: pw.annexsec, role: "security", sites: [annex.id] });
  await admin.post("/api/users", { username: "manny", password: pw.manny, role: "manager" });
  await admin.post("/api/users", { username: "resp", password: pw.resp, role: "responder" });
  await admin.post("/api/users", { username: "deskresp", password: pw.deskresp, roles: ["frontdesk", "responder"] });
  const as = async (u) => { const c = client(); await c.post("/api/auth/login", { username: u, password: pw[u] }); return c; };
  const security = await as("sec");
  const annexSecurity = await as("annexsec");
  const manager = await as("manny");
  const responder = await as("resp");
  const deskResponder = await as("deskresp");

  const alarmMsg = fx.msgFile({ subject: ALARM_SUBJECT, html: alarmHtml, from: "notify@monitoring.example", messageId: "<a1@monitoring.example>", receivedAt: Date.UTC(2027, 0, 3, 14, 16) });
  let r = await manager.upload("/api/security/mail/upload?name=alarm.msg", alarmMsg);
  check("http: only Security adds them", r.status === 403);
  r = await security.upload("/api/security/mail/upload?name=alarm.msg", alarmMsg);
  check("http: Security drops in an alarm's .msg", r.status === 200 && r.data.kind === "alarm" && !r.data.duplicate, JSON.stringify(r.data));
  const alarmId = r.data.id;
  check("http: the same again is the same alarm", (await security.upload("/api/security/mail/upload?name=alarm.msg", alarmMsg)).data.duplicate === true);
  r = await security.upload("/api/security/mail/upload?name=daily_activity_report.pdf", guardPdf);
  check("http: or a guard report's PDF on its own", r.status === 200 && r.data.kind === "guard");
  const reportId = r.data.id;
  r = await security.upload("/api/security/mail/upload?name=lunch.eml", fx.emlFile({ subject: "Lunch", html: "<p>Lunch?</p>" }));
  check("http: other mail is refused, saying why", r.status === 400 && /isn't an alarm notice or a daily activity report/.test(r.data.error));

  r = await security.get("/api/config");
  check("http: Security's config counts what is unread", r.data.securityMail?.alarms === 1 && r.data.securityMail.reports === 1 && r.data.securityMail.mailbox === false);
  check("http: no one else's does", (await manager.get("/api/config")).data.securityMail === null && (await admin.get("/api/config")).data.securityMail === null);
  r = await security.get("/api/security/alarms");
  check("http: the list, never cached", r.status === 200 && r.data.alarms[0].id === alarmId && r.data.alarms[0].read === false && r.headers.get("cache-control") === "no-store");
  check("http: managers and administrators don't read them", (await manager.get("/api/security/alarms")).status === 403 && (await admin.get("/api/security/alarms")).status === 403
    && (await admin.get(`/api/security/guard-reports/${reportId}/pdf`)).status === 403);
  r = await security.get(`/api/security/alarms/${alarmId}`);
  check("http: the whole alarm", r.data.alarm.alarm.summary.disarmedBy === "LEE EXAMPLE");
  r = await security.post(`/api/security/alarms/${alarmId}/read`, { read: true });
  check("http: opened, it is read, by whom", r.data.read && r.data.readBy === "sec" && (await security.get("/api/security/mail/unread")).data.alarms === 0);
  await security.post(`/api/security/alarms/${alarmId}/read`, { read: false });
  const alarmsAt = (query) => security.get(`/api/security/alarms?${new URLSearchParams(query)}`);
  check("http: an alarm's kind", (await alarmsAt({ event: "BURGLARY ALARM" })).data.total === 1 && (await alarmsAt({ event: "Nothing like it" })).data.total === 0);
  check("http: the kinds on offer", (await alarmsAt({})).data.events.includes("BURGLARY ALARM"));
  const alarmAt = Date.UTC(2027, 0, 3, 14, 16);
  check("http: by dates", (await alarmsAt({ fromAt: alarmAt })).data.total === 1 && (await alarmsAt({ fromAt: alarmAt + 1 })).data.total === 0 && (await alarmsAt({ toAt: alarmAt })).data.total === 0 && (await alarmsAt({ toAt: alarmAt + 1 })).data.total === 1);
  const reportsAt = (query) => security.get(`/api/security/guard-reports?${new URLSearchParams(query)}`);
  check("http: a guard report by the day it covers", (await reportsAt({ from: "2027-01-04", to: "2027-01-04" })).data.total === 1 && (await reportsAt({ from: "2027-01-05" })).data.total === 0);
  check("http: a date that isn't one is ignored", (await reportsAt({ from: "soon" })).data.total === 1);
  check("http: a guard report with incidents", (await reportsAt({ needs: "incidents" })).data.total === 1);
  check("http: made unread again, in the audit log", (await security.get("/api/security/alarms?unread=1")).data.total === 1
    && (await admin.get("/api/audit?action=security.alarm_unread")).data.entries.length === 1);
  r = await security.get(`/api/security/guard-reports/${reportId}`);
  check("http: the guard report, read", r.data.report.report.summary.shifts[0].officer === "Jo Guard" && r.data.report.hasPdf);
  r = await security.get(`/api/security/guard-reports/${reportId}/pdf`);
  check("http: and its PDF", r.status === 200 && r.headers.get("content-type") === "application/pdf" && r.buf.equals(guardPdf));

  // An alarm responder reads them, and nothing else.
  r = await responder.get("/api/config");
  check("http: a responder's config: alarms, and no other area", r.data.access.alarms === true && r.data.securityMail?.alarms === 1
    && r.data.access.directory === "none" && r.data.access.visitors === "none" && r.data.access.badges === "none" && r.data.access.clearances === false && r.data.clearance.security === false && r.data.visits === null);
  check("http: a responder reads the alarms, the guard reports and the PDF", (await responder.get("/api/security/alarms")).data.total === 1
    && (await responder.get(`/api/security/alarms/${alarmId}`)).data.alarm.id === alarmId
    && (await responder.get(`/api/security/guard-reports/${reportId}`)).status === 200
    && (await responder.get(`/api/security/guard-reports/${reportId}/pdf`)).status === 200);
  check("http: opening a report's PDF is in the audit log", (await admin.get("/api/audit?action=security.guard_report_open")).data.entries.some((e) => e.target === `Guard report ${reportId}`));
  check("http: a responder doesn't add them or check the mailbox", (await responder.upload("/api/security/mail/upload?name=alarm.msg", alarmMsg)).status === 403
    && (await responder.post("/api/security/mail/check")).status === 403 && (await responder.get("/api/settings/security-mail")).status === 403);
  check("http: nor reach the directory, visitors, badges or clearances", (await responder.get("/api/people")).status === 403 && (await responder.get("/api/visits")).status === 403
    && (await responder.get("/api/badges")).status === 403 && (await responder.get("/api/clearance/requests")).status === 403);
  r = await responder.get("/api/me/prefs");
  check("http: a responder's Home starts with what's unread", r.data.dashboard.join() === "alarms,guardReports" && !r.data.available.includes("here"));
  check("http: Security's Home gains the alarms; a manager's doesn't", (await security.get("/api/me/prefs")).data.dashboard.includes("alarms") && !(await manager.get("/api/me/prefs")).data.available.includes("alarms"));
  r = await deskResponder.get("/api/config");
  check("http: front desk and responder together: both", r.data.access.alarms === true && r.data.access.visitors === "edit" && (await deskResponder.get("/api/security/guard-reports")).status === 200);
  r = await responder.post(`/api/security/alarms/${alarmId}/read`, { read: true });
  check("http: a responder opening it marks it read, by them", r.data.read && (await security.get("/api/security/mail/unread")).data.alarms === 0);
  await security.post(`/api/security/alarms/${alarmId}/read`, { read: false });

  // Any staff role can be given it; Security can't lose it.
  check("http: Security always reads them", (await admin.put("/api/roles/security", { alarms: false })).status === 400);
  r = await admin.put("/api/roles/manager", { alarms: true });
  check("http: a role given it reads them", r.data.role.alarms === true && (await manager.get("/api/security/alarms")).status === 200 && (await manager.post("/api/security/mail/check")).status === 403);
  await admin.put("/api/roles/manager", { alarms: false });
  check("http: and taken away, doesn't", (await manager.get("/api/security/alarms")).status === 403
    && (await admin.get("/api/audit?action=role.update")).data.entries.some((e) => /reads alarms and guard reports/.test(e.detail || "")));
  r = await admin.post("/api/roles", { name: "Night patrol", directory: "none", alarms: true });
  check("http: a new role made with it", r.status === 200 && r.data.role.alarms === true && (await admin.get("/api/roles")).data.roles.find((x) => x.id === "responder")?.builtIn === true);

  // Sites: two sites, so nothing is placed until an administrator does it.
  check("http: limited Security doesn't see what isn't placed", (await annexSecurity.get("/api/security/alarms")).data.total === 0 && (await annexSecurity.get(`/api/security/alarms/${alarmId}`)).status === 404);
  check("http: limited Security isn't told the kinds of alarm it doesn't see", (await annexSecurity.get("/api/security/alarms")).data.events.length === 0);
  r = await admin.get("/api/settings/security-mail");
  check("http: Settings lists the accounts and sites seen", r.status === 200 && r.data.sources.length === 2 && r.data.sources.every((x) => x.siteId === null) && r.data.settings.enabled === false);
  check("http: only administrators set it up", (await security.get("/api/settings/security-mail")).status === 403 && (await security.put("/api/settings/security-mail", { enabled: false })).status === 403);
  r = await admin.put("/api/settings/security-mail/sources", { kind: "alarm", key: "Z9990001", siteId: annex.id });
  check("http: placed at a site, its Security sees it", r.status === 200 && (await annexSecurity.get("/api/security/alarms")).data.total === 1 && (await annexSecurity.get("/api/security/guard-reports")).data.total === 0);
  r = await admin.post("/api/settings/security-mail/sources", { kind: "alarm", key: "Z9990009", label: "Annex - Roof", siteId: annex.id });
  check("http: an administrator adds an account ahead of its first alarm", r.status === 200 && r.data.source.siteName === "Annex" && (await security.post("/api/settings/security-mail/sources", { kind: "alarm", key: "Z9990010" })).status === 403);
  check("http: renamed", (await admin.put("/api/settings/security-mail/sources", { kind: "alarm", key: "Z9990009", label: "Roof hatch" })).data.source.label === "Roof hatch");
  r = await admin.del("/api/settings/security-mail/sources/alarm/Z9990009");
  check("http: and removed, each in the audit log", r.status === 200 && !(await admin.get("/api/settings/security-mail")).data.sources.some((x) => x.key === "Z9990009")
    && (await admin.get("/api/audit?action=security.source_add")).data.entries.length === 1 && (await admin.get("/api/audit?action=security.source_remove")).data.entries.length === 1);

  r = await admin.put("/api/settings/security-mail", { enabled: true, mailbox: "security@example.com", pollMinutes: 10 });
  check("http: the mailbox saved, in the audit log", r.status === 200 && r.data.settings.mailbox === "security@example.com" && (await admin.get("/api/audit?action=security.mail_settings")).data.entries.length === 1);
  r = await security.post("/api/security/mail/check");
  check("http: checking it without the app registration says what to set up", r.status === 409 && /Microsoft Entra ID/.test(r.data.error));
  check("http: managers can't ask for a check", (await manager.post("/api/security/mail/check")).status === 403);
  check("http: how it went is in Settings, never what came", (await admin.get("/api/settings/security-mail")).data.settings.lastError.includes("Microsoft Entra ID"));
}

(async () => {
  try {
    await mailboxTests();
    await senderTests();
    await httpTests();
  } catch (error) {
    check(`no unexpected error (${error.stack})`, false);
  } finally {
    if (server) server.kill();
    db.close?.();
    // Without this, a failed check here wouldn't fail the run.
    process.exitCode = report() ? 0 : 1;
  }
})();

/**
 * A floor's layout as a PDF: its plan with every room outlined, and over each room its name and
 * the companies that have it. One page, on the paper chosen, turned whichever way shows the plan
 * larger.
 *
 * The plan goes in as the picture that was uploaded, not made smaller or saved again. The
 * outlines and the names are drawn rather than pictures, so they stay sharp however far the
 * page is enlarged and however big it is printed. Each room's words are set at the largest
 * size that fits inside its outline, down to a smallest size; a room too small even for that
 * has them at the smallest size, on its widest spot.
 *
 * Written with the pieces of the MOD's PDF (mod-pdf.js): the same two faces every PDF reader
 * has, text in Windows Latin 1 (anything else shows as "?").
 *
 * The layout is worked out once, as a scene (floorScene: what goes where on the page). The PDF
 * is written from it here; for a PNG the browser is sent the scene and draws it
 * (22-facilities.js), so a PNG shows what the PDF does.
 */
const { readImage, wrap, widthOf, widthOfCodes, codesOf, pdfString, pdfWriter, num } = require("./mod-pdf");
const { tenantColors } = require("./tenant-colors");

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

// In points, the short side first.
const PAPERS = {
  letter: { label: "Letter (8.5 x 11 in)", size: [612, 792] },
  tabloid: { label: "Tabloid (11 x 17 in)", size: [792, 1224] },
  large: { label: "Large format (24 x 36 in)", size: [1728, 2592] }
};
const COLOR_BY = ["status", "type", "classification", "tenant", "none"];
// As the plan shows them on screen (styles.css, the light appearance).
const STATUS = {
  available: ["Available", "#059669"],
  occupied: ["Occupied", "#2563eb"],
  upcoming: ["Upcoming", "#d97706"],
  shared: ["Shared", "#0891b2"],
  unavailable: ["Unavailable", "#64748b"]
};
const INK = "#0f172a";
const SOFT = "#334155";
// How strongly a room is tinted (more when colored by tenant: many colors side by side), and the white around its words.
const TINT = 0.24;
const DEEP = 0.36;
const HALO = 0.9;
const HALO_WIDTH = 0.3;
const REGULAR = "Helvetica";
const BOLD = "Helvetica-Bold";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayWords = (date) => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8))}, ${date.slice(0, 4)}`;

/** "#2563eb" as a PDF color ("0.15 0.39 0.92"); anything else is slate. */
function rgb(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ""));
  return (m ? m.slice(1) : ["64", "74", "8b"]).map((c) => num(parseInt(c, 16) / 255)).join(" ");
}

// --- where a room's words go (in points, x across and y down) -----------------------------------------

function inside(pts, x, y) {
  let within = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) within = !within;
  }
  return within;
}

function edgeDistance(pts, x, y) {
  let nearest = Infinity;
  for (let i = 0; i < pts.length; i += 1) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[(i + 1) % pts.length];
    const dx = bx - ax;
    const dy = by - ay;
    const t = dx || dy ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))) : 0;
    nearest = Math.min(nearest, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
  }
  return nearest;
}

const boxOf = (pts) => {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};

/**
 * Places inside an outline to center its words on: those farthest from its edges first, and
 * of those about as far (a plain room has a whole line of them), the nearest its middle.
 */
function centers(pts) {
  const { x0, x1, y0, y1 } = boxOf(pts);
  const mid = [(x0 + x1) / 2, (y0 + y1) / 2];
  const N = 19;
  const found = [];
  for (let i = 0; i < N; i += 1) {
    for (let j = 0; j < N; j += 1) {
      const x = x0 + ((i + 0.5) / N) * (x1 - x0);
      const y = y0 + ((j + 0.5) / N) * (y1 - y0);
      if (inside(pts, x, y)) found.push([x, y, edgeDistance(pts, x, y), Math.hypot(x - mid[0], y - mid[1])]);
    }
  }
  if (!found.length) return [[...mid, 0]];
  const step = Math.max(...found.map((f) => f[2])) * 0.12 || 1;
  found.sort((a, b) => Math.round(b[2] / step) - Math.round(a[2] / step) || a[3] - b[3]);
  return found.slice(0, 14);
}

/** Whether a rectangle lies inside an outline: its edges are inside, and no corner of the outline pokes into it. */
function rectInside(pts, x, y, w, h) {
  for (let i = 0; i <= 4; i += 1) {
    const t = i / 4;
    if (!inside(pts, x + t * w, y) || !inside(pts, x + t * w, y + h) || !inside(pts, x, y + t * h) || !inside(pts, x + w, y + t * h)) return false;
  }
  return !pts.some(([px, py]) => px > x && px < x + w && py > y && py < y + h);
}

/**
 * A room's words as lines no wider than `width`, at type size `size`: { lines, width, height }.
 * Each of `parts` ({ text, bold, scale, color }) starts a line. Null when a word is wider than
 * the width, unless `breakWords` (then it is broken where it must be).
 */
function setLines(parts, size, width, { breakWords = false } = {}) {
  const lines = [];
  for (const part of parts) {
    const font = part.bold ? BOLD : REGULAR;
    const fs = size * (part.scale || 1);
    const words = String(part.text).split(/\s+/).filter(Boolean);
    if (!breakWords && words.some((word) => widthOf(word, font, fs) > width)) return null;
    for (const text of wrap(words.join(" "), font, fs, width)) lines.push({ text, font, fs, color: part.color || INK, width: widthOf(text, font, fs), leading: fs * 1.16 });
  }
  return { lines, width: Math.max(0, ...lines.map((l) => l.width)), height: lines.reduce((n, l) => n + l.leading, 0) };
}

/** A room's words set as large as fits inside its outline: { lines, width, height, x, y (its center), size }. */
function placeWords(pts, parts, { max, min }) {
  const { x0, x1 } = boxOf(pts);
  const spots = centers(pts);
  for (let size = max; size >= min; size *= 0.92) {
    const pad = size * 0.3;
    for (const share of [0.94, 0.72, 0.5]) {
      const block = setLines(parts, size, (x1 - x0) * share - 2 * pad);
      if (!block) continue;
      const spot = spots.find(([x, y]) => rectInside(pts, x - block.width / 2 - pad, y - block.height / 2 - pad, block.width + 2 * pad, block.height + 2 * pad));
      if (spot) return { ...block, x: spot[0], y: spot[1], size };
    }
  }
  const block = setLines(parts, min, Math.max((x1 - x0) * 0.94, min * 5), { breakWords: true });
  return { ...block, x: spots[0][0], y: spots[0][1], size: min };
}

// --- the page -------------------------------------------------------------------------------------------

/**
 * What a room's color says, and the colors' key, for the view chosen. `offices` are the rooms
 * drawn; `floor` every room of the floor (a company's color is given out over all of it).
 */
function coloring(offices, colorBy, kinds, floor = offices) {
  const count = (test) => offices.filter(test).length;
  const key = (label, color, n) => (n ? [{ label: `${label} (${n})`, color }] : []);
  if (colorBy === "type") {
    return {
      of: (o) => o.roomType?.color || "#94a3b8",
      key: [...(kinds?.types || []).flatMap((t) => key(t.name, t.color, count((o) => o.roomTypeId === t.id))), ...key("No type", "#94a3b8", count((o) => !o.roomTypeId))]
    };
  }
  if (colorBy === "classification") {
    const plain = kinds?.unclassified?.color || "#16a34a";
    return {
      of: (o) => o.classification?.color || plain,
      key: [...key("Unclassified", plain, count((o) => !o.classId)), ...(kinds?.classes || []).flatMap((c) => key(`Classified: ${c.name}`, c.color, count((o) => o.classId === c.id)))]
    };
  }
  if (colorBy === "tenant") {
    const by = tenantColors(offices, floor);
    return {
      of: (o) => by.rooms[o.id] || null,
      // A room nobody has is an outline only, in gray.
      bare: by.none.color,
      // Many colors side by side: a deeper tint keeps one unlike the next.
      tint: "Deep",
      key: [...by.tenants.flatMap((t) => key(t.name, t.color, t.rooms)), ...key("Several tenants", by.several.color, by.several.rooms),
        ...key("No tenant", by.none.color, by.none.rooms).map((item) => ({ ...item, hollow: true }))]
    };
  }
  if (colorBy === "none") return { of: () => null, key: [] };
  return { of: (o) => (STATUS[o.status] || STATUS.unavailable)[1], key: Object.entries(STATUS).flatMap(([status, [label, color]]) => key(label, color, count((o) => o.status === status))) };
}

/** The words over a room: its name, then who has it (or who is coming, and from when). */
function wordsOf(o, roomNames) {
  const holders = (o.holders || []).map((a) => a.companyName).filter(Boolean);
  const parts = [];
  if (roomNames && o.name) parts.push(holders.length || o.next ? { text: o.name, scale: 0.8, color: SOFT } : { text: o.name, bold: true });
  for (const name of [...new Set(holders)]) parts.push({ text: name, bold: true });
  if (!holders.length && o.next?.companyName) {
    parts.push({ text: o.next.companyName, bold: true });
    parts.push({ text: `from ${dayWords(o.next.startDate)}`, scale: 0.75, color: SOFT });
  }
  return parts;
}

/** Text cut to a width, ending in "..." when it was too long. */
function cut(text, font, size, width) {
  if (widthOf(text, font, size) <= width) return text;
  let out = String(text);
  while (out.length > 1 && widthOf(`${out}...`, font, size) > width) out = out.slice(0, -1);
  return `${out.trimEnd()}...`;
}

function checkChoices(paper, colorBy) {
  if (!PAPERS[paper]) throw fail(400, "Choose the paper: Letter, Tabloid or Large format.");
  if (!COLOR_BY.includes(colorBy)) throw fail(400, "Rooms are colored by availability, room type, classification or tenant, or not at all.");
}

/**
 * A floor's layout as a scene: what is drawn and where, in points from the page's top left
 * (x across, y down). The PDF is written from it (buildFloorPdf) and the browser draws the
 * PNG from it (GET /api/floors/:id/layout.json), so the two are one layout.
 * { floor ({ name, siteName }), size ({ width, height }: the plan's picture, in pixels),
 * offices (as facilities.listOffices gives them), kinds (room types and classifications, for
 * the colors), colorBy ("status", "type", "classification", "tenant" or "none"), paper (a key
 * of PAPERS), roomNames (false leaves the rooms' own names off), asOf (the day it shows) }.
 * Returns { width, height (the page), plan: { x, y, width, height } (where the picture goes),
 * frame: { color, line }, rooms: [{ points, fill (null: an outline only), alpha, stroke, line }],
 * words: [{ text, x (its middle), y (its baseline), size, bold, color, width }] (over the
 * rooms, with white around each letter), swatches: [{ x, y, size, color, alpha (0: an outline
 * only), line }] and texts: [{ text, x (its left), y (its baseline), size, bold, color, width }] }.
 */
function floorScene({ floor, size, offices = [], kinds = null, colorBy = "status", paper = "letter", roomNames = true, asOf = null }) {
  if (!(size?.width > 0 && size?.height > 0)) throw fail(400, "Upload the floor's plan first: the layout is drawn on it.");
  checkChoices(paper, colorBy);
  const drawn = offices.filter((o) => Array.isArray(o.points) && o.points.length >= 3);
  const colors = coloring(drawn, colorBy, kinds, offices);

  const [short, long] = PAPERS[paper].size;
  const margin = short * 0.045;
  const titleSize = short * 0.03;
  const noteSize = Math.max(7, short * 0.0135);
  const headHeight = titleSize * 2.1;
  const swatch = noteSize * 0.95;

  // The key and the notes under the plan, set for a width: so the plan's height is known.
  const notOn = offices.filter((o) => !drawn.includes(o) && (o.holders || []).length)
    .map((o) => `${o.name} (${[...new Set(o.holders.map((a) => a.companyName))].join(", ")})`);
  const foot = (width) => {
    const rows = [[]];
    let x = 0;
    for (const item of colors.key) {
      const label = cut(item.label, REGULAR, noteSize, Math.min(width, noteSize * 34) - swatch - noteSize * 0.45);
      const w = swatch + noteSize * 0.45 + widthOf(label, REGULAR, noteSize) + noteSize * 1.6;
      if (x && x + w - noteSize * 1.6 > width) { rows.push([]); x = 0; }
      rows[rows.length - 1].push({ ...item, label, x });
      x += w;
    }
    const keyRows = colors.key.length ? rows : [];
    let notes = notOn.length ? wrap(`Not drawn on the plan: ${notOn.join("; ")}.`, REGULAR, noteSize, width) : [];
    if (notes.length > 2) notes = [notes[0], cut(`${notes[1]} ${notes[2]}`, REGULAR, noteSize, width)];
    const lines = keyRows.length + notes.length;
    return { keyRows, notes, height: lines ? noteSize * 0.9 + lines * noteSize * 1.5 : 0 };
  };
  const laid = [[short, long], [long, short]].map(([width, height]) => {
    const inner = width - 2 * margin;
    const under = foot(inner);
    const room = height - 2 * margin - headHeight - under.height;
    return { width, height, inner, under, scale: Math.min(inner / size.width, room / size.height) };
  });
  const page = laid[1].scale > laid[0].scale ? laid[1] : laid[0];
  if (!(page.scale > 0)) throw fail(400, "The floor plan can't be fitted on that paper.");
  const W = size.width * page.scale;
  const H = size.height * page.scale;
  const left = margin + (page.inner - W) / 2;
  const top = margin + headHeight;

  const texts = [];
  const say = (text, x, y, at, { bold = false, color = INK } = {}) => texts.push({ text, x, y, size: at, bold, color, width: widthOf(text, bold ? BOLD : REGULAR, at) });

  // Above the plan: the floor, then its site and the day the layout is of.
  say(cut(floor.name, BOLD, titleSize, page.inner), margin, margin + titleSize * 0.82, titleSize, { bold: true });
  const under = [floor.siteName, asOf ? `Tenants as of ${dayWords(asOf)}` : null].filter(Boolean).join("  ·  ");
  say(cut(under, REGULAR, titleSize * 0.5, page.inner), margin, margin + titleSize * 1.55, titleSize * 0.5, { color: SOFT });

  // The rooms: the larger first, so a room inside another is drawn over it.
  const rooms = drawn.map((o) => ({ o, pts: o.points.map(([x, y]) => [x * W, y * H]) }))
    .map((r) => ({ ...r, box: boxOf(r.pts) }))
    .sort((a, b) => (b.box.x1 - b.box.x0) * (b.box.y1 - b.box.y0) - (a.box.x1 - a.box.x0) * (a.box.y1 - a.box.y0));
  const line = short / 900;
  const alpha = colors.tint === "Deep" ? DEEP : TINT;
  const shapes = rooms.map(({ o, pts }) => {
    const color = colors.of(o);
    return { points: pts.map(([x, y]) => [left + x, top + y]), fill: color || null, alpha, stroke: color || colors.bare || "#1e293b", line: color ? line : line * 0.8 };
  });

  // Their words, over every outline: white around each letter keeps them readable on the plan's own lines.
  const sizes = { max: short / 50, min: Math.max(2.4, short / 260) };
  const words = [];
  for (const { o, pts } of rooms) {
    const parts = wordsOf(o, roomNames);
    if (!parts.length) continue;
    const block = placeWords(pts, parts, sizes);
    let y = block.y - block.height / 2;
    for (const l of block.lines) {
      words.push({ text: l.text, x: left + block.x, y: top + y + (l.leading - l.fs) / 2 + l.fs * 0.78, size: l.fs, bold: l.font === BOLD, color: l.color, width: l.width });
      y += l.leading;
    }
  }

  // Under the plan: what the colors mean, and anyone with a room that isn't drawn.
  const swatches = [];
  let y = top + H + noteSize * 1.9;
  for (const row of page.under.keyRows) {
    for (const item of row) {
      const x = margin + item.x;
      swatches.push({ x, y: y - swatch * 0.88, size: swatch, color: item.color, alpha: item.hollow ? 0 : alpha, line });
      say(item.label, x + swatch + noteSize * 0.45, y, noteSize);
    }
    y += noteSize * 1.5;
  }
  for (const note of page.under.notes) {
    say(note, margin, y, noteSize, { color: SOFT });
    y += noteSize * 1.5;
  }

  return { width: page.width, height: page.height, plan: { x: left, y: top, width: W, height: H }, frame: { color: "#94a3b8", line: short / 1800 }, rooms: shapes, words, swatches, texts };
}

/**
 * A floor's layout as a PDF: floorScene's, with `plan` ({ type, data }: the floor's picture)
 * in it as it was uploaded, and `at` (when it is made). Returns the file's bytes.
 */
function buildFloorPdf({ plan, at = Date.now(), ...rest }) {
  if (!plan?.data) throw fail(400, "Upload the floor's plan first: the layout is drawn on it.");
  checkChoices(rest.paper ?? "letter", rest.colorBy ?? "status");
  const image = readImage(plan, "floor plan");
  const scene = floorScene({ ...rest, size: image });
  const { floor } = rest;

  // A PDF's page is measured up from its bottom.
  const Y = (y) => num(scene.height - y);
  const tint = (alpha) => (alpha > (TINT + DEEP) / 2 ? "Deep" : "Tint");
  const out = ["0 g 0 G"];

  // The plan, in a thin frame.
  const p = scene.plan;
  out.push(`q ${num(p.width)} 0 0 ${num(p.height)} ${num(p.x)} ${Y(p.y + p.height)} cm /Plan Do Q`);
  out.push(`q ${rgb(scene.frame.color)} RG ${num(scene.frame.line)} w ${num(p.x)} ${Y(p.y + p.height)} ${num(p.width)} ${num(p.height)} re S Q`);

  for (const r of scene.rooms) {
    const path = `${r.points.map(([x, y], i) => `${num(x)} ${Y(y)} ${i ? "l" : "m"}`).join(" ")} h`;
    if (r.fill) out.push(`q /${tint(r.alpha)} gs ${rgb(r.fill)} rg ${path} f Q`);
    out.push(`q ${rgb(r.stroke)} RG ${num(r.line)} w 1 j ${path} S Q`);
  }
  for (const w of scene.words) {
    const show = `/${w.bold ? "F2" : "F1"} ${num(w.size)} Tf ${num(w.x - w.width / 2)} ${Y(w.y)} Td ${pdfString(codesOf(w.text))} Tj`;
    out.push(`q /Halo gs 1 1 1 RG ${num(w.size * HALO_WIDTH)} w 1 j 1 J 1 Tr BT ${show} ET Q`);
    out.push(`BT ${rgb(w.color)} rg ${show} ET`);
  }
  for (const s of scene.swatches) {
    const box = `${num(s.x)} ${Y(s.y + s.size)} ${num(s.size)} ${num(s.size)} re`;
    if (s.alpha) out.push(`q /${tint(s.alpha)} gs ${rgb(s.color)} rg ${box} f Q`);
    out.push(`q ${rgb(s.color)} RG ${num(s.line)} w ${box} S Q`);
  }
  for (const t of scene.texts) out.push(`BT /${t.bold ? "F2" : "F1"} ${num(t.size)} Tf ${rgb(t.color)} rg ${num(t.x)} ${Y(t.y)} Td ${pdfString(codesOf(t.text))} Tj ET`);

  const pdf = pdfWriter();
  const catalog = pdf.reserve();
  const tree = pdf.reserve();
  const face = (name) => pdf.add(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`);
  const f1 = face(REGULAR);
  const f2 = face(BOLD);
  const mask = image.mask ? pdf.add(`/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ${image.mask.dict}`, image.mask.data) : null;
  const picture = pdf.add(`/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ${image.dict}${mask ? ` /SMask ${mask} 0 R` : ""}`, image.data);
  const contents = pdf.add("", Buffer.from(out.join("\n"), "latin1"));
  const sheet = pdf.add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${num(scene.width)} ${num(scene.height)}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> /XObject << /Plan ${picture} 0 R >> /ExtGState << /Tint << /ca ${TINT} >> /Deep << /ca ${DEEP} >> /Halo << /CA ${HALO} >> >> >> /Contents ${contents} 0 R >>`);
  pdf.set(tree, `<< /Type /Pages /Kids [${sheet} 0 R] /Count 1 >>`);
  pdf.set(catalog, `<< /Type /Catalog /Pages ${tree} 0 R >>`);
  const d = new Date(at);
  const two = (n) => String(n).padStart(2, "0");
  const stamp = `D:${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}Z`;
  const info = pdf.add(`<< /Title ${pdfString(codesOf(`${floor.name}${floor.siteName ? `, ${floor.siteName}` : ""}: layout`))} /Producer (Identity and Visitor Manager) /CreationDate (${stamp}) >>`);
  return pdf.finish(catalog, info);
}

module.exports = { buildFloorPdf, floorScene, placeWords, rectInside, PAPERS, COLOR_BY, HALO, HALO_WIDTH };

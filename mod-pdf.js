/**
 * The paper a MOD goes out as: a Letter-size PDF written here, with no library. It follows the
 * document template staff keep in the tool (mods.js: the heading, the opening and closing
 * lines, the witness clause, who signs for the landlord, a footer, a logo), with the MOD's own
 * wording between, and ends with a signature block for each party.
 *
 * An approved MOD's PDF has form fields where it is signed: a signature field for each party,
 * and the tenant's name, title and date (the landlord's date too), so it can be signed in a PDF
 * reader, or sent through a signing service, which reads those fields. A MOD not yet approved
 * is marked DRAFT and has plain lines instead.
 *
 * The type is one of the faces every PDF reader has (Times or Helvetica), whose letter widths
 * are below so lines can be centred and wrapped; text is in Windows Latin 1, which covers
 * English and Western European names (anything else shows as "?"). The logo is a PNG or JPEG.
 */
const zlib = require("zlib");

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

const PAGE = { width: 612, height: 792, left: 72, right: 72, top: 64, bottom: 76 };
const TEXT_WIDTH = PAGE.width - PAGE.left - PAGE.right;

// Widths of the letters from space to ~ (codes 32 to 126), in thousandths of the type size.
const WIDTHS = {
  "Helvetica": "278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584",
  "Helvetica-Bold": "278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584",
  "Times-Roman": "250 333 408 500 500 833 778 180 333 333 500 564 250 333 250 278 500 500 500 500 500 500 500 500 500 500 278 278 564 564 564 444 921 722 667 667 722 611 556 722 722 333 389 722 611 889 722 722 556 722 667 556 611 722 722 944 722 722 611 333 278 333 469 500 333 444 500 444 500 444 333 500 500 278 278 500 278 778 500 500 500 500 333 389 278 500 500 722 500 500 444 480 200 480 541",
  "Times-Bold": "250 333 555 500 500 1000 833 278 333 333 500 570 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 930 722 667 722 722 667 611 778 778 389 500 778 667 944 722 778 611 778 722 556 667 722 722 1000 722 722 667 333 278 333 581 500 333 500 556 444 556 444 333 500 556 278 333 556 278 833 556 500 556 556 444 389 333 556 500 722 500 500 444 394 220 394 520"
};
for (const name of Object.keys(WIDTHS)) WIDTHS[name] = WIDTHS[name].split(" ").map(Number);
const FACES = { serif: ["Times-Roman", "Times-Bold"], sans: ["Helvetica", "Helvetica-Bold"] };

// The characters of Windows Latin 1 that aren't where Unicode has them (codes 128 to 159).
const CP1252 = { 0x20ac: 128, 0x201a: 130, 0x0192: 131, 0x201e: 132, 0x2026: 133, 0x2020: 134, 0x2021: 135, 0x02c6: 136, 0x2030: 137, 0x0160: 138, 0x2039: 139, 0x0152: 140, 0x017d: 142,
  0x2018: 145, 0x2019: 146, 0x201c: 147, 0x201d: 148, 0x2022: 149, 0x2013: 150, 0x2014: 151, 0x02dc: 152, 0x2122: 153, 0x0161: 154, 0x203a: 155, 0x0153: 156, 0x017e: 158, 0x0178: 159 };
// Widths for the ones a MOD is likely to have; the rest count as an average letter.
const WIDE = { 133: 1000, 145: 278, 146: 278, 147: 444, 148: 444, 149: 350, 150: 500, 151: 1000, 153: 980, 160: 250, 169: 760, 174: 760 };

/** Text as the codes of Windows Latin 1: tabs and line ends are spaces, what it lacks is "?". */
function codesOf(text) {
  const out = [];
  for (const ch of String(text ?? "").normalize("NFC")) {
    const c = ch.codePointAt(0);
    if (c === 9 || c === 10 || c === 13) out.push(32);
    else if (c >= 32 && c <= 126) out.push(c);
    else if (c >= 160 && c <= 255) out.push(c);
    else if (CP1252[c]) out.push(CP1252[c]);
    else if (c >= 32) out.push(63);
  }
  return out;
}

const widthOfCodes = (codes, font, size) => (codes.reduce((n, c) => n + (c <= 126 ? WIDTHS[font][c - 32] : WIDE[c] ?? 556), 0) * size) / 1000;
const widthOf = (text, font, size) => widthOfCodes(codesOf(text), font, size);

/** A PDF string for those codes: in brackets, with the three characters that need it escaped. */
function pdfString(codes) {
  let s = "(";
  for (const c of codes) {
    if (c === 40 || c === 41 || c === 92) s += `\\${String.fromCharCode(c)}`;
    else if (c > 126) s += `\\${c.toString(8).padStart(3, "0")}`;
    else s += String.fromCharCode(c);
  }
  return `${s})`;
}

/** A paragraph as lines no wider than `width`: broken at spaces, a word too long for a line broken where it must be. */
function wrap(text, font, size, width) {
  const lines = [];
  for (const para of String(text ?? "").split(/\r?\n/)) {
    const words = para.split(/[ \t]+/).filter(Boolean);
    let line = "";
    for (let word of words) {
      const tried = line ? `${line} ${word}` : word;
      if (widthOf(tried, font, size) <= width) { line = tried; continue; }
      if (line) lines.push(line);
      while (widthOf(word, font, size) > width) {
        // The most of the word that fits, found by halving: a very long one is measured a few times, not once a letter.
        let cut = 1;
        let most = word.length - 1;
        while (cut < most) {
          const mid = (cut + most + 1) >> 1;
          if (widthOf(word.slice(0, mid), font, size) <= width) cut = mid;
          else most = mid - 1;
        }
        lines.push(word.slice(0, cut));
        word = word.slice(cut);
      }
      line = word;
    }
    lines.push(line);
  }
  return lines;
}

// --- the logo ----------------------------------------------------------------------------------------

/** A JPEG's size and colours, from the frame header among its markers. */
function readJpeg(data, what = "logo") {
  let p = 2;
  while (p + 9 < data.length) {
    if (data[p] !== 0xff) { p += 1; continue; }
    const marker = data[p + 1];
    if (marker === 0xff) { p += 1; continue; }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { p += 2; continue; }
    const length = data.readUInt16BE(p + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const channels = data[p + 9];
      if (![1, 3, 4].includes(channels)) break;
      return { width: data.readUInt16BE(p + 7), height: data.readUInt16BE(p + 5), channels, bits: data[p + 4] };
    }
    p += 2 + length;
  }
  throw fail(400, `The ${what}'s JPEG can't be read: save it again, or use a PNG.`);
}

const MAX_LOGO_PIXELS = 4000 * 4000;

/** A PNG taken apart: its header, palette, transparency and (still compressed) pixels. */
function readPng(data, what = "logo") {
  const out = { idat: [], palette: null, trns: null };
  let p = 8;
  while (p + 12 <= data.length) {
    const length = data.readUInt32BE(p);
    const type = data.toString("latin1", p + 4, p + 8);
    const body = data.subarray(p + 8, p + 8 + length);
    if (type === "IHDR" && body.length < 13) break;
    if (type === "IHDR") Object.assign(out, { width: body.readUInt32BE(0), height: body.readUInt32BE(4), bits: body[8], color: body[9], interlace: body[12] });
    else if (type === "PLTE") out.palette = body;
    else if (type === "tRNS") out.trns = body;
    else if (type === "IDAT") out.idat.push(body);
    else if (type === "IEND") break;
    p += 12 + length;
  }
  // The bit depths PNG allows for each colour type: any other (0 among them) isn't a picture, and
  // working through its pixels would never end.
  const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }[out.color];
  if (!out.width || !out.height || !out.idat.length || !depths || !depths.includes(out.bits)) throw fail(400, `The ${what}'s PNG can't be read: save it again, or use a JPEG.`);
  if (out.interlace) throw fail(400, `The ${what} is an interlaced PNG: save it without interlacing, or as a JPEG.`);
  if (out.width * out.height > MAX_LOGO_PIXELS) throw fail(400, `The ${what} is too large: at most 4,000 pixels each way.`);
  return out;
}

/** A PNG's rows with their filters undone: `stride` bytes a row, `bpp` bytes a pixel (at least 1). */
function unfilter(rows, height, stride, bpp, what = "logo") {
  if (rows.length < height * (stride + 1)) throw fail(400, `The ${what}'s PNG is cut short: save it again.`);
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const type = rows[y * (stride + 1)];
    const at = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const value = rows[y * (stride + 1) + 1 + x];
      const a = x >= bpp ? out[at + x - bpp] : 0;
      const b = y ? out[at - stride + x] : 0;
      const c = y && x >= bpp ? out[at - stride + x - bpp] : 0;
      let add = 0;
      if (type === 1) add = a;
      else if (type === 2) add = b;
      else if (type === 3) add = (a + b) >> 1;
      else if (type === 4) { const pa = Math.abs(b - c); const pb = Math.abs(a - c); const pc = Math.abs(a + b - 2 * c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[at + x] = (value + add) & 255;
    }
  }
  return out;
}

/**
 * A picture as a PDF holds it: { width, height, dict, data, mask }: the image's dictionary
 * entries and its bytes, and for one with transparency a second, grey image of how solid each
 * pixel is ({ dict, data }). Throws for one that can't be used, saying how to save it; `what`
 * is what the picture is called there (a MOD's logo, a floor plan).
 */
function readImage({ type, data }, what = "logo") {
  if (type === "image/jpeg") {
    const j = readJpeg(data, what);
    if (j.width * j.height > MAX_LOGO_PIXELS) throw fail(400, `The ${what} is too large: at most 4,000 pixels each way.`);
    const space = j.channels === 1 ? "/DeviceGray" : j.channels === 3 ? "/DeviceRGB" : "/DeviceCMYK /Decode [1 0 1 0 1 0 1 0]";
    return { width: j.width, height: j.height, dict: `/ColorSpace ${space} /BitsPerComponent ${j.bits} /Filter /DCTDecode`, data, mask: null };
  }
  if (type !== "image/png") throw fail(400, `The ${what} must be a PNG or JPEG image.`);
  const png = readPng(data, what);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[png.color];
  const colors = png.color === 2 || png.color === 6 ? 3 : 1;
  const space = png.color === 3 ? `[/Indexed /DeviceRGB ${Math.max(0, Math.floor((png.palette?.length || 3) / 3) - 1)} <${(png.palette || Buffer.alloc(3)).toString("hex")}>]` : colors === 3 ? "/DeviceRGB" : "/DeviceGray";
  const packed = Buffer.concat(png.idat);
  const hasAlpha = png.color === 4 || png.color === 6;
  if (!hasAlpha && !(png.color === 3 && png.trns)) {
    // Its pixels as they are: a PDF reader undoes PNG's row filters itself.
    return { width: png.width, height: png.height, dict: `/ColorSpace ${space} /BitsPerComponent ${png.bits} /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors ${colors} /BitsPerComponent ${png.bits} /Columns ${png.width} >>`, data: packed, mask: null };
  }
  let rows;
  try {
    rows = zlib.inflateSync(packed, { maxOutputLength: MAX_LOGO_PIXELS * 8 + png.height });
  } catch {
    throw fail(400, `The ${what}'s PNG can't be read: save it again, or use a JPEG.`);
  }
  const stride = Math.ceil((png.width * channels * png.bits) / 8);
  const pixels = unfilter(rows, png.height, stride, Math.max(1, (channels * png.bits) / 8), what);
  const maskDict = (bits) => `/ColorSpace /DeviceGray /BitsPerComponent ${bits} /Filter /FlateDecode`;
  if (png.color === 3) {
    // A palette with see-through entries: the pixels stay, and each one's entry says how solid it is.
    const alpha = Buffer.alloc(png.width * png.height);
    for (let y = 0; y < png.height; y += 1) {
      for (let x = 0; x < png.width; x += 1) {
        const bit = x * png.bits;
        const index = (pixels[y * stride + (bit >> 3)] >> (8 - png.bits - (bit & 7))) & ((1 << png.bits) - 1);
        alpha[y * png.width + x] = index < png.trns.length ? png.trns[index] : 255;
      }
    }
    return { width: png.width, height: png.height, dict: `/ColorSpace ${space} /BitsPerComponent ${png.bits} /Filter /FlateDecode`, data: zlib.deflateSync(pixels), mask: { dict: maskDict(8), data: zlib.deflateSync(alpha) } };
  }
  // Grey or colour with how solid each pixel is alongside: the two are parted.
  const bytes = png.bits / 8;
  const color = Buffer.alloc(png.width * png.height * colors * bytes);
  const alpha = Buffer.alloc(png.width * png.height * bytes);
  const step = channels * bytes;
  for (let i = 0, c = 0, a = 0; i + step <= pixels.length; i += step) {
    pixels.copy(color, c, i, i + colors * bytes);
    pixels.copy(alpha, a, i + colors * bytes, i + step);
    c += colors * bytes;
    a += bytes;
  }
  // Solid all over (as a browser saves a plan): nothing to see through, so no second image.
  const solid = alpha.every((b) => b === 255);
  return { width: png.width, height: png.height, dict: `/ColorSpace ${space} /BitsPerComponent ${png.bits} /Filter /FlateDecode`, data: zlib.deflateSync(color), mask: solid ? null : { dict: maskDict(png.bits), data: zlib.deflateSync(alpha) } };
}

const readLogo = (file) => readImage(file, "logo");

// --- the document template -------------------------------------------------------------------------

const LIST_STYLES = ["numbers", "bullets", "plain"];
const ALIGNS = ["left", "center", "right"];
const DOCUMENT_PLACES = ["number", "agreement", "landlord", "tenant", "lease"];
const DEFAULT_DOCUMENT = {
  landlord: "",
  agreement: "Lease Agreement",
  heading: "MODIFICATION {number}\nTO\n{agreement}\nBETWEEN\n{landlord}\nAND\n{tenant}",
  opening: "The purpose of this modification is to:",
  listStyle: "numbers",
  closing: "All other terms and conditions will remain the same.",
  witness: "IN WITNESS WHEREOF, the parties have executed Modification {number} as of the date of the last signature below.",
  signerName: "",
  signerTitle: "",
  footer: "",
  typeface: "serif",
  fontSize: 11,
  logoAlign: "center"
};

/** Wording with the document's places filled in: {number}, {agreement}, {landlord}, {tenant}, {lease}. */
function fillDocument(wording, values) {
  return String(wording || "").replace(/\{([^{}]{1,40})\}/g, (whole, name) => {
    const key = name.trim().toLowerCase();
    return DOCUMENT_PLACES.includes(key) ? String(values[key] ?? "") : whole;
  });
}

// --- the PDF ----------------------------------------------------------------------------------------

/** The file being written: numbered objects, some with a stream, and where each starts. */
function pdfWriter() {
  const objects = [];
  const reserve = () => objects.push(null);
  const set = (n, dict, stream = null) => { objects[n - 1] = { dict, stream }; return n; };
  const add = (dict, stream = null) => set(reserve(), dict, stream);
  function finish(root, info) {
    const parts = [Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1")];
    const offsets = [];
    let at = parts[0].length;
    objects.forEach((o, i) => {
      offsets.push(at);
      const head = o.stream ? `${i + 1} 0 obj\n<< ${o.dict} /Length ${o.stream.length} >>\nstream\n` : `${i + 1} 0 obj\n${o.dict}\nendobj\n`;
      const piece = o.stream ? Buffer.concat([Buffer.from(head, "latin1"), o.stream, Buffer.from("\nendstream\nendobj\n", "latin1")]) : Buffer.from(head, "latin1");
      parts.push(piece);
      at += piece.length;
    });
    const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root ${root} 0 R /Info ${info} 0 R >>\nstartxref\n${at}\n%%EOF\n`;
    parts.push(Buffer.from(xref, "latin1"));
    return Buffer.concat(parts);
  }
  return { reserve, set, add, finish };
}

const num = (n) => String(Math.round(n * 100) / 100);

/**
 * A MOD as a PDF. { document (the template), logo ({ type, data } or null), number, tenant,
 * lease (its reference), language (the MOD's lines, in order), draft, at (when it is made) }.
 * Returns the file's bytes.
 */
function buildModPdf({ document = {}, logo = null, number, tenant, lease = "", language = [], draft = false, at = Date.now() }) {
  const doc = { ...DEFAULT_DOCUMENT, ...document };
  const [regular, bold] = FACES[doc.typeface] || FACES.serif;
  const size = Math.min(13, Math.max(9, Number(doc.fontSize) || 11));
  const leading = size * 1.32;
  const values = { number, agreement: doc.agreement, landlord: doc.landlord || "Landlord", tenant, lease };
  const said = (wording) => fillDocument(wording, values).trim();
  const image = logo ? readLogo(logo) : null;

  // What goes on the pages, top to bottom: pieces of a height, each drawn at the place it is given.
  const pieces = [];
  const gap = (height) => pieces.push({ height, gap: true });
  const lines = (text, { font = regular, fontSize = size, align = "left", indent = 0, lead = null, spacing = leading } = {}) => {
    const width = TEXT_WIDTH - indent;
    wrap(text, font, fontSize, width).forEach((line, i) => {
      pieces.push({ height: spacing * (fontSize / size), draw: (out, y) => {
        const codes = codesOf(line);
        const w = widthOfCodes(codes, font, fontSize);
        const x = PAGE.left + indent + (align === "center" ? (width - w) / 2 : align === "right" ? width - w : 0);
        if (lead && i === 0) out.push(`BT /${regular === font ? "F1" : "F2"} ${num(fontSize)} Tf ${num(PAGE.left)} ${num(y - fontSize)} Td ${pdfString(codesOf(lead))} Tj ET`);
        out.push(`BT /${font === regular ? "F1" : "F2"} ${num(fontSize)} Tf ${num(x)} ${num(y - fontSize)} Td ${pdfString(codes)} Tj ET`);
      } });
    });
  };

  if (image) {
    const scale = Math.min(216 / image.width, 60 / image.height, 1);
    const w = image.width * scale;
    const h = image.height * scale;
    const x = doc.logoAlign === "left" ? PAGE.left : doc.logoAlign === "right" ? PAGE.width - PAGE.right - w : (PAGE.width - w) / 2;
    pieces.push({ height: h, draw: (out, y) => out.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(y - h)} cm /Logo Do Q`) });
    gap(22);
  }
  for (const line of said(doc.heading).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) lines(line, { font: bold, fontSize: size + 1, align: "center", spacing: leading * 1.12 });
  gap(leading * 1.4);
  if (said(doc.opening)) { lines(said(doc.opening)); gap(leading * 0.6); }
  const style = LIST_STYLES.includes(doc.listStyle) ? doc.listStyle : "numbers";
  language.map((s) => String(s ?? "").trim()).filter(Boolean).forEach((text, i) => {
    if (style === "plain") lines(text);
    else lines(text, { indent: 24, lead: style === "numbers" ? `${i + 1}.` : "•" });
    gap(leading * 0.55);
  });
  gap(leading * 0.5);
  if (said(doc.closing)) { lines(said(doc.closing)); gap(leading); }
  if (said(doc.witness)) { lines(said(doc.witness)); gap(leading); }

  // The signature block: the landlord on the left, the tenant on the right, kept together on a page.
  const fields = [];
  const column = (TEXT_WIDTH - 36) / 2;
  const row = 26;
  const label = 38;
  const names = [wrap(values.landlord, bold, size, column), wrap(tenant, bold, size, column)];
  const nameHeight = Math.max(names[0].length, names[1].length) * leading;
  const blockHeight = nameHeight + 40 + row * 3 + 6;
  pieces.push({ height: blockHeight, together: true, draw: (out, y, page) => {
    [0, 1].forEach((side) => {
      const x = PAGE.left + side * (column + 36);
      const party = side === 0 ? "Landlord" : "Tenant";
      names[side].forEach((line, i) => out.push(`BT /F2 ${num(size)} Tf ${num(x)} ${num(y - size - i * leading)} Td ${pdfString(codesOf(line))} Tj ET`));
      let base = y - nameHeight - 34;
      const printed = side === 0 ? { Name: doc.signerName, Title: doc.signerTitle } : {};
      for (const what of ["By", "Name", "Title", "Date"]) {
        out.push(`BT /F1 ${num(size)} Tf ${num(x)} ${num(base)} Td ${pdfString(codesOf(`${what}:`))} Tj ET`);
        out.push(`${num(x + label)} ${num(base - 2)} m ${num(x + column)} ${num(base - 2)} l S`);
        const rect = [x + label, base - 1, x + column, base + (what === "By" ? 30 : 15)];
        if (printed[what]) out.push(`BT /F1 ${num(size)} Tf ${num(x + label + 3)} ${num(base + 1)} Td ${pdfString(codesOf(printed[what]))} Tj ET`);
        else if (!draft) fields.push({ page, rect, name: `${party} ${what === "By" ? "signature" : what.toLowerCase()}`, signature: what === "By" });
        base -= row;
      }
    });
  } });

  // Onto pages: a piece that doesn't fit starts the next one (a gap is dropped at the top of a page).
  const pages = [[]];
  let y = PAGE.height - PAGE.top;
  for (const piece of pieces) {
    if (y - piece.height < PAGE.bottom && pages[pages.length - 1].length) {
      pages.push([]);
      y = PAGE.height - PAGE.top;
    }
    if (piece.gap) { if (pages[pages.length - 1].length) y -= piece.height; continue; }
    pages[pages.length - 1].push({ piece, y });
    y -= piece.height;
  }

  const pdf = pdfWriter();
  const catalog = pdf.reserve();
  const tree = pdf.reserve();
  const face = (name) => pdf.add(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`);
  const f1 = face(regular);
  const f2 = face(bold);
  const helv = regular === "Helvetica" ? f1 : face("Helvetica");
  let logoRef = null;
  if (image) {
    const maskRef = image.mask ? pdf.add(`/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ${image.mask.dict}`, image.mask.data) : null;
    logoRef = pdf.add(`/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ${image.dict}${maskRef ? ` /SMask ${maskRef} 0 R` : ""}`, image.data);
  }
  const footer = said(doc.footer) ? wrap(said(doc.footer), regular, 8.5, TEXT_WIDTH).slice(0, 3) : [];
  const pageRefs = pages.map(() => pdf.reserve());
  const contents = pages.map((placed, index) => {
    const out = ["0 g 0 G 0.6 w"];
    if (draft) out.push(`q 0.88 g BT /F2 110 Tf 0.7071 0.7071 -0.7071 0.7071 ${num(PAGE.width / 2 - 120)} ${num(PAGE.height / 2 - 190)} Tm (DRAFT) Tj ET Q`);
    for (const { piece, y: top } of placed) piece.draw(out, top, index);
    footer.forEach((line, i) => {
      const codes = codesOf(line);
      out.push(`BT /F1 8.5 Tf ${num(PAGE.left + (TEXT_WIDTH - widthOfCodes(codes, regular, 8.5)) / 2)} ${num(36 + (footer.length - 1 - i) * 11)} Td ${pdfString(codes)} Tj ET`);
    });
    if (pages.length > 1) {
      const codes = codesOf(`Page ${index + 1} of ${pages.length}`);
      out.push(`BT /F1 8.5 Tf ${num(PAGE.width - PAGE.right - widthOfCodes(codes, regular, 8.5))} 22 Td ${pdfString(codes)} Tj ET`);
    }
    return pdf.add("", Buffer.from(out.join("\n"), "latin1"));
  });

  // Where it is signed and filled in: each a form field, with its box on the page.
  const annots = pages.map(() => []);
  const fieldRefs = fields.map((f) => {
    const shared = `/Type /Annot /Subtype /Widget /Rect [${f.rect.map(num).join(" ")}] /F 4 /P ${pageRefs[f.page]} 0 R /T ${pdfString(codesOf(f.name))} /TU ${pdfString(codesOf(f.name))}`;
    let ref;
    if (f.signature) ref = pdf.add(`<< ${shared} /FT /Sig >>`);
    else {
      const look = pdf.add(`/Type /XObject /Subtype /Form /BBox [0 0 ${num(f.rect[2] - f.rect[0])} ${num(f.rect[3] - f.rect[1])}] /Resources << /Font << /Helv ${helv} 0 R >> >>`, Buffer.from("/Tx BMC EMC", "latin1"));
      ref = pdf.add(`<< ${shared} /FT /Tx /Ff 0 /DA (/Helv 10 Tf 0 g) /AP << /N ${look} 0 R >> >>`);
    }
    annots[f.page].push(`${ref} 0 R`);
    return ref;
  });
  pageRefs.forEach((ref, index) => {
    pdf.set(ref, `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >>${logoRef ? ` /XObject << /Logo ${logoRef} 0 R >>` : ""} >> /Contents ${contents[index]} 0 R${annots[index].length ? ` /Annots [${annots[index].join(" ")}]` : ""} >>`);
  });
  pdf.set(tree, `<< /Type /Pages /Kids [${pageRefs.map((r) => `${r} 0 R`).join(" ")}] /Count ${pageRefs.length} >>`);
  const form = fieldRefs.length ? ` /AcroForm << /Fields [${fieldRefs.map((r) => `${r} 0 R`).join(" ")}] /NeedAppearances true /DA (/Helv 10 Tf 0 g) /DR << /Font << /Helv ${helv} 0 R >> >> >>` : "";
  pdf.set(catalog, `<< /Type /Catalog /Pages ${tree} 0 R${form} >>`);
  const d = new Date(at);
  const two = (n) => String(n).padStart(2, "0");
  const stamp = `D:${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}Z`;
  const info = pdf.add(`<< /Title ${pdfString(codesOf(`Modification ${number}, ${tenant}`))} /Producer (Identity and Visitor Manager) /CreationDate (${stamp}) >>`);
  return pdf.finish(catalog, info);
}

module.exports = { buildModPdf, readLogo, readImage, fillDocument, wrap, widthOf, widthOfCodes, codesOf, pdfString, pdfWriter, num, DEFAULT_DOCUMENT, DOCUMENT_PLACES, LIST_STYLES, ALIGNS, FACES };

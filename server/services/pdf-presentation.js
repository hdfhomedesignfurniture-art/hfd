/* Minimal branded PDF writer for HFD AI design presentations.
 *
 * The project intentionally keeps its dependency surface small, so this module
 * writes a standards-compliant PDF directly instead of pulling in a large PDF
 * toolkit. Images are converted to JPEG with sharp (already an optional
 * dependency for HEIC support) and embedded as DCTDecode XObjects.
 */
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 48;
const CONTENT_W = PAGE_W - MARGIN * 2;

const COLOURS = {
  paper: [0.984, 0.976, 0.961],
  ink: [0.157, 0.165, 0.145],
  muted: [0.435, 0.427, 0.404],
  bronze: [0.541, 0.475, 0.373],
  sand: [0.945, 0.929, 0.902],
  line: [0.878, 0.863, 0.835],
  white: [1, 1, 1]
};

function asciiText(value) {
  return String(value ?? "")
    .replace(/\u2014|\u2013/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2026/g, "...")
    .replace(/\u00b7|\u2022/g, "-")
    .replace(/\u00d7/g, "x")
    .replace(/\u00a9/g, "(c)")
    .replace(/\u2192|\u2197/g, "->")
    .replace(/[^\x20-\x7e\xa0-\xff]/g, "");
}

function escapePdf(value) {
  return asciiText(value).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function measure(text, size, bold = false) {
  return asciiText(text).length * size * (bold ? 0.53 : 0.5);
}

function wrapText(text, size, width, bold = false) {
  const words = asciiText(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate, size, bold) <= width || !line) line = candidate;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

async function prepareJpeg(buffer, maxWidth = 1600) {
  if (!buffer || !buffer.length) return null;
  try {
    const sharp = require("sharp");
    const output = await sharp(buffer)
      .rotate()
      .resize({ width: maxWidth, height: maxWidth, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#fbfaf7" })
      .jpeg({ quality: 84, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    return { buffer: output.data, width: output.info.width, height: output.info.height };
  } catch {
    return null;
  }
}

class PdfDocument {
  constructor() {
    this.pages = [];
    this.images = [];
    this.current = null;
    this.y = MARGIN;
  }
  addPage() {
    this.current = [];
    this.pages.push(this.current);
    this.y = MARGIN;
    this.rect(0, 0, PAGE_W, PAGE_H, COLOURS.paper);
  }
  ensure(height) {
    if (!this.current) this.addPage();
    if (this.y + height > PAGE_H - MARGIN) this.addPage();
  }
  op(value) { this.current.push(value); }
  rect(x, yTop, width, height, colour) {
    this.op(`${colour[0]} ${colour[1]} ${colour[2]} rg`);
    this.op(`${x.toFixed(2)} ${(PAGE_H - yTop - height).toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)} re f`);
  }
  rule(yTop, colour = COLOURS.line, width = CONTENT_W, x = MARGIN) {
    this.op(`${colour[0]} ${colour[1]} ${colour[2]} rg`);
    this.op(`${x.toFixed(2)} ${(PAGE_H - yTop).toFixed(2)} ${width.toFixed(2)} 0.7 re f`);
  }
  text(value, options = {}) {
    const size = options.size || 11;
    const bold = Boolean(options.bold);
    const font = bold ? "/F2" : "/F1";
    const colour = options.colour || COLOURS.ink;
    const width = options.width || CONTENT_W;
    const x = options.x ?? MARGIN;
    const leading = options.leading || size * 1.35;
    const lines = options.singleLine ? [asciiText(value)] : wrapText(value, size, width, bold);
    this.ensure(lines.length * leading);
    for (const line of lines) {
      this.op(`BT ${font} ${size} Tf ${colour[0]} ${colour[1]} ${colour[2]} rg 1 0 0 1 ${x.toFixed(2)} ${(PAGE_H - this.y - size).toFixed(2)} Tm (${escapePdf(line)}) Tj ET`);
      this.y += leading;
    }
    if (options.gap) this.y += options.gap;
  }
  addImage(prepared, options = {}) {
    if (!prepared) return 0;
    const name = `Im${this.images.length + 1}`;
    this.images.push({ name, ...prepared });
    const maxWidth = options.maxWidth || CONTENT_W;
    const maxHeight = options.maxHeight || 260;
    const scale = Math.min(maxWidth / prepared.width, maxHeight / prepared.height);
    const width = prepared.width * scale;
    const height = prepared.height * scale;
    const x = options.x ?? MARGIN + (maxWidth - width) / 2;
    this.ensure(height + (options.caption ? 24 : 8));
    const top = this.y;
    if (options.background) this.rect(x - 4, top - 4, width + 8, height + 8, options.background);
    this.op(`q ${width.toFixed(2)} 0 0 ${height.toFixed(2)} ${x.toFixed(2)} ${(PAGE_H - top - height).toFixed(2)} cm /${name} Do Q`);
    this.y += height + 6;
    if (options.caption) {
      this.text(options.caption, {
        size: 9, colour: options.captionColour || COLOURS.muted,
        x, width: maxWidth, singleLine: true, gap: 6
      });
    }
    return height;
  }
}

/**
 * Build the presentation PDF.
 * @param {object} input
 * @param {string} input.title
 * @param {object} [input.meta] { style, palette, roomType, date }
 * @param {{buffer:Buffer}|null} [input.after]
 * @param {{buffer:Buffer}|null} [input.before]
 * @param {Array<{label:string,note?:string,buffer:Buffer}>} [input.views]
 * @param {Array<{name:string,color?:string,price?:number|string,link?:string,image?:{buffer:Buffer}|null}>} [input.products]
 * @param {string} [input.disclaimer]
 */
async function buildPresentationPdf(input = {}) {
  const doc = new PdfDocument();
  const [after, before, ...viewImages] = await Promise.all([
    prepareJpeg(input.after?.buffer, 1600),
    prepareJpeg(input.before?.buffer, 1400),
    ...(Array.isArray(input.views) ? input.views.map(view => prepareJpeg(view.buffer, 1100)) : [])
  ]);
  const productImages = await Promise.all((input.products || []).map(product => prepareJpeg(product.image?.buffer, 500)));

  const meta = input.meta || {};
  const date = meta.date || new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "long", year: "numeric" });

  /* Cover ---------------------------------------------------------------- */
  doc.addPage();
  doc.rect(0, 0, PAGE_W, 10, COLOURS.bronze);
  doc.y = 64;
  doc.text("HFD", { size: 20, bold: true, colour: COLOURS.ink, singleLine: true, gap: 2 });
  doc.text("HOME FURNITURE DESIGNS", { size: 8, colour: COLOURS.bronze, singleLine: true, gap: 34 });
  doc.text("AI CREATIVE STUDIO", { size: 9, bold: true, colour: COLOURS.bronze, singleLine: true, gap: 16 });
  doc.text(input.title || "Room Design Presentation", { size: 28, bold: true, gap: 10, width: CONTENT_W });
  if (input.subtitle) doc.text(input.subtitle, { size: 12, colour: COLOURS.muted, gap: 10 });

  const metaPairs = [
    meta.roomType ? `Room: ${meta.roomType}` : "",
    meta.style ? `Style: ${meta.style}` : "",
    meta.palette ? `Palette: ${meta.palette}` : "",
    `Date: ${date}`
  ].filter(Boolean);
  doc.text(metaPairs.join("   |   "), { size: 9.5, colour: COLOURS.muted, gap: 16 });

  if (after) {
    doc.addImage(after, { maxHeight: 330, background: COLOURS.white, caption: "AI-generated final concept" });
  } else {
    doc.rect(MARGIN, doc.y, CONTENT_W, 120, COLOURS.sand);
    doc.y += 50;
    doc.text("No final image was attached to this presentation.", { size: 10, colour: COLOURS.muted });
    doc.y += 60;
  }
  doc.y = PAGE_H - MARGIN - 66;
  doc.rule(doc.y, COLOURS.line);
  doc.y += 10;
  doc.text("AI-generated concept. Actual products, colours, dimensions and availability may vary. " +
    "Review with the HFD team before purchase.", { size: 8, colour: COLOURS.muted, gap: 2 });

  /* Before / after ------------------------------------------------------- */
  if (before || after) {
    doc.addPage();
    doc.y = MARGIN + 8;
    doc.text("Before & After", { size: 20, bold: true, gap: 4 });
    doc.text("A visual comparison of the supplied room and the AI-generated direction.", { size: 10, colour: COLOURS.muted, gap: 16 });
    if (before) doc.addImage(before, { maxHeight: 300, background: COLOURS.white, caption: "Original room photograph" });
    if (after) doc.addImage(after, { maxHeight: 300, background: COLOURS.white, caption: "AI-generated HFD concept" });
  }

  /* Views ---------------------------------------------------------------- */
  if (viewImages.length) {
    doc.addPage();
    doc.y = MARGIN + 8;
    doc.text("Design Views", { size: 20, bold: true, gap: 4 });
    doc.text("Gallery views generated for this concept. Views created from a single 2D photograph are AI approximations, not a real 360 scan.", {
      size: 9.5, colour: COLOURS.muted, gap: 16
    });
    const gap = 14;
    const tileWidth = (CONTENT_W - gap) / 2;
    const tileHeight = 152;
    for (let index = 0; index < viewImages.length; index += 1) {
      const prepared = viewImages[index];
      if (!prepared) continue;
      if (index % 2 === 0) {
        doc.ensure(tileHeight + 34);
        doc.viewRowTop = doc.y;
      }
      const view = input.views[index] || {};
      const x = index % 2 === 0 ? MARGIN : MARGIN + tileWidth + gap;
      doc.y = doc.viewRowTop;
      doc.addImage(prepared, {
        maxWidth: tileWidth, maxHeight: tileHeight, x,
        background: COLOURS.white,
        caption: `${view.label || `View ${index + 1}`}${view.note ? ` - ${view.note}` : ""}`
      });
      if (index % 2 === 1 || index === viewImages.length - 1) {
        doc.y = (doc.viewRowTop || doc.y) + tileHeight + 26;
      }
    }
  }

  /* Products ------------------------------------------------------------- */
  if (Array.isArray(input.products) && input.products.length) {
    doc.addPage();
    doc.y = MARGIN + 8;
    doc.text("Products Used in This Design", { size: 20, bold: true, gap: 4 });
    doc.text("Real HFD catalogue pieces referenced for this concept. Product details remain subject to stock and availability.", {
      size: 9.5, colour: COLOURS.muted, gap: 16
    });
    for (let index = 0; index < input.products.length; index += 1) {
      const product = input.products[index] || {};
      const image = productImages[index];
      const rowHeight = 74;
      doc.ensure(rowHeight + 10);
      const top = doc.y;
      doc.rect(MARGIN, top, CONTENT_W, rowHeight, COLOURS.white);
      if (image) {
        const scale = Math.min(58 / image.width, 58 / image.height);
        const w = image.width * scale, h = image.height * scale;
        const name = `PIm${doc.images.length + 1}`;
        doc.images.push({ name, ...image });
        doc.op(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${(MARGIN + 8).toFixed(2)} ${(PAGE_H - top - 8 - h).toFixed(2)} cm /${name} Do Q`);
      }
      const textX = MARGIN + 78;
      doc.y = top + 12;
      doc.text(product.name || "HFD product", { size: 11, bold: true, x: textX, width: CONTENT_W - 90, singleLine: true, gap: 2 });
      const line = [
        product.color ? `Colour: ${product.color}` : "",
        product.price !== undefined && product.price !== null ? `EGP ${Number(product.price || 0).toLocaleString("en-US")}` : ""
      ].filter(Boolean).join("   |   ");
      if (line) doc.text(line, { size: 9, colour: COLOURS.muted, x: textX, width: CONTENT_W - 90, singleLine: true, gap: 2 });
      if (product.link) doc.text(product.link, { size: 7.5, colour: COLOURS.bronze, x: textX, width: CONTENT_W - 90, singleLine: true });
      doc.y = top + rowHeight + 8;
    }
  }

  /* Notes ---------------------------------------------------------------- */
  doc.addPage();
  doc.y = MARGIN + 8;
  doc.text("About This Concept", { size: 20, bold: true, gap: 14 });
  const notes = [
    "This presentation is a visual concept generated with artificial intelligence using the photographs and HFD catalogue references supplied by the customer or HFD team.",
    "Furniture proportions, colours, materials and room finishes shown in the concept are illustrative. Actual HFD products may differ in shade, texture and scale.",
    "Extra angles generated from a single 2D photograph are AI approximations. They are not a real 360 scan and must not be treated as a specification.",
    "Product names, colours and prices are taken from the live HFD catalogue at the time of creation. Availability, delivery and final pricing must be confirmed with HFD.",
    "AI-generated previews are for inspiration and internal review. Official marketing use requires administrator approval."
  ];
  for (const note of notes) {
    doc.text(`- ${note}`, { size: 10, colour: COLOURS.ink, gap: 8 });
  }
  doc.y = PAGE_H - MARGIN - 26;
  doc.rule(doc.y, COLOURS.line);
  doc.y += 8;
  doc.text(`HFD Home Furniture Designs  |  ${date}  |  hfd home furniture designs`, { size: 8, colour: COLOURS.muted, singleLine: true });

  return assemblePdf(doc);
}

function assemblePdf(doc) {
  const imageObjects = doc.images.map((image, index) => ({ id: 5 + index, image }));
  const pagesStart = 5 + imageObjects.length;
  const objects = new Map();
  objects.set(1, "<< /Type /Catalog /Pages 2 0 R >>");
  objects.set(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  objects.set(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  imageObjects.forEach(({ id, image }) => {
    const header = `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.buffer.length} >>\nstream\n`;
    objects.set(id, { header, stream: image.buffer, footer: "\nendstream" });
  });
  const kids = [];
  doc.pages.forEach((ops, index) => {
    const contentId = pagesStart + index * 2;
    const pageId = contentId + 1;
    const content = Buffer.from(ops.join("\n"), "latin1");
    objects.set(contentId, { header: `<< /Length ${content.length} >>\nstream\n`, stream: content, footer: "\nendstream" });
    objects.set(pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << ${imageObjects.map(image => `/${image.image.name} ${image.id} 0 R`).join(" ")} >> >> /Contents ${contentId} 0 R >>`);
    kids.push(`${pageId} 0 R`);
  });
  objects.set(2, `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`);

  const maxId = Math.max(...objects.keys());
  const chunks = [Buffer.from("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n", "latin1")];
  const offsets = new Array(maxId + 1).fill(0);
  let length = chunks[0].length;
  for (let id = 1; id <= maxId; id += 1) {
    const object = objects.get(id);
    if (object === undefined) continue;
    offsets[id] = length;
    chunks.push(Buffer.from(`${id} 0 obj\n`, "latin1"));
    if (Buffer.isBuffer(object)) {
      chunks.push(object);
    } else if (typeof object === "string") {
      chunks.push(Buffer.from(object, "latin1"));
    } else {
      chunks.push(Buffer.from(object.header, "latin1"));
      chunks.push(object.stream);
      chunks.push(Buffer.from(object.footer, "latin1"));
    }
    chunks.push(Buffer.from("\nendobj\n", "latin1"));
    length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  }
  const xrefStart = length;
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= maxId; id += 1) {
    xref += `${String(offsets[id] || 0).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, "latin1"));
  return Buffer.concat(chunks);
}

module.exports = { buildPresentationPdf, PAGE_W, PAGE_H, MARGIN };

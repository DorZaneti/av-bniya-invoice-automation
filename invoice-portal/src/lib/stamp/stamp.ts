/**
 * "Approved for payment" stamp (spec §5 bonus).
 * Takes the original invoice (PDF or image) and returns a PDF with an approval stamp on the first page.
 * The original file is never modified – the stamped copy goes to its own monday column.
 */
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { HEBREW_FONT_WOFF, LATIN_FONT_WOFF } from "./fonts";

export interface StampLine {
  text: string;
  size: number;
  color?: "green" | "dark" | "grey";
}

const COLORS = { green: rgb(0.13, 0.45, 0.2), dark: rgb(0.12, 0.14, 0.18), grey: rgb(0.4, 0.42, 0.46) };
const isHebrew = (ch: string) => /[֐-׿]/.test(ch);

type Piece = { text: string; font: PDFFont };

/**
 * Minimal right-to-left layout, enough for stamp lines: Hebrew words are placed in visual (right-to-left) order,
 * Latin/number runs ("09/12/2026 10:03", "dor@x.com") keep their order, and the run sequence is
 * reversed because the paragraph direction is RTL. Each character is drawn with the font that has it.
 */
export function visualPieces(text: string, he: PDFFont, latin: PDFFont): Piece[] {
  // strong RTL (Hebrew), strong LTR (latin words, numbers, dates, emails – inner punctuation kept), or neutral
  const tokens = text.match(/[\u0590-\u05FF]+|[A-Za-z0-9](?:[A-Za-z0-9./:@+_-]*[A-Za-z0-9])?|\s+|./g) ?? [];
  const strong = tokens.map((t) => (isHebrew(t[0]) ? "rtl" : /^[A-Za-z0-9]/.test(t) ? "ltr" : null));
  // a neutral (space, colon, quote…) joins the LTR run only when LTR text is on both sides of it; otherwise RTL
  const near = (i: number, step: number) => { for (let j = i + step; j >= 0 && j < tokens.length; j += step) if (strong[j]) return strong[j]; return null; };
  const runs: { text: string; rtl: boolean }[] = [];
  tokens.forEach((t, i) => {
    const rtl = strong[i] ? strong[i] === "rtl" : !(near(i, -1) === "ltr" && near(i, 1) === "ltr");
    const last = runs.at(-1);
    if (last && last.rtl === rtl) last.text += t;
    else runs.push({ text: t, rtl });
  });
  // RTL runs: reverse the word order only – fontkit (inside pdf-lib) already lays out the letters of a
  // Hebrew word right-to-left, so reversing the letters here would mirror them back.
  const visual = runs.reverse().map((r) => (r.rtl ? (r.text.match(/[\u0590-\u05FF]+|[^\u0590-\u05FF]/g) ?? []).reverse().join("") : r.text));
  const pieces: Piece[] = [];
  for (const chunk of visual) {
    for (const ch of chunk) {
      const font = isHebrew(ch) ? he : latin;
      const last = pieces.at(-1);
      if (last && last.font === font) last.text += ch;
      else pieces.push({ text: ch, font });
    }
  }
  return pieces;
}

function lineWidth(pieces: Piece[], size: number) {
  return pieces.reduce((w, p) => w + p.font.widthOfTextAtSize(p.text, size), 0);
}

function drawStamp(page: PDFPage, lines: StampLine[], he: PDFFont, latin: PDFFont) {
  const { width, height } = page.getSize();
  const pad = 10;
  const gap = 4;
  const laid = lines.map((l) => ({ ...l, pieces: visualPieces(l.text, he, latin) }));
  const boxW = Math.max(...laid.map((l) => lineWidth(l.pieces, l.size))) + pad * 2;
  const boxH = laid.reduce((h, l) => h + l.size + gap, 0) - gap + pad * 2;
  const margin = Math.min(width, height) * 0.04;
  const x0 = margin; // top-left corner: Hebrew invoices put the supplier header on the right
  const y0 = height - margin - boxH;

  page.drawRectangle({
    x: x0, y: y0, width: boxW, height: boxH,
    color: rgb(1, 1, 1), opacity: 0.92,
    borderColor: COLORS.green, borderWidth: 2, borderOpacity: 1,
  });
  let y = y0 + boxH - pad;
  for (const l of laid) {
    y -= l.size;
    let x = x0 + boxW - pad - lineWidth(l.pieces, l.size); // right-aligned
    for (const p of l.pieces) {
      page.drawText(p.text, { x, y: y + l.size * 0.18, size: l.size, font: p.font, color: COLORS[l.color ?? "dark"] });
      x += p.font.widthOfTextAtSize(p.text, l.size);
    }
    y -= gap;
  }
}

export async function stampDocument(file: Uint8Array, mimeType: string, lines: StampLine[]): Promise<Uint8Array> {
  let pdf: PDFDocument;
  if (mimeType === "application/pdf") {
    pdf = await PDFDocument.load(file, { ignoreEncryption: true });
  } else if (mimeType === "image/jpeg" || mimeType === "image/png") {
    pdf = await PDFDocument.create();
    const img = mimeType === "image/png" ? await pdf.embedPng(file) : await pdf.embedJpg(file);
    const pageW = 595; // A4 width in points; keep the image's aspect ratio
    const page = pdf.addPage([pageW, (img.height / img.width) * pageW]);
    page.drawImage(img, { x: 0, y: 0, width: pageW, height: (img.height / img.width) * pageW });
  } else {
    throw new Error(`לא ניתן להחתים קובץ מסוג ${mimeType}`);
  }
  pdf.registerFontkit(fontkit);
  const he = await pdf.embedFont(Buffer.from(HEBREW_FONT_WOFF, "base64"), { subset: true });
  const latin = await pdf.embedFont(Buffer.from(LATIN_FONT_WOFF, "base64"), { subset: true });
  const first = pdf.getPage(0);
  drawStamp(first, lines, he, latin);
  return pdf.save();
}

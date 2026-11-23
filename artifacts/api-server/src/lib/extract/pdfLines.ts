import { getDocumentProxy } from "unpdf";

// One line of text on a page, with where it sits and how big its letters are.
export interface Line {
  page: number; // 1-based
  x: number; // left edge
  xEnd: number; // right edge
  y: number; // distance of the baseline from the top of the page
  size: number; // font size of most of the line
  font: string; // font of most of the line (an id that is stable inside one PDF)
  text: string;
  pageWidth: number;
  pageHeight: number;
}

export class PdfUnreadableError extends Error {}
export class PdfTooLongError extends Error {}

export const MAX_PAGES = 400;

interface Piece {
  str: string;
  x: number;
  y: number;
  width: number;
  size: number;
  font: string;
  eol: boolean;
}

interface OpenLine {
  pieces: Piece[];
  y: number;
  xEnd: number;
  size: number;
}

function clean(text: string): string {
  // NFKC turns ligatures such as "ﬁ" back into plain letters.
  return (
    text
      .normalize("NFKC")
      // Invisible control characters, which the database cannot store, and
      // halves of broken characters.
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffe\uffff]/g, "")
      .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "")
      .replace(/\u00ad/g, "")
      // PDFs made with LaTeX often store "ï" as a loose accent followed by
      // the letter. Put the accent back on its letter.
      .replace(/\s*([\u0300-\u036f])\s?([A-Za-z\u0131\u0237])/g, (_, mark: string, letter: string) =>
        (letter === "\u0131" ? "i" : letter === "\u0237" ? "j" : letter) + mark,
      )
      .normalize("NFC")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function finishLine(open: OpenLine, page: number, pageWidth: number, pageHeight: number): Line | null {
  let text = "";
  let end = open.pieces[0].x;
  const sizeWeight = new Map<number, number>();
  const fontWeight = new Map<string, number>();
  for (const piece of open.pieces) {
    const gap = piece.x - end;
    if (text && gap > piece.size * 0.18 && !text.endsWith(" ") && !piece.str.startsWith(" ")) text += " ";
    text += piece.str;
    end = Math.max(end, piece.x + piece.width);
    const letters = piece.str.trim().length;
    const roundedSize = Math.round(piece.size * 10) / 10;
    sizeWeight.set(roundedSize, (sizeWeight.get(roundedSize) ?? 0) + letters);
    fontWeight.set(piece.font, (fontWeight.get(piece.font) ?? 0) + letters);
  }
  text = clean(text);
  if (!text) return null;
  const top = <T>(m: Map<T, number>) => [...m.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const visible = open.pieces.filter((p) => p.str.trim());
  return {
    page,
    x: Math.min(...visible.map((p) => p.x)),
    xEnd: Math.max(...visible.map((p) => p.x + p.width)),
    y: open.y,
    size: top(sizeWeight),
    font: top(fontWeight),
    text,
    pageWidth,
    pageHeight,
  };
}

// Reads every page and returns its lines in the order the PDF stores them,
// which for papers is reading order (left column, then right column).
export async function readPdfLines(data: Uint8Array): Promise<{ pageCount: number; lines: Line[] }> {
  let pdf;
  try {
    pdf = await getDocumentProxy(data);
  } catch {
    throw new PdfUnreadableError();
  }
  if (pdf.numPages > MAX_PAGES) throw new PdfTooLongError();

  const lines: Line[] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const [originX, originY] = page.view;
    const content = await page.getTextContent();

    const pieces: Piece[] = [];
    for (const item of content.items) {
      if (!("str" in item)) continue;
      const [a, b, c, , e, f] = item.transform as number[];
      // Skip sideways text, such as the arXiv stamp in the page margin.
      if (Math.abs(b) > 0.01 || Math.abs(c) > 0.01 || a <= 0) continue;
      pieces.push({
        str: item.str,
        x: e - originX,
        y: viewport.height - (f - originY),
        width: item.width,
        size: Math.hypot(a, b),
        font: item.fontName,
        eol: item.hasEOL,
      });
    }

    // Line numbers that review templates print in the margins: digit-only
    // pieces that sit outside the area where the real text is.
    const wordy = pieces.filter((p) => /[A-Za-z]{4,}/.test(p.str));
    if (wordy.length > 20) {
      const left = Math.min(...wordy.map((p) => p.x));
      const right = Math.max(...wordy.map((p) => p.x + p.width));
      for (let i = pieces.length - 1; i >= 0; i--) {
        const p = pieces[i];
        if (/^\d{1,4}$/.test(p.str.trim()) && (p.x + p.width < left - 2 || p.x > right + 2)) pieces.splice(i, 1);
      }
    }

    let open: OpenLine | null = null;
    let forceBreak = false;
    const close = () => {
      if (!open) return;
      const line = finishLine(open, pageNumber, viewport.width, viewport.height);
      if (line) lines.push(line);
      open = null;
    };
    for (const piece of pieces) {
      const blank = piece.str.trim() === "";
      if (open) {
        const o: OpenLine = open;
        const sameRow = Math.abs(piece.y - o.y) <= Math.max(o.size, piece.size) * 0.45;
        const gap = piece.x - o.xEnd;
        const continues = sameRow && gap > -o.size * 1.5 && gap < o.size * 3;
        if (!continues || (forceBreak && !sameRow)) close();
      }
      forceBreak = piece.eol;
      if (blank && !open) continue;
      if (!open) {
        open = { pieces: [piece], y: piece.y, xEnd: piece.x + piece.width, size: piece.size };
      } else {
        const o: OpenLine = open;
        o.pieces.push(piece);
        if (!blank) o.xEnd = Math.max(o.xEnd, piece.x + piece.width);
        // The row's baseline and size follow its largest letters, so a small
        // raised footnote mark at the start does not define the line.
        if (!blank && piece.size > o.size + 0.3) {
          o.size = piece.size;
          o.y = piece.y;
        }
      }
    }
    close();
    // Let other requests run between pages.
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { pageCount: pdf.numPages, lines };
}

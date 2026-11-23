import { analyseLayout, type ReferenceEntry, type TextBlock } from "./layout";
import { readPdfLines } from "./pdfLines";

export interface DraftText {
  pageCount: number;
  // Main body only, in reading order, each block with its page number.
  body: TextBlock[];
  // Everything that was recognised as not being body text, and why.
  leftOut: TextBlock[];
  references: ReferenceEntry[];
  hasAnyText: boolean;
  foundReferenceHeading: boolean;
}

// A paragraph that runs over a page or column break, or around a figure,
// arrives in pieces. Join a piece to the one before it when the earlier one
// stops mid-sentence and this one starts with a small letter.
function joinSplitParagraphs(blocks: TextBlock[]): TextBlock[] {
  const out: TextBlock[] = [];
  for (const block of blocks) {
    const previous = out[out.length - 1];
    if (previous && !/[.!?:;]["”')\]]?\d{0,2}$/.test(previous.text) && /^[a-z(]/.test(block.text) && block.page - previous.page <= 1) {
      const joined = /[A-Za-z]-$/.test(previous.text) ? previous.text.slice(0, -1) + block.text : previous.text + " " + block.text;
      out[out.length - 1] = { ...previous, text: joined, score: Math.max(previous.score, block.score) };
    } else out.push({ ...block });
  }
  return out;
}

export async function extractDraftText(data: Uint8Array): Promise<DraftText> {
  const { pageCount, lines } = await readPdfLines(data);
  const layout = analyseLayout(lines, pageCount);
  return {
    pageCount,
    body: joinSplitParagraphs(layout.blocks.filter((b) => b.kind === "body")),
    leftOut: layout.blocks.filter((b) => b.kind !== "body"),
    references: layout.references,
    hasAnyText: lines.reduce((n, l) => n + l.text.length, 0) >= 200,
    foundReferenceHeading: layout.foundReferenceHeading,
  };
}

export { PdfTooLongError, PdfUnreadableError } from "./pdfLines";
export type { ReferenceEntry, TextBlock } from "./layout";

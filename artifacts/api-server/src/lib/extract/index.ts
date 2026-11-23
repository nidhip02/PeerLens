import { splitSentences } from "./citations";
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
function joinSplitParagraphs<T extends TextBlock>(blocks: T[]): T[] {
  const out: T[] = [];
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

// ---------------------------------------------------------------------------
// The text of a cited source (a published paper), read with the same layout
// rules as a draft.

export interface SourceParagraphText {
  n: number;
  page: number;
  section: string | null;
  sentences: { n: number; text: string }[];
}

export interface SourceBodyText {
  pageCount: number;
  // The abstract, then the main body, as numbered paragraphs of numbered
  // sentences. Never contains the source's reference list.
  paragraphs: SourceParagraphText[];
  // Everything on the first two pages, for checking it is the right paper.
  openingText: string;
}

const REFERENCE_SECTION = /^((\d+|[ivx]+)\.?\s+)?(references|bibliography|references and notes|literature cited|works cited|acknowledge?ments?)\b/i;
const FOOTNOTE_START = /^([∗*†‡§¶]|\d{1,2}\s?[A-Z])/;

// A safety net for sources whose "References" heading was not recognised:
// a paragraph that reads like a reference-list entry is never kept.
function looksLikeReferenceEntry(text: string): boolean {
  if (!/^(\[\d{1,3}\]|\d{1,3}\.)\s+\p{Lu}/u.test(text) || !/\b(19|20)\d{2}\b/.test(text)) return false;
  const initials = (text.match(/\b[A-Z]\.(\s|,|$)/g) ?? []).length;
  return initials >= 2 || /\bet al\b|\bIn:? [A-Z]|\bProceedings\b|\barXiv\b|\bpp?\.\s*\d|\bvol\.|\d+\(\d+\)/.test(text);
}

// The abstract sits in the title block, which step 1 leaves out as a whole.
function findAbstract(front: TextBlock[]): TextBlock[] {
  const at = front.findIndex((b) => /^abstract\b/i.test(b.text));
  if (at >= 0) {
    const first = front[at].text.replace(/^abstract\s*[:.—–-]?\s*/i, "");
    const rest = front.slice(at + 1).filter((b) => b.text.length >= 150 && !FOOTNOTE_START.test(b.text));
    return [...(first.length >= 40 ? [{ ...front[at], text: first }] : []), ...rest];
  }
  // No "Abstract" heading: the longest paragraph of the title block, if it reads like prose.
  const longest = [...front].sort((a, b) => b.text.length - a.text.length)[0];
  if (longest && longest.text.length >= 500 && !FOOTNOTE_START.test(longest.text) && splitSentences(longest.text).length >= 3) return [longest];
  return [];
}

export async function extractSourceText(data: Uint8Array): Promise<SourceBodyText> {
  const { pageCount, lines } = await readPdfLines(data);
  const layout = analyseLayout(lines, pageCount);

  type Piece = TextBlock & { section: string | null };
  const front: TextBlock[] = [];
  const body: Piece[] = [];
  let section: string | null = null;
  for (const block of layout.blocks) {
    if (block.kind === "front_matter") front.push(block);
    else if (block.kind === "heading") section = block.text.length <= 120 ? block.text : section;
    else if (block.kind === "body") {
      if (section && REFERENCE_SECTION.test(section)) continue;
      if (looksLikeReferenceEntry(block.text)) continue;
      // Thanks set as a run-in heading: "Acknowledgements We are grateful ...".
      if (/^acknowledge?ments?\b/i.test(block.text)) continue;
      body.push({ ...block, section });
    }
  }

  const pieces: Piece[] = [...findAbstract(front).map((b) => ({ ...b, section: "Abstract" })), ...joinSplitParagraphs(body)];
  const paragraphs: SourceParagraphText[] = [];
  for (const piece of pieces) {
    if (piece.text.length < 25) continue;
    const sentences = splitSentences(piece.text);
    if (sentences.length === 0) continue;
    paragraphs.push({ n: paragraphs.length + 1, page: piece.page, section: piece.section, sentences: sentences.map((text, i) => ({ n: i + 1, text })) });
  }
  return {
    pageCount,
    paragraphs,
    openingText: lines
      .filter((l) => l.page <= 2)
      .map((l) => l.text)
      .join(" ")
      .slice(0, 8000),
  };
}

export { PdfTooLongError, PdfUnreadableError } from "./pdfLines";
export type { ReferenceEntry, TextBlock } from "./layout";

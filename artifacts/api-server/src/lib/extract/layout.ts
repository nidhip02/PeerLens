import type { Line } from "./pdfLines";

// Why a block of text is, or is not, part of the main body.
export type BlockKind =
  | "body"
  | "heading"
  | "front_matter" // title, authors, abstract
  | "header_footer"
  | "page_number"
  | "caption"
  | "small_print" // footnotes and labels inside figures
  | "table_or_equation"
  | "other";

export interface TextBlock {
  page: number;
  kind: BlockKind;
  // 0 to 1: how likely this block is ordinary body text.
  score: number;
  text: string;
}

export interface ReferenceEntry {
  page: number;
  raw: string;
}

export interface Layout {
  blocks: TextBlock[];
  references: ReferenceEntry[];
  foundReferenceHeading: boolean;
}

// Blocks scoring at least this much are kept as body text.
export const BODY_SCORE_THRESHOLD = 0.6;

interface RawBlock {
  lines: Line[];
  page: number;
  size: number;
}

const CAPTION_START = /^(figure|fig\.?|table|tab\.|algorithm|listing|scheme|plate|chart)\s*(\d+|[ivxlc]+)\s*[:.|–—-]/i;
const REFERENCES_HEADING = /^((\d+|[ivx]+)\.?\s+)?(references|bibliography|references and notes|literature cited|works cited)\s*:?$/i;
const AFTER_REFERENCES_HEADING =
  /^(([a-z]|\d+|[ivx]+)[.:]?\s+)?(appendix|appendices|supplementa(ry|l)|acknowledge?ments?|checklist|neurips paper checklist|author contributions|broader impact|ethics statement|reproducibility statement)\b/i;
const INTRO_HEADING = /^((1|i)\.?\s+)?introduction\s*$/i;
const KNOWN_HEADING =
  /^((\d+(\.\d+)*|[ivx]+|[a-z])\.?\s+)?(abstract|introduction|related works?|background|preliminaries|methods?|methodology|approach|experiments?|experimental (setup|results)|results|evaluation|discussion|limitations|conclusions?|conclusions? and future work|future work|acknowledge?ments?|appendix|references|bibliography)\s*:?$/i;
const NUMBERED_HEADING = /^((\d{1,2}(\.\d{1,2}){0,3}\.?)|([A-Z]\.(\d{1,2}\.?){0,2})|([IVX]{1,4}\.))\s+[A-Z]/;
const PAGE_NUMBER = /^(page\s+)?(\d{1,4}|[ivxlc]{1,7})(\s*(of|\/)\s*\d{1,4})?$/i;

function joinLines(lines: string[]): string {
  let out = "";
  for (const line of lines) {
    if (!out) {
      out = line;
    } else if (/[A-Za-z]-$/.test(out) && /^[a-z]/.test(line)) {
      // A word split over two lines: "exam-" + "ple".
      out = out.slice(0, -1) + line;
    } else if (/(https?:\/\/\S*|10\.\d{4,9}\/\S*)[-/._]$/.test(out)) {
      // A link or DOI split over two lines keeps its punctuation, no space.
      out += line;
    } else {
      out += " " + line;
    }
  }
  return out;
}

function mostCommon(values: number[], weights: number[]): number {
  const totals = new Map<number, number>();
  values.forEach((v, i) => totals.set(v, (totals.get(v) ?? 0) + weights[i]));
  let best = values[0] ?? 10;
  let bestWeight = -1;
  for (const [value, weight] of totals) {
    if (weight > bestWeight) {
      best = value;
      bestWeight = weight;
    }
  }
  return best;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

// Headers and footers repeat on most pages. Digits are ignored so that
// "Page 3" and "Page 4" count as the same line.
function findRepeatedLines(lines: Line[], pageCount: number): Set<string> {
  const pagesByKey = new Map<string, Set<number>>();
  for (const line of lines) {
    const inMargin = line.y < line.pageHeight * 0.1 || line.y > line.pageHeight * 0.9;
    if (!inMargin || line.text.length > 120) continue;
    const key = repeatKey(line);
    if (!pagesByKey.has(key)) pagesByKey.set(key, new Set());
    pagesByKey.get(key)!.add(line.page);
  }
  const repeated = new Set<string>();
  // "Most pages", with room for left/right pages that carry different headers.
  const needed = Math.max(3, Math.ceil(pageCount * 0.4));
  for (const [key, pages] of pagesByKey) if (pages.size >= needed) repeated.add(key);
  return repeated;
}

function repeatKey(line: Line): string {
  const zone = line.y < line.pageHeight * 0.5 ? "top" : "bottom";
  return zone + "|" + line.text.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ");
}

function isPageNumber(line: Line): boolean {
  const inMargin = line.y < line.pageHeight * 0.12 || line.y > line.pageHeight * 0.88;
  return inMargin && PAGE_NUMBER.test(line.text);
}

function buildBlocks(lines: Line[]): RawBlock[] {
  const blocks: RawBlock[] = [];
  let current: RawBlock | null = null as RawBlock | null;
  for (const line of lines) {
    const last: Line | undefined = current?.lines[current.lines.length - 1];
    let joins = false;
    if (current && last && last.page === line.page) {
      const gap = line.y - last.y;
      const sameSize = Math.abs(line.size - current.size) <= 0.6;
      const left = Math.min(...current.lines.map((l) => l.x));
      const right = Math.max(...current.lines.map((l) => l.xEnd));
      const overlaps = line.x < right && line.xEnd > left;
      const nextRow = gap > 0 && gap <= Math.max(line.size, current.size) * 1.55;
      // Cells of one table row share a baseline.
      const sameRow = Math.abs(gap) < 1;
      joins = sameSize && ((nextRow && overlaps) || sameRow);
    }
    if (joins && current) current.lines.push(line);
    else {
      current = { lines: [line], page: line.page, size: line.size };
      blocks.push(current);
    }
  }
  for (const block of blocks) {
    block.size = mostCommon(
      block.lines.map((l) => l.size),
      block.lines.map((l) => l.text.length),
    );
  }
  return blocks;
}

function looksLikeHeading(block: RawBlock, text: string, bodySize: number): boolean {
  if (block.lines.length > 2 || text.length > 90) return false;
  if (KNOWN_HEADING.test(text)) return true;
  const words = text.split(/\s+/).length;
  if (words > 12 || /[.,;:]$/.test(text)) return false;
  if (NUMBERED_HEADING.test(text) && block.size >= bodySize - 0.2 && /[a-z]{3,}/i.test(text)) return true;
  // Larger letters than the body, short, and mostly words.
  return block.size > bodySize + 0.8 && /^[A-Z0-9]/.test(text) && letterShare(text) > 0.7;
}

function letterShare(text: string): number {
  const visible = text.replace(/\s/g, "");
  if (!visible) return 0;
  return (visible.match(/[A-Za-z]/g)?.length ?? 0) / visible.length;
}

interface Scored {
  kind: BlockKind;
  score: number;
}

// Gives a block a score from 0 to 1 for how likely it is to be body text.
function scoreBlock(block: RawBlock, text: string, bodySize: number, columnWidth: number): Scored {
  let score = 0.5;
  const first = block.lines[0];
  const words = text.split(/\s+/).filter(Boolean);
  const sizeGap = block.size - bodySize;
  const isCaption = CAPTION_START.test(text);
  const smaller = sizeGap < -0.6;

  if (Math.abs(sizeGap) <= 0.6) score += 0.25;
  else if (smaller) score -= 0.35;
  else score -= 0.2;

  if (isCaption) score -= 0.6;

  const letters = letterShare(text);
  if (letters >= 0.75) score += 0.1;
  else if (letters < 0.55) score -= 0.3;

  const endsLikeSentence = /[.!?:;)]$/.test(text);
  if (words.length >= 25) score += 0.15;
  else if (words.length < 6) score -= 0.25;
  // Labels inside figures and table headings: a few words, no punctuation.
  if (words.length < 10 && !endsLikeSentence) score -= 0.1;
  // A formula set on its own line.
  if (words.length < 14 && /[=∈≤≥≈∑∏∫→←×·√]/.test(text)) score -= 0.3;

  const fill = block.lines.reduce((sum, l) => sum + (l.xEnd - l.x), 0) / block.lines.length / columnWidth;
  if (fill >= 0.7) score += 0.1;
  else if (block.lines.length >= 2 && fill < 0.4) score -= 0.15;

  // Tables: many numbers, or several separate pieces on one row.
  const numbers = words.filter((w) => /^[-+±(]?\d[\d.,%)]*$/.test(w)).length;
  const numberShare = words.length ? numbers / words.length : 0;
  let sharedRows = 0;
  for (let i = 1; i < block.lines.length; i++) if (Math.abs(block.lines[i].y - block.lines[i - 1].y) < 1) sharedRows++;
  const sharedShare = block.lines.length > 1 ? sharedRows / (block.lines.length - 1) : 0;
  const tableLike = numberShare >= 0.3 || sharedShare >= 0.25;
  if (tableLike) score -= 0.4;

  const inMargin = first.y < first.pageHeight * 0.06 || first.y > first.pageHeight * 0.94;
  if (inMargin && block.lines.length <= 2) score -= 0.3;

  const footnoteStart = /^(\d{1,2}|[*†‡§¶∗])\s?[A-Za-z]/.test(text) || /^https?:\/\//.test(text);
  if (smaller && footnoteStart) score -= 0.2;

  if (endsLikeSentence || /[a-z]\. [A-Z]/.test(text)) score += 0.05;

  score = Math.max(0, Math.min(1, Math.round(score * 100) / 100));

  let kind: BlockKind = "body";
  if (score < BODY_SCORE_THRESHOLD) {
    if (isCaption) kind = "caption";
    else if (tableLike || letters < 0.55) kind = "table_or_equation";
    else if (smaller) kind = "small_print";
    else kind = "other";
  }
  return { kind, score };
}

function splitReferences(lines: Line[]): ReferenceEntry[] {
  if (lines.length === 0) return [];
  const starts = new Array<boolean>(lines.length).fill(false);

  const bracket = /^\[(\d{1,3}|[A-Za-z][A-Za-z+\- .]{0,14}\d{2,4}[a-z]?)\]/;
  const dotted = /^(\d{1,3})[.)]\s+\S/;
  const bracketCount = lines.filter((l) => bracket.test(l.text)).length;

  // In a two-column page, compare each line with the left edge of its own column.
  const midOf = (l: Line) => l.pageWidth / 2;
  const rightColumn = lines.filter((l) => l.x > midOf(l) - 10).length >= lines.length * 0.15;
  const columnOf = (l: Line) => (rightColumn && l.x > midOf(l) - 10 ? 1 : 0);
  const groupKey = (l: Line) => `${l.page}:${columnOf(l)}`;
  const groupLeft = new Map<string, number>();
  const groupRight = new Map<string, number>();
  for (const l of lines) {
    const key = groupKey(l);
    groupLeft.set(key, Math.min(groupLeft.get(key) ?? Infinity, l.x));
    groupRight.set(key, Math.max(groupRight.get(key) ?? -Infinity, l.xEnd));
  }
  const indent = (l: Line) => l.x - groupLeft.get(groupKey(l))!;
  const isShort = (l: Line) => l.xEnd < groupRight.get(groupKey(l))! - l.size * 2.5;
  const sameGroup = (a: Line, b: Line) => groupKey(a) === groupKey(b);

  let method = "";
  if (bracketCount >= 3) {
    // Style: [1] Author. Title...
    method = "bracket";
    lines.forEach((l, i) => (starts[i] = bracket.test(l.text)));
  } else {
    // Style: 1. Author. Title... (numbers must count upwards)
    let expected: number | null = null;
    const numbered = new Array<boolean>(lines.length).fill(false);
    let count = 0;
    lines.forEach((l, i) => {
      const m = l.text.match(dotted);
      if (!m) return;
      const n = Number(m[1]);
      if ((expected === null && n <= 2) || n === expected) {
        numbered[i] = true;
        expected = n + 1;
        count++;
      }
    });
    if (count >= 3 && count >= lines.length / 12) {
      method = "numbered";
      numbered.forEach((v, i) => (starts[i] = v));
    }
  }

  if (!method) {
    const flush = lines.map((l) => indent(l) <= 1.5);
    const indentedCount = flush.filter((f) => !f).length;
    const indentedShare = indentedCount / lines.length;
    if (indentedShare >= 0.25 && indentedShare <= 0.92 && lines.length - indentedCount >= 2) {
      // Either a hanging indent (first line of each entry sticks out) or a
      // paragraph indent (first line is pushed in). Look at what follows a
      // short last line to tell which.
      let flushAfterShort = 0;
      let indentedAfterShort = 0;
      for (let i = 1; i < lines.length; i++) {
        if (!sameGroup(lines[i - 1], lines[i]) || !isShort(lines[i - 1])) continue;
        if (flush[i]) flushAfterShort++;
        else indentedAfterShort++;
      }
      const hanging = flushAfterShort >= indentedAfterShort;
      method = "indent";
      lines.forEach((_, i) => (starts[i] = hanging ? flush[i] : !flush[i]));
    }
  }

  if (!method) {
    // Entries separated by a little extra space.
    const gaps: number[] = [];
    for (let i = 1; i < lines.length; i++) {
      if (sameGroup(lines[i - 1], lines[i])) gaps.push(lines[i].y - lines[i - 1].y);
    }
    const usual = percentile(gaps.filter((g) => g > 0), 0.3);
    const wide = (i: number) => sameGroup(lines[i - 1], lines[i]) && lines[i].y - lines[i - 1].y > usual * 1.25;
    let wideCount = 0;
    for (let i = 1; i < lines.length; i++) if (wide(i)) wideCount++;
    if (usual > 0 && wideCount >= 3) {
      method = "gap";
      for (let i = 1; i < lines.length; i++) {
        // At the top of a new column or page, a short line before means the
        // previous entry had ended.
        starts[i] = sameGroup(lines[i - 1], lines[i]) ? wide(i) : isShort(lines[i - 1]) || /[.\])]$/.test(lines[i - 1].text);
      }
    }
  }

  if (!method) {
    // Last resort: an entry ends with a short line that ends in a full stop.
    for (let i = 1; i < lines.length; i++) {
      starts[i] = isShort(lines[i - 1]) && /[.\])]$/.test(lines[i - 1].text) && /^[A-Z[]/.test(lines[i].text);
    }
  }
  starts[0] = true;

  const entries: ReferenceEntry[] = [];
  let current: Line[] = [];
  const flushEntry = () => {
    if (current.length === 0) return;
    const raw = joinLines(current.map((l) => l.text));
    // Too short to be a reference: a stray mark or fragment.
    if (raw.length >= 20 && /[A-Za-z]{3,}/.test(raw)) entries.push({ page: current[0].page, raw });
    current = [];
  };
  lines.forEach((line, i) => {
    if (starts[i]) flushEntry();
    current.push(line);
  });
  flushEntry();
  return entries;
}

// Sorts every line of the PDF into: main body, things that are not body
// (with the reason), and the reference list.
export function analyseLayout(allLines: Line[], pageCount: number): Layout {
  const blocks: TextBlock[] = [];
  if (allLines.length === 0) return { blocks, references: [], foundReferenceHeading: false };

  const bodySize = mostCommon(
    allLines.map((l) => l.size),
    allLines.map((l) => l.text.length),
  );
  const columnWidth =
    percentile(
      allLines.filter((l) => Math.abs(l.size - bodySize) <= 0.6).map((l) => l.xEnd - l.x),
      0.9,
    ) || 200;

  // 1. Headers, footers and page numbers go first.
  const repeated = findRepeatedLines(allLines, pageCount);
  const lines: Line[] = [];
  for (const line of allLines) {
    const inMargin = line.y < line.pageHeight * 0.1 || line.y > line.pageHeight * 0.9;
    if (isPageNumber(line)) blocks.push({ page: line.page, kind: "page_number", score: 0, text: line.text });
    else if (inMargin && repeated.has(repeatKey(line))) blocks.push({ page: line.page, kind: "header_footer", score: 0, text: line.text });
    else lines.push(line);
  }

  const rawBlocks = buildBlocks(lines);
  const texts = rawBlocks.map((b) => joinLines(b.lines.map((l) => l.text)));

  // 2. The title block and abstract end where the first section starts.
  let bodyStart = rawBlocks.findIndex((b, i) => b.page <= 3 && INTRO_HEADING.test(texts[i]));
  if (bodyStart < 0) {
    bodyStart = rawBlocks.findIndex(
      (b, i) => b.page <= 2 && /^(1|i)\.?\s+[A-Z]/i.test(texts[i]) && looksLikeHeading(b, texts[i], bodySize),
    );
  }
  if (bodyStart < 0) {
    // No numbered sections: leave out the abstract and anything above it.
    const abstract = rawBlocks.findIndex((b, i) => b.page <= 2 && /^abstract\b/i.test(texts[i]));
    if (abstract >= 0) {
      const headingOnly = /^abstract\s*[:.]?$/i.test(texts[abstract]);
      bodyStart = abstract + (headingOnly ? 2 : 1);
    } else bodyStart = 0;
  }

  // 3. Walk through the blocks in reading order.
  const referenceBlocks: RawBlock[] = [];
  let inReferences = false;
  let referenceHeading: { font: string; size: number } | null = null;
  let foundReferenceHeading = false;

  rawBlocks.forEach((block, i) => {
    const text = texts[i];
    if (i < bodyStart) {
      blocks.push({ page: block.page, kind: "front_matter", score: 0, text });
      return;
    }

    if (inReferences) {
      // The reference list ends at the next section heading, which is set
      // in the same lettering as the word "References".
      const firstLine = block.lines[0];
      const sameLettering =
        referenceHeading !== null &&
        firstLine.font === referenceHeading.font &&
        Math.abs(firstLine.size - referenceHeading.size) <= 0.3 &&
        block.lines.length <= 2 &&
        text.length <= 90 &&
        !/^\[?\d+[\].]/.test(text) &&
        !REFERENCES_HEADING.test(text);
      const namedSection = block.lines.length <= 3 && text.length <= 160 && AFTER_REFERENCES_HEADING.test(text);
      // Or a title in clearly larger letters than the entries.
      const largeTitle =
        referenceHeading !== null &&
        block.lines.length <= 3 &&
        block.size > bodySize + 0.8 &&
        block.size >= referenceHeading.size - 0.3 &&
        !REFERENCES_HEADING.test(text);
      if (sameLettering || namedSection || largeTitle) inReferences = false;
      else {
        if (CAPTION_START.test(text) && block.size < bodySize + 0.6) {
          blocks.push({ page: block.page, kind: "caption", score: 0, text });
        } else referenceBlocks.push(block);
        return;
      }
    }

    if (block.lines.length <= 2 && REFERENCES_HEADING.test(text)) {
      inReferences = true;
      foundReferenceHeading = true;
      referenceHeading = { font: block.lines[0].font, size: block.lines[0].size };
      blocks.push({ page: block.page, kind: "heading", score: 0, text });
      return;
    }

    if (looksLikeHeading(block, text, bodySize)) {
      blocks.push({ page: block.page, kind: "heading", score: 0, text });
      return;
    }

    const { kind, score } = scoreBlock(block, text, bodySize, columnWidth);
    blocks.push({ page: block.page, kind, score, text });
  });

  // 4. Pages that hold the reference list can also hold footnotes, or a
  // figure with labels. Entries are all set in one letter size, so anything
  // in another size, or that looks like a table, is not part of the list.
  const referenceSize = mostCommon(
    referenceBlocks.map((b) => b.size),
    referenceBlocks.map((b) => b.lines.reduce((n, l) => n + l.text.length, 0)),
  );
  const referenceLines: Line[] = [];
  for (const block of referenceBlocks) {
    const text = joinLines(block.lines.map((l) => l.text));
    const scored = scoreBlock(block, text, referenceSize, columnWidth);
    const first = block.lines[0];
    // A footnote at the foot of the page: "4 See also ...".
    const footnote = /^(\d{1,2}|[*†‡§¶∗])\s?[A-Za-z]/.test(text) && first.y > first.pageHeight * 0.6;
    if (footnote || Math.abs(block.size - referenceSize) > 0.6) blocks.push({ page: block.page, kind: "small_print", score: 0, text });
    else if (scored.kind === "table_or_equation" && !/\b(19|20)\d{2}\b/.test(text)) {
      blocks.push({ page: block.page, kind: "table_or_equation", score: 0, text });
    } else referenceLines.push(...block.lines);
  }

  return { blocks, references: splitReferences(referenceLines), foundReferenceHeading };
}

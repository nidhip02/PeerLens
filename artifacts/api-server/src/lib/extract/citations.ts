import type { TextBlock } from "./layout";

// Finds the in-text citations in the body of a draft and links each one to
// an entry of the reference list. No AI model is used here: citation markers
// have a regular shape, so pattern matching is exact and free.

// Only what is needed to link a marker to a reference.
export interface ReferenceForMatching {
  // Position in the reference list, starting at 1.
  index: number;
  raw: string;
  authors: string[];
  year: number | null;
}

export interface Sentence {
  page: number;
  text: string;
}

// One citing sentence paired with one reference it cites.
export interface CitationPair {
  page: number;
  sentence: string;
  referenceIndex: number;
  // The marker as written in the draft, such as "[3, 5]" or "(Smith et al., 2020)".
  marker: string;
}

export interface CitationSearch {
  style: "numeric" | "author_year";
  // Every sentence + reference pair, in reading order, before any cap.
  pairs: CitationPair[];
  // Citations that were recognised in the text and linked to a reference.
  markersMatched: number;
  // Citations that were recognised but could not be linked to a reference.
  markersMissed: number;
}

// Most checks a draft gets, to keep the cost down.
export const MAX_CITATIONS_PER_DRAFT = 150;

const MAX_SENTENCE_CHARS = 2000;

// A full stop after one of these does not end a sentence.
const ABBREVIATIONS = new Set([
  "al", "e.g", "i.e", "eg", "ie", "cf", "vs", "fig", "figs", "eq", "eqs", "eqn", "sec", "secs", "tab", "ref", "refs",
  "no", "nos", "vol", "pp", "p", "ch", "chap", "app", "thm", "lem", "prop", "def", "resp", "approx", "w.r.t", "i.i.d", "s.t",
  "dr", "prof", "mr", "mrs", "ms", "st", "inc", "ltd", "viz", "a.k.a", "et",
]);

// Splits a paragraph into sentences. When in doubt it does not split: a
// citing sentence that is a little too long is better than one cut in half.
export function splitSentences(text: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    if (ch !== "." && ch !== "!" && ch !== "?") continue;
    // Not inside brackets: "(see Smith et al. 2020)" stays in one piece.
    if (depth > 0) continue;
    // A decimal point, as in "28.4 BLEU", is not a full stop. (Without this,
    // the ".4" would be taken for a footnote number after a full stop.)
    if (ch === "." && /\d/.test(text[i - 1] ?? "") && /\d/.test(text[i + 1] ?? "")) continue;

    // Closing quotes or brackets belong to the sentence that is ending.
    let end = i + 1;
    while (end < text.length && /["”’')\]]/.test(text[end])) end++;
    // Footnote numbers set right after the full stop: "... the end.3 Next".
    const footnote = text.slice(end).match(/^\d{1,2}(?=\s+[A-Z])/);
    if (footnote) end += footnote[0].length;
    if (end >= text.length) break;
    if (!/\s/.test(text[end])) continue;
    const rest = text.slice(end).trimStart();
    // The next sentence starts with a capital letter, possibly after an
    // opening quote or bracket, or with a citation marker.
    if (!/^(["“‘(]?[A-Z]|\[\d)/.test(rest)) continue;

    if (ch === ".") {
      const before = text.slice(start, i);
      const word = before.match(/([A-Za-z][A-Za-z.]*)$/)?.[1] ?? "";
      if (ABBREVIATIONS.has(word.toLowerCase())) continue;
      // An initial, as in "J. Smith".
      if (/^[A-Z]$/.test(word)) continue;
    }

    sentences.push(text.slice(start, end).trim());
    start = end;
    depth = 0;
  }
  const last = text.slice(start).trim();
  if (last) sentences.push(last);
  return sentences.filter((s) => /[A-Za-z]{2}/.test(s));
}

// Lower case, accents removed, so "Müller" matches "Muller".
const plain = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function hasWord(haystack: string, word: string): boolean {
  return new RegExp(`(^|[^a-z])${escapeRegExp(word)}([^a-z]|$)`).test(haystack);
}

// ---------------------------------------------------------------------------
// The reference list, prepared for matching.

interface PreparedReference {
  index: number;
  // The label printed in front of the entry: "12" for "[12]" or "12.",
  // "Vas17" for "[Vas17]". Null when entries carry no label.
  label: string | null;
  text: string; // plain text without the label
  firstAuthor: string; // plain text of the first author's name
  authorArea: string; // plain text up to the first year
  years: string[]; // "2018", "2018a"
}

function prepare(reference: ReferenceForMatching): PreparedReference {
  const labelMatch = reference.raw.match(/^\[([^\]]{1,24})\]\s*/) ?? reference.raw.match(/^(\d{1,3})[.)]\s+/);
  const label = labelMatch ? labelMatch[1].trim() : null;
  const body = labelMatch ? reference.raw.slice(labelMatch[0].length) : reference.raw;
  const text = plain(body);
  const years = [...text.matchAll(/(?:^|[^0-9])((?:19|20)\d{2}[a-z]?)(?![0-9])/g)].map((m) => m[1]);
  if (reference.year && !years.some((y) => y.startsWith(String(reference.year)))) years.push(String(reference.year));
  const firstYearAt = text.search(/(?:19|20)\d{2}/);
  // The first author's name: everything up to the first comma, "and", "&" or ";".
  let firstAuthor = text.split(/,|;|&|\sand\s/)[0] ?? "";
  if (reference.authors[0]) firstAuthor += " | " + plain(reference.authors[0]);
  return {
    index: reference.index,
    label,
    text,
    firstAuthor,
    authorArea: firstYearAt > 0 ? text.slice(0, firstYearAt) : text.slice(0, 300),
    years,
  };
}

// ---------------------------------------------------------------------------
// Numeric style: [12], [3, 5], [2–4], and labels such as [Vas17].

const NUMBER_OR_RANGE = String.raw`\d{1,3}(?:\s*[–—−-]\s*\d{1,3})?`;
const NUMERIC_MARKER = new RegExp(
  String.raw`\[\s*(${NUMBER_OR_RANGE}(?:\s*[,;]\s*${NUMBER_OR_RANGE})*)\s*(?:[,;]\s*(?:p|pp|sec|section|ch|chapter|thm|theorem|fig|figure|§|eq|app|appendix)[^\]]{0,40})?\]`,
  "gi",
);
const ALPHA_LABEL = String.raw`[A-Za-z][A-Za-z+\-]{1,12}\s?\d{2,4}[a-z]?`;
const ALPHA_MARKER = new RegExp(String.raw`\[\s*(${ALPHA_LABEL}(?:\s*[,;]\s*${ALPHA_LABEL})*)\s*\]`, "g");

// The numbers a marker stands for: "2–4, 9" gives 2, 3, 4, 9.
function expandNumbers(inside: string): number[] | null {
  const numbers: number[] = [];
  for (const part of inside.split(/[,;]/)) {
    const range = part.trim().split(/\s*[–—−-]\s*/).map(Number);
    if (range.some((n) => !Number.isInteger(n))) return null;
    const [from, to = from] = range;
    // "[0, 1]" is an interval in a formula, and a huge range is not a citation.
    if (from === 0 || to < from || to - from > 40) return null;
    for (let n = from; n <= to; n++) numbers.push(n);
  }
  return numbers;
}

// ---------------------------------------------------------------------------
// Author-year style: (Smith et al., 2020), Smith and Lee (2019).

const PARTICLE = String.raw`(?:(?:van|von|de|del|della|der|den|di|da|dos|du|la|le|el|al|bin|ibn|ten|ter)\s+)*`;
const NAME = String.raw`${PARTICLE}\p{Lu}[\p{L}'’\-]*\p{Ll}[\p{L}'’\-]*`;
const AUTHORS = String.raw`${NAME}(?:\s+et\s+al\.?,?|(?:\s*,\s*${NAME})*,?\s+(?:and|&)\s+${NAME})?`;
const YEAR = String.raw`(?:19|20)\d{2}[a-z]?`;
const YEARS = String.raw`${YEAR}(?:\s*,\s*(?:${YEAR}|[a-z])(?![\p{L}]))*`;
const LOCATOR = String.raw`(?:\s*[,:]\s*(?:p|pp|sec|section|ch|chapter|thm|theorem|fig|figure|§|eq|app|appendix|table)\b[^;)\]]{0,40})?`;

// "(see Smith et al., 2020; Lee, 2019)": the whole bracket, pieces split later.
const BRACKET_GROUP = /[(\[]([^()\[\]]{6,400})[)\]]/g;
const PIECE = new RegExp(String.raw`^(?:(?:e\.g\.|i\.e\.|see also|see|cf\.|also|and|in|by|from|following)[,:]?\s+)*(${AUTHORS})\s*,?\s*(${YEARS})${LOCATOR}$`, "u");
// "Smith and Lee (2019)" or "Smith et al. [2019]".
const NARRATIVE = new RegExp(String.raw`(${AUTHORS})(?:['’]s)?\s*[(\[]\s*(${YEARS})${LOCATOR}\s*[)\]]`, "gu");

function surnames(authors: string): string[] {
  return authors
    .replace(/\s+et\s+al\.?,?/, "")
    .split(/,|&|\sand\s/)
    .map((a) => plain(a.trim()))
    .filter(Boolean);
}

// "2018a, b" gives 2018a and 2018b.
function expandYears(years: string): string[] {
  const out: string[] = [];
  let lastYear = "";
  for (const part of years.split(",").map((p) => p.trim())) {
    if (/^\d{4}/.test(part)) {
      lastYear = part.slice(0, 4);
      out.push(part);
    } else if (lastYear) out.push(lastYear + part);
  }
  return out;
}

function matchAuthorYear(references: PreparedReference[], names: string[], year: string): number | null {
  const digits = year.slice(0, 4);
  const suffix = year.slice(4);
  const sameYear = references.filter((r) => r.years.some((y) => y.startsWith(digits)));

  // The first cited name must be the first author; any other cited name
  // must be among the authors.
  let candidates = sameYear.filter((r) => hasWord(r.firstAuthor, names[0]) && names.slice(1).every((n) => hasWord(r.authorArea, n)));
  if (candidates.length === 0) {
    candidates = sameYear.filter((r) => names.every((n) => hasWord(r.authorArea, n)));
  }
  if (candidates.length > 1 && suffix) {
    const exact = candidates.filter((r) => r.years.includes(year));
    if (exact.length === 1) return exact[0].index;
    // "2018a" and "2018b" follow the order of the reference list.
    if (exact.length === 0) return candidates[suffix.charCodeAt(0) - 97]?.index ?? null;
    candidates = exact;
  }
  // Two possible references and no way to tell them apart: do not guess.
  return candidates.length === 1 ? candidates[0].index : null;
}

interface Found {
  at: number;
  marker: string;
  // One entry per cited work: the reference it was linked to, or null.
  links: (number | null)[];
}

function findNumeric(sentence: string, byLabel: Map<string, number>, positional: boolean, referenceCount: number): Found[] {
  const found: Found[] = [];
  for (const m of sentence.matchAll(NUMERIC_MARKER)) {
    const numbers = expandNumbers(m[1]);
    if (!numbers) continue;
    const links = numbers.map((n) => (positional ? (n <= referenceCount ? n : null) : (byLabel.get(String(n)) ?? null)));
    found.push({ at: m.index, marker: m[0], links });
  }
  for (const m of sentence.matchAll(ALPHA_MARKER)) {
    const labels = m[1].split(/[,;]/).map((l) => l.trim());
    const links = labels.map((l) => byLabel.get(l) ?? byLabel.get(l.replace(/\s/g, "")) ?? null);
    // Only a citation if at least one label is a real one: "[Table 12]" is not.
    if (links.some((l) => l !== null)) found.push({ at: m.index, marker: m[0], links });
  }
  return found;
}

function findAuthorYear(sentence: string, references: PreparedReference[]): Found[] {
  const found: Found[] = [];
  const link = (authors: string, years: string): (number | null)[] => {
    const names = surnames(authors);
    if (names.length === 0) return [];
    return expandYears(years).map((year) => {
      const direct = matchAuthorYear(references, names, year);
      // "BERT and Smith (2019)": only the last name belongs to the citation.
      return direct ?? (names.length > 1 ? matchAuthorYear(references, names.slice(-1), year) : null);
    });
  };

  for (const m of sentence.matchAll(BRACKET_GROUP)) {
    if (!/(?:19|20)\d{2}/.test(m[1])) continue;
    let offset = m.index + 1;
    for (const piece of m[1].split(";")) {
      const parsed = piece.trim().match(PIECE);
      if (parsed) found.push({ at: offset, marker: piece.trim(), links: link(parsed[1], parsed[2]) });
      offset += piece.length + 1;
    }
  }
  for (const m of sentence.matchAll(NARRATIVE)) {
    found.push({ at: m.index, marker: m[0], links: link(m[1], m[2]) });
  }
  return found.sort((a, b) => a.at - b.at);
}

// Finds every in-text citation in the body and links it to a reference.
export function findCitations(body: TextBlock[], referenceList: ReferenceForMatching[]): CitationSearch {
  const references = referenceList.map(prepare);
  const byLabel = new Map<string, number>();
  for (const r of references) if (r.label && !byLabel.has(r.label)) byLabel.set(r.label, r.index);
  const labelled = byLabel.size >= Math.max(1, references.length / 2);

  const sentences: Sentence[] = [];
  for (const block of body) for (const text of splitSentences(block.text)) sentences.push({ page: block.page, text });

  // Which style does this draft use? A labelled reference list ("[12] ...")
  // means numbers. Otherwise look at which kind of marker the body has more of.
  let style: CitationSearch["style"];
  let numeric: Found[][] = [];
  let authorYear: Found[][] = [];
  if (labelled) {
    style = "numeric";
    numeric = sentences.map((s) => findNumeric(s.text, byLabel, false, references.length));
  } else {
    numeric = sentences.map((s) => findNumeric(s.text, byLabel, true, references.length));
    authorYear = sentences.map((s) => findAuthorYear(s.text, references));
    const count = (all: Found[][]) => all.reduce((n, f) => n + f.length, 0);
    style = count(numeric) > count(authorYear) ? "numeric" : "author_year";
  }
  const foundPerSentence = style === "numeric" ? numeric : authorYear;

  const pairs: CitationPair[] = [];
  let markersMatched = 0;
  let markersMissed = 0;
  sentences.forEach((sentence, i) => {
    const seen = new Set<number>();
    for (const found of foundPerSentence[i]) {
      for (const referenceIndex of found.links) {
        if (referenceIndex === null) {
          markersMissed++;
          continue;
        }
        markersMatched++;
        // One row per sentence + reference, even if cited twice in the sentence.
        if (seen.has(referenceIndex)) continue;
        seen.add(referenceIndex);
        pairs.push({ page: sentence.page, sentence: sentence.text.slice(0, MAX_SENTENCE_CHARS), referenceIndex, marker: found.marker });
      }
    }
  });

  return { style, pairs, markersMatched, markersMissed };
}

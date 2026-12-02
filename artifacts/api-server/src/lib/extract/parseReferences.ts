import type { FullTextStatus, RetractionNotice, RetractionStatus, SourceType } from "@workspace/db";
import { z } from "zod";
import { askForJson, llmConfigured, LlmLimitError } from "../llm";
import { findArxivId, findDoi } from "./identifiers";
import type { ReferenceEntry } from "./layout";

export interface FullTextInfo {
  status: FullTextStatus;
  // Row of the source_texts table, when there is one.
  sourceKey: string | null;
  // For fetch_failed: why (timeout, refused, not_a_pdf, wrong_document ...).
  problem: string | null;
  pageCount: number | null;
  paragraphCount: number | null;
  sentenceCount: number | null;
  fetchedFrom: string | null;
  // "abstract" when only the abstract of the source is stored.
  kind?: "full_text" | "abstract";
}

export interface TrustSignals {
  // Null: no catalogue could be asked about retraction or correction notices.
  retractionStatus: RetractionStatus | null;
  retractionNotices: RetractionNotice[];
  // Catalogues that answered: crossref, openalex.
  checkedIn: string[];
  sourceType: SourceType | null;
  // What the type was decided from.
  sourceTypeBasis: string | null;
  publisher: string | null;
  venue: string | null;
  citedByCount: number | null;
}

export interface ParsedReference {
  // Position in the reference list, starting at 1.
  index: number;
  page: number;
  raw: string;
  // "parsed": the fields below were filled in by the AI model and checked.
  // "raw": parsing did not work, so only the raw text (and any DOI or arXiv
  // id found by pattern matching) is kept.
  parseStatus: "parsed" | "raw";
  title: string | null;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxivId: string | null;
  // Filled in by the existence check (lib/sources/existence.ts).
  openalexId: string | null;
  // "paper": formatted like a journal or conference paper. "other": a book,
  // website, software and so on, which the catalogues often do not list.
  kind: "paper" | "other";
  // Null: not looked up, or the lookup itself did not work.
  existenceStatus: "found" | "not_found" | "ambiguous" | null;
  // Positive evidence that the reference is wrong: its DOI does not resolve at
  // doi.org, or its arXiv id does not exist, and no title search found the work.
  // Not being in the catalogues is not evidence.
  idDoesNotExist?: boolean;
  // The title the catalogue has for the work it matched, and which catalogue.
  matchedTitle: string | null;
  foundVia: string | null;
  // Trust signals of the found source (lib/sources/trust.ts). Missing when
  // the reference was not found.
  trust?: TrustSignals | null;
  // Whether the source's full text is stored (lib/sources/fullText.ts).
  // Missing when it was not tried: the reference is not cited or not found.
  fullText?: FullTextInfo | null;
}

const BATCH_SIZE = 8;
const MAX_ENTRY_CHARS = 1500;

const SYSTEM = `You extract bibliographic fields from reference-list entries of academic papers.
Reply with JSON only, no other text, in exactly this shape:
{"references":[{"id":<number>,"title":<string or null>,"authors":[<string>],"year":<number or null>,"venue":<string or null>,"doi":<string or null>,"arxiv_id":<string or null>}]}
Rules:
- Return one object per input entry, with the same id.
- Copy every value from the entry text. Never guess, complete or correct anything.
- title: the title of the cited work exactly as written, without the authors, venue, year or a trailing full stop. If a word was split by a line-break hyphen, join it.
- authors: one string per author as written, in order. Leave out "et al." and "and".
- year: the four-digit publication year.
- venue: journal, conference, publisher or "arXiv preprint", as written.
- doi: the DOI without "https://doi.org/". arxiv_id: the arXiv identifier such as "1706.03762".
- Use null (or [] for authors) for anything the entry does not contain.`;

const text = z
  .string()
  .nullish()
  .transform((v) => {
    const trimmed = v?.trim();
    return trimmed ? trimmed : null;
  });

const Fields = z.object({
  id: z.coerce.number().int(),
  title: text,
  authors: z
    .array(z.string())
    .nullish()
    .transform((v) => (v ?? []).map((a) => a.trim()).filter(Boolean)),
  year: z
    .union([z.number(), z.string(), z.null()])
    .optional()
    .transform((v) => {
      const n = typeof v === "string" ? Number(v.match(/\d{4}/)?.[0]) : v;
      return typeof n === "number" && Number.isInteger(n) && n >= 1500 && n <= new Date().getFullYear() + 1 ? n : null;
    }),
  venue: text,
  doi: text,
  arxiv_id: text,
});
type Fields = z.infer<typeof Fields>;

const Reply = z.object({ references: z.array(z.unknown()) });

// Letters and digits only, so line breaks, hyphens and accents-as-two-marks
// do not matter when comparing.
const plain = (s: string) => s.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");

// The title has to be words that are really in the entry. This catches a
// model that "helpfully" rewrites or invents a title.
function titleIsInEntry(title: string, raw: string): boolean {
  const t = plain(title);
  return t.length >= 4 && plain(raw).includes(t);
}

function readReply(reply: string): Map<number, Fields> {
  const found = new Map<number, Fields>();
  let json: unknown;
  try {
    // Tolerate a model that wraps the JSON in a code fence.
    json = JSON.parse(reply.replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, ""));
  } catch {
    return found;
  }
  const outer = Reply.safeParse(json);
  if (!outer.success) return found;
  for (const item of outer.data.references) {
    const fields = Fields.safeParse(item);
    if (fields.success) found.set(fields.data.id, fields.data);
  }
  return found;
}

async function askBatch(batch: ParsedReference[]): Promise<Map<number, Fields>> {
  const input = batch.map((r) => ({ id: r.index, text: r.raw.slice(0, MAX_ENTRY_CHARS) }));
  try {
    const valid = new Map<number, Fields>();
    for (const [id, fields] of readReply(await askForJson(SYSTEM, JSON.stringify({ entries: input })))) {
      const entry = batch.find((r) => r.index === id);
      if (entry && fields.title && titleIsInEntry(fields.title, entry.raw)) valid.set(id, fields);
    }
    return valid;
  } catch (error) {
    if (error instanceof LlmLimitError) throw error;
    // The request itself failed. Treated like an unusable answer.
    return new Map();
  }
}

function apply(reference: ParsedReference, fields: Fields) {
  reference.parseStatus = "parsed";
  reference.title = fields.title;
  reference.authors = fields.authors;
  reference.year = fields.year;
  reference.venue = fields.venue;
  // Ids found by pattern matching win. The model's ids count only if they
  // really are in the entry.
  if (!reference.doi && fields.doi) {
    const doi = findDoi(fields.doi);
    if (doi && plain(reference.raw).includes(plain(doi))) reference.doi = doi;
  }
  if (!reference.arxivId && fields.arxiv_id) {
    const id = fields.arxiv_id.replace(/^arxiv:/i, "").replace(/v\d+$/, "");
    if (/^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?\/\d{7})$/.test(id) && reference.raw.includes(id)) reference.arxivId = id;
  }
}

// Turns each reference entry into fields. One entry that cannot be parsed
// never stops the others: it is simply kept as raw text.
export async function parseReferences(entries: ReferenceEntry[]): Promise<ParsedReference[]> {
  const references: ParsedReference[] = entries.map((entry, i) => ({
    index: i + 1,
    page: entry.page,
    raw: entry.raw,
    parseStatus: "raw",
    title: null,
    authors: [],
    year: null,
    venue: null,
    // Free and exact, so done first and for every entry.
    doi: findDoi(entry.raw),
    arxivId: findArxivId(entry.raw),
    openalexId: null,
    kind: "other",
    existenceStatus: null,
    matchedTitle: null,
    foundVia: null,
  }));
  if (!llmConfigured()) return references;

  for (let start = 0; start < references.length; start += BATCH_SIZE) {
    const batch = references.slice(start, start + BATCH_SIZE);
    const first = await askBatch(batch);
    for (const r of batch) if (first.has(r.index)) apply(r, first.get(r.index)!);

    // Retry once for the entries that did not come back usable.
    const missing = batch.filter((r) => r.parseStatus === "raw");
    if (missing.length > 0) {
      const second = await askBatch(missing);
      for (const r of missing) if (second.has(r.index)) apply(r, second.get(r.index)!);
    }
  }
  return references;
}

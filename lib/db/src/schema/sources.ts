import { integer, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

export const EXISTENCE_STATUSES = ["found", "not_found", "ambiguous"] as const;
export type ExistenceStatus = (typeof EXISTENCE_STATUSES)[number];

// Trust signals. These are facts reported by the catalogues, shown to the
// user as evidence. They are never combined into a score.
export const RETRACTION_STATUSES = ["retracted", "has_notice", "none_found"] as const;
export type RetractionStatus = (typeof RETRACTION_STATUSES)[number];

export const SOURCE_TYPES = ["journal", "conference", "preprint", "book", "website", "news", "other"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

// One retraction, correction or similar notice about a work.
export interface RetractionNotice {
  // Crossref's word for the notice (retraction, correction, erratum,
  // expression_of_concern, withdrawal ...), or "is_retracted" for OpenAlex's flag.
  kind: string;
  label: string;
  // DOI of the notice itself, when it has one.
  noticeDoi: string | null;
  // Date of the notice, as YYYY-MM-DD.
  date: string | null;
  // Who reported it: "publisher", "retraction-watch" or "openalex".
  reportedBy: string;
  catalogue: "crossref" | "openalex";
}

// What the open catalogues (Crossref, arXiv, OpenAlex) said about a paper.
// Shared by all drafts and all users, so the same paper is only looked up
// once. Rows here are not tied to a user and are not deleted with an account,
// so nothing taken from a draft may be stored in them:
//  - lookup_key is "doi:<doi>", "arxiv:<id>" or "title:<fingerprint>". The
//    fingerprint is a one-way hash of the reference's title, so the title of
//    an unpublished paper that was not found is never kept.
//  - every other column comes from the catalogue's answer, never from the draft.
export const sourcesTable = pgTable("sources", {
  id: serial("id").primaryKey(),
  lookupKey: text("lookup_key").notNull().unique(),
  status: text("status", { enum: EXISTENCE_STATUSES }).notNull(),
  doi: text("doi"),
  arxivId: text("arxiv_id"),
  openalexId: text("openalex_id"),
  title: text("title"),
  // Family names, in order.
  authors: jsonb("authors").$type<string[]>(),
  year: integer("year"),
  venue: text("venue"),
  // Which catalogue answered: crossref, arxiv, openalex or doi.org.
  foundVia: text("found_via"),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),

  // Trust signals, filled in for found sources (lib/sources/trust.ts).
  // Null retraction_status: no catalogue could be asked about notices.
  retractionStatus: text("retraction_status", { enum: RETRACTION_STATUSES }),
  retractionNotices: jsonb("retraction_notices").$type<RetractionNotice[]>(),
  sourceType: text("source_type", { enum: SOURCE_TYPES }),
  // What the type was decided from, for example "Crossref type: journal-article".
  sourceTypeBasis: text("source_type_basis"),
  publisher: text("publisher"),
  // From OpenAlex.
  citedByCount: integer("cited_by_count"),
  // Which catalogues answered the trust questions: crossref, openalex.
  trustCheckedIn: jsonb("trust_checked_in").$type<string[]>(),
  trustCheckedAt: timestamp("trust_checked_at", { withTimezone: true }),

  // Links to open-access PDFs of this work, as returned by OpenAlex and
  // Semantic Scholar. Null: not asked yet. Only these links (and arXiv's own
  // PDF for an arXiv id) are ever downloaded.
  oaPdfUrls: jsonb("oa_pdf_urls").$type<string[]>(),
  // Which catalogues were asked for links: openalex, semanticscholar.
  oaCheckedIn: jsonb("oa_checked_in").$type<string[]>(),
  // Semantic Scholar's id for this work and its public abstract, saved from the
  // batch lookup so no separate abstract request is needed afterwards.
  s2PaperId: text("s2_paper_id"),
  s2Abstract: text("s2_abstract"),
});

export type Source = typeof sourcesTable.$inferSelect;

export const FULL_TEXT_STATUSES = ["stored", "no_open_version", "fetch_failed"] as const;
export const SOURCE_TEXT_KINDS = ["full_text", "abstract"] as const;
export type SourceTextKind = (typeof SOURCE_TEXT_KINDS)[number];

export type FullTextStatus = (typeof FULL_TEXT_STATUSES)[number];

// One paragraph of a source's body, split into numbered sentences.
export interface SourceParagraph {
  // Paragraph number within the source, starting at 1.
  n: number;
  page: number;
  // The section heading the paragraph sits under ("Abstract" for the abstract).
  section: string | null;
  // n: sentence number within the paragraph, starting at 1.
  sentences: { n: number; text: string }[];
}

// The full text of openly available sources: part of the shared sources
// cache, kept in its own table because it is large. One row per work,
// whichever draft cites it. Holds public, open-access papers only, never
// text from a draft, and is not deleted with an account.
//  - source_key is "arxiv:<id>", "doi:<doi>" or "openalex:<id>".
//  - paragraphs holds the main body plus the abstract. Headers, footers,
//    captions, footnotes and the source's own reference list are left out.
export const sourceTextsTable = pgTable("source_texts", {
  id: serial("id").primaryKey(),
  sourceKey: text("source_key").notNull().unique(),
  status: text("status", { enum: FULL_TEXT_STATUSES }).notNull(),
  // "abstract": the full text is not open, so only the work's public abstract
  // is stored (one paragraph). It is looked at again after 30 days in case a
  // full text has become available.
  kind: text("kind", { enum: SOURCE_TEXT_KINDS }).notNull().default("full_text"),
  // For fetch_failed: timeout, refused, too_large, not_a_pdf, unreadable,
  // too_long, no_text, wrong_document.
  problem: text("problem"),
  paragraphs: jsonb("paragraphs").$type<SourceParagraph[]>(),
  pageCount: integer("page_count"),
  paragraphCount: integer("paragraph_count"),
  sentenceCount: integer("sentence_count"),
  // The link the PDF was downloaded from.
  fetchedFrom: text("fetched_from"),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
});

export type SourceText = typeof sourceTextsTable.$inferSelect;

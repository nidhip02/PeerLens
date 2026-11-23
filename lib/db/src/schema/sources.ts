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
});

export type Source = typeof sourcesTable.$inferSelect;

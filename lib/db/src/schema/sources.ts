import { integer, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

export const EXISTENCE_STATUSES = ["found", "not_found", "ambiguous"] as const;
export type ExistenceStatus = (typeof EXISTENCE_STATUSES)[number];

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
});

export type Source = typeof sourcesTable.$inferSelect;

import { index, integer, pgTable, real, serial, text } from "drizzle-orm/pg-core";
import { draftsTable } from "./drafts";

// The only labels a citation can ever have. There is deliberately no
// "supported" label: when unsure, use "couldnt_check".
export const CITATION_LABELS = [
  "exact_passage",
  "citation_not_supported",
  "couldnt_check",
] as const;
export type CitationLabel = (typeof CITATION_LABELS)[number];

// One row per citing sentence + cited reference. A sentence that cites three
// references has three rows. Rows are deleted with their draft.
export const citationsTable = pgTable(
  "citations",
  {
    id: serial("id").primaryKey(),
    draftId: integer("draft_id")
      .notNull()
      .references(() => draftsTable.id, { onDelete: "cascade" }),
    // Order of appearance in the draft, starting at 1.
    position: integer("position"),
    // Page of the draft the citing sentence is on.
    page: integer("page"),
    // Draft text. The cleanup sets it to null once the draft is past its
    // 24 hours; the rest of the row is kept.
    citingSentence: text("citing_sentence"),
    // Which entry of the draft's reference list is cited, starting at 1.
    referenceIndex: integer("reference_index"),
    referenceText: text("reference_text"),
    referenceTitle: text("reference_title"),
    doi: text("doi"),
    arxivId: text("arxiv_id"),
    existenceStatus: text("existence_status"),
    retractionStatus: text("retraction_status"),
    sourceType: text("source_type"),
    publisher: text("publisher"),
    passage: text("passage"),
    passageLocation: text("passage_location"),
    label: text("label", { enum: CITATION_LABELS }),
    explanation: text("explanation"),
    confidence: real("confidence"),
  },
  (table) => [index("citations_draft_id_idx").on(table.draftId)],
);

export type InsertCitation = typeof citationsTable.$inferInsert;
export type Citation = typeof citationsTable.$inferSelect;

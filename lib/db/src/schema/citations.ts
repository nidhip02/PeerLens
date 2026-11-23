import { index, integer, jsonb, pgTable, real, serial, text } from "drizzle-orm/pg-core";
import { draftsTable } from "./drafts";
import { EXISTENCE_STATUSES, FULL_TEXT_STATUSES, RETRACTION_STATUSES, SOURCE_TYPES, type RetractionNotice } from "./sources";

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
    openalexId: text("openalex_id"),
    // "paper" when the reference is formatted like a journal or conference
    // paper, "other" for books, websites, software and the like.
    referenceKind: text("reference_kind", { enum: ["paper", "other"] }),
    // Whether the open catalogues know the cited work. Null when the lookup
    // itself did not work (for example a catalogue was unreachable).
    existenceStatus: text("existence_status", { enum: EXISTENCE_STATUSES }),
    // Trust signals of the cited source, as reported by Crossref and
    // OpenAlex. Evidence only: they are never combined into a score.
    // Null retraction_status: notices could not be checked.
    retractionStatus: text("retraction_status", { enum: RETRACTION_STATUSES }),
    retractionNotices: jsonb("retraction_notices").$type<RetractionNotice[]>(),
    sourceType: text("source_type", { enum: SOURCE_TYPES }),
    publisher: text("publisher"),
    sourceVenue: text("source_venue"),
    citedByCount: integer("cited_by_count"),
    // Whether the source's full text is stored (source_texts.source_key), and
    // if not, why. Null: not tried (the source was not found).
    fullTextStatus: text("full_text_status", { enum: FULL_TEXT_STATUSES }),
    sourceTextKey: text("source_text_key"),
    // The passage in the source that relates to the citing sentence. Always
    // built by the app from stored sentences of the source (source_texts),
    // never written by the AI model. Pieces that are not next to each other
    // in the source are separated by " […] ".
    passage: text("passage"),
    // Page of the source, such as "Page 4" or "Pages 4–5".
    passageLocation: text("passage_location"),
    // The stored sentences the passage is made of, such as ["P3-S2", "P3-S3"].
    passageSentenceIds: jsonb("passage_sentence_ids").$type<string[]>(),
    // 1: found on the first try. 2: found after the search questions.
    // Null: no passage.
    passageRound: integer("passage_round"),
    // How many sentence numbers the AI model returned that were thrown away
    // because they do not exist or were not among the sentences it was shown.
    passageIdsRejected: integer("passage_ids_rejected"),
    label: text("label", { enum: CITATION_LABELS }),
    explanation: text("explanation"),
    confidence: real("confidence"),
  },
  (table) => [index("citations_draft_id_idx").on(table.draftId)],
);

export type InsertCitation = typeof citationsTable.$inferInsert;
export type Citation = typeof citationsTable.$inferSelect;

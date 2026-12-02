import { boolean, index, integer, jsonb, pgTable, real, serial, text, timestamp } from "drizzle-orm/pg-core";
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

// What kind of difference the judges saw between sentence and passage.
export const MISMATCH_TYPES = ["number", "scope", "strength of wording", "wrong population or setting", "not mentioned", "contradicts"] as const;
export type MismatchType = (typeof MISMATCH_TYPES)[number];

// Which rule of the judging step decided the label.
export const LABEL_RULES = [
  "retracted", // the source was retracted
  "not_found", // a paper-like reference that no catalogue knows
  "no_source", // no source text to compare with
  "no_passage", // source text, but no passage found in it
  "not_judged", // a passage, but the judges could not be asked
  "mismatch", // at least 2 judges saw a mismatch and were sure enough
  "match", // the judges agreed that the passage says what the sentence claims
  "unsure", // everything else
] as const;
export type LabelRule = (typeof LABEL_RULES)[number];

// What the passage of a citation was taken from.
//  - full_text: the open-access full text of the source.
//  - abstract: only the abstract (the full text is not openly available).
//  - uploaded: a PDF of the source that the user uploaded for this draft.
//  - snippets: short passages Semantic Scholar returned for the citing sentence.
export const SOURCE_BASES = ["full_text", "abstract", "uploaded", "snippets"] as const;
export type SourceBasis = (typeof SOURCE_BASES)[number];

// One AI judge's answer about one citation.
export interface JudgeAnswer {
  // 1, 2 or 3.
  judge: number;
  model: string | null;
  // "skipped": the judge was not asked because it could not change the label.
  verdict: "matches" | "mismatch" | "unclear" | "skipped";
  mismatchType: MismatchType | null;
  // The judge's one-sentence reason. It can repeat words of the draft, so
  // the cleanup sets it to null once the draft is past its 24 hours.
  explanation: string | null;
  confidence: number | null;
  // Why the vote was counted as "unclear" without a usable answer:
  // "invalid_answer" (not the JSON asked for), "no_answer" (timed out or
  // refused), "not_set_up" (no model name for this judge). Null otherwise.
  problem: "invalid_answer" | "no_answer" | "not_set_up" | null;
}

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
    // The citation marker as written in that sentence, such as "[3, 5]" or
    // "(Smith et al., 2020)". Draft text too: removed with the sentence.
    marker: text("marker"),
    // Which entry of the draft's reference list is cited, starting at 1.
    referenceIndex: integer("reference_index"),
    referenceText: text("reference_text"),
    referenceTitle: text("reference_title"),
    // As read from the entry of the reference list.
    referenceAuthors: jsonb("reference_authors").$type<string[]>(),
    referenceYear: integer("reference_year"),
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
    sourceBasis: text("source_basis", { enum: SOURCE_BASES }),
    // True while the citation is being checked again against a PDF the user uploaded.
    rechecking: boolean("rechecking").notNull().default(false),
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
    // True when no passage matched the claim and the closest one was shown
    // instead. Such a citation can never be "Exact passage".
    passageDiffers: boolean("passage_differs"),
    // How many sentence numbers the AI model returned that were thrown away
    // because they do not exist or were not among the sentences it was shown.
    passageIdsRejected: integer("passage_ids_rejected"),
    label: text("label", { enum: CITATION_LABELS }),
    // When the user pressed "I fixed this". Null otherwise.
    fixedAt: timestamp("fixed_at", { withTimezone: true }),
    // Why the citation has its label. For the rule "mismatch" this is a
    // judge's sentence, which can repeat words of the draft: the cleanup
    // replaces it once the draft is past its 24 hours.
    explanation: text("explanation"),
    labelRule: text("label_rule", { enum: LABEL_RULES }),
    mismatchType: text("mismatch_type", { enum: MISMATCH_TYPES }),
    // Every judge's answer. One entry when judge 1 said "unclear" (the
    // others are then not asked), otherwise three. Null: judges not asked.
    judgeAnswers: jsonb("judge_answers").$type<JudgeAnswer[]>(),
    // The rule values the label was decided with, so results under different
    // settings can be compared.
    judgeRules: jsonb("judge_rules").$type<{ exactPassageRule: "unanimous" | "majority"; mismatchMinConfidence: number }>(),
    confidence: real("confidence"),
  },
  (table) => [index("citations_draft_id_idx").on(table.draftId)],
);

export type InsertCitation = typeof citationsTable.$inferInsert;
export type Citation = typeof citationsTable.$inferSelect;

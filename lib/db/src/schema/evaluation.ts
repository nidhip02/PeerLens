import { boolean, index, integer, jsonb, pgTable, real, serial, text, timestamp } from "drizzle-orm/pg-core";
import type { JudgeAnswer } from "./citations";
import { EXISTENCE_STATUSES, FULL_TEXT_STATUSES } from "./sources";

// Evaluation: testing the checker on labelled examples (admin page).
//
// These tables are kept apart from drafts on purpose. Evaluation rows are
// never counted as uploads, write no events, and are not touched by the
// 24-hour cleanup. They must only hold public or team-made examples, never
// text from a real user's draft.

// What an example really is, according to the people who labelled it.
export const EVAL_TRUE_LABELS = ["wrong", "correct"] as const;
export type EvalTrueLabel = (typeof EVAL_TRUE_LABELS)[number];

// What ChatGPT or Claude said when the example was pasted in by hand.
export const EVAL_LLM_ANSWERS = ["flag", "fine"] as const;
export type EvalLlmAnswer = (typeof EVAL_LLM_ANSWERS)[number];

// How the judges' votes are turned into a label.
export const EVAL_MODES = ["judge1", "majority", "unanimous"] as const;
export type EvalMode = (typeof EVAL_MODES)[number];

export const evalDatasetsTable = pgTable("eval_datasets", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  rowCount: integer("row_count").notNull(),
  wrongCount: integer("wrong_count").notNull(),
  correctCount: integer("correct_count").notNull(),
  // Rows of the file that were left out (for example "NOT ENOUGH INFO").
  skippedCount: integer("skipped_count").notNull().default(0),
});

export const evalRowsTable = pgTable(
  "eval_rows",
  {
    id: serial("id").primaryKey(),
    datasetId: integer("dataset_id")
      .notNull()
      .references(() => evalDatasetsTable.id, { onDelete: "cascade" }),
    // The "id" column of the file.
    rowKey: text("row_key").notNull(),
    citingSentence: text("citing_sentence").notNull(),
    referenceTitle: text("reference_title"),
    doiOrArxiv: text("doi_or_arxiv"),
    // When given, used instead of fetching the source.
    sourceText: text("source_text"),
    trueLabel: text("true_label", { enum: EVAL_TRUE_LABELS }).notNull(),
    chatgptAnswer: text("chatgpt_answer", { enum: EVAL_LLM_ANSWERS }),
    claudeAnswer: text("claude_answer", { enum: EVAL_LLM_ANSWERS }),
  },
  (table) => [index("eval_rows_dataset_id_idx").on(table.datasetId)],
);

export const EVAL_RUN_STATUSES = ["queued", "running", "done", "stopped"] as const;
export type EvalRunStatus = (typeof EVAL_RUN_STATUSES)[number];

// Why a run stopped before all rows were finished.
export const EVAL_STOP_REASONS = ["stopped_by_admin", "ai_service_not_answering", "server_restarted", "ai_service_not_set_up"] as const;
export type EvalStopReason = (typeof EVAL_STOP_REASONS)[number];

export const evalRunsTable = pgTable(
  "eval_runs",
  {
    id: serial("id").primaryKey(),
    datasetId: integer("dataset_id")
      .notNull()
      .references(() => evalDatasetsTable.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    status: text("status", { enum: EVAL_RUN_STATUSES }).notNull().default("queued"),
    stopReason: text("stop_reason", { enum: EVAL_STOP_REASONS }),
    // Null: every row of the dataset. Otherwise that many rows, chosen at random.
    sampleSize: integer("sample_size"),
    totalRows: integer("total_rows").notNull(),
    // Settings of this run.
    mismatchMinConfidence: real("mismatch_min_confidence").notNull(),
    votingRule: text("voting_rule", { enum: EVAL_MODES }).notNull(),
    // US dollars per million tokens, for the cost column. 0 on a free plan.
    priceInPerMillion: real("price_in_per_million").notNull().default(0),
    priceOutPerMillion: real("price_out_per_million").notNull().default(0),
    // Set when this run re-scores the saved answers of an earlier run
    // instead of asking the AI models again.
    rescoredFromRunId: integer("rescored_from_run_id"),
    // Model names of judges 1 to 3 when the run started.
    judgeModels: jsonb("judge_models").$type<(string | null)[]>(),
  },
  (table) => [index("eval_runs_dataset_id_idx").on(table.datasetId)],
);

// Tokens used for one row. "main" is the main model (finding the passage,
// and judge 1); "others" is judges 2 and 3 together.
export interface EvalUsage {
  main: { requests: number; tokensIn: number; tokensOut: number };
  others: { requests: number; tokensIn: number; tokensOut: number };
}

export const EVAL_RESULT_STATUSES = ["pending", "done", "error"] as const;

// One row of a run. Holds the facts the label is decided from, not the label
// itself: labels are worked out from these facts for each voting rule.
export const evalResultsTable = pgTable(
  "eval_results",
  {
    id: serial("id").primaryKey(),
    runId: integer("run_id")
      .notNull()
      .references(() => evalRunsTable.id, { onDelete: "cascade" }),
    rowId: integer("row_id")
      .notNull()
      .references(() => evalRowsTable.id, { onDelete: "cascade" }),
    // "error": the AI service did not answer, so the row does not count yet.
    status: text("status", { enum: EVAL_RESULT_STATUSES }).notNull().default("pending"),
    // "csv": the file's source_text was used. "fetched": the open-access
    // source was downloaded as for a real draft. Null: no source text.
    sourceFrom: text("source_from", { enum: ["csv", "fetched"] }),
    existenceStatus: text("existence_status", { enum: EXISTENCE_STATUSES }),
    referenceKind: text("reference_kind", { enum: ["paper", "other"] }),
    retracted: boolean("retracted").notNull().default(false),
    fullTextStatus: text("full_text_status", { enum: FULL_TEXT_STATUSES }),
    noPassageExplanation: text("no_passage_explanation"),
    passage: text("passage"),
    passageLocation: text("passage_location"),
    passageRound: integer("passage_round"),
    // Whether every piece of the passage is, word for word, in the source
    // text. Null when there is no passage.
    passageVerbatim: boolean("passage_verbatim"),
    judgeAnswers: jsonb("judge_answers").$type<JudgeAnswer[]>(),
    usage: jsonb("usage").$type<EvalUsage>(),
  },
  (table) => [index("eval_results_run_id_idx").on(table.runId)],
);

export type EvalDataset = typeof evalDatasetsTable.$inferSelect;
export type EvalRow = typeof evalRowsTable.$inferSelect;
export type EvalRun = typeof evalRunsTable.$inferSelect;
export type EvalResult = typeof evalResultsTable.$inferSelect;

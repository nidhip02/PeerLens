import { index, integer, jsonb, pgTable, serial, text, timestamp, unique, varchar } from "drizzle-orm/pg-core";
import { usersTable } from "./auth";
import type { SourceParagraph } from "./sources";

export const DRAFT_STATUSES = ["uploaded", "checking", "done", "failed"] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

// One row per uploaded PDF. Draft text is never stored here: it goes in
// draft_extractions below, which is emptied after 24 hours.
export const draftsTable = pgTable(
  "drafts",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    status: text("status", { enum: DRAFT_STATUSES }).notNull().default("uploaded"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // The uploaded file and all extracted text must be deleted by this time
    // (24 hours after upload).
    deleteAfter: timestamp("delete_after", { withTimezone: true }).notNull(),
    // Must never contain draft text.
    errorMessage: text("error_message"),
    // Where the PDF sits in private storage. Null once the file is deleted.
    storageKey: text("storage_key"),
    sizeBytes: integer("size_bytes"),
    // When the cleanup job deleted the file. Null while the file still exists.
    fileDeletedAt: timestamp("file_deleted_at", { withTimezone: true }),
    // How many times the background check has started on this draft. Stops a
    // draft that crashes the server from being retried forever.
    // No longer used: replaced by check_failures and check_resumes below.
    checkAttempts: integer("check_attempts").notNull().default(0),
    // Real failures of the background check (an error was thrown). A draft is
    // given up on after 3. Resuming after a restart is not a failure.
    checkFailures: integer("check_failures").notNull().default(0),
    // How often the check was picked up again after a server restart. Only a
    // safety stop for a draft that crashes the server every time.
    checkResumes: integer("check_resumes").notNull().default(0),
    // Set while the check is held back because an AI model's allowance for the
    // day is used up. The check carries on by itself after this time.
    waitingForLimitUntil: timestamp("waiting_for_limit_until", { withTimezone: true }),
    // Sentence + reference pairs found in the body. Can be more than the
    // number of citation rows, which is capped. Null until the check has run.
    citationsFound: integer("citations_found"),
    // Citations seen in the text that could not be linked to a reference.
    citationMarkersMissed: integer("citation_markers_missed"),
    // How long each step of the last check took (milliseconds), counts, and how
    // many outside requests each catalogue got. Numbers only, never text.
    checkTimings: jsonb("check_timings").$type<{ stepsMs: Record<string, number>; counts: Record<string, number>; requests: Record<string, number> }>(),
  },
  (table) => [
    index("drafts_user_id_idx").on(table.userId),
    index("drafts_delete_after_idx").on(table.deleteAfter),
  ],
);

// A file the browser has been allowed to send to private storage but that is
// not a draft yet. Rows left here are removed by the cleanup job, together
// with their file, so an unfinished upload never outlives the deletion rule.
export const pendingUploadsTable = pgTable(
  "pending_uploads",
  {
    id: varchar("id").primaryKey(),
    userId: varchar("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    storageKey: text("storage_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("pending_uploads_created_at_idx").on(table.createdAt)],
);

// Temporary home of everything read out of a draft's PDF: the body text and
// the reference list. This is confidential draft text.
//  - The hourly cleanup deletes the row once the draft is past delete_after.
//  - Deleting the draft or the account deletes it too (cascade).
// Anything that must outlive 24 hours belongs in the citations table instead.
export const draftExtractionsTable = pgTable("draft_extractions", {
  draftId: integer("draft_id")
    .primaryKey()
    .references(() => draftsTable.id, { onDelete: "cascade" }),
  pageCount: integer("page_count").notNull(),
  // Lists of { page, kind, score, text }.
  body: jsonb("body").notNull(),
  leftOut: jsonb("left_out").notNull(),
  // List of parsed reference entries.
  references: jsonb("references").notNull(),
  // "sources" once steps 1 to 5 (reading, references, existence, trust signals,
  // full texts) are finished and saved here, so a restart can skip them.
  stepsDone: text("steps_done"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Text of a cited paper that the user uploaded for one reference of one draft.
// The PDF itself is deleted as soon as its text has been read. Like the
// extracted text of the draft, this row is private to the user, is never
// shared with other drafts or users, and is deleted by the hourly cleanup
// once the draft is past delete_after (or with the draft / account).
export const draftSourceUploadsTable = pgTable(
  "draft_source_uploads",
  {
    id: serial("id").primaryKey(),
    draftId: integer("draft_id")
      .notNull()
      .references(() => draftsTable.id, { onDelete: "cascade" }),
    // Which entry of the draft's reference list this paper is.
    referenceIndex: integer("reference_index").notNull(),
    paragraphs: jsonb("paragraphs").$type<SourceParagraph[]>().notNull(),
    pageCount: integer("page_count"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique("draft_source_uploads_draft_ref_unique").on(table.draftId, table.referenceIndex)],
);

export type InsertDraft = typeof draftsTable.$inferInsert;
export type Draft = typeof draftsTable.$inferSelect;

// Passages Semantic Scholar's snippet search returned for one citing sentence of
// one draft. The key is a one-way hash of the sentence, so the sentence itself is
// not stored; the passages are public text of the cited paper. Private to the
// draft: never shared, deleted by cleanup at 24 hours and with the draft.
export const draftSnippetsTable = pgTable(
  "draft_snippets",
  {
    id: serial("id").primaryKey(),
    draftId: integer("draft_id")
      .notNull()
      .references(() => draftsTable.id, { onDelete: "cascade" }),
    referenceIndex: integer("reference_index").notNull(),
    sentenceHash: text("sentence_hash").notNull(),
    // Empty when Semantic Scholar had no usable snippet (also remembered).
    paragraphs: jsonb("paragraphs").$type<SourceParagraph[]>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique("draft_snippets_unique").on(table.draftId, table.referenceIndex, table.sentenceHash)],
);

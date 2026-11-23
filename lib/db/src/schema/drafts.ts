import { index, integer, pgTable, serial, text, timestamp, varchar } from "drizzle-orm/pg-core";
import { usersTable } from "./auth";

export const DRAFT_STATUSES = ["uploaded", "checking", "done", "failed"] as const;
export type DraftStatus = (typeof DRAFT_STATUSES)[number];

// One row per uploaded PDF. Draft text is never stored here.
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

export type InsertDraft = typeof draftsTable.$inferInsert;
export type Draft = typeof draftsTable.$inferSelect;

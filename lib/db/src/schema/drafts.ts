import { index, pgTable, serial, text, timestamp, varchar } from "drizzle-orm/pg-core";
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
  },
  (table) => [
    index("drafts_user_id_idx").on(table.userId),
    index("drafts_delete_after_idx").on(table.deleteAfter),
  ],
);

export type InsertDraft = typeof draftsTable.$inferInsert;
export type Draft = typeof draftsTable.$inferSelect;

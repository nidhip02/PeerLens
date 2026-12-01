import { boolean, index, uniqueIndex, integer, pgTable, serial, text, timestamp, varchar } from "drizzle-orm/pg-core";
import { usersTable } from "./auth";
import { citationsTable } from "./citations";

// A user telling us whether a citation's label was right.
export const feedbackTable = pgTable(
  "feedback",
  {
    id: serial("id").primaryKey(),
    citationId: integer("citation_id")
      .notNull()
      .references(() => citationsTable.id, { onDelete: "cascade" }),
    userId: varchar("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    wasRight: boolean("was_right").notNull(),
    comment: text("comment"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("feedback_citation_id_idx").on(table.citationId), uniqueIndex("feedback_citation_user_idx").on(table.citationId, table.userId)],
);

export type InsertFeedback = typeof feedbackTable.$inferInsert;
export type Feedback = typeof feedbackTable.$inferSelect;

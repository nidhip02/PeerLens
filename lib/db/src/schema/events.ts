import { index, pgTable, serial, text, timestamp, varchar } from "drizzle-orm/pg-core";
import { usersTable } from "./auth";

export const EVENT_TYPES = ["page_visit", "sign_up", "upload", "re_upload"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

// Usage counters only. This table has no free-text column on purpose, so
// draft text can never end up in it.
export const eventsTable = pgTable(
  "events",
  {
    id: serial("id").primaryKey(),
    // Null for visitors who are not signed in.
    userId: varchar("user_id").references(() => usersTable.id, { onDelete: "set null" }),
    type: text("type", { enum: EVENT_TYPES }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("events_type_created_at_idx").on(table.type, table.createdAt)],
);

export type InsertEvent = typeof eventsTable.$inferInsert;
export type Event = typeof eventsTable.$inferSelect;

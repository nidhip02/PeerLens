import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Passages already found for a citing sentence in a public source text, so the
// AI is not asked twice. Shared by all drafts and never deleted with an account,
// so it holds no draft text: the key is a one-way hash of the source text and
// the citing sentence, and the value is only sentence numbers of the public
// source and where they are. The passage itself is rebuilt from the stored
// source text every time it is used.
export const passageCacheTable = pgTable("passage_cache", {
  key: text("key").primaryKey(),
  sentenceIds: jsonb("sentence_ids").$type<string[]>().notNull(),
  round: integer("round").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

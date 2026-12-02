import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Small switches set by an admin. Holds no draft text.
export const appSettingsTable = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

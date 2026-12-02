import { date, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

// What each AI model has been asked today and what the service said about its
// limits. Numbers and model names only: nothing about any request.
export const llmModelUsageTable = pgTable(
  "llm_model_usage",
  {
    model: text("model").notNull(),
    // UTC day.
    day: date("day").notNull(),
    requests: integer("requests").notNull().default(0),
    tokensIn: integer("tokens_in").notNull().default(0),
    tokensOut: integer("tokens_out").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.model, table.day] })],
);

export const llmModelStateTable = pgTable("llm_model_state", {
  model: text("model").primaryKey(),
  // Learned from the service's "too many tokens today" answer, or set with LLM_DAILY_TOKEN_LIMITS.
  dailyTokenLimit: integer("daily_token_limit"),
  // From the rate-limit headers of the last answer.
  tokensPerMinuteLimit: integer("tokens_per_minute_limit"),
  remainingTokensMinute: integer("remaining_tokens_minute"),
  remainingRequestsDay: integer("remaining_requests_day"),
  // The service refused for today's allowance until this time.
  blockedUntil: timestamp("blocked_until", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

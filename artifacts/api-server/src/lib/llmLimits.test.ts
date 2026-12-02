import assert from "node:assert/strict";
import { test } from "node:test";
import { readDailyLimit } from "./llmLimits";

const seconds = (t: string) => (t === "6m57.312s" ? 417312 : null);
test("daily token limit message", () => {
  const r = readDailyLimit("Rate limit reached on tokens per day (TPD): Limit 200000, Used 199763, Requested 1203. Please try again in 6m57.312s.", seconds);
  assert.deepEqual(r, { limit: 200000, waitMs: 417312 });
});
test("per-minute limit is not a daily limit", () => {
  assert.equal(readDailyLimit("Rate limit reached on tokens per minute (TPM): Limit 8000, Used 7000. Please try again in 5s.", seconds), null);
});

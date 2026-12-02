import assert from "node:assert/strict";
import { test } from "node:test";
import { readDailyLimit } from "./llmLimits";

const seconds = (t: string) => (t === "6m57.312s" ? 417312 : t === "5s" ? 5000 : null);
test("daily token limit message", () => {
  const r = readDailyLimit("Rate limit reached on tokens per day (TPD): Limit 200000, Used 199763, Requested 1203. Please try again in 6m57.312s.", seconds);
  assert.deepEqual(r, { kind: "TPD", limit: 200000, used: 199763, requested: 1203, waitMs: 417312 });
});
test("no retry time in the message gives null", () => {
  const r = readDailyLimit("Rate limit reached on tokens per day (TPD): Limit 200000, Used 199763, Requested 1203.", seconds);
  assert.equal(r?.waitMs, null);
});
test("per-minute limit is not a daily limit", () => {
  assert.equal(readDailyLimit("Rate limit reached on tokens per minute (TPM): Limit 8000, Used 7000. Please try again in 5s.", seconds), null);
});

import { appSettingsTable, db } from "@workspace/db";
import { eq } from "drizzle-orm";
import { LlmLimitError } from "./llmLimits";

// The admin's kill switch. While it is on, no draft check starts, a running
// check stops at its next step (what is finished stays saved), and no AI
// model is asked. Until an admin has chosen, checking is paused: after a
// restart nothing may start by itself.
const KEY = "checks_paused";
const CACHE_MS = 3_000;
let cached: { value: boolean; at: number } | null = null;

// A kind of LlmLimitError on purpose: every place that already lets a limit
// stop the work (instead of turning it into "Couldn't check") also lets the
// pause stop it.
export class ChecksPausedError extends LlmLimitError {
  constructor() {
    super("paused", new Date(Date.now() + 60_000));
  }
}

export async function checksPaused(): Promise<boolean> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  const [row] = await db.select().from(appSettingsTable).where(eq(appSettingsTable.key, KEY));
  // A database that cannot be read must not let checks run.
  const value = row ? row.value === "1" : true;
  cached = { value, at: Date.now() };
  return value;
}

export async function setChecksPaused(paused: boolean) {
  const value = paused ? "1" : "0";
  await db.insert(appSettingsTable).values({ key: KEY, value }).onConflictDoUpdate({ target: appSettingsTable.key, set: { value, updatedAt: new Date() } });
  cached = { value: paused, at: Date.now() };
}

export async function throwIfPaused() {
  if (await checksPaused().catch(() => true)) throw new ChecksPausedError();
}

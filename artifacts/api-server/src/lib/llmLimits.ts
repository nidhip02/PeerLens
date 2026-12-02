// Keeps count of what each AI model was asked today and what the service said
// about its limits, so a check is not started when it would run out halfway.
// Numbers and model names only. Nothing about any request is kept.

import { db, llmModelStateTable, llmModelUsageTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";

// The service refused because the allowance for the day is used up.
export class LlmLimitError extends Error {
  constructor(public model: string, public until: Date) {
    super("The AI model's allowance for today is used up");
  }
}

const utcDay = (date = new Date()) => date.toISOString().slice(0, 10);
const nextUtcMidnight = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
};

// Optional setting: LLM_DAILY_TOKEN_LIMITS="model-a=200000,model-b=500000".
function configuredLimits(): Map<string, number> {
  const map = new Map<string, number>();
  for (const part of (process.env.LLM_DAILY_TOKEN_LIMITS ?? "").split(",")) {
    const [model, value] = part.split("=").map((x) => x.trim());
    if (model && Number(value) > 0) map.set(model, Number(value));
  }
  return map;
}

// Room kept free so that a check that starts can also finish: 10% of the day's
// allowance, at least this many tokens.
const MIN_RESERVE_TOKENS = 20_000;

interface State {
  dailyTokenLimit: number | null;
  tokensPerMinuteLimit: number | null;
  remainingTokensMinute: number | null;
  remainingRequestsDay: number | null;
  blockedUntil: Date | null;
}
const states = new Map<string, State>();
const usedToday = new Map<string, { day: string; requests: number; tokensIn: number; tokensOut: number }>();

async function loadState(model: string): Promise<State> {
  let state = states.get(model);
  if (state) return state;
  const [row] = await db.select().from(llmModelStateTable).where(eq(llmModelStateTable.model, model)).catch(() => []);
  state = {
    dailyTokenLimit: row?.dailyTokenLimit ?? null,
    tokensPerMinuteLimit: row?.tokensPerMinuteLimit ?? null,
    remainingTokensMinute: row?.remainingTokensMinute ?? null,
    remainingRequestsDay: row?.remainingRequestsDay ?? null,
    blockedUntil: row?.blockedUntil ?? null,
  };
  states.set(model, state);
  return state;
}

function saveState(model: string, state: State) {
  void db
    .insert(llmModelStateTable)
    .values({ model, ...state })
    .onConflictDoUpdate({ target: llmModelStateTable.model, set: { ...state, updatedAt: new Date() } })
    .catch(() => {});
}

// After every answer: the service's rate-limit headers.
export async function noteHeaders(model: string, headers: Headers) {
  const state = await loadState(model);
  const number = (name: string) => {
    const raw = headers.get(name);
    return raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : null;
  };
  state.remainingTokensMinute = number("x-ratelimit-remaining-tokens") ?? state.remainingTokensMinute;
  state.tokensPerMinuteLimit = number("x-ratelimit-limit-tokens") ?? state.tokensPerMinuteLimit;
  state.remainingRequestsDay = number("x-ratelimit-remaining-requests") ?? state.remainingRequestsDay;
  saveState(model, state);
}

// After every answer: tokens used (kept per model and day).
export async function noteUsage(model: string, tokensIn: number, tokensOut: number) {
  const day = utcDay();
  const current = usedToday.get(model);
  if (!current || current.day !== day) await loadUsage(model);
  const entry = usedToday.get(model)!;
  entry.requests++;
  entry.tokensIn += tokensIn;
  entry.tokensOut += tokensOut;
  void db
    .insert(llmModelUsageTable)
    .values({ model, day, requests: 1, tokensIn, tokensOut })
    .onConflictDoUpdate({
      target: [llmModelUsageTable.model, llmModelUsageTable.day],
      set: { requests: sql`${llmModelUsageTable.requests} + 1`, tokensIn: sql`${llmModelUsageTable.tokensIn} + ${tokensIn}`, tokensOut: sql`${llmModelUsageTable.tokensOut} + ${tokensOut}` },
    })
    .catch(() => {});
}

async function loadUsage(model: string) {
  const day = utcDay();
  const [row] = await db.select().from(llmModelUsageTable).where(sql`${llmModelUsageTable.model} = ${model} and ${llmModelUsageTable.day} = ${day}`).catch(() => []);
  usedToday.set(model, { day, requests: row?.requests ?? 0, tokensIn: row?.tokensIn ?? 0, tokensOut: row?.tokensOut ?? 0 });
}

// "Rate limit reached ... on tokens per day (TPD): Limit 200000, Used 199763,
// Requested 1203. Please try again in 6m57.312s." Returns null for any other
// kind of "too many requests" (per minute). waitMs is null when the message
// gives no retry time.
export interface DailyRefusal {
  kind: "TPD" | "RPD";
  limit: number | null;
  used: number | null;
  requested: number | null;
  waitMs: number | null;
}
export function readDailyLimit(body: string, parseDuration: (text: string) => number | null): DailyRefusal | null {
  const kind = /\b(TPD|RPD)\b/.exec(body)?.[1] as "TPD" | "RPD" | undefined;
  if (!kind) return null;
  const num = (re: RegExp) => {
    const raw = re.exec(body)?.[1];
    return raw !== undefined && Number.isFinite(Number(raw)) ? Number(raw) : null;
  };
  const duration = /try again in ([0-9hms.]*[0-9hms])/.exec(body)?.[1];
  return {
    kind,
    limit: kind === "TPD" ? num(/Limit (\d+)/) : null,
    used: kind === "TPD" ? num(/Used (\d+)/) : null,
    requested: kind === "TPD" ? num(/Requested (\d+)/) : null,
    waitMs: duration ? parseDuration(duration) : null,
  };
}

const MINUTE = 60_000;
// With no retry time from the service: wait 30 minutes, then 60, then 120 (the longest wait).
const FALLBACK_WAITS_MS = [30 * MINUTE, 60 * MINUTE, 120 * MINUTE];
export const MAX_WAIT_MS = 120 * MINUTE;

// What the service said about the daily allowance the last time it refused:
// how many tokens were free, and how fast tokens become free again (Groq's
// allowance is a rolling 24 hours). Only numbers; kept in memory.
interface Refusal {
  at: number;
  free: number;
  tokensPerMs: number | null;
}
const refusals = new Map<string, Refusal>();
const refusalsInARow = new Map<string, number>();

// The service refused for today's allowance. Waits at least as long as the
// service says, and longer when the refusal shows the draft needs more than
// is free. Without a retry time: 30, 60, then 120 minutes.
export async function noteDailyLimitReached(model: string, refusal: DailyRefusal, retryAfterMs: number | null, neededTokens: number): Promise<Date> {
  const state = await loadState(model);
  const inARow = (refusalsInARow.get(model) ?? 0) + 1;
  refusalsInARow.set(model, inARow);
  const given = refusal.waitMs ?? retryAfterMs;
  let wait = given ?? FALLBACK_WAITS_MS[Math.min(inARow, FALLBACK_WAITS_MS.length) - 1];
  if (refusal.limit !== null && refusal.used !== null && refusal.requested !== null) {
    const free = Math.max(0, refusal.limit - refusal.used);
    const missing = refusal.requested - free;
    const tokensPerMs = given && missing > 0 ? missing / given : null;
    refusals.set(model, { at: Date.now(), free, tokensPerMs });
    if (tokensPerMs && neededTokens > free) wait = Math.max(wait, (neededTokens - free) / tokensPerMs);
  }
  wait = Math.min(wait, MAX_WAIT_MS);
  state.blockedUntil = new Date(Date.now() + wait + 5_000);
  if (refusal.limit) state.dailyTokenLimit = refusal.limit;
  saveState(model, state);
  return state.blockedUntil;
}

// A call went through: the refusal history of this model is out of date.
export function noteAllowed(model: string) {
  refusals.delete(model);
  refusalsInARow.delete(model);
}

// Tokens the service most recently said are free for this model, plus what has
// been freed since (estimated from the speed of the last refusal).
function estimatedFree(model: string): { free: number; tokensPerMs: number | null } | null {
  const r = refusals.get(model);
  if (!r) return null;
  return { free: r.free + (r.tokensPerMs ? r.tokensPerMs * (Date.now() - r.at) : 0), tokensPerMs: r.tokensPerMs };
}

export interface Hold {
  until: Date;
  models: string[];
}

// Whether a new check should wait: some model it needs is blocked, or has too
// little of today's allowance left to finish a check.
// neededTokens: what the draft still needs in all; each model is assumed to
// need an equal share of it.
export async function holdForLimits(models: string[], neededTokens = 0): Promise<Hold | null> {
  let until: Date | null = null;
  const held: string[] = [];
  const limits = configuredLimits();
  const distinct = new Set(models);
  const share = Math.ceil(neededTokens / Math.max(1, distinct.size));
  for (const model of distinct) {
    const state = await loadState(model);
    let modelUntil: Date | null = null;
    if (state.blockedUntil && state.blockedUntil.getTime() > Date.now()) modelUntil = state.blockedUntil;
    const limit = limits.get(model) ?? state.dailyTokenLimit;
    // The service's last refusal said how much was free: start only when the draft's share fits.
    const free = estimatedFree(model);
    if (!modelUntil && free && free.tokensPerMs && share > free.free) {
      modelUntil = new Date(Date.now() + Math.min(Math.max((share - free.free) / free.tokensPerMs, MINUTE), MAX_WAIT_MS));
    }
    if (!modelUntil && limit) {
      if (usedToday.get(model)?.day !== utcDay()) await loadUsage(model);
      const used = usedToday.get(model)!;
      if (limit - (used.tokensIn + used.tokensOut) < Math.max(limit * 0.1, MIN_RESERVE_TOKENS)) modelUntil = nextUtcMidnight();
    }
    if (modelUntil) {
      held.push(model);
      if (!until || modelUntil > until) until = modelUntil;
    }
  }
  return until ? { until, models: held } : null;
}

export interface ModelUsageReport {
  model: string;
  requestsToday: number;
  tokensInToday: number;
  tokensOutToday: number;
  dailyTokenLimit: number | null;
  tokensLeftToday: number | null;
  tokensPerMinuteLimit: number | null;
  remainingTokensMinute: number | null;
  remainingRequestsDay: number | null;
  blockedUntil: string | null;
}

export async function usageReport(models: string[]): Promise<ModelUsageReport[]> {
  const limits = configuredLimits();
  const report: ModelUsageReport[] = [];
  for (const model of new Set(models)) {
    const state = await loadState(model);
    if (usedToday.get(model)?.day !== utcDay()) await loadUsage(model);
    const used = usedToday.get(model)!;
    const limit = limits.get(model) ?? state.dailyTokenLimit;
    report.push({
      model,
      requestsToday: used.requests,
      tokensInToday: used.tokensIn,
      tokensOutToday: used.tokensOut,
      dailyTokenLimit: limit,
      tokensLeftToday: limit ? Math.max(0, limit - used.tokensIn - used.tokensOut) : null,
      tokensPerMinuteLimit: state.tokensPerMinuteLimit,
      remainingTokensMinute: state.remainingTokensMinute,
      remainingRequestsDay: state.remainingRequestsDay,
      blockedUntil: state.blockedUntil && state.blockedUntil.getTime() > Date.now() ? state.blockedUntil.toISOString() : null,
    });
  }
  return report;
}

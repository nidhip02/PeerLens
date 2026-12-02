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
// kind of "too many requests" (per minute).
export function readDailyLimit(body: string, parseDuration: (text: string) => number | null): { limit: number | null; waitMs: number } | null {
  const kind = /\b(TPD|RPD)\b/.exec(body)?.[1];
  if (!kind) return null;
  const limit = Number(/Limit (\d+)/.exec(body)?.[1]);
  const wait = parseDuration(/try again in ([0-9hms.]*[0-9hms])/.exec(body)?.[1] ?? "");
  return { limit: kind === "TPD" && Number.isFinite(limit) ? limit : null, waitMs: wait ?? 60 * 60 * 1000 };
}

// The service refused for today's allowance.
export async function noteDailyLimitReached(model: string, limit: number | null, waitMs: number): Promise<Date> {
  const state = await loadState(model);
  state.blockedUntil = new Date(Date.now() + waitMs + 5_000);
  if (limit) state.dailyTokenLimit = limit;
  saveState(model, state);
  return state.blockedUntil;
}

export interface Hold {
  until: Date;
  models: string[];
}

// Whether a new check should wait: some model it needs is blocked, or has too
// little of today's allowance left to finish a check.
export async function holdForLimits(models: string[]): Promise<Hold | null> {
  let until: Date | null = null;
  const held: string[] = [];
  const limits = configuredLimits();
  for (const model of new Set(models)) {
    const state = await loadState(model);
    let modelUntil: Date | null = null;
    if (state.blockedUntil && state.blockedUntil.getTime() > Date.now()) modelUntil = state.blockedUntil;
    const limit = limits.get(model) ?? state.dailyTokenLimit;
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

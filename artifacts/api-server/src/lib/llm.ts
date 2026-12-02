// Talks to the AI model through any OpenAI-compatible API (Groq is one).
// The main model's settings: LLM_BASE_URL, LLM_API_KEY, LLM_MODEL. The judges
// of step 7 have their own settings (lib/judges/config.ts).
//
// Nothing sent to or received from the model is ever logged.

import { AsyncLocalStorage } from "node:async_hooks";
import { db, eventsTable } from "@workspace/db";
import { addRequests, countRequest, maxRequests } from "./timing";
import { throwIfPaused } from "./pause";
import { LlmLimitError, noteAllowed, noteDailyLimitReached, noteHeaders, noteUsage, readDailyLimit } from "./llmLimits";

export { LlmLimitError };

export class LlmNotConfiguredError extends Error {}
export class LlmRequestError extends Error {
  constructor(public status: number) {
    super(`LLM request failed with status ${status}`);
  }
}

export interface LlmProvider {
  baseUrl: string;
  apiKey: string;
  model: string;
}

function settings(): LlmProvider | null {
  const baseUrl = process.env.LLM_BASE_URL?.trim().replace(/\/+$/, "");
  const apiKey = process.env.LLM_API_KEY?.trim();
  const model = process.env.LLM_MODEL?.trim();
  if (!baseUrl || !apiKey || !model) return null;
  return { baseUrl, apiKey, model };
}

// The main model: reads reference lists and finds passages.
export function mainProvider(): LlmProvider | null {
  return settings();
}

export function llmConfigured(): boolean {
  return settings() !== null;
}

// Counting tokens, for the evaluation's cost column. Everything asked inside
// meterUsage() is added up per model name. Only numbers are kept, no text.
export interface ModelUsage {
  requests: number;
  tokensIn: number;
  tokensOut: number;
}
const usageMeter = new AsyncLocalStorage<Map<string, ModelUsage>>();

export async function meterUsage<T>(work: () => Promise<T>): Promise<{ result: T; usage: Map<string, ModelUsage> }> {
  const usage = new Map<string, ModelUsage>();
  const result = await usageMeter.run(usage, work);
  return { result, usage };
}

function countUsage(model: string, tokensIn: unknown, tokensOut: unknown) {
  const meter = usageMeter.getStore();
  if (!meter) {
    // A request for a real draft: keep a count (numbers only) for the admin
    // Metrics tab. Evaluation requests are metered above and not counted here.
    void db
      .insert(eventsTable)
      .values({
        type: "llm_call",
        tokensIn: typeof tokensIn === "number" ? Math.round(tokensIn) : null,
        tokensOut: typeof tokensOut === "number" ? Math.round(tokensOut) : null,
      })
      .catch(() => {});
    return;
  }
  const entry = meter.get(model) ?? { requests: 0, tokensIn: 0, tokensOut: 0 };
  entry.requests++;
  if (typeof tokensIn === "number") entry.tokensIn += tokensIn;
  if (typeof tokensOut === "number") entry.tokensOut += tokensOut;
  meter.set(model, entry);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Some OpenAI-compatible servers do not know the "JSON only" switch. If one
// rejects it, stop sending it to that model; the prompt asks for JSON only
// as well.
const noJsonMode = new Set<string>();

// Sends one question to the main model and returns its answer as text.
// Reading the reference list can use its own model (LLM_MODEL_PARSE).
export async function askForJson(system: string, user: string): Promise<string> {
  const config = settings();
  if (!config) throw new LlmNotConfiguredError();
  const model = process.env.LLM_MODEL_PARSE?.trim();
  return askProvider(model ? { ...config, model } : config, system, user);
}

// What the draft being checked still needs, in tokens (set by the check job
// before it starts); used to decide how long to wait after a daily refusal.
let tokensNeeded = 0;
export function setTokensNeeded(tokens: number) {
  tokensNeeded = tokens;
}

// Every model the check can ask, for the admin page and the daily-limit check.
export function modelsInUse(): string[] {
  const main = process.env.LLM_MODEL?.trim();
  if (!main) return [];
  const names = [main, process.env.LLM_MODEL_PARSE, process.env.LLM_MODEL_PASSAGE, process.env.LLM_MODEL_2, process.env.LLM_MODEL_3];
  return [...new Set(names.map((n) => n?.trim()).filter((n): n is string => !!n))];
}

// The passage step can use its own model (LLM_MODEL_PASSAGE), so that it has
// its own rate limit instead of sharing judge 1's. Same provider and key.
export async function askForPassage(system: string, user: string): Promise<string> {
  // The answer is a short list of sentence numbers or a few questions.
  const config = settings();
  if (!config) throw new LlmNotConfiguredError();
  const model = process.env.LLM_MODEL_PASSAGE?.trim();
  return askProvider(model ? { ...config, model } : config, system, user, 60_000, { maxTokens: 300 });
}

// What the service said about its limits in its last answer, per model. The
// limits belong to each model separately, so each model has its own entry.
// Only numbers are kept.
const limits = new Map<string, { remainingTokens: number; resetAt: number }>();

// "7.66s", "577ms", "1m26.4s" -> milliseconds.
function parseDuration(text: string | null): number | null {
  if (!text) return null;
  const match = /^(?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)s)?(?:([\d.]+)ms)?$/.exec(text.trim());
  if (!match) return null;
  const [, h, m, sec, ms] = match;
  const total = Number(h ?? 0) * 3_600_000 + Number(m ?? 0) * 60_000 + Number(sec ?? 0) * 1000 + Number(ms ?? 0);
  return Number.isFinite(total) ? total : null;
}

function rememberLimits(key: string, headers: Headers) {
  const remaining = Number(headers.get("x-ratelimit-remaining-tokens"));
  const reset = parseDuration(headers.get("x-ratelimit-reset-tokens"));
  if (headers.get("x-ratelimit-remaining-tokens") !== null && Number.isFinite(remaining)) {
    limits.set(key, { remainingTokens: remaining, resetAt: Date.now() + (reset ?? 60_000) });
  }
}

// Waits only as long as needed: when the last answer said too few tokens are
// left for this question, wait until the allowance is refilled.
async function waitForAllowance(key: string, estimatedTokens: number) {
  const state = limits.get(key);
  if (!state) return;
  const wait = state.resetAt - Date.now();
  if (wait <= 0) {
    limits.delete(key);
    return;
  }
  if (state.remainingTokens < estimatedTokens) {
    countRequest("ai_waits_for_limit");
    await sleep(Math.min(wait + 100, 65_000));
    limits.delete(key);
  }
}

// Sends one question to a model and returns its answer as text.
// Temperature 0: the same input should give the same answer.
export interface AskOptions {
  // Upper limit for the answer, in tokens. For a thinking model this includes
  // the thinking, so it must leave room for it.
  maxTokens?: number;
  // A reply cut off by maxTokens is asked again once with double the limit, up to this many tokens.
  retryCutOffUpTo?: number;
  // "judge": record how many tokens the replies really use, per model (numbers only).
  role?: "judge";
}

// Thinking ("reasoning") models spend most of their answer tokens thinking.
// These get the lowest thinking setting their API allows. Groq: the gpt-oss
// models accept "low"; the Qwen3 models accept "none".
function reasoningSetting(model: string): string | null {
  const name = model.toLowerCase();
  if (name.includes("gpt-oss")) return "low";
  if (name.includes("qwen3")) return "none";
  return null;
}

// Models that rejected the reasoning setting: it is not sent to them again.
const noReasoningSetting = new Set<string>();

export async function askProvider(config: LlmProvider, system: string, user: string, timeoutMs = 60_000, options: AskOptions = {}): Promise<string> {
  const key = config.baseUrl + " " + config.model;
  const reasoning = reasoningSetting(config.model);
  // Rough size of the question in tokens, plus room for the answer.
  const estimatedTokens = Math.ceil((system.length + user.length) / 3.5) + 600;
  let maxTokens = options.maxTokens;
  let retriedCutOff = false;
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    await throwIfPaused(); // the admin's kill switch: no AI call while paused
    await waitForAllowance(key, estimatedTokens);
    countRequest("ai_calls");
    try {
      response = await fetch(`${config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({
          model: config.model,
          temperature: 0,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          ...(noJsonMode.has(key) ? {} : { response_format: { type: "json_object" } }),
          ...(maxTokens ? { max_tokens: maxTokens } : {}),
          ...(reasoning && !noReasoningSetting.has(key) ? { reasoning_effort: reasoning } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // Network problem or timeout.
      if (attempt >= 2) throw new LlmRequestError(0);
      await sleep(2000 * (attempt + 1));
      continue;
    }

    rememberLimits(key, response.headers);
    void noteHeaders(config.model, response.headers);
    if (response.ok) {
      const data = (await response.json()) as { choices?: { message?: { content?: unknown }; finish_reason?: unknown }[]; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } };
      countUsage(config.model, data.usage?.prompt_tokens, data.usage?.completion_tokens);
      if (typeof data.usage?.prompt_tokens === "number") addRequests("ai_tokens_in", data.usage.prompt_tokens);
      if (typeof data.usage?.completion_tokens === "number") addRequests("ai_tokens_out", data.usage.completion_tokens);
      const tokensInNow = typeof data.usage?.prompt_tokens === "number" ? data.usage.prompt_tokens : 0;
      const tokensOutNow = typeof data.usage?.completion_tokens === "number" ? data.usage.completion_tokens : 0;
      void noteUsage(config.model, tokensInNow, tokensOutNow);
      noteAllowed(config.model);
      addRequests("tokens_in:" + config.model, tokensInNow);
      addRequests("tokens_out:" + config.model, tokensOutNow);
      if (options.role === "judge") {
        addRequests("judge_replies:" + config.model, 1);
        addRequests("judge_out_tokens:" + config.model, tokensOutNow);
        maxRequests("judge_out_max:" + config.model, tokensOutNow);
      }
      const content = data.choices?.[0]?.message?.content;
      if (data.choices?.[0]?.finish_reason === "length") {
        countRequest("ai_cut_off");
        // Once more with room for the thinking; only a second cut-off counts as no answer.
        if (options.retryCutOffUpTo && maxTokens && !retriedCutOff) {
          retriedCutOff = true;
          maxTokens = Math.min(maxTokens * 2, options.retryCutOffUpTo);
          countRequest("ai_cut_off_retries");
          continue;
        }
        return "";
      }
      return typeof content === "string" ? content : "";
    }

    // The reply is read only for its numbers (which limit was reached), never logged.
    const body = await response.text().catch(() => "");
    if (response.status === 429) {
      const daily = readDailyLimit(body, parseDuration);
      if (daily) {
        // Today's allowance is used up: waiting a few seconds will not help.
        countRequest("ai_daily_limit");
        const retryAfter = Number(response.headers.get("retry-after"));
        const retryAfterMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null;
        throw new LlmLimitError(config.model, await noteDailyLimitReached(config.model, daily, retryAfterMs, tokensNeeded));
      }
    }

    if (response.status === 400 && reasoning && !noReasoningSetting.has(key)) {
      // The model may not know the reasoning setting: try again without it.
      noReasoningSetting.add(key);
      if (attempt >= 2) throw new LlmRequestError(400);
      continue;
    }
    if (response.status === 400 && !noJsonMode.has(key)) {
      // Either the switch is unknown, or the model's answer was not valid
      // JSON (Groq reports that as 400). Try once more without the switch.
      noJsonMode.add(key);
      if (attempt >= 2) throw new LlmRequestError(400);
      continue;
    }
    // Too many requests, or the service is busy: wait, then try again.
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      if (response.status === 429) countRequest("ai_429");
      const wait = Number(response.headers.get("retry-after"));
      await sleep(Math.min(Number.isFinite(wait) && wait > 0 ? wait * 1000 : 3000 * (attempt + 1), 65_000));
      limits.delete(key);
      continue;
    }
    throw new LlmRequestError(response.status);
  }
}

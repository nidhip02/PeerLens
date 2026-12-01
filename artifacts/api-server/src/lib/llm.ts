// Talks to the AI model through any OpenAI-compatible API (Groq is one).
// The main model's settings: LLM_BASE_URL, LLM_API_KEY, LLM_MODEL. The judges
// of step 7 have their own settings (lib/judges/config.ts).
//
// Nothing sent to or received from the model is ever logged.

import { AsyncLocalStorage } from "node:async_hooks";
import { db, eventsTable } from "@workspace/db";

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
export async function askForJson(system: string, user: string): Promise<string> {
  const config = settings();
  if (!config) throw new LlmNotConfiguredError();
  return askProvider(config, system, user);
}

// Sends one question to a model and returns its answer as text.
// Temperature 0: the same input should give the same answer.
export async function askProvider(config: LlmProvider, system: string, user: string, timeoutMs = 60_000): Promise<string> {
  const key = config.baseUrl + " " + config.model;
  for (let attempt = 0; ; attempt++) {
    let response: Response;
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
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // Network problem or timeout.
      if (attempt >= 2) throw new LlmRequestError(0);
      await sleep(2000 * (attempt + 1));
      continue;
    }

    if (response.ok) {
      const data = (await response.json()) as { choices?: { message?: { content?: unknown } }[]; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } };
      countUsage(config.model, data.usage?.prompt_tokens, data.usage?.completion_tokens);
      const content = data.choices?.[0]?.message?.content;
      return typeof content === "string" ? content : "";
    }

    // Empty the reply without reading it into a log.
    await response.text().catch(() => "");

    if (response.status === 400 && !noJsonMode.has(key)) {
      // Either the switch is unknown, or the model's answer was not valid
      // JSON (Groq reports that as 400). Try once more without the switch.
      noJsonMode.add(key);
      if (attempt >= 2) throw new LlmRequestError(400);
      continue;
    }
    // Too many requests, or the service is busy: wait, then try again.
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      const wait = Number(response.headers.get("retry-after"));
      await sleep(Math.min(Number.isFinite(wait) && wait > 0 ? wait * 1000 : 3000 * (attempt + 1), 30_000));
      continue;
    }
    throw new LlmRequestError(response.status);
  }
}

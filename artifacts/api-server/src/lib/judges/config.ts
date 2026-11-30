import { mainProvider, type LlmProvider } from "../llm";

// Settings of the judging step. The two rule values can be changed without
// touching code, to compare them: set JUDGE_EXACT_PASSAGE_RULE or
// JUDGE_MISMATCH_MIN_CONFIDENCE.

export type ExactPassageRule = "unanimous" | "majority";

export interface JudgeRules {
  // "unanimous": all 3 judges must say "matches" for "Exact passage".
  // "majority": 2 of 3 are enough. Unanimous is the default because a wrong
  // "looks fine" is the worst error this app can make.
  exactPassageRule: ExactPassageRule;
  // "Citation not supported" needs at least 2 judges saying "mismatch" whose
  // average confidence is at least this.
  mismatchMinConfidence: number;
}

export const DEFAULT_RULES: JudgeRules = { exactPassageRule: "unanimous", mismatchMinConfidence: 0.8 };

export function judgeRules(): JudgeRules {
  const rule = process.env.JUDGE_EXACT_PASSAGE_RULE?.trim().toLowerCase();
  const threshold = Number(process.env.JUDGE_MISMATCH_MIN_CONFIDENCE);
  return {
    exactPassageRule: rule === "majority" ? "majority" : DEFAULT_RULES.exactPassageRule,
    mismatchMinConfidence:
      process.env.JUDGE_MISMATCH_MIN_CONFIDENCE?.trim() && Number.isFinite(threshold) && threshold >= 0 && threshold <= 1
        ? threshold
        : DEFAULT_RULES.mismatchMinConfidence,
  };
}

// How long one judge may take before its vote counts as "unclear".
export const JUDGE_TIMEOUT_MS = 45_000;

// The three judges. Judge 1 is the main model. Judges 2 and 3 use
// LLM_MODEL_2 / LLM_MODEL_3; where their own base URL or key is missing they
// use judge 1's provider with their own model name. A judge without a model
// name does not exist (null): its vote counts as "unclear".
export function judgeProviders(): [LlmProvider | null, LlmProvider | null, LlmProvider | null] {
  const main = mainProvider();
  const other = (n: 2 | 3): LlmProvider | null => {
    const model = process.env[`LLM_MODEL_${n}`]?.trim();
    if (!model) return null;
    const baseUrl = process.env[`LLM_BASE_URL_${n}`]?.trim().replace(/\/+$/, "");
    const apiKey = process.env[`LLM_API_KEY_${n}`]?.trim();
    if (baseUrl && apiKey) return { baseUrl, apiKey, model };
    return main ? { ...main, model } : null;
  };
  return [main, other(2), other(3)];
}

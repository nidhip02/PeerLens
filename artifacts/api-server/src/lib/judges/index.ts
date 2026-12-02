import type { JudgeAnswer } from "@workspace/db";
import { llmConfigured, LlmLimitError } from "../llm";
import { askJudges } from "./panel";

export { judgeRules } from "./config";
export { decideLabel, EXPLANATIONS } from "./decide";

export interface JudgeRequest {
  sentence: string;
  marker: string | null;
  // The verified passage, or null when there is none (the judges are not asked).
  passage: string | null;
  // The passage is only the closest one found, not one that matches the claim.
  differs?: boolean;
}

export interface JudgeSummary {
  judged: number;
  // Citations where judges 2 and 3 were asked too.
  fullPanel: number;
  // Votes that count as "unclear" because a judge gave no usable answer.
  votesWithoutAnswer: number;
  // Citations where the three judges did not all give the same verdict.
  disagreed: number;
}

// Asks the judges about every request that has a passage, one citation after
// the other. Returns one list of answers per request, null where the judges
// were not asked. Throws only LlmLimitError (today's allowance used up).
export async function judgeCitations(requests: JudgeRequest[]): Promise<{ answers: (JudgeAnswer[] | null)[]; summary: JudgeSummary }> {
  const summary: JudgeSummary = { judged: 0, fullPanel: 0, votesWithoutAnswer: 0, disagreed: 0 };
  const answers: (JudgeAnswer[] | null)[] = requests.map(() => null);
  if (!llmConfigured()) return { answers, summary };

  const done = new Map<string, JudgeAnswer[]>();
  for (const [i, request] of requests.entries()) {
    if (!request.passage) continue;
    // The same sentence with the same passage gets the same answers.
    const key = request.sentence + "\u0000" + request.passage + (request.differs ? "\u0000d" : "");
    let result = done.get(key);
    if (!result) {
      result = await askJudges(request.sentence, request.marker, request.passage, request.differs).catch((error) => {
        if (error instanceof LlmLimitError) throw error;
        return null;
      }) ?? undefined;
      if (!result) continue;
      done.set(key, result);
      summary.judged++;
      if (result.length === 3 && result[2].verdict !== "skipped") summary.fullPanel++;
      summary.votesWithoutAnswer += result.filter((a) => a.problem).length;
      if (result.length === 3 && result[2].verdict !== "skipped" && new Set(result.map((a) => a.verdict)).size > 1) summary.disagreed++;
    }
    answers[i] = result;
  }
  return { answers, summary };
}

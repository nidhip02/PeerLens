import { EVAL_MODES, type CitationLabel, type EvalLlmAnswer, type EvalMode, type EvalTrueLabel, type EvalUsage, type JudgeAnswer, type LabelRule, type MismatchType } from "@workspace/db";
import { decideLabel, EXPLANATIONS } from "../judges";

// The evaluation's arithmetic: the label of a row under each voting rule,
// and the scorecard. No AI model and no database here, so every number can
// be checked by hand from the results table.

// The team's thresholds.
export const THRESHOLDS = {
  // At least this share of wrong examples must be flagged.
  wrongFlaggedMin: 0.7,
  // PeerLens must flag this many percentage points more wrong examples than
  // ChatGPT and than Claude.
  llmLeadMinPoints: 5,
  // At most this share of correct examples may be flagged (15 of 50).
  correctFlaggedMax: 0.3,
  // At most this share of wrong examples may be labelled "Exact passage".
  wrongExactMax: 0.1,
  // At least this share of passages must be word for word from the source.
  verbatimMin: 0.98,
} as const;

// The facts of one checked row that the label is decided from.
export interface RowFacts {
  sourceFrom: "csv" | "fetched" | null;
  existenceStatus: "found" | "not_found" | "ambiguous" | null;
  referenceKind: "paper" | "other" | null;
  retracted: boolean;
  noPassageExplanation: string | null;
  passage: string | null;
  judgeAnswers: JudgeAnswer[] | null;
}

export interface RowLabel {
  label: CitationLabel;
  rule: LabelRule;
  explanation: string;
  mismatchType: MismatchType | null;
}

const JUDGE_1_MATCHES = "Judge 1 read the passage as saying what the sentence claims. Read the passage yourself to confirm.";
const JUDGE_1_UNSURE = "Judge 1 wasn't sure that the passage says what the sentence claims. Read the passage yourself.";

// The label a row gets under one voting rule. Rules 1 to 3 of the real check
// (retracted, not found, no passage) are the same in every mode; the modes
// differ only in how the judges' votes are counted:
//  - judge1: judge 1 alone decides.
//  - majority: 2 of 3 "matches" are enough for "Exact passage".
//  - unanimous: all 3 must say "matches" (what real drafts use).
// "Citation not supported" needs 2 "mismatch" votes in the two panel modes.
export function labelFor(facts: RowFacts, mode: EvalMode, mismatchMinConfidence: number): RowLabel {
  const base = {
    retracted: facts.retracted,
    // When the file brought its own source text, the source is in hand: a
    // catalogue that does not list it says nothing about the citation.
    existenceStatus: facts.sourceFrom === "csv" ? ("found" as const) : facts.existenceStatus,
    referenceKind: facts.referenceKind,
    noPassageExplanation: facts.noPassageExplanation,
    hasPassage: facts.passage !== null,
  };
  if (mode !== "judge1") return decideLabel({ ...base, answers: facts.judgeAnswers }, { exactPassageRule: mode, mismatchMinConfidence });

  // Everything that is decided before the judges are asked.
  const before = decideLabel({ ...base, answers: null }, { exactPassageRule: "unanimous", mismatchMinConfidence });
  const first = facts.judgeAnswers?.find((a) => a.judge === 1);
  if (before.rule !== "not_judged" || !first) return before;
  if (first.verdict === "mismatch" && (first.confidence ?? 0) >= mismatchMinConfidence) {
    return { label: "citation_not_supported", rule: "mismatch", explanation: first.explanation ?? EXPLANATIONS.mismatchAfterDeletion, mismatchType: first.mismatchType };
  }
  if (first.verdict === "matches") return { label: "exact_passage", rule: "match", explanation: JUDGE_1_MATCHES, mismatchType: null };
  return { label: "couldnt_check", rule: "unsure", explanation: JUDGE_1_UNSURE, mismatchType: null };
}

export interface ScoredRow extends RowFacts {
  trueLabel: EvalTrueLabel;
  chatgptAnswer: EvalLlmAnswer | null;
  claudeAnswer: EvalLlmAnswer | null;
  passageVerbatim: boolean | null;
  usage: EvalUsage | null;
}

// "count of total". The share is null when there is nothing to divide by.
export interface Share {
  count: number;
  of: number;
  share: number | null;
}
const share = (count: number, of: number): Share => ({ count, of, share: of > 0 ? count / of : null });

// How ChatGPT or Claude did on the rows that have its answer, and how
// PeerLens did on exactly those rows.
export interface LlmComparison {
  wrongFlagged: Share;
  correctFlagged: Share;
  peerlensWrongFlagged: Share;
  // PeerLens' share minus the LLM's share of wrong examples flagged, in
  // percentage points. Null when no wrong example has this LLM's answer.
  leadPoints: number | null;
}

export interface ModeScore {
  mode: EvalMode;
  wrongFlagged: Share;
  correctFlagged: Share;
  wrongExactPassage: Share;
  couldntCheck: Share;
  costPerRow: number;
  tokensPerRow: number;
  requestsPerRow: number;
  chatgpt: LlmComparison | null;
  claude: LlmComparison | null;
  // true: threshold met. false: missed. null: cannot be said (nothing to count).
  meets: {
    wrongFlagged: boolean | null;
    beatsLlms: boolean | null;
    correctFlagged: boolean | null;
    wrongExactPassage: boolean | null;
    verbatim: boolean | null;
  };
}

export interface Scorecard {
  rowsScored: number;
  wrong: number;
  correct: number;
  // The same in every mode: passages do not depend on the judges.
  verbatim: Share;
  modes: ModeScore[];
}

// Floating point: 0.7 must count as "at least 70%".
const EPSILON = 1e-9;

export function scoreRows(rows: ScoredRow[], settings: { mismatchMinConfidence: number; priceInPerMillion: number; priceOutPerMillion: number }): Scorecard {
  const wrong = rows.filter((r) => r.trueLabel === "wrong");
  const correct = rows.filter((r) => r.trueLabel === "correct");
  const withPassage = rows.filter((r) => r.passage !== null);
  const verbatim = share(withPassage.filter((r) => r.passageVerbatim === true).length, withPassage.length);

  const modes = EVAL_MODES.map((mode): ModeScore => {
    const labels = new Map(rows.map((r) => [r, labelFor(r, mode, settings.mismatchMinConfidence).label]));
    const flagged = (r: ScoredRow) => labels.get(r) === "citation_not_supported";

    const compare = (answerOf: (r: ScoredRow) => EvalLlmAnswer | null): LlmComparison | null => {
      const wrongWith = wrong.filter((r) => answerOf(r) !== null);
      const correctWith = correct.filter((r) => answerOf(r) !== null);
      if (wrongWith.length + correctWith.length === 0) return null;
      const llm = share(wrongWith.filter((r) => answerOf(r) === "flag").length, wrongWith.length);
      const ours = share(wrongWith.filter(flagged).length, wrongWith.length);
      return {
        wrongFlagged: llm,
        correctFlagged: share(correctWith.filter((r) => answerOf(r) === "flag").length, correctWith.length),
        peerlensWrongFlagged: ours,
        leadPoints: llm.share === null || ours.share === null ? null : (ours.share - llm.share) * 100,
      };
    };
    const chatgpt = compare((r) => r.chatgptAnswer);
    const claude = compare((r) => r.claudeAnswer);

    // Judge 1 alone needs only the main model (it also finds the passage).
    let tokensIn = 0;
    let tokensOut = 0;
    let requests = 0;
    for (const r of rows) {
      if (!r.usage) continue;
      const parts = mode === "judge1" ? [r.usage.main] : [r.usage.main, r.usage.others];
      for (const part of parts) {
        tokensIn += part.tokensIn;
        tokensOut += part.tokensOut;
        requests += part.requests;
      }
    }
    const perRow = (total: number) => (rows.length > 0 ? total / rows.length : 0);

    const wrongFlagged = share(wrong.filter(flagged).length, wrong.length);
    const correctFlagged = share(correct.filter(flagged).length, correct.length);
    const wrongExactPassage = share(wrong.filter((r) => labels.get(r) === "exact_passage").length, wrong.length);
    const leads = [chatgpt?.leadPoints, claude?.leadPoints].filter((lead): lead is number => typeof lead === "number");

    return {
      mode,
      wrongFlagged,
      correctFlagged,
      wrongExactPassage,
      couldntCheck: share(rows.filter((r) => labels.get(r) === "couldnt_check").length, rows.length),
      costPerRow: perRow((tokensIn * settings.priceInPerMillion + tokensOut * settings.priceOutPerMillion) / 1_000_000),
      tokensPerRow: perRow(tokensIn + tokensOut),
      requestsPerRow: perRow(requests),
      chatgpt,
      claude,
      meets: {
        wrongFlagged: wrongFlagged.share === null ? null : wrongFlagged.share >= THRESHOLDS.wrongFlaggedMin - EPSILON,
        beatsLlms: leads.length === 0 ? null : leads.every((lead) => lead >= THRESHOLDS.llmLeadMinPoints - EPSILON),
        correctFlagged: correctFlagged.share === null ? null : correctFlagged.share <= THRESHOLDS.correctFlaggedMax + EPSILON,
        wrongExactPassage: wrongExactPassage.share === null ? null : wrongExactPassage.share <= THRESHOLDS.wrongExactMax + EPSILON,
        verbatim: verbatim.share === null ? null : verbatim.share >= THRESHOLDS.verbatimMin - EPSILON,
      },
    };
  });

  return { rowsScored: rows.length, wrong: wrong.length, correct: correct.length, verbatim, modes };
}

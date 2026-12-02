import type { CitationLabel, JudgeAnswer, LabelRule, MismatchType, SourceBasis } from "@workspace/db";
import type { JudgeRules } from "./config";

// Step 7: the label of a citation. Plain rules in a fixed order; the AI
// judges only supply votes. Only three labels exist, and anything unsure is
// "Couldn't check": a wrong "looks fine" is much worse than a missed problem.

export const EXPLANATIONS = {
  retracted: "The source was retracted.",
  // The DOI does not resolve at doi.org, or the arXiv id does not exist: positive evidence.
  notFound: "The DOI or arXiv id in this reference does not exist. Check that it is typed correctly.",
  // Not in the catalogues: that proves nothing, so it is only "Couldn't check".
  notFoundOther: "We couldn't find this paper in the research catalogues we search. Check that the title, authors and year in your reference are correct.",
  ambiguous: "We found a similar work, but couldn't confirm it is the one this reference means.",
  notLookedUp: "We couldn't look this reference up (a catalogue didn't answer). Try again later.",
  noSourceText: "We don't have the text of this source, so we couldn't compare it with the sentence.",
  notJudged: "This citation wasn't compared with its source (the AI service isn't set up or didn't answer). Try again later.",
  unsure: "The AI judges weren't sure, or didn't agree, that the passage says what the sentence claims. Read the passage yourself.",
  matches: "All AI judges read the passage as saying what the sentence claims. Read the passage yourself to confirm.",
  abstractOnlyMatches: "All AI judges read the abstract as saying what the sentence claims. Only the abstract could be compared, because the full text isn't openly available. Read the paper to confirm.",
  abstractOnlyUnsure: "Only the abstract of this source could be compared, because the full text isn't openly available, and it doesn't settle the claim. Check the full paper through the Cornell Library.",
  snippetsUnsure: "Checked against short passages from the paper only.",
  closestUnsure: "No passage clearly about this claim was found; the closest one is shown. It can't confirm the citation, so read the source yourself.",
  abstractNoPassage: "The abstract doesn't cover what this sentence says, and the full text isn't openly available. Check the full paper through the Cornell Library.",
  // Used once the judge's own sentence is deleted with the draft text.
  mismatchAfterDeletion: "The AI judges found that the passage doesn't say what the sentence claims. Their explanation was deleted with your draft text after 24 hours.",
} as const;

export interface CitationFacts {
  retracted: boolean;
  existenceStatus: "found" | "not_found" | "ambiguous" | null;
  referenceKind: "paper" | "other" | null;
  // The reference's DOI does not resolve, or its arXiv id does not exist.
  idDoesNotExist?: boolean;
  // Why there is no verified passage, in the user's words (from steps 5 and
  // 6). Null when there is a passage.
  noPassageExplanation: string | null;
  hasPassage: boolean;
  // What the passage comes from. With "abstract", a claim that is missing from
  // the passage proves nothing (it may be in the body of the paper), so
  // "not mentioned" is never enough for "Citation not supported".
  basis?: SourceBasis | null;
  // The passage is only the closest one found. It can never give "Exact passage".
  differs?: boolean;
  // The judges' answers, or null when the judges were not asked.
  answers: JudgeAnswer[] | null;
}

export interface Decision {
  label: CitationLabel;
  rule: LabelRule;
  explanation: string;
  mismatchType: MismatchType | null;
}

export function decideLabel(facts: CitationFacts, rules: JudgeRules): Decision {
  const done = (label: CitationLabel, rule: LabelRule, explanation: string, mismatchType: MismatchType | null = null): Decision => ({ label, rule, explanation, mismatchType });

  // 1. The source was retracted.
  if (facts.retracted) return done("citation_not_supported", "retracted", EXPLANATIONS.retracted);
  // 2. A DOI that does not resolve or an arXiv id that does not exist. A reference
  // that is merely missing from the catalogues is "Couldn't check" (rule 3).
  if (facts.existenceStatus === "not_found" && facts.idDoesNotExist === true) return done("citation_not_supported", "not_found", EXPLANATIONS.notFound);
  // 3. No source text, or no verified passage.
  if (!facts.hasPassage) {
    const why =
      facts.noPassageExplanation ??
      (facts.existenceStatus === "not_found" ? EXPLANATIONS.notFoundOther
      : facts.existenceStatus === "ambiguous" ? EXPLANATIONS.ambiguous
      : facts.existenceStatus === null ? EXPLANATIONS.notLookedUp
      : EXPLANATIONS.noSourceText);
    return done("couldnt_check", facts.noPassageExplanation && facts.existenceStatus === "found" ? "no_passage" : "no_source", why);
  }
  if (!facts.answers) return done("couldnt_check", "not_judged", EXPLANATIONS.notJudged);

  // 4. At least 2 judges say "mismatch", and those judges are sure enough.
  const mismatches = facts.answers.filter((a) => a.verdict === "mismatch");
  if (mismatches.length >= 2) {
    const average = mismatches.reduce((sum, a) => sum + (a.confidence ?? 0), 0) / mismatches.length;
    if (average >= rules.mismatchMinConfidence) {
      // The most common type; on a tie, the type of the earliest judge.
      const abstractOnly = facts.basis === "abstract";
      const snippetsOnly = facts.basis === "snippets";
      const counts = new Map<MismatchType, number>();
      for (const a of mismatches) if (a.mismatchType) counts.set(a.mismatchType, (counts.get(a.mismatchType) ?? 0) + 1);
      let type: MismatchType | null = null;
      for (const [candidate, count] of counts) if (type === null || count > counts.get(type)!) type = candidate;
      // Judge 1's sentence, or the next judge's if judge 1 did not say "mismatch".
      const explanation = mismatches.find((a) => a.explanation)?.explanation ?? EXPLANATIONS.mismatchAfterDeletion;
      // An abstract leaves out most of a paper, so only a clash with something it
      // states outright (a number, a population or setting) is enough. Missing
      // detail, a broader scope or stronger wording may be covered in the body.
      // The closest passage may be about something else: only a clear clash counts.
      if (facts.differs && type !== "number" && type !== "wrong population or setting" && type !== "contradicts") return done("couldnt_check", "unsure", EXPLANATIONS.closestUnsure);
      // A source that states something different (another method, number or result) is enough even from the abstract.
      if (snippetsOnly && (type === "not mentioned" || type === "scope" || type === null)) return done("couldnt_check", "unsure", EXPLANATIONS.snippetsUnsure);
      if (abstractOnly && type !== "number" && type !== "wrong population or setting" && type !== "contradicts") return done("couldnt_check", "unsure", EXPLANATIONS.abstractOnlyUnsure);
      return done("citation_not_supported", "mismatch", abstractOnly ? explanation + " (Compared with the abstract only; the full text isn't openly available.)" : snippetsOnly ? explanation + " (Compared with short passages from the paper only.)" : explanation, type);
    }
  }

  // 5. Every judge says "matches" (or 2 of 3, if the rule is set to majority).
  const matches = facts.answers.filter((a) => a.verdict === "matches").length;
  const needed = rules.exactPassageRule === "majority" ? 2 : 3;
  if (facts.answers.length === 3 && matches >= needed && !facts.differs) return done("exact_passage", "match", facts.basis === "abstract" ? EXPLANATIONS.abstractOnlyMatches : EXPLANATIONS.matches);

  // 6. Everything else.
  return done("couldnt_check", "unsure", facts.differs ? EXPLANATIONS.closestUnsure : facts.basis === "snippets" ? EXPLANATIONS.snippetsUnsure : facts.basis === "abstract" ? EXPLANATIONS.abstractOnlyUnsure : EXPLANATIONS.unsure);
}

// Whether judge 3 can still change the label after judges 1 and 2 answered.
// Mirrors decideLabel: "Citation not supported" needs 2 mismatches with enough
// average confidence; "Exact passage" needs every judge (or 2 of 3 under the
// majority rule) to say "matches".
export function needsThirdJudge(one: JudgeAnswer, two: JudgeAnswer, rules: JudgeRules): boolean {
  const pair = [one, two];
  const mismatches = pair.filter((a) => a.verdict === "mismatch");
  const matches = pair.filter((a) => a.verdict === "matches");
  if (mismatches.length === 2) {
    const average = mismatches.reduce((sum, a) => sum + (a.confidence ?? 0), 0) / 2;
    // Already "Citation not supported" (a third mismatch changes nothing, nor does anything else).
    return average < rules.mismatchMinConfidence;
  }
  // One mismatch: a second one from judge 3 would make "Citation not supported".
  if (mismatches.length === 1) return true;
  // No mismatch: judge 3 matters only if "Exact passage" is still possible.
  const needed = rules.exactPassageRule === "majority" ? 2 : 3;
  return matches.length + 1 >= needed && matches.length > 0;
}

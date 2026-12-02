import assert from "node:assert/strict";
import { test } from "node:test";
import type { JudgeAnswer } from "@workspace/db";
import { DEFAULT_RULES } from "./config";
import { decideLabel, needsThirdJudge } from "./decide";

const answer = (judge: number, verdict: JudgeAnswer["verdict"], confidence = 0.9): JudgeAnswer => ({
  judge, model: "m", verdict, mismatchType: verdict === "mismatch" ? "number" : null, explanation: null, confidence, problem: null,
});
const facts = (answers: JudgeAnswer[]) => ({ retracted: false, existenceStatus: "found" as const, referenceKind: "paper" as const, noPassageExplanation: null, hasPassage: true, basis: "full_text" as const, answers });
const skippedThird: JudgeAnswer = { ...answer(3, "skipped"), verdict: "skipped", confidence: null };
const rules = DEFAULT_RULES;

// For each case: whether judge 3 is asked, and that every possible third answer
// gives the same label whether judge 3 was asked or skipped.
function check(a: JudgeAnswer["verdict"], b: JudgeAnswer["verdict"], expectAsked: boolean, confidences: [number, number] = [0.9, 0.9]) {
  const one = answer(1, a, confidences[0]);
  const two = answer(2, b, confidences[1]);
  assert.equal(needsThirdJudge(one, two, rules), expectAsked);
  if (!expectAsked) {
    const skippedLabel = decideLabel(facts([one, two, skippedThird]), rules).label;
    for (const verdict of ["matches", "mismatch", "unclear"] as const) {
      assert.equal(decideLabel(facts([one, two, answer(3, verdict, 1)]), rules).label, skippedLabel, `third says ${verdict}`);
    }
  }
}

test("both matches: judge 3 is asked", () => check("matches", "matches", true));
test("both mismatch, confident: judge 3 skipped", () => check("mismatch", "mismatch", false));
test("both mismatch, low confidence: judge 3 asked", () => check("mismatch", "mismatch", true, [0.5, 0.6]));
test("mismatch and unclear: judge 3 asked", () => {
  check("mismatch", "unclear", true);
  check("unclear", "mismatch", true);
});
test("mismatch and matches: judge 3 asked", () => {
  check("mismatch", "matches", true);
  check("matches", "mismatch", true);
});
test("both unclear: judge 3 skipped", () => check("unclear", "unclear", false));
test("unclear and matches: judge 3 skipped", () => {
  check("unclear", "matches", false);
  check("matches", "unclear", false);
});
test("a skipped judge never gives Exact passage", () => {
  assert.equal(decideLabel(facts([answer(1, "matches"), answer(2, "matches"), skippedThird]), rules).label, "couldnt_check");
});

// A reference that is only missing from the catalogues is never "Citation not supported".
const missing = (extra: object) => ({ retracted: false, existenceStatus: "not_found" as const, referenceKind: "paper" as const, noPassageExplanation: null, hasPassage: false, answers: null, ...extra });
test("paper not in the catalogues: Couldn't check with the catalogue message", () => {
  const d = decideLabel(missing({}), rules);
  assert.equal(d.label, "couldnt_check");
  assert.match(d.explanation, /couldn't find this paper in the research catalogues/);
});
test("a DOI or arXiv id that does not exist: Citation not supported", () => {
  assert.equal(decideLabel(missing({ idDoesNotExist: true }), rules).label, "citation_not_supported");
});
test("not found and an id that does exist is not enough on its own", () => {
  assert.equal(decideLabel(missing({ idDoesNotExist: false }), rules).label, "couldnt_check");
});

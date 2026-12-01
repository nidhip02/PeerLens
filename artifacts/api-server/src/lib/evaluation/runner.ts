import { db, evalResultsTable, evalRowsTable, evalRunsTable, sourceTextsTable, type EvalRow, type EvalStopReason, type EvalUsage, type JudgeAnswer, type SourceParagraph } from "@workspace/db";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { splitSentences } from "../extract/citations";
import { findArxivId, findDoi } from "../extract/identifiers";
import type { ParsedReference } from "../extract/parseReferences";
import { askJudges } from "../judges/panel";
import { judgeProviders } from "../judges/config";
import { llmConfigured, mainProvider, meterUsage } from "../llm";
import { logger } from "../logger";
import { NO_PASSAGE_EXPLANATION } from "../passages";
import { findPassage, squashedSource } from "../passages/find";
import { buildIndex } from "../passages/retrieve";
import { checkReferencesExist } from "../sources/existence";
import { FETCH_FAILED_EXPLANATION, fetchSourceTexts, NO_OPEN_VERSION_EXPLANATION } from "../sources/fullText";
import { recordTrustSignals } from "../sources/trust";

// Runs an evaluation: every row of a labelled dataset goes through the same
// steps as a citation of a real draft (does the reference exist, trust
// signals, source text, passage, judges). Only reading a PDF is skipped.
//
// Rules:
//  - Evaluation rows are not uploads: nothing is written to drafts or events.
//  - One run at a time, one row after the other (the AI service limits
//    requests), inside the server but outside any web request.
//  - A row the AI service did not answer for is marked "error" and does not
//    count in the scorecard. It is tried again when the run is continued.
//  - Log lines carry run ids and counts only, never text.

// After this many rows in a row without an answer the run stops by itself:
// the daily limit of the AI service is probably used up.
const MAX_ERRORS_IN_A_ROW = 5;

class NoAnswerError extends Error {}

const queue: number[] = [];
const stopRequested = new Set<number>();
let working = false;

export function enqueueEvalRun(runId: number) {
  if (!queue.includes(runId)) queue.push(runId);
  if (!working) void work();
}

// Asks a run to stop after the row it is working on.
export function requestStop(runId: number) {
  stopRequested.add(runId);
}

// Runs that were going when the server stopped are not restarted by
// themselves: an admin decides whether to spend more requests on them.
export async function markInterruptedEvalRuns() {
  await db
    .update(evalRunsTable)
    .set({ status: "stopped", stopReason: "server_restarted" })
    .where(inArray(evalRunsTable.status, ["queued", "running"]));
}

async function work() {
  working = true;
  try {
    for (let runId = queue.shift(); runId !== undefined; runId = queue.shift()) {
      try {
        await run(runId);
      } catch (error) {
        logger.error({ errorType: error instanceof Error ? error.constructor.name : "unknown" }, `evaluation run id ${runId} failed`);
        await finish(runId, "ai_service_not_answering").catch(() => undefined);
      }
      stopRequested.delete(runId);
    }
  } finally {
    working = false;
  }
}

async function finish(runId: number, stopReason: EvalStopReason | null) {
  await db
    .update(evalRunsTable)
    .set(stopReason ? { status: "stopped", stopReason } : { status: "done", stopReason: null, finishedAt: new Date() })
    .where(eq(evalRunsTable.id, runId));
}

async function run(runId: number) {
  const [started] = await db
    .update(evalRunsTable)
    .set({ status: "running", stopReason: null })
    .where(and(eq(evalRunsTable.id, runId), eq(evalRunsTable.status, "queued")))
    .returning({ id: evalRunsTable.id });
  if (!started) return; // Deleted, or stopped before it began.
  if (!llmConfigured()) {
    await finish(runId, "ai_service_not_set_up");
    return;
  }

  const todo = await db
    .select({ resultId: evalResultsTable.id, row: evalRowsTable })
    .from(evalResultsTable)
    .innerJoin(evalRowsTable, eq(evalRowsTable.id, evalResultsTable.rowId))
    .where(and(eq(evalResultsTable.runId, runId), ne(evalResultsTable.status, "done")))
    .orderBy(asc(evalResultsTable.id));

  let done = 0;
  let errorsInARow = 0;
  for (const { resultId, row } of todo) {
    if (stopRequested.has(runId)) {
      await finish(runId, "stopped_by_admin");
      logger.info(`evaluation run id ${runId}: stopped by an admin after ${done} rows`);
      return;
    }
    try {
      const values = await checkRow(row);
      await db.update(evalResultsTable).set({ status: "done", ...values }).where(eq(evalResultsTable.id, resultId));
      done++;
      errorsInARow = 0;
    } catch (error) {
      // Deleted while running: the update above then changed nothing and
      // did not throw, so an error here is about the row itself.
      await db.update(evalResultsTable).set({ status: "error" }).where(eq(evalResultsTable.id, resultId)).catch(() => undefined);
      errorsInARow++;
      if (!(error instanceof NoAnswerError)) logger.error({ errorType: error instanceof Error ? error.constructor.name : "unknown" }, `evaluation run id ${runId}: a row could not be checked`);
      if (errorsInARow >= MAX_ERRORS_IN_A_ROW) {
        await finish(runId, "ai_service_not_answering");
        logger.info(`evaluation run id ${runId}: stopped, no answer for ${MAX_ERRORS_IN_A_ROW} rows in a row (${done} rows done)`);
        return;
      }
    }
  }
  const [left] = await db
    .select({ id: evalResultsTable.id })
    .from(evalResultsTable)
    .where(and(eq(evalResultsTable.runId, runId), ne(evalResultsTable.status, "done")))
    .limit(1);
  await finish(runId, left ? "ai_service_not_answering" : null);
  logger.info(`evaluation run id ${runId}: finished, ${done} rows checked this time`);
}

// A source text from the file, as numbered paragraphs and sentences: the
// same shape stored sources have, so the passage search works unchanged.
export function paragraphsOf(sourceText: string): SourceParagraph[] {
  const paragraphs: SourceParagraph[] = [];
  for (const block of sourceText.split(/\r?\n+/)) {
    const text = block.replace(/\s+/g, " ").trim();
    if (!text) continue;
    const sentences = splitSentences(text);
    if (sentences.length === 0) continue;
    paragraphs.push({ n: paragraphs.length + 1, page: 1, section: null, sentences: sentences.map((sentence, i) => ({ n: i + 1, text: sentence })) });
  }
  return paragraphs;
}

const oneSpace = (text: string) => text.replace(/\s+/g, " ").trim();

// Is every piece of the passage, word for word, in the source text? Only
// runs of whitespace are treated as equal (a line break is a space). This
// is a second, stricter check than the one inside the passage step.
export function isVerbatim(passage: string, sourceText: string): boolean {
  const source = oneSpace(sourceText);
  return passage.split(" […] ").every((piece) => oneSpace(piece).length > 0 && source.includes(oneSpace(piece)));
}

type RowValues = Pick<
  typeof evalResultsTable.$inferInsert,
  "sourceFrom" | "existenceStatus" | "referenceKind" | "retracted" | "fullTextStatus" | "noPassageExplanation" | "passage" | "passageLocation" | "passageRound" | "passageVerbatim" | "judgeAnswers" | "usage"
>;

// Checks one row. Throws NoAnswerError when the AI service gave no answer.
async function checkRow(row: EvalRow): Promise<RowValues> {
  const identifier = row.doiOrArxiv ?? "";
  // A bare arXiv id such as "1706.03762" is accepted too.
  const arxivId = findArxivId(identifier) ?? identifier.trim().match(/^(\d{4}\.\d{4,5})(v\d+)?$/)?.[1] ?? null;
  const doi = findDoi(identifier);
  const reference: ParsedReference = {
    index: 1, page: 1, raw: [row.referenceTitle, row.doiOrArxiv].filter(Boolean).join(". "), parseStatus: "parsed",
    title: row.referenceTitle, authors: [], year: null, venue: null, doi, arxivId, openalexId: null,
    kind: "other", existenceStatus: null, matchedTitle: null, foundVia: null,
  };

  const { result, usage } = await meterUsage(async () => {
    // Steps 3 and 4. A row that brings its own source text and has no DOI
    // or arXiv id is not searched for by title: the source is already in
    // hand, and title searches are slow and limited to about 100 a day.
    let foundKeys = new Map<number, string>();
    if (doi || arxivId || (!row.sourceText && row.referenceTitle)) {
      foundKeys = (await checkReferencesExist([reference])).foundKeys;
      await recordTrustSignals([reference], foundKeys);
    }
    const retracted = reference.trust?.retractionStatus === "retracted";

    // Step 5: the file's own source text, or the open-access source.
    let paragraphs: SourceParagraph[] | null = null;
    let sourceFrom: "csv" | "fetched" | null = null;
    let wholeText = "";
    let noPassageExplanation: string | null = null;
    if (row.sourceText) {
      paragraphs = paragraphsOf(row.sourceText);
      sourceFrom = "csv";
      wholeText = row.sourceText;
    } else {
      await fetchSourceTexts([reference], foundKeys, new Set([1]));
      const fullText = reference.fullText;
      if (fullText?.status === "stored" && fullText.sourceKey) {
        const [stored] = await db
          .select({ paragraphs: sourceTextsTable.paragraphs })
          .from(sourceTextsTable)
          .where(and(eq(sourceTextsTable.sourceKey, fullText.sourceKey), eq(sourceTextsTable.status, "stored")));
        if (stored?.paragraphs) {
          paragraphs = stored.paragraphs;
          sourceFrom = "fetched";
          wholeText = stored.paragraphs.map((p) => p.sentences.map((s) => s.text).join(" ")).join("\n");
        }
      } else if (fullText?.status === "no_open_version") noPassageExplanation = NO_OPEN_VERSION_EXPLANATION;
      else if (fullText?.status === "fetch_failed") noPassageExplanation = FETCH_FAILED_EXPLANATION;
    }

    // Step 6: the passage.
    let passage: { passage: string; location: string; round: number } | null = null;
    if (paragraphs && paragraphs.length > 0) {
      const found = await findPassage(row.citingSentence, null, buildIndex(paragraphs), squashedSource(paragraphs));
      if (found.status === "error") throw new NoAnswerError();
      if (found.status === "found") passage = found;
      else noPassageExplanation = NO_PASSAGE_EXPLANATION;
    }

    // Step 7: the judges. Not asked about a retracted source, as for drafts.
    let judgeAnswers: JudgeAnswer[] | null = null;
    if (passage && !retracted) {
      judgeAnswers = await askJudges(row.citingSentence, null, passage.passage);
      if (judgeAnswers.some((a) => a.problem === "no_answer")) throw new NoAnswerError();
    }

    return {
      sourceFrom,
      existenceStatus: reference.existenceStatus,
      referenceKind: reference.kind,
      retracted,
      fullTextStatus: reference.fullText?.status ?? null,
      noPassageExplanation: passage ? null : noPassageExplanation,
      passage: passage?.passage ?? null,
      // A source text from the file has no pages.
      passageLocation: passage && sourceFrom === "fetched" ? passage.location : null,
      passageRound: passage?.round ?? null,
      passageVerbatim: passage ? isVerbatim(passage.passage, wholeText) : null,
      judgeAnswers,
    };
  });

  const mainModel = mainProvider()?.model;
  const totals: EvalUsage = { main: { requests: 0, tokensIn: 0, tokensOut: 0 }, others: { requests: 0, tokensIn: 0, tokensOut: 0 } };
  for (const [model, used] of usage) {
    const part = model === mainModel ? totals.main : totals.others;
    part.requests += used.requests;
    part.tokensIn += used.tokensIn;
    part.tokensOut += used.tokensOut;
  }
  return { ...result, usage: totals };
}

export function currentJudgeModels(): (string | null)[] {
  return judgeProviders().map((provider) => provider?.model ?? null);
}

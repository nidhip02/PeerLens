import { citationsTable, db, draftExtractionsTable, draftsTable } from "@workspace/db";
import { and, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import { downloadStoredFile } from "./draftFiles";
import { extractDraftText, PdfTooLongError, PdfUnreadableError } from "./extract";
import { findCitations, MAX_CITATIONS_PER_DRAFT } from "./extract/citations";
import { parseReferences } from "./extract/parseReferences";
import { LlmLimitError, llmConfigured, modelsInUse, setTokensNeeded } from "./llm";
import { holdForLimits } from "./llmLimits";
import { ChecksPausedError, checksPaused, throwIfPaused } from "./pause";
import { logger } from "./logger";
import { newTimings, timed, withTimings } from "./timing";
import { decideLabel, EXPLANATIONS, judgeCitations, judgeRules } from "./judges";
import { findPassages, NO_PASSAGE_EXPLANATION, PASSAGE_ERROR_EXPLANATION, type SourceCache } from "./passages";
import { snippetsFor } from "./sources/snippets";
import { checkReferencesExist } from "./sources/existence";
import { CATALOGUE_UNREACHABLE_EXPLANATION, FETCH_FAILED_EXPLANATION, fetchSourceTexts, NO_OPEN_VERSION_EXPLANATION } from "./sources/fullText";
import { recordTrustSignals } from "./sources/trust";

// The background check of a draft. It runs inside the server but outside any
// web request, so uploading returns straight away and pages never wait for it.
//
// Rules:
//  - Draft text is never logged. Log lines carry the draft id and nothing else.
//  - A problem with one reference or citation must not fail the draft: that
//    item is kept as raw text / marked "Couldn't check" and the job goes on.
//  - The draft only becomes "failed" when the draft as a whole cannot be read.

// Messages shown to the user. They never contain draft text.
export const CHECK_ERRORS = {
  unreadable: "We couldn't open this PDF. It may be damaged or password-protected. Please export it again and upload the new file.",
  noText: "We couldn't read any text in this PDF. It may be a scan (pictures of pages). Please upload a PDF with selectable text.",
  noReferences: "We couldn't find a reference list in this draft. Check that it has a section called References or Bibliography.",
  tooLong: "This draft has more than 400 pages, which is more than we can check. Please upload a shorter PDF.",
  fileGone: "This draft's file was deleted before checking finished. Please upload it again.",
  generic: "Something went wrong while checking this draft. Please upload it again.",
} as const;

class FriendlyError extends Error {}

const queue: number[] = [];
let working = false;

// Adds a draft to the line. Returns immediately.
export function enqueueDraftCheck(draftId: number) {
  if (!queue.includes(draftId)) queue.push(draftId);
  if (!working) void work();
}

// Drafts held back because an AI model's allowance for the day is used up. The
// draft stays saved with status "checking"; a timer starts it again after the reset.
const waiting = new Map<number, NodeJS.Timeout>();
const MAX_TIMER_MS = 2 ** 31 - 1;

const PAUSE_POLL_MS = 60_000;

async function holdDraft(draftId: number, until: Date, why: "limit" | "paused" = "limit") {
  logger.info(`draft id ${draftId}: ${why === "paused" ? "checking is paused" : "waiting for an AI model's daily allowance to reset"}`);
  // A pause is not a token limit: it must never show the "limit reached, try again at" message.
  await db.update(draftsTable).set({ waitingForLimitUntil: why === "paused" ? null : until }).where(and(eq(draftsTable.id, draftId), eq(draftsTable.status, "checking"))).catch(() => undefined);
  clearTimeout(waiting.get(draftId));
  waiting.set(
    draftId,
    setTimeout(() => {
      waiting.delete(draftId);
      enqueueDraftCheck(draftId);
    }, Math.min(Math.max(until.getTime() - Date.now(), 1000), MAX_TIMER_MS)),
  );
}

// Rough tokens a draft still needs: about 2,000 per citation without a result,
// plus 3,000 for reading the references if that is not saved yet.
const TOKENS_PER_CITATION = 2_000;
const TOKENS_FOR_PARSING = 3_000;
const GUESSED_CITATIONS = 20; // before the citations are found
async function estimateTokensNeeded(draftId: number): Promise<number> {
  const [saved] = await db.select({ steps: draftExtractionsTable.stepsDone }).from(draftExtractionsTable).where(eq(draftExtractionsTable.draftId, draftId));
  if (saved?.steps !== "sources") return TOKENS_FOR_PARSING + GUESSED_CITATIONS * TOKENS_PER_CITATION;
  const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(citationsTable).where(and(eq(citationsTable.draftId, draftId), sql`${citationsTable.label} is null`));
  return count * TOKENS_PER_CITATION;
}

const MAX_FAILURES = 3;
// Safety stop for a draft that crashes the whole server every time it is resumed.
const MAX_RESUMES = 20;

async function work() {
  working = true;
  try {
    for (let draftId = queue.shift(); draftId !== undefined; draftId = queue.shift()) {
      try {
        // The admin's kill switch: nothing starts while checking is paused.
        if (await checksPaused().catch(() => true)) {
          await holdDraft(draftId, new Date(Date.now() + PAUSE_POLL_MS), "paused");
          continue;
        }
        // Do not start a check that would run out of allowance halfway.
        const needed = llmConfigured() ? await estimateTokensNeeded(draftId).catch(() => 0) : 0;
        setTokensNeeded(needed);
        const hold = llmConfigured() ? await holdForLimits(modelsInUse(), needed).catch(() => null) : null;
        if (hold) {
          await holdDraft(draftId, hold.until);
          continue;
        }
        await db.update(draftsTable).set({ waitingForLimitUntil: null }).where(eq(draftsTable.id, draftId)).catch(() => undefined);
        await checkDraft(draftId);
      } catch (error) {
        if (error instanceof ChecksPausedError) {
          // Stopped by the admin: what is finished is saved, and it carries on after "Resume". Not a failure.
          await holdDraft(draftId, new Date(Date.now() + PAUSE_POLL_MS), "paused");
          continue;
        }
        if (error instanceof LlmLimitError) {
          // Ran out halfway: what is finished is saved, and the check carries on after the reset. Not a failure.
          await holdDraft(draftId, error.until);
          continue;
        }
        // Only the kind of error is logged. Its message could quote the file.
        logger.error({ errorType: error instanceof Error ? error.constructor.name : "unknown" }, `check failed for draft id ${draftId}`);
        let message: string = CHECK_ERRORS.generic;
        let final = error instanceof FriendlyError;
        if (error instanceof FriendlyError) message = error.message;
        else {
          // A real failure counts. The check is tried again (it carries on from
          // what is saved) until it has failed 3 times.
          const [row] = await db
            .update(draftsTable)
            .set({ checkFailures: sql`${draftsTable.checkFailures} + 1` })
            .where(and(eq(draftsTable.id, draftId), eq(draftsTable.status, "checking")))
            .returning({ failures: draftsTable.checkFailures })
            .catch(() => []);
          if (row && row.failures < MAX_FAILURES) queue.push(draftId);
          else final = true;
        }
        if (final) {
          await db
            .update(draftsTable)
            .set({ status: "failed", errorMessage: message })
            .where(and(eq(draftsTable.id, draftId), eq(draftsTable.status, "checking")))
            .catch(() => logger.error(`could not mark draft id ${draftId} as failed`));
        }
      }
    }
  } finally {
    working = false;
  }
}

async function checkDraft(draftId: number) {
  const timings = newTimings();
  const started = Date.now();
  await withTimings(timings, () => runCheck(draftId, timings, started));
}

type Reference = Awaited<ReturnType<typeof parseReferences>>[number];

async function runCheck(draftId: number, timings: ReturnType<typeof newTimings>, started: number) {
  const [draft] = await db
    .select({ storageKey: draftsTable.storageKey, resumes: draftsTable.checkResumes })
    .from(draftsTable)
    .where(and(eq(draftsTable.id, draftId), eq(draftsTable.status, "checking")));
  if (!draft) return; // Deleted, or already finished.
  if (draft.resumes > MAX_RESUMES) throw new FriendlyError(CHECK_ERRORS.generic);

  // Steps 1 to 5 are saved when they finish. After a restart they are skipped.
  const [saved] = await db.select().from(draftExtractionsTable).where(eq(draftExtractionsTable.draftId, draftId));
  const resumed = saved?.stepsDone === "sources";

  let text: Awaited<ReturnType<typeof extractDraftText>>;
  let references: Reference[];
  if (resumed) {
    text = { pageCount: saved.pageCount, body: saved.body, leftOut: saved.leftOut, references: [], hasAnyText: true } as unknown as typeof text;
    references = saved.references as Reference[];
    timings.counts.resumed = 1;
  } else {
    if (!draft.storageKey) throw new FriendlyError(CHECK_ERRORS.fileGone);
    const file = await downloadStoredFile(draft.storageKey);
    if (!file) throw new FriendlyError(CHECK_ERRORS.fileGone);

    // Step 1: read the text, find the main body and the reference list.
    try {
      text = await timed(timings, "pdf_extraction", () => extractDraftText(new Uint8Array(file)));
    } catch (error) {
      if (error instanceof PdfTooLongError) throw new FriendlyError(CHECK_ERRORS.tooLong);
      if (error instanceof PdfUnreadableError) throw new FriendlyError(CHECK_ERRORS.unreadable);
      throw error;
    }
    if (!text.hasAnyText) throw new FriendlyError(CHECK_ERRORS.noText);
    if (text.references.length === 0) throw new FriendlyError(CHECK_ERRORS.noReferences);

    // Entries the AI model cannot parse come back as raw text; this call does
    // not throw for a bad entry.
    await throwIfPaused();
    references = await timed(timings, "reference_parsing", () => parseReferences(text.references));

    // Step 3: does each reference exist? Asks the open catalogues, politely
    // and therefore slowly. A reference that cannot be looked up is left
    // without a status; it never fails the draft.
    await throwIfPaused();
    const existence = await timed(timings, "existence_lookups", () => checkReferencesExist(references));
    logger.info(
      `draft id ${draftId}: ${existence.found} references found, ${existence.notFound} not found, ${existence.ambiguous} ambiguous, ` +
        `${existence.failed} not looked up, ${existence.fromCache} from saved lookups`,
    );

    // Step 4: trust signals of the found sources. Evidence only, no score.
    await throwIfPaused();
    const trust = await timed(timings, "trust_signals", () => recordTrustSignals(references, existence.foundKeys));
    logger.info(
      `draft id ${draftId}: trust signals for ${trust.recorded} sources, ${trust.retracted} retracted, ${trust.hasNotice} with a correction or concern, ` +
        `${trust.notChecked} not checked, ${trust.fromCache} from saved lookups`,
    );

    // Step 5: the full text of the cited sources that are legally open access.
    const early = findCitations(text.body, references);
    const earlyKept = early.pairs.slice(0, MAX_CITATIONS_PER_DRAFT);
    const citedIndexes = new Set(earlyKept.map((pair) => pair.referenceIndex));
    await throwIfPaused();
    const fullText = await timed(timings, "full_text_fetching", () => fetchSourceTexts(references, existence.foundKeys, citedIndexes));
    logger.info(
      `draft id ${draftId}: full text stored for ${fullText.stored} cited sources, ${fullText.noOpenVersion} not openly available, ` +
        `${fullText.failed} could not be fetched, ${fullText.fromCache} from saved lookups`,
    );
    timings.counts = {
      existence_from_cache: existence.fromCache,
      existence_new: Math.max(0, references.length - existence.fromCache),
      trust_from_cache: trust.fromCache,
      trust_new: Math.max(0, trust.recorded - trust.fromCache),
      full_text_from_cache: fullText.fromCache,
      full_text_new: Math.max(0, fullText.stored + fullText.noOpenVersion + fullText.failed - fullText.fromCache),
    };

    // Save everything so far, and one empty row per citation. From here on a
    // restart carries on with the first citation that has no label.
    const values = { pageCount: text.pageCount, body: text.body, leftOut: text.leftOut, references, stepsDone: "sources", createdAt: new Date() };
    const ok = await db.transaction(async (tx) => {
      const [current] = await tx
        .select({ id: draftsTable.id })
        .from(draftsTable)
        .where(and(eq(draftsTable.id, draftId), eq(draftsTable.status, "checking"), isNotNull(draftsTable.storageKey), gt(draftsTable.deleteAfter, new Date())))
        .for("update");
      if (!current) return false;
      await tx.insert(draftExtractionsTable).values({ draftId, ...values }).onConflictDoUpdate({ target: draftExtractionsTable.draftId, set: values });
      // Checking again starts from a clean slate.
      await tx.delete(citationsTable).where(eq(citationsTable.draftId, draftId));
      if (earlyKept.length > 0) await tx.insert(citationsTable).values(earlyKept.map((pair, i) => baseRow(draftId, pair, i, references)));
      return true;
    });
    if (!ok) return;
  }

  // Step 2: find every in-text citation in the body and link it to its
  // reference (pattern matching, quick and repeatable).
  const search = findCitations(text.body, references);
  const kept = search.pairs.slice(0, MAX_CITATIONS_PER_DRAFT);

  // Which citations already have their result (before a restart)?
  const finished = new Set(
    (await db.select({ position: citationsTable.position }).from(citationsTable).where(and(eq(citationsTable.draftId, draftId), isNotNull(citationsTable.label)))).map((r) => r.position),
  );
  if (resumed) {
    const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(citationsTable).where(eq(citationsTable.draftId, draftId));
    if (count !== kept.length) throw new Error("saved citations do not match"); // counted as a failure; the next try starts over
  }

  // Steps 6 and 7, one citation at a time, each saved when it is finished.
  const rules = judgeRules();
  const sources: SourceCache = new Map();
  const passageSummary = { tried: 0, round1: 0, round2: 0, none: 0, errors: 0, idsReturned: 0, idsRejected: 0 };
  const judgeSummary = { judged: 0, fullPanel: 0, votesWithoutAnswer: 0, disagreed: 0 };
  for (const [i, pair] of kept.entries()) {
    if (finished.has(i + 1)) continue;
    await throwIfPaused();
    const reference = references[pair.referenceIndex - 1];
    const fullTextOf = reference.fullText;

    // No full text (only an abstract, or nothing): ask Semantic Scholar for short
    // passages from inside the paper that fit this sentence.
    let sourceKey = fullTextOf?.status === "stored" ? fullTextOf.sourceKey : null;
    let snippetKey: string | null = null;
    const noFullText = !fullTextOf || fullTextOf.status !== "stored" || fullTextOf.kind === "abstract";
    if (noFullText && reference.existenceStatus === "found" && reference.trust?.retractionStatus !== "retracted") {
      snippetKey = await timed(timings, "snippet_search", () => snippetsFor(draftId, reference.index, pair.sentence, { doi: reference.doi ?? null, arxivId: reference.arxivId ?? null }));
      if (snippetKey) sourceKey = snippetKey;
    }

    // Step 6: the passage in the source that the citing sentence relies on.
    const passages = await timed(timings, "passage_search", () => findPassages([{ sentence: pair.sentence, marker: pair.marker, sourceKey }], sources));
    for (const key of Object.keys(passageSummary) as (keyof typeof passageSummary)[]) passageSummary[key] += passages.summary[key];
    const passage = passages.results[0];

    // Step 7: three AI judges compare the sentence with the passage. They only
    // vote; the label is decided by fixed rules.
    const ask = passage?.status === "found" && reference.trust?.retractionStatus !== "retracted";
    const judged = await timed(timings, "judges", () => judgeCitations([{ sentence: pair.sentence, marker: pair.marker, passage: ask ? passage.passage : null, differs: ask && passage.differs }]));
    for (const key of Object.keys(judgeSummary) as (keyof typeof judgeSummary)[]) judgeSummary[key] += judged.summary[key];

    const found = passage?.status === "found" ? passage : null;
    // No readable source: the citation can only be "Couldn't check".
    const unreadable = !snippetKey && fullTextOf && fullTextOf.status !== "stored" ? fullTextOf.status : null;
    const basis = snippetKey ? ("snippets" as const) : fullTextOf?.status === "stored" ? (fullTextOf.kind === "abstract" ? ("abstract" as const) : ("full_text" as const)) : null;
    const noPassageExplanation =
      unreadable === "no_open_version" ? NO_OPEN_VERSION_EXPLANATION
      : unreadable === "fetch_failed" ? (fullTextOf?.problem === "catalogue_unreachable" ? CATALOGUE_UNREACHABLE_EXPLANATION : FETCH_FAILED_EXPLANATION)
      : passage?.status === "none" ? (basis === "abstract" ? EXPLANATIONS.abstractNoPassage : basis === "snippets" ? EXPLANATIONS.snippetsUnsure : NO_PASSAGE_EXPLANATION)
      : passage?.status === "error" ? PASSAGE_ERROR_EXPLANATION
      : null;
    const decision = decideLabel(
      {
        retracted: reference.trust?.retractionStatus === "retracted",
        existenceStatus: reference.existenceStatus,
        referenceKind: reference.kind,
        idDoesNotExist: reference.idDoesNotExist === true,
        noPassageExplanation,
        hasPassage: found !== null,
        basis,
        differs: found?.differs === true,
        answers: judged.answers[0],
      },
      rules,
    );
    await db
      .update(citationsTable)
      .set({
        sourceBasis: basis,
        label: decision.label,
        explanation: decision.explanation,
        labelRule: decision.rule,
        mismatchType: decision.mismatchType,
        judgeAnswers: judged.answers[0],
        judgeRules: judged.answers[0] ? rules : null,
        passage: found?.passage ?? null,
        passageLocation: found?.location ?? null,
        passageSentenceIds: found?.sentenceIds ?? null,
        passageRound: found?.round ?? null,
        passageDiffers: found ? found.differs === true : null,
        passageIdsRejected: passage ? passage.idsRejected : null,
      })
      .where(and(eq(citationsTable.draftId, draftId), eq(citationsTable.position, i + 1)));
  }
  if (passageSummary.tried > 0) {
    const s = passageSummary;
    logger.info(
      `draft id ${draftId}: passages looked for in ${s.tried} citations: ${s.round1} found in round 1, ${s.round2} in round 2, ${s.none} not found, ` +
        `${s.errors} not finished; ${s.idsRejected} of ${s.idsReturned} sentence numbers from the model rejected`,
    );
  }
  if (judgeSummary.judged > 0) {
    const s = judgeSummary;
    logger.info(
      `draft id ${draftId}: judges asked about ${s.judged} citations (all three for ${s.fullPanel}); they disagreed on ${s.disagreed}; ` +
        `${s.votesWithoutAnswer} votes counted as unclear for lack of a usable answer`,
    );
  }

  // Numbers only: how long each step took and how many outside requests were made.
  timings.stepsMs.total = Date.now() - started;
  timings.counts.references = references.length;
  timings.counts.citations = kept.length;
  timings.counts.cited_sources = new Set(kept.filter((p) => references[p.referenceIndex - 1].existenceStatus === "found").map((p) => p.referenceIndex)).size;

  const done = await db
    .update(draftsTable)
    .set({ status: "done", errorMessage: null, citationsFound: search.pairs.length, citationMarkersMissed: search.markersMissed, checkTimings: timings })
    .where(and(eq(draftsTable.id, draftId), eq(draftsTable.status, "checking"), isNotNull(draftsTable.storageKey), gt(draftsTable.deleteAfter, new Date())))
    .returning({ id: draftsTable.id });
  if (done.length > 0) logger.info(`checked draft id ${draftId}`);
}

// A citation row before its passage and label are known.
function baseRow(draftId: number, pair: ReturnType<typeof findCitations>["pairs"][number], i: number, references: Reference[]) {
  const reference = references[pair.referenceIndex - 1];
  return {
    draftId,
    position: i + 1,
    page: pair.page,
    citingSentence: pair.sentence,
    marker: pair.marker,
    referenceIndex: reference.index,
    referenceText: reference.raw,
    referenceTitle: reference.title,
    referenceAuthors: reference.authors.length > 0 ? reference.authors : null,
    referenceYear: reference.year,
    doi: reference.doi,
    arxivId: reference.arxivId,
    openalexId: reference.openalexId,
    referenceKind: reference.kind,
    existenceStatus: reference.existenceStatus,
    retractionStatus: reference.trust?.retractionStatus ?? null,
    retractionNotices: reference.trust?.retractionNotices ?? null,
    sourceType: reference.trust?.sourceType ?? null,
    publisher: reference.trust?.publisher ?? null,
    sourceVenue: reference.trust?.venue ?? null,
    citedByCount: reference.trust?.citedByCount ?? null,
    fullTextStatus: reference.fullText?.status ?? null,
    sourceTextKey: reference.fullText?.status === "stored" ? reference.fullText.sourceKey : null,
  };
}

// Called when the server starts: pick up drafts whose check was cut short by
// a restart, and drafts that were uploaded but never started.
export async function resumeUnfinishedChecks() {
  // A draft that was in the middle of a check was cut short by the restart:
  // count the resume (not a failure) and carry on from what is saved.
  await db
    .update(draftsTable)
    .set({ checkResumes: sql`${draftsTable.checkResumes} + 1` })
    .where(and(eq(draftsTable.status, "checking"), isNotNull(draftsTable.storageKey)));
  const unfinished = await db
    .update(draftsTable)
    .set({ status: "checking" })
    .where(and(inArray(draftsTable.status, ["uploaded", "checking"]), isNotNull(draftsTable.storageKey)))
    .returning({ id: draftsTable.id });
  for (const draft of unfinished) enqueueDraftCheck(draft.id);
}

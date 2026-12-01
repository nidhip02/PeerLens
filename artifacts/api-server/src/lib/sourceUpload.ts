import { citationsTable, db, draftSourceUploadsTable, draftsTable, pendingUploadsTable } from "@workspace/db";
import { and, eq, gt, isNotNull } from "drizzle-orm";
import { checkStoredPdf, deleteStoredFile, downloadStoredFile } from "./draftFiles";
import { extractSourceText } from "./extract";
import { decideLabel, judgeCitations, judgeRules } from "./judges";
import { logger } from "./logger";
import { findPassages, NO_PASSAGE_EXPLANATION, PASSAGE_ERROR_EXPLANATION } from "./passages";
import { containedSimilarity, normalise } from "./sources/similarity";

// A PDF of a cited paper that the user uploads for one reference of one draft
// (for papers that are not openly available, such as IEEE papers they can
// download through Cornell). Rules:
//  - The PDF is deleted from storage as soon as its text has been read.
//  - The text goes only in draft_source_uploads, which belongs to the draft:
//    deleted at 24 hours with the draft's other text, and never added to the
//    shared source_texts table.
//  - Only the citations of that reference are checked again.

const MIN_PARAGRAPHS = 5;
const MIN_CHARACTERS = 1500;
const TITLE_SIMILARITY = 0.8;

export type SourceUploadProblem = "missing" | "not_pdf" | "too_large" | "unreadable" | "too_short" | "wrong_paper" | "no_citations" | "draft_gone";

export const SOURCE_UPLOAD_MESSAGES: Record<SourceUploadProblem, string> = {
  missing: "The upload did not finish. Please try again.",
  not_pdf: "Only PDF files can be uploaded.",
  too_large: "This file is larger than 20 MB.",
  unreadable: "We couldn't read this PDF. A scan without text can't be used.",
  too_short: "We couldn't find enough text in this PDF to compare with.",
  wrong_paper: "This PDF doesn't look like the paper this reference points to. Check that you uploaded the right one.",
  no_citations: "This reference has no citations to check.",
  draft_gone: "This draft's text has already been deleted, so it can't be checked again.",
};

// Reads the uploaded file, keeps its text for this draft and marks the
// reference's citations as being checked again. Returns the problem, if any.
// The caller then runs recheckWithUpload in the background.
export async function acceptSourceUpload(opts: { userId: string; draftId: number; referenceIndex: number; uploadId: string }): Promise<{ ok: true } | { ok: false; problem: SourceUploadProblem }> {
  const [upload] = await db
    .select()
    .from(pendingUploadsTable)
    .where(and(eq(pendingUploadsTable.id, opts.uploadId), eq(pendingUploadsTable.userId, opts.userId)));
  if (!upload) return { ok: false, problem: "missing" };
  // Whatever happens below, the file and its pending row are removed at the end.
  try {
    const [draft] = await db
      .select({ id: draftsTable.id })
      .from(draftsTable)
      .where(and(eq(draftsTable.id, opts.draftId), eq(draftsTable.userId, opts.userId), eq(draftsTable.status, "done"), isNotNull(draftsTable.storageKey), gt(draftsTable.deleteAfter, new Date())));
    if (!draft) return { ok: false, problem: "draft_gone" };

    const rows = await db
      .select({ id: citationsTable.id, referenceTitle: citationsTable.referenceTitle })
      .from(citationsTable)
      .where(and(eq(citationsTable.draftId, draft.id), eq(citationsTable.referenceIndex, opts.referenceIndex), isNotNull(citationsTable.citingSentence)));
    if (rows.length === 0) return { ok: false, problem: "no_citations" };

    const check = await checkStoredPdf(upload.storageKey);
    if (!check.ok) return { ok: false, problem: check.reason };
    const data = await downloadStoredFile(upload.storageKey);
    if (!data) return { ok: false, problem: "missing" };

    let text;
    try {
      text = await extractSourceText(new Uint8Array(data));
    } catch {
      return { ok: false, problem: "unreadable" };
    }
    const characters = text.paragraphs.reduce((n, p) => n + p.sentences.reduce((m, s) => m + s.text.length, 0), 0);
    if (text.paragraphs.length < MIN_PARAGRAPHS || characters < MIN_CHARACTERS) return { ok: false, problem: "too_short" };

    // Is it the paper this reference means? Same test as for downloaded files.
    const title = rows[0].referenceTitle ? normalise(rows[0].referenceTitle) : "";
    if (title.length >= 12 && containedSimilarity(title, normalise(text.openingText)) < TITLE_SIMILARITY) return { ok: false, problem: "wrong_paper" };

    const values = { paragraphs: text.paragraphs, pageCount: text.pageCount, createdAt: new Date() };
    await db.transaction(async (tx) => {
      await tx
        .insert(draftSourceUploadsTable)
        .values({ draftId: draft.id, referenceIndex: opts.referenceIndex, ...values })
        .onConflictDoUpdate({ target: [draftSourceUploadsTable.draftId, draftSourceUploadsTable.referenceIndex], set: values });
      await tx
        .update(citationsTable)
        .set({ rechecking: true })
        .where(and(eq(citationsTable.draftId, draft.id), eq(citationsTable.referenceIndex, opts.referenceIndex)));
    });
    return { ok: true };
  } finally {
    await deleteStoredFile(upload.storageKey).catch(() => logger.error("could not delete uploaded source file"));
    await db.delete(pendingUploadsTable).where(eq(pendingUploadsTable.id, upload.id)).catch(() => undefined);
  }
}

// Finds the passage in the uploaded paper and asks the judges again, for the
// citations of one reference. Never throws; the rows always stop "rechecking".
export async function recheckWithUpload(draftId: number, referenceIndex: number): Promise<void> {
  try {
    const [stored] = await db
      .select({ id: draftSourceUploadsTable.id })
      .from(draftSourceUploadsTable)
      .where(and(eq(draftSourceUploadsTable.draftId, draftId), eq(draftSourceUploadsTable.referenceIndex, referenceIndex)));
    const rows = await db
      .select()
      .from(citationsTable)
      .where(and(eq(citationsTable.draftId, draftId), eq(citationsTable.referenceIndex, referenceIndex), isNotNull(citationsTable.citingSentence)));
    if (!stored || rows.length === 0) return;

    const sourceKey = "upload:" + stored.id;
    const passages = await findPassages(rows.map((r) => ({ sentence: r.citingSentence!, marker: r.marker, sourceKey })));
    const rules = judgeRules();
    const judged = await judgeCitations(
      rows.map((r, i) => {
        const p = passages.results[i];
        return { sentence: r.citingSentence!, marker: r.marker, passage: p?.status === "found" && r.retractionStatus !== "retracted" ? p.passage : null };
      }),
    );
    for (const [i, r] of rows.entries()) {
      const p = passages.results[i];
      const found = p?.status === "found" ? p : null;
      const decision = decideLabel(
        {
          retracted: r.retractionStatus === "retracted",
          existenceStatus: r.existenceStatus,
          referenceKind: r.referenceKind,
          noPassageExplanation: p?.status === "none" ? NO_PASSAGE_EXPLANATION : p?.status === "error" ? PASSAGE_ERROR_EXPLANATION : null,
          hasPassage: found !== null,
          basis: "uploaded",
          answers: judged.answers[i],
        },
        rules,
      );
      await db
        .update(citationsTable)
        .set({
          fullTextStatus: "stored",
          sourceTextKey: sourceKey,
          sourceBasis: "uploaded",
          label: decision.label,
          explanation: decision.explanation,
          labelRule: decision.rule,
          mismatchType: decision.mismatchType,
          judgeAnswers: judged.answers[i],
          judgeRules: judged.answers[i] ? rules : null,
          passage: found?.passage ?? null,
          passageLocation: found?.location ?? null,
          passageSentenceIds: found?.sentenceIds ?? null,
          passageRound: found?.round ?? null,
          passageIdsRejected: p ? p.idsRejected : null,
          rechecking: false,
        })
        .where(eq(citationsTable.id, r.id));
    }
    logger.info(`checked draft id ${draftId} again against an uploaded source`);
  } catch {
    logger.error(`could not check draft id ${draftId} against an uploaded source`);
  } finally {
    await db
      .update(citationsTable)
      .set({ rechecking: false })
      .where(and(eq(citationsTable.draftId, draftId), eq(citationsTable.referenceIndex, referenceIndex)))
      .catch(() => undefined);
  }
}

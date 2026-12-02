import { citationsTable, db, draftExtractionsTable, draftSnippetsTable, draftSourceUploadsTable, draftsTable, pendingUploadsTable } from "@workspace/db";
import { and, eq, inArray, isNotNull, lt } from "drizzle-orm";
import { CHECK_ERRORS } from "./checkJob";
import { deleteStoredFile } from "./draftFiles";
import { EXPLANATIONS } from "./judges";
import { logger } from "./logger";

const HOUR = 60 * 60 * 1000;

export interface CleanupResult {
  deletedDraftFiles: number;
  deletedExtractedTexts: number;
  deletedUnfinishedUploads: number;
}

// Deletes the stored file and the extracted text of every draft past its
// delete_after time, and removes the citing sentence (which is draft text)
// from its citation rows. The draft row and the rest of each citation row
// (the reference and the label) are kept so results stay visible.
//
// If extracted draft text is ever stored anywhere else, delete it here too.
//
// Logging rule: only "deleted draft id X". Never a filename or any content.
export async function runCleanup(): Promise<CleanupResult> {
  const result: CleanupResult = { deletedDraftFiles: 0, deletedExtractedTexts: 0, deletedUnfinishedUploads: 0 };
  const now = new Date();

  const expired = await db
    .select({ id: draftsTable.id, storageKey: draftsTable.storageKey })
    .from(draftsTable)
    .where(and(lt(draftsTable.deleteAfter, now), isNotNull(draftsTable.storageKey)));

  for (const draft of expired) {
    try {
      await deleteStoredFile(draft.storageKey!);
      await db
        .update(draftsTable)
        .set({ storageKey: null, fileDeletedAt: new Date() })
        .where(eq(draftsTable.id, draft.id));
      result.deletedDraftFiles += 1;
      logger.info(`deleted draft id ${draft.id}`);
    } catch {
      // Left in place, so the next run tries again.
      logger.error(`could not delete draft id ${draft.id}`);
    }
  }

  // Extracted text (body and reference list) of drafts past their time. Done
  // separately from the files so that one failing never blocks the other.
  try {
    const expiredIds = db.select({ id: draftsTable.id }).from(draftsTable).where(lt(draftsTable.deleteAfter, now));
    const deleted = await db
      .delete(draftExtractionsTable)
      .where(inArray(draftExtractionsTable.draftId, expiredIds))
      .returning({ draftId: draftExtractionsTable.draftId });
    result.deletedExtractedTexts = deleted.length;
    for (const row of deleted) logger.info(`deleted extracted text of draft id ${row.draftId}`);
  } catch {
    logger.error("could not delete extracted text");
  }

  // Text of cited papers the user uploaded for a draft: deleted with the draft's text.
  try {
    const expiredIds = db.select({ id: draftsTable.id }).from(draftsTable).where(lt(draftsTable.deleteAfter, now));
    const deleted = await db
      .delete(draftSourceUploadsTable)
      .where(inArray(draftSourceUploadsTable.draftId, expiredIds))
      .returning({ draftId: draftSourceUploadsTable.draftId });
    for (const draftId of new Set(deleted.map((row) => row.draftId))) logger.info(`deleted uploaded source text of draft id ${draftId}`);
  } catch {
    logger.error("could not delete uploaded source text");
  }

  // Snippets found for a draft's sentences: deleted with the draft's text.
  try {
    const expiredIds = db.select({ id: draftsTable.id }).from(draftsTable).where(lt(draftsTable.deleteAfter, now));
    await db.delete(draftSnippetsTable).where(inArray(draftSnippetsTable.draftId, expiredIds));
  } catch {
    logger.error("could not delete snippets");
  }

  // A judge's explanation can repeat words of the draft. Remove the judges'
  // sentences, and replace the explanation where it is a judge's sentence.
  // Verdicts, mismatch types and confidences are kept. This runs before the
  // citing sentence is removed, which marks a row as cleaned.
  let judgeSentencesGone = true;
  try {
    const expiredIds = db.select({ id: draftsTable.id }).from(draftsTable).where(lt(draftsTable.deleteAfter, now));
    const rows = await db
      .select({ id: citationsTable.id, labelRule: citationsTable.labelRule, judgeAnswers: citationsTable.judgeAnswers })
      .from(citationsTable)
      .where(and(inArray(citationsTable.draftId, expiredIds), isNotNull(citationsTable.citingSentence), isNotNull(citationsTable.judgeAnswers)));
    for (const row of rows) {
      await db
        .update(citationsTable)
        .set({
          judgeAnswers: (row.judgeAnswers ?? []).map((answer) => ({ ...answer, explanation: null })),
          ...(row.labelRule === "mismatch" ? { explanation: EXPLANATIONS.mismatchAfterDeletion } : {}),
        })
        .where(eq(citationsTable.id, row.id));
    }
  } catch {
    logger.error("could not delete judge explanations");
    judgeSentencesGone = false;
  }

  // Citing sentences are draft text too. Only the sentence is removed. Not
  // done if the step above failed: the sentence marks a row as not yet
  // cleaned, so the next run tries both again.
  if (judgeSentencesGone) try {
    const expiredIds = db.select({ id: draftsTable.id }).from(draftsTable).where(lt(draftsTable.deleteAfter, now));
    const blanked = await db
      .update(citationsTable)
      .set({ citingSentence: null, marker: null })
      .where(and(inArray(citationsTable.draftId, expiredIds), isNotNull(citationsTable.citingSentence)))
      .returning({ draftId: citationsTable.draftId });
    for (const draftId of new Set(blanked.map((row) => row.draftId))) logger.info(`deleted citing sentences of draft id ${draftId}`);
  } catch {
    logger.error("could not delete citing sentences");
  }

  // A draft whose time ran out before its check finished cannot be checked.
  await db
    .update(draftsTable)
    .set({ status: "failed", errorMessage: CHECK_ERRORS.fileGone })
    .where(and(lt(draftsTable.deleteAfter, now), inArray(draftsTable.status, ["uploaded", "checking"])))
    .catch(() => logger.error("could not close expired checks"));

  // Files that were sent to storage but never became a draft.
  const abandoned = await db
    .select({ id: pendingUploadsTable.id, storageKey: pendingUploadsTable.storageKey })
    .from(pendingUploadsTable)
    .where(lt(pendingUploadsTable.createdAt, new Date(now.getTime() - HOUR)));

  for (const upload of abandoned) {
    try {
      await deleteStoredFile(upload.storageKey);
      await db.delete(pendingUploadsTable).where(eq(pendingUploadsTable.id, upload.id));
      result.deletedUnfinishedUploads += 1;
      logger.info("deleted unfinished upload");
    } catch {
      logger.error("could not delete unfinished upload");
    }
  }

  return result;
}

// Runs once when the server starts and then every hour.
export function startCleanupSchedule() {
  const run = () => {
    runCleanup().catch(() => logger.error("cleanup run failed"));
  };
  run();
  setInterval(run, HOUR).unref();
}

import { db, draftsTable, pendingUploadsTable } from "@workspace/db";
import { and, eq, isNotNull, lt } from "drizzle-orm";
import { deleteStoredFile } from "./draftFiles";
import { logger } from "./logger";

const HOUR = 60 * 60 * 1000;

export interface CleanupResult {
  deletedDraftFiles: number;
  deletedUnfinishedUploads: number;
}

// Deletes the stored file of every draft past its delete_after time. The draft
// row and its citation rows are kept so results stay visible.
//
// When extracted draft text starts being stored anywhere, delete it here too.
//
// Logging rule: only "deleted draft id X". Never a filename or any content.
export async function runCleanup(): Promise<CleanupResult> {
  const result: CleanupResult = { deletedDraftFiles: 0, deletedUnfinishedUploads: 0 };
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

import { draftsTable } from "@workspace/db";
import { sql } from "drizzle-orm";
import { MAX_CITATIONS_PER_DRAFT } from "./extract/citations";

// The draft fields the app shows. Draft text is never among them.
export const draftColumns = {
  id: draftsTable.id,
  filename: draftsTable.filename,
  status: draftsTable.status,
  createdAt: draftsTable.createdAt,
  deleteAfter: draftsTable.deleteAfter,
  errorMessage: draftsTable.errorMessage,
  fileDeletedAt: draftsTable.fileDeletedAt,
  citationsFound: draftsTable.citationsFound,
  // How many of those are checked: there is a cap per draft.
  citationsChecked: sql<number | null>`case when ${draftsTable.citationsFound} is null then null else least(${draftsTable.citationsFound}, ${sql.raw(String(MAX_CITATIONS_PER_DRAFT))}) end`,
  citationMarkersMissed: draftsTable.citationMarkersMissed,
  // The check is held back until an AI model's allowance for the day resets.
  waitingUntil: sql<Date | null>`(case when ${draftsTable.status} = 'checking' then ${draftsTable.waitingForLimitUntil} else null end)`,
  checksPaused: sql<boolean>`(${draftsTable.status} = 'checking' and coalesce((select value from app_settings where key = 'checks_paused'), '1') = '1')`,
  waitingForLimit: sql<boolean>`(${draftsTable.status} = 'checking' and ${draftsTable.waitingForLimitUntil} is not null)`,
};

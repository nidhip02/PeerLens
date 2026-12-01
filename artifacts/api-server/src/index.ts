import app from "./app";
import { logger } from "./lib/logger";
import { startCleanupSchedule } from "./lib/cleanup";
import { resumeUnfinishedChecks } from "./lib/checkJob";
import { hasKey } from "./lib/sources/http";
import { markInterruptedEvalRuns } from "./lib/evaluation/runner";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  if (!hasKey("SEMANTIC_SCHOLAR_API_KEY")) logger.info("Semantic Scholar off: no SEMANTIC_SCHOLAR_API_KEY");
  startCleanupSchedule();
  resumeUnfinishedChecks().catch(() => logger.error("could not resume unfinished checks"));
  markInterruptedEvalRuns().catch(() => logger.error("could not mark interrupted evaluation runs"));
});

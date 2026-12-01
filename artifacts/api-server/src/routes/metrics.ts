import { GetMetricsResponse } from "@workspace/api-zod";
import { citationsTable, db, eventsTable } from "@workspace/db";
import { sql } from "drizzle-orm";
import { Router, type IRouter } from "express";
import { isAdmin } from "../lib/admin";

const router: IRouter = Router();

// Test 1: drafts uploaded / home page visits must be at least 1 in 5.
const CONVERSION_THRESHOLD = 0.2;
// Checkpoint 2: 10 or more uploads by Wednesday 25 November (end of that day, New York time).
const CHECKPOINT_NEEDED = 10;
const CHECKPOINT_END = "2026-11-26 00:00:00";
const CHECKPOINT_LABEL = "Wed 25 Nov";
const ZONE = "America/New_York";

const day = sql`to_char(${eventsTable.createdAt} at time zone 'America/New_York', 'YYYY-MM-DD')`;
const count = (type: string) => sql<number>`count(*) filter (where ${eventsTable.type} = ${type})::int`;

// Counts only: the events table has no text, and the label totals are counts of labels.
router.get("/admin/metrics", async (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  if (!isAdmin(req)) {
    res.status(403).json({ error: "Admins only" });
    return;
  }
  res.set("Cache-Control", "no-store");

  const rows = await db
    .select({
      date: day,
      visits: count("visit"),
      signups: count("signup"),
      consents: count("consent"),
      uploads: count("upload"),
      reuploads: count("reupload"),
      fixes: count("fix"),
      feedbackRight: count("feedback_right"),
      feedbackWrong: count("feedback_wrong"),
      llmCalls: count("llm_call"),
      tokensIn: sql<number>`coalesce(sum(${eventsTable.tokensIn}) filter (where ${eventsTable.type} = 'llm_call'), 0)::float8`,
      tokensOut: sql<number>`coalesce(sum(${eventsTable.tokensOut}) filter (where ${eventsTable.type} = 'llm_call'), 0)::float8`,
    })
    .from(eventsTable)
    .groupBy(day)
    .orderBy(sql`1 desc`);

  const keys = ["visits", "signups", "consents", "uploads", "reuploads", "fixes", "feedbackRight", "feedbackWrong", "llmCalls", "tokensIn", "tokensOut"] as const;
  const totals = Object.fromEntries(keys.map((k) => [k, rows.reduce((sum, r) => sum + Number(r[k]), 0)])) as Record<(typeof keys)[number], number>;
  const days = rows.map(({ date, ...counts }) => ({ date, counts: Object.fromEntries(keys.map((k) => [k, Number(counts[k])])) }));

  const [checkpoint] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(eventsTable)
    .where(sql`${eventsTable.type} = 'upload' and ${eventsTable.createdAt} < (${CHECKPOINT_END}::timestamp at time zone ${ZONE})`);

  const [labels] = await db
    .select({
      exactPassage: sql<number>`count(*) filter (where ${citationsTable.label} = 'exact_passage')::int`,
      citationNotSupported: sql<number>`count(*) filter (where ${citationsTable.label} = 'citation_not_supported')::int`,
      couldntCheck: sql<number>`count(*) filter (where ${citationsTable.label} = 'couldnt_check')::int`,
      notLabelled: sql<number>`count(*) filter (where ${citationsTable.label} is null)::int`,
    })
    .from(citationsTable);

  const ratio = totals.visits > 0 ? totals.uploads / totals.visits : null;
  res.json(
    GetMetricsResponse.parse({
      totals,
      days,
      conversion: { uploads: totals.uploads, visits: totals.visits, ratio, threshold: CONVERSION_THRESHOLD, met: ratio === null ? null : ratio >= CONVERSION_THRESHOLD },
      checkpoint: { deadlineLabel: CHECKPOINT_LABEL, uploads: checkpoint.n, needed: CHECKPOINT_NEEDED, met: checkpoint.n >= CHECKPOINT_NEEDED },
      labels,
    }),
  );
});

export default router;

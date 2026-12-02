import { GetAdminStatusResponse, GetDraftExtractionParams, GetDraftExtractionResponse, GetDraftResponse, GetSourceTextQueryParams, GetSourceTextResponse, RecheckDraftParams } from "@workspace/api-zod";
import { db, draftExtractionsTable, draftsTable, sourceTextsTable } from "@workspace/db";
import { and, desc, eq, gt, isNotNull, sql } from "drizzle-orm";
import { Router, type IRouter, type Request, type Response } from "express";
import { isAdmin } from "../lib/admin";
import { enqueueDraftCheck } from "../lib/checkJob";
import { draftColumns } from "../lib/draftColumns";
import { runCleanup } from "../lib/cleanup";
import { llmConfigured, modelsInUse } from "../lib/llm";
import { checksPaused, setChecksPaused } from "../lib/pause";
import { usageReport } from "../lib/llmLimits";

const router: IRouter = Router();

router.get("/admin/status", (req, res) => {
  // Never cache: the answer depends on who is signed in.
  res.set("Cache-Control", "no-store");
  res.json(GetAdminStatusResponse.parse({ isAdmin: isAdmin(req) }));
});

// Lets an admin run the hourly cleanup straight away.
router.post("/admin/cleanup", async (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  if (!isAdmin(req)) {
    res.status(403).json({ error: "Admins only" });
    return;
  }
  res.json(await runCleanup());
});

// Answers 401 / 403 itself and returns null when the visitor is not an admin.
function adminUserId(req: Request, res: Response): string | null {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not signed in" });
    return null;
  }
  if (!isAdmin(req)) {
    res.status(403).json({ error: "Admins only" });
    return null;
  }
  return req.user.id;
}

// How long the last 10 checks of the admin's own drafts took, step by step.
// Numbers only: no draft text, titles or DOIs are stored in them.
router.get("/admin/check-timings", async (req, res) => {
  const userId = adminUserId(req, res);
  if (!userId) return;
  res.set("Cache-Control", "no-store");
  const rows = await db
    .select({ id: draftsTable.id, createdAt: draftsTable.createdAt, status: draftsTable.status, checkTimings: draftsTable.checkTimings })
    .from(draftsTable)
    .where(and(eq(draftsTable.userId, userId), isNotNull(draftsTable.checkTimings)))
    .orderBy(desc(draftsTable.id))
    .limit(10);
  res.json(rows);
});

// Shows what was read out of a draft, for checking the extraction.
// Drafts are confidential, so an admin can only look at drafts they uploaded
// themselves: the query filters on the admin's own user id.
router.get("/admin/drafts/:id/extraction", async (req, res) => {
  const userId = adminUserId(req, res);
  if (!userId) return;
  const params = GetDraftExtractionParams.safeParse(req.params);
  if (!params.success) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const [row] = await db
    .select({
      draftId: draftExtractionsTable.draftId,
      pageCount: draftExtractionsTable.pageCount,
      createdAt: draftExtractionsTable.createdAt,
      body: draftExtractionsTable.body,
      leftOut: draftExtractionsTable.leftOut,
      references: draftExtractionsTable.references,
    })
    .from(draftExtractionsTable)
    .innerJoin(draftsTable, eq(draftsTable.id, draftExtractionsTable.draftId))
    .where(
      and(
        eq(draftExtractionsTable.draftId, params.data.id),
        eq(draftsTable.userId, userId),
        // Past its 24 hours the text must not be shown, even if the hourly
        // cleanup has not run yet.
        gt(draftsTable.deleteAfter, new Date()),
      ),
    );
  if (!row) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.set("Cache-Control", "no-store");
  res.json(GetDraftExtractionResponse.parse({ ...row, llmConfigured: llmConfigured() }));
});

// The stored text of an openly available source, for checking what step 5
// kept. These are public papers shared by all drafts, not draft text.
router.get("/admin/source-text", async (req, res) => {
  if (!adminUserId(req, res)) return;
  const query = GetSourceTextQueryParams.safeParse(req.query);
  if (!query.success) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const [row] = await db
    .select({
      sourceKey: sourceTextsTable.sourceKey,
      pageCount: sourceTextsTable.pageCount,
      fetchedFrom: sourceTextsTable.fetchedFrom,
      paragraphs: sourceTextsTable.paragraphs,
    })
    .from(sourceTextsTable)
    .where(and(eq(sourceTextsTable.sourceKey, query.data.key), eq(sourceTextsTable.status, "stored")));
  if (!row || !row.paragraphs) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.json(GetSourceTextResponse.parse(row));
});

// The kill switch: stops every draft check and every AI call until resumed.
router.get("/admin/pause", async (req, res) => {
  if (!adminUserId(req, res)) return;
  res.set("Cache-Control", "no-store");
  res.json({ paused: await checksPaused() });
});
router.post("/admin/pause", async (req, res) => {
  if (!adminUserId(req, res)) return;
  if (typeof req.body?.paused !== "boolean") {
    res.status(400).json({ error: "paused must be true or false" });
    return;
  }
  await setChecksPaused(req.body.paused);
  res.json({ paused: req.body.paused });
});

// What each AI model has used today and what the service says is left.
router.get("/admin/llm-usage", async (req, res) => {
  if (!adminUserId(req, res)) return;
  res.set("Cache-Control", "no-store");
  res.json(await usageReport(modelsInUse()));
});

// Runs the background check again, for example after changing the LLM secrets.
router.post("/admin/drafts/:id/recheck", async (req, res) => {
  const userId = adminUserId(req, res);
  if (!userId) return;
  const params = RecheckDraftParams.safeParse(req.params);
  if (!params.success) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const mine = and(eq(draftsTable.id, params.data.id), eq(draftsTable.userId, userId));
  const [draft] = await db
    .update(draftsTable)
    .set({ status: "checking", errorMessage: null, checkFailures: 0, checkResumes: 0 })
    .where(and(mine, isNotNull(draftsTable.storageKey), gt(draftsTable.deleteAfter, new Date())))
    .returning(draftColumns);
  if (!draft) {
    const [exists] = await db.select({ id: draftsTable.id }).from(draftsTable).where(mine);
    if (exists) res.status(400).json({ error: "This draft's file has been deleted. Upload it again to check it." });
    else res.status(404).json({ error: "Not found" });
    return;
  }
  // The new check reuses what the earlier one saved (parsed references, source
  // texts, passages, judge answers), so a repeat costs almost no tokens. Only
  // citations whose judges gave no usable answer, or that were never judged,
  // are done again.
  await db.execute(sql`
    update citations set label = null, explanation = null, label_rule = null, mismatch_type = null, judge_answers = null, judge_rules = null
    where draft_id = ${draft.id} and (label_rule = 'not_judged' or jsonb_path_exists(judge_answers, '$[*] ? (@.problem != null)'))`);
  enqueueDraftCheck(draft.id);
  res.json(GetDraftResponse.parse(draft));
});

export default router;

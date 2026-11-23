import { GetDraftParams, GetDraftResponse, ListDraftsResponse } from "@workspace/api-zod";
import { db, draftsTable } from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { Router, type IRouter } from "express";

const router: IRouter = Router();

// Only the columns the app shows. Draft text is never returned or logged.
const draftColumns = {
  id: draftsTable.id,
  filename: draftsTable.filename,
  status: draftsTable.status,
  createdAt: draftsTable.createdAt,
  deleteAfter: draftsTable.deleteAfter,
  errorMessage: draftsTable.errorMessage,
};

router.get("/drafts", async (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }

  const drafts = await db
    .select(draftColumns)
    .from(draftsTable)
    .where(eq(draftsTable.userId, req.user.id))
    .orderBy(desc(draftsTable.createdAt));

  res.json(ListDraftsResponse.parse(drafts));
});

router.get("/drafts/:id", async (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }

  const params = GetDraftParams.safeParse(req.params);
  if (!params.success) {
    res.status(404).json({ error: "Draft not found" });
    return;
  }

  // Filtering by user id means one user can never open another user's draft.
  const [draft] = await db
    .select(draftColumns)
    .from(draftsTable)
    .where(and(eq(draftsTable.id, params.data.id), eq(draftsTable.userId, req.user.id)));

  if (!draft) {
    res.status(404).json({ error: "Draft not found" });
    return;
  }

  res.json(GetDraftResponse.parse(draft));
});

export default router;

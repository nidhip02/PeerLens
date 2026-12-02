import { randomUUID } from "node:crypto";
import {
  CreateDraftBody,
  GetDraftParams,
  GetDraftResponse,
  MarkCitationFixedParams,
  UploadCitedSourceBody,
  UploadCitedSourceParams,
  SendCitationFeedbackBody,
  SendCitationFeedbackParams,
  ListDraftCitationsParams,
  ListDraftCitationsResponse,
  ListDraftsResponse,
  RequestDraftUploadBody,
  RequestDraftUploadResponse,
} from "@workspace/api-zod";
import { citationsTable, db, draftsTable, eventsTable, feedbackTable, pendingUploadsTable } from "@workspace/db";
import { and, asc, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { Router, type IRouter } from "express";
import { enqueueDraftCheck } from "../lib/checkJob";
import { requireConsent } from "../lib/consent";
import { draftColumns } from "../lib/draftColumns";
import { checkStoredPdf, createPrivateUpload, deleteStoredFile, MAX_PDF_BYTES } from "../lib/draftFiles";
import { acceptSourceUpload, recheckWithUpload, SOURCE_UPLOAD_MESSAGES } from "../lib/sourceUpload";
import { isSimilarDraftName } from "../lib/similarName";

const DAY = 24 * 60 * 60 * 1000;
const ONLY_PDF = "Only PDF files can be uploaded for now.";
const TOO_LARGE = "This file is larger than 20 MB.";
const UPLOAD_NOT_FINISHED = "The upload did not finish. Please try again.";

const router: IRouter = Router();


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

// The citations found in one of the signed-in user's own drafts.
router.get("/drafts/:id/citations", async (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  const params = ListDraftCitationsParams.safeParse(req.params);
  if (!params.success) {
    res.status(404).json({ error: "Draft not found" });
    return;
  }
  // Checked separately so that "no citations" and "not your draft" differ.
  const [draft] = await db
    .select({ id: draftsTable.id })
    .from(draftsTable)
    .where(and(eq(draftsTable.id, params.data.id), eq(draftsTable.userId, req.user.id)));
  if (!draft) {
    res.status(404).json({ error: "Draft not found" });
    return;
  }
  const rows = await db
    .select({
      id: citationsTable.id,
      position: citationsTable.position,
      page: citationsTable.page,
      citingSentence: citationsTable.citingSentence,
      marker: citationsTable.marker,
      referenceIndex: citationsTable.referenceIndex,
      referenceText: citationsTable.referenceText,
      referenceTitle: citationsTable.referenceTitle,
      referenceAuthors: citationsTable.referenceAuthors,
      referenceYear: citationsTable.referenceYear,
      doi: citationsTable.doi,
      arxivId: citationsTable.arxivId,
      openalexId: citationsTable.openalexId,
      referenceKind: citationsTable.referenceKind,
      existenceStatus: citationsTable.existenceStatus,
      retractionStatus: citationsTable.retractionStatus,
      retractionNotices: citationsTable.retractionNotices,
      sourceType: citationsTable.sourceType,
      publisher: citationsTable.publisher,
      sourceVenue: citationsTable.sourceVenue,
      citedByCount: citationsTable.citedByCount,
      fullTextStatus: citationsTable.fullTextStatus,
      sourceBasis: citationsTable.sourceBasis,
      rechecking: citationsTable.rechecking,
      label: citationsTable.label,
      explanation: citationsTable.explanation,
      passage: citationsTable.passage,
      passageLocation: citationsTable.passageLocation,
      passageSentenceIds: citationsTable.passageSentenceIds,
      passageRound: citationsTable.passageRound,
      passageDiffers: citationsTable.passageDiffers,
      labelRule: citationsTable.labelRule,
      mismatchType: citationsTable.mismatchType,
      judgeAnswers: citationsTable.judgeAnswers,
      judgeRules: citationsTable.judgeRules,
      fixedAt: citationsTable.fixedAt,
      // Literal table names: drizzle leaves out the table name in a subquery.
      feedback: sql<"right" | "wrong" | null>`(select case when f.was_right then 'right' else 'wrong' end from feedback f where f.citation_id = citations.id and f.user_id = ${req.user.id} limit 1)`,
    })
    .from(citationsTable)
    .where(eq(citationsTable.draftId, draft.id))
    .orderBy(asc(citationsTable.position), asc(citationsTable.id));
  res.set("Cache-Control", "no-store");
  res.json(ListDraftCitationsResponse.parse(rows.map(({ fixedAt, ...row }) => ({ ...row, fixed: fixedAt !== null }))));
});

// The signed-in user's own citation (through their draft), or null.
async function ownCitation(req: { user: { id: string } }, rawId: unknown) {
  const id = Number(rawId);
  if (!Number.isInteger(id)) return null;
  const [row] = await db
    .select({ id: citationsTable.id, draftId: citationsTable.draftId, fixedAt: citationsTable.fixedAt })
    .from(citationsTable)
    .innerJoin(draftsTable, eq(draftsTable.id, citationsTable.draftId))
    .where(and(eq(citationsTable.id, id), eq(draftsTable.userId, req.user.id)));
  return row ?? null;
}

// "Was this label right?" The first answer counts; later ones are ignored.
router.post("/citations/:id/feedback", async (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  const params = SendCitationFeedbackParams.safeParse(req.params);
  const body = SendCitationFeedbackBody.safeParse(req.body);
  const citation = params.success && body.success ? await ownCitation(req, params.data.id) : null;
  if (!params.success || !body.success || !citation) {
    res.status(404).json({ error: "Citation not found" });
    return;
  }
  const saved = await db
    .insert(feedbackTable)
    .values({ citationId: citation.id, userId: req.user.id, wasRight: body.data.wasRight })
    .onConflictDoNothing()
    .returning({ id: feedbackTable.id });
  if (saved.length > 0) {
    await db.insert(eventsTable).values({ type: body.data.wasRight ? "feedback_right" : "feedback_wrong", userId: req.user.id, draftId: citation.draftId });
  }
  res.status(204).end();
});

// "I fixed this": counted once per citation.
router.post("/citations/:id/fix", async (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  const params = MarkCitationFixedParams.safeParse(req.params);
  const citation = params.success ? await ownCitation(req, params.data.id) : null;
  if (!params.success || !citation) {
    res.status(404).json({ error: "Citation not found" });
    return;
  }
  const changed = await db
    .update(citationsTable)
    .set({ fixedAt: new Date() })
    .where(and(eq(citationsTable.id, citation.id), isNull(citationsTable.fixedAt)))
    .returning({ id: citationsTable.id });
  if (changed.length > 0) await db.insert(eventsTable).values({ type: "fix", userId: req.user.id, draftId: citation.draftId });
  res.status(204).end();
});

// Step 1 of an upload: check the file details and hand out a private,
// short-lived address the browser sends the PDF to.
router.post("/drafts/uploads", requireConsent, async (req, res) => {
  if (!req.isAuthenticated()) return;
  const body = RequestDraftUploadBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Choose a PDF file to upload." });
    return;
  }
  const { filename, sizeBytes, contentType } = body.data;
  if (!filename.toLowerCase().endsWith(".pdf") || contentType !== "application/pdf") {
    res.status(400).json({ error: ONLY_PDF });
    return;
  }
  if (sizeBytes > MAX_PDF_BYTES) {
    res.status(400).json({ error: TOO_LARGE });
    return;
  }

  const { uploadUrl, storageKey } = await createPrivateUpload();
  const uploadId = randomUUID();
  await db.insert(pendingUploadsTable).values({ id: uploadId, userId: req.user.id, filename, storageKey });

  res.json(RequestDraftUploadResponse.parse({ uploadId, uploadUrl }));
});

// Step 2: the file has arrived. Check the real file, then create the draft.
router.post("/drafts", requireConsent, async (req, res) => {
  if (!req.isAuthenticated()) return;
  const body = CreateDraftBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: UPLOAD_NOT_FINISHED });
    return;
  }

  // Only the user who asked for this upload can turn it into a draft.
  const [upload] = await db
    .select()
    .from(pendingUploadsTable)
    .where(and(eq(pendingUploadsTable.id, body.data.uploadId), eq(pendingUploadsTable.userId, req.user.id)));
  if (!upload) {
    res.status(400).json({ error: UPLOAD_NOT_FINISHED });
    return;
  }

  // If anything below fails unexpectedly, the pending row is still there, so
  // the hourly cleanup deletes the file. A file is never left without a row.
  const check = await checkStoredPdf(upload.storageKey);
  if (!check.ok) {
    if (check.reason !== "missing") await deleteStoredFile(upload.storageKey);
    await db.delete(pendingUploadsTable).where(eq(pendingUploadsTable.id, upload.id));
    const message =
      check.reason === "too_large" ? TOO_LARGE
      : check.reason === "not_pdf" ? ONLY_PDF
      : UPLOAD_NOT_FINISHED;
    res.status(400).json({ error: message });
    return;
  }

  const userId = req.user.id;
  const draft = await db.transaction(async (tx) => {
    // Removing the pending row here means one file can only become one draft.
    const claimed = await tx
      .delete(pendingUploadsTable)
      .where(eq(pendingUploadsTable.id, upload.id))
      .returning({ id: pendingUploadsTable.id });
    if (claimed.length === 0) return null;

    const [created] = await tx
      .insert(draftsTable)
      .values({
        userId,
        filename: upload.filename,
        status: "uploaded",
        deleteAfter: new Date(Date.now() + DAY),
        storageKey: upload.storageKey,
        sizeBytes: check.sizeBytes,
      })
      .returning({ id: draftsTable.id });

    await tx.insert(eventsTable).values({ type: "upload", userId, draftId: created.id });

    // Same user, same or similar file name: this is a new version of an
    // earlier draft. Link the event to the most recent one.
    const earlier = await tx
      .select({ id: draftsTable.id, filename: draftsTable.filename })
      .from(draftsTable)
      .where(and(eq(draftsTable.userId, userId), ne(draftsTable.id, created.id)))
      .orderBy(desc(draftsTable.createdAt), desc(draftsTable.id));
    const match = earlier.find((d) => isSimilarDraftName(d.filename, upload.filename));
    if (match) {
      await tx.insert(eventsTable).values({ type: "reupload", userId, draftId: created.id, earlierDraftId: match.id });
    }

    // Hand the draft to the background check (started below, once saved).
    await tx.update(draftsTable).set({ status: "checking" }).where(eq(draftsTable.id, created.id));

    const [row] = await tx.select(draftColumns).from(draftsTable).where(eq(draftsTable.id, created.id));
    return row;
  });

  if (!draft) {
    res.status(400).json({ error: UPLOAD_NOT_FINISHED });
    return;
  }

  // Starts the check in the background. This does not wait for it.
  enqueueDraftCheck(draft.id);

  res.status(201).json(GetDraftResponse.parse(draft));
});

// The user uploads a PDF of one cited paper (the same two-step upload as a
// draft: ask for an address with POST /drafts/uploads, send the file, then
// call this). Used for this draft only; see lib/sourceUpload.ts.
router.post("/drafts/:id/sources", requireConsent, async (req, res) => {
  if (!req.isAuthenticated()) return;
  const params = UploadCitedSourceParams.safeParse(req.params);
  const body = UploadCitedSourceBody.safeParse(req.body);
  if (!params.success || !body.success) {
    res.status(404).json({ error: "Draft not found" });
    return;
  }
  const result = await acceptSourceUpload({ userId: req.user.id, draftId: params.data.id, referenceIndex: body.data.referenceIndex, uploadId: body.data.uploadId });
  if (!result.ok) {
    res.status(400).json({ error: SOURCE_UPLOAD_MESSAGES[result.problem] });
    return;
  }
  void recheckWithUpload(params.data.id, body.data.referenceIndex);
  res.status(202).end();
});

export default router;

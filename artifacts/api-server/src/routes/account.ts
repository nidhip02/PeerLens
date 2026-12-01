import { GetConsentResponse, GiveConsentBody, GiveConsentResponse } from "@workspace/api-zod";
import { db, draftsTable, eventsTable, pendingUploadsTable, sessionsTable, usersTable } from "@workspace/db";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { Router, type IRouter } from "express";
import { SESSION_COOKIE } from "../lib/auth";
import { getConsentedAt } from "../lib/consent";
import { deleteStoredFile } from "../lib/draftFiles";

const router: IRouter = Router();

router.get("/me/consent", async (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  res.set("Cache-Control", "no-store");
  res.json(GetConsentResponse.parse({ consentedAt: await getConsentedAt(req.user.id) }));
});

router.post("/me/consent", async (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  // The box must be ticked: only { agreed: true } is accepted.
  const body = GiveConsentBody.safeParse(req.body);
  if (!body.success || body.data.agreed !== true) {
    res.status(400).json({ error: "You must tick the box to agree" });
    return;
  }

  // Keep the first date if they already agreed.
  const first = await db
    .update(usersTable)
    .set({ consentedAt: new Date() })
    .where(and(eq(usersTable.id, req.user.id), isNull(usersTable.consentedAt)))
    .returning({ id: usersTable.id });
  // Count the consent only the first time.
  if (first.length > 0) await db.insert(eventsTable).values({ type: "consent", userId: req.user.id });

  res.json(GiveConsentResponse.parse({ consentedAt: await getConsentedAt(req.user.id) }));
});

router.delete("/me", async (req, res) => {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  const userId = req.user.id;

  // Delete the stored PDFs first. If this fails nothing else is removed, so
  // the user can try again and no file is left behind without an owner.
  const files = [
    ...(await db
      .select({ storageKey: draftsTable.storageKey })
      .from(draftsTable)
      .where(and(eq(draftsTable.userId, userId), isNotNull(draftsTable.storageKey)))),
    ...(await db
      .select({ storageKey: pendingUploadsTable.storageKey })
      .from(pendingUploadsTable)
      .where(eq(pendingUploadsTable.userId, userId))),
  ];
  for (const file of files) {
    if (file.storageKey) await deleteStoredFile(file.storageKey);
  }

  await db.transaction(async (tx) => {
    // Sign the user out everywhere.
    await tx.delete(sessionsTable).where(sql`${sessionsTable.sess} -> 'user' ->> 'id' = ${userId}`);
    // Deleting the user row also deletes their drafts, the citations of those
    // drafts and all feedback (the database removes them together). Usage
    // events stay as anonymous counts with the user removed.
    await tx.delete(usersTable).where(eq(usersTable.id, userId));
  });

  res.clearCookie(SESSION_COOKIE, { path: "/" });
  req.log.info("Account deleted");
  res.status(204).end();
});

export default router;

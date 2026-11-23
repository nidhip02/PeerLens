import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import type { NextFunction, Request, Response } from "express";

// Reads consent from the database every time, so it cannot be faked by the browser.
export async function getConsentedAt(userId: string): Promise<Date | null> {
  const [row] = await db
    .select({ consentedAt: usersTable.consentedAt })
    .from(usersTable)
    .where(eq(usersTable.id, userId));
  return row?.consentedAt ?? null;
}

// Put this in front of every route that accepts a draft (upload, re-upload).
// It refuses signed-out users and users who have not agreed to the consent screen.
export async function requireConsent(req: Request, res: Response, next: NextFunction) {
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not signed in" });
    return;
  }
  if (!(await getConsentedAt(req.user.id))) {
    res.status(403).json({ error: "Consent required" });
    return;
  }
  next();
}

import { RecordEventBody } from "@workspace/api-zod";
import { db, eventsTable } from "@workspace/db";
import { Router, type IRouter } from "express";

const router: IRouter = Router();

// Browsers may only report home page visits. Sign-ups and uploads are recorded by
// the server itself, so they cannot be faked from the browser.
router.post("/events", async (req, res) => {
  const body = RecordEventBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Invalid event" });
    return;
  }

  await db.insert(eventsTable).values({
    type: body.data.type,
    userId: req.isAuthenticated() ? req.user.id : null,
  });

  res.status(204).end();
});

export default router;

import { GetAdminStatusResponse } from "@workspace/api-zod";
import { Router, type IRouter } from "express";
import { isAdmin } from "../lib/admin";
import { runCleanup } from "../lib/cleanup";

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

export default router;

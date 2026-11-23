import { GetAdminStatusResponse } from "@workspace/api-zod";
import { Router, type IRouter } from "express";
import { isAdmin } from "../lib/admin";

const router: IRouter = Router();

router.get("/admin/status", (req, res) => {
  // Never cache: the answer depends on who is signed in.
  res.set("Cache-Control", "no-store");
  res.json(GetAdminStatusResponse.parse({ isAdmin: isAdmin(req) }));
});

export default router;

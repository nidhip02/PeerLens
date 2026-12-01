import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import draftsRouter from "./drafts";
import eventsRouter from "./events";
import adminRouter from "./admin";
import accountRouter from "./account";
import evaluationRouter from "./evaluation";
import metricsRouter from "./metrics";

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);
router.use(draftsRouter);
router.use(eventsRouter);
router.use(adminRouter);
router.use(accountRouter);
router.use(evaluationRouter);
router.use(metricsRouter);

export default router;

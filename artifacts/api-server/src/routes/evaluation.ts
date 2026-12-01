import { CreateEvalRunBody, GetEvalRunParams } from "@workspace/api-zod";
import { db, EVAL_MODES, evalDatasetsTable, evalResultsTable, evalRowsTable, evalRunsTable, type EvalRun } from "@workspace/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import express, { Router, type IRouter, type Request, type Response } from "express";
import { isAdmin } from "../lib/admin";
import { csvField, CsvProblemsError, readDatasets } from "../lib/evaluation/csv";
import { currentJudgeModels, enqueueEvalRun, requestStop } from "../lib/evaluation/runner";
import { labelFor, scoreRows, THRESHOLDS } from "../lib/evaluation/score";
import { logger } from "../lib/logger";

// Evaluation: testing the checker on labelled datasets. Admins only.
// Datasets are shared by all admins (they are test data, not drafts).

const router: IRouter = Router();

const MAX_CSV_SIZE = "60mb";
const INSERT_BATCH = 200;

function admin(req: Request, res: Response): boolean {
  res.set("Cache-Control", "no-store");
  if (!req.isAuthenticated()) {
    res.status(401).json({ error: "Not signed in" });
    return false;
  }
  if (!isAdmin(req)) {
    res.status(403).json({ error: "Admins only" });
    return false;
  }
  return true;
}

function idOf(req: Request, res: Response): number | null {
  const params = GetEvalRunParams.safeParse(req.params);
  if (!params.success || params.data.id <= 0) {
    res.status(404).json({ error: "Not found" });
    return null;
  }
  return params.data.id;
}

const datasetColumns = {
  id: evalDatasetsTable.id,
  name: evalDatasetsTable.name,
  createdAt: evalDatasetsTable.createdAt,
  rowCount: evalDatasetsTable.rowCount,
  wrongCount: evalDatasetsTable.wrongCount,
  correctCount: evalDatasetsTable.correctCount,
  skippedCount: evalDatasetsTable.skippedCount,
  // Table names are written out: in a query on one table the column would be
  // rendered without its table, and "id" would then mean the row's own id.
  rowsWithSourceText: sql<number>`(select count(*)::int from eval_rows r where r.dataset_id = eval_datasets.id and r.source_text is not null)`,
};

router.get("/admin/eval/datasets", async (req, res) => {
  if (!admin(req, res)) return;
  res.json(await db.select(datasetColumns).from(evalDatasetsTable).orderBy(desc(evalDatasetsTable.id)));
});

// The body is the CSV file itself.
router.post("/admin/eval/datasets", express.text({ type: ["text/csv", "text/plain"], limit: MAX_CSV_SIZE }), async (req, res) => {
  if (!admin(req, res)) return;
  if (typeof req.body !== "string" || req.body.trim() === "") {
    res.status(400).json({ error: "The CSV file could not be read.", problems: ["The file is empty or is not a CSV file."] });
    return;
  }
  let parsed;
  try {
    parsed = readDatasets(req.body);
  } catch (error) {
    if (!(error instanceof CsvProblemsError)) throw error;
    res.status(400).json({ error: "The CSV file has problems. Nothing was saved.", problems: error.problems });
    return;
  }
  const ids = await db.transaction(async (tx) => {
    const created: number[] = [];
    for (const dataset of parsed) {
      const [row] = await tx
        .insert(evalDatasetsTable)
        .values({
          name: dataset.name.slice(0, 200),
          rowCount: dataset.rows.length,
          wrongCount: dataset.rows.filter((r) => r.trueLabel === "wrong").length,
          correctCount: dataset.rows.filter((r) => r.trueLabel === "correct").length,
          skippedCount: dataset.skipped,
        })
        .returning({ id: evalDatasetsTable.id });
      for (let start = 0; start < dataset.rows.length; start += INSERT_BATCH) {
        await tx.insert(evalRowsTable).values(dataset.rows.slice(start, start + INSERT_BATCH).map((r) => ({ datasetId: row.id, ...r })));
      }
      created.push(row.id);
    }
    return created;
  });
  logger.info(`evaluation: ${ids.length} dataset(s) uploaded, ${parsed.reduce((n, d) => n + d.rows.length, 0)} rows`);
  res.status(201).json({ datasets: await db.select(datasetColumns).from(evalDatasetsTable).where(inArray(evalDatasetsTable.id, ids)).orderBy(asc(evalDatasetsTable.id)) });
});

router.delete("/admin/eval/datasets/:id", async (req, res) => {
  if (!admin(req, res)) return;
  const id = idOf(req, res);
  if (id === null) return;
  // A run of this dataset that is going stops at its next row: its rows are gone.
  for (const run of await db.select({ id: evalRunsTable.id }).from(evalRunsTable).where(eq(evalRunsTable.datasetId, id))) requestStop(run.id);
  await db.delete(evalDatasetsTable).where(eq(evalDatasetsTable.id, id));
  res.status(204).end();
});

const runColumns = {
  id: evalRunsTable.id,
  datasetId: evalRunsTable.datasetId,
  datasetName: evalDatasetsTable.name,
  createdAt: evalRunsTable.createdAt,
  finishedAt: evalRunsTable.finishedAt,
  status: evalRunsTable.status,
  stopReason: evalRunsTable.stopReason,
  sampleSize: evalRunsTable.sampleSize,
  totalRows: evalRunsTable.totalRows,
  rowsDone: sql<number>`(select count(*)::int from eval_results r where r.run_id = eval_runs.id and r.status = 'done')`,
  rowsError: sql<number>`(select count(*)::int from eval_results r where r.run_id = eval_runs.id and r.status = 'error')`,
  mismatchMinConfidence: evalRunsTable.mismatchMinConfidence,
  votingRule: evalRunsTable.votingRule,
  priceInPerMillion: evalRunsTable.priceInPerMillion,
  priceOutPerMillion: evalRunsTable.priceOutPerMillion,
  rescoredFromRunId: evalRunsTable.rescoredFromRunId,
  judgeModels: evalRunsTable.judgeModels,
};

const runsQuery = () => db.select(runColumns).from(evalRunsTable).innerJoin(evalDatasetsTable, eq(evalDatasetsTable.id, evalRunsTable.datasetId));

async function oneRun(id: number) {
  const [run] = await runsQuery().where(eq(evalRunsTable.id, id));
  return run ?? null;
}

router.get("/admin/eval/runs", async (req, res) => {
  if (!admin(req, res)) return;
  res.json(await runsQuery().orderBy(desc(evalRunsTable.id)));
});

router.post("/admin/eval/runs", async (req, res) => {
  if (!admin(req, res)) return;
  const body = CreateEvalRunBody.safeParse(req.body);
  if (!body.success || (!body.data.datasetId && !body.data.rescoreRunId)) {
    res.status(400).json({ error: "These settings are not valid." });
    return;
  }
  const settings = {
    mismatchMinConfidence: body.data.mismatchMinConfidence,
    votingRule: body.data.votingRule,
    priceInPerMillion: body.data.priceInPerMillion ?? 0,
    priceOutPerMillion: body.data.priceOutPerMillion ?? 0,
  };

  // Re-score: copy the saved facts of an earlier run. No AI model is asked.
  if (body.data.rescoreRunId) {
    const [source] = await db.select().from(evalRunsTable).where(eq(evalRunsTable.id, body.data.rescoreRunId));
    if (!source) {
      res.status(404).json({ error: "The run to re-score no longer exists." });
      return;
    }
    const id = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(evalRunsTable)
        .values({
          datasetId: source.datasetId,
          sampleSize: source.sampleSize,
          totalRows: source.totalRows,
          ...settings,
          rescoredFromRunId: source.id,
          judgeModels: source.judgeModels,
          // Rows the earlier run did not finish can be continued in the copy.
          status: source.status === "done" ? "done" : "stopped",
          stopReason: source.status === "done" ? null : (source.stopReason ?? "stopped_by_admin"),
          finishedAt: source.status === "done" ? new Date() : null,
        })
        .returning({ id: evalRunsTable.id });
      await tx.execute(sql`
        insert into ${evalResultsTable} (run_id, row_id, status, source_from, existence_status, reference_kind, retracted, full_text_status, no_passage_explanation, passage, passage_location, passage_round, passage_verbatim, judge_answers, usage)
        select ${created.id}, row_id, status, source_from, existence_status, reference_kind, retracted, full_text_status, no_passage_explanation, passage, passage_location, passage_round, passage_verbatim, judge_answers, usage
        from ${evalResultsTable} where run_id = ${source.id} order by id`);
      return created.id;
    });
    res.status(201).json(await oneRun(id));
    return;
  }

  const [dataset] = await db.select({ id: evalDatasetsTable.id, rowCount: evalDatasetsTable.rowCount }).from(evalDatasetsTable).where(eq(evalDatasetsTable.id, body.data.datasetId!));
  if (!dataset) {
    res.status(404).json({ error: "This dataset no longer exists." });
    return;
  }
  const sampleSize = body.data.sampleSize && body.data.sampleSize < dataset.rowCount ? body.data.sampleSize : null;
  const id = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(evalRunsTable)
      .values({ datasetId: dataset.id, sampleSize, totalRows: sampleSize ?? dataset.rowCount, ...settings, judgeModels: currentJudgeModels(), status: "queued" })
      .returning({ id: evalRunsTable.id });
    // A sample is chosen at random; the rows are then worked through in file order.
    await tx.execute(
      sampleSize
        ? sql`insert into ${evalResultsTable} (run_id, row_id) select ${created.id}, id from (select id from ${evalRowsTable} where dataset_id = ${dataset.id} order by random() limit ${sampleSize}) picked order by id`
        : sql`insert into ${evalResultsTable} (run_id, row_id) select ${created.id}, id from ${evalRowsTable} where dataset_id = ${dataset.id} order by id`,
    );
    return created.id;
  });
  enqueueEvalRun(id);
  res.status(201).json(await oneRun(id));
});

// Everything the scorecard and the table need about the rows of a run.
// The file's source_text is never sent: it can be very large.
const resultColumns = {
  id: evalResultsTable.id,
  status: evalResultsTable.status,
  rowKey: evalRowsTable.rowKey,
  citingSentence: evalRowsTable.citingSentence,
  referenceTitle: evalRowsTable.referenceTitle,
  doiOrArxiv: evalRowsTable.doiOrArxiv,
  trueLabel: evalRowsTable.trueLabel,
  chatgptAnswer: evalRowsTable.chatgptAnswer,
  claudeAnswer: evalRowsTable.claudeAnswer,
  sourceFrom: evalResultsTable.sourceFrom,
  existenceStatus: evalResultsTable.existenceStatus,
  referenceKind: evalResultsTable.referenceKind,
  retracted: evalResultsTable.retracted,
  noPassageExplanation: evalResultsTable.noPassageExplanation,
  passage: evalResultsTable.passage,
  passageLocation: evalResultsTable.passageLocation,
  passageVerbatim: evalResultsTable.passageVerbatim,
  judgeAnswers: evalResultsTable.judgeAnswers,
  usage: evalResultsTable.usage,
};

const resultsOf = (runId: number) =>
  db.select(resultColumns).from(evalResultsTable).innerJoin(evalRowsTable, eq(evalRowsTable.id, evalResultsTable.rowId)).where(eq(evalResultsTable.runId, runId)).orderBy(asc(evalResultsTable.id));

type ResultRow = Awaited<ReturnType<typeof resultsOf>>[number];

const labelsOf = (row: ResultRow, run: Pick<EvalRun, "mismatchMinConfidence">) =>
  Object.fromEntries(
    EVAL_MODES.map((mode) => {
      const { label, explanation, mismatchType } = labelFor(row, mode, run.mismatchMinConfidence);
      return [mode, { label, explanation, mismatchType }];
    }),
  ) as Record<(typeof EVAL_MODES)[number], { label: string; explanation: string; mismatchType: string | null }>;

router.get("/admin/eval/runs/:id", async (req, res) => {
  if (!admin(req, res)) return;
  const id = idOf(req, res);
  if (id === null) return;
  const run = await oneRun(id);
  if (!run) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  // Only finished rows count.
  const rows = (await resultsOf(id)).filter((row) => row.status === "done");
  res.json({ run, scorecard: scoreRows(rows, run), thresholds: THRESHOLDS });
});

router.get("/admin/eval/runs/:id/results", async (req, res) => {
  if (!admin(req, res)) return;
  const id = idOf(req, res);
  if (id === null) return;
  const run = await oneRun(id);
  if (!run) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.json(
    (await resultsOf(id)).map((row) => ({
      id: row.id,
      rowKey: row.rowKey,
      status: row.status,
      citingSentence: row.citingSentence,
      referenceTitle: row.referenceTitle,
      doiOrArxiv: row.doiOrArxiv,
      trueLabel: row.trueLabel,
      chatgptAnswer: row.chatgptAnswer,
      claudeAnswer: row.claudeAnswer,
      sourceFrom: row.sourceFrom,
      passage: row.passage,
      passageLocation: row.passageLocation,
      passageVerbatim: row.passageVerbatim,
      judgeAnswers: row.judgeAnswers,
      labels: row.status === "done" ? labelsOf(row, run) : null,
    })),
  );
});

const LABEL_TEXT: Record<string, string> = { exact_passage: "Exact passage", citation_not_supported: "Citation not supported", couldnt_check: "Couldn't check" };

router.get("/admin/eval/runs/:id/results.csv", async (req, res) => {
  if (!admin(req, res)) return;
  const id = idOf(req, res);
  if (id === null) return;
  const run = await oneRun(id);
  if (!run) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const header = [
    "id", "dataset_name", "run_id", "run_date", "confidence_threshold", "voting_rule", "status", "true_label",
    "peerlens_label", "label_judge1_only", "label_majority", "label_unanimous", "mismatch_type", "explanation",
    "judge1_vote", "judge1_confidence", "judge2_vote", "judge2_confidence", "judge3_vote", "judge3_confidence",
    "chatgpt_answer", "claude_answer", "citing_sentence", "reference_title", "doi_or_arxiv", "source_from", "passage", "passage_location", "passage_verbatim",
    "requests", "tokens_in", "tokens_out",
  ];
  const lines = [header.join(",")];
  for (const row of await resultsOf(id)) {
    const labels = row.status === "done" ? labelsOf(row, run) : null;
    const chosen = labels?.[run.votingRule] ?? null;
    const vote = (n: number) => row.judgeAnswers?.find((a) => a.judge === n);
    const used = row.usage ? [row.usage.main, row.usage.others] : [];
    lines.push(
      [
        row.rowKey, run.datasetName, run.id, run.createdAt.toISOString(), run.mismatchMinConfidence, run.votingRule, row.status, row.trueLabel,
        chosen ? LABEL_TEXT[chosen.label] : "", labels ? LABEL_TEXT[labels.judge1.label] : "", labels ? LABEL_TEXT[labels.majority.label] : "", labels ? LABEL_TEXT[labels.unanimous.label] : "",
        chosen?.mismatchType, chosen?.explanation,
        vote(1)?.verdict, vote(1)?.confidence, vote(2)?.verdict, vote(2)?.confidence, vote(3)?.verdict, vote(3)?.confidence,
        row.chatgptAnswer, row.claudeAnswer, row.citingSentence, row.referenceTitle, row.doiOrArxiv, row.sourceFrom, row.passage, row.passageLocation, row.passageVerbatim,
        row.usage ? used.reduce((n, u) => n + u.requests, 0) : null, row.usage ? used.reduce((n, u) => n + u.tokensIn, 0) : null, row.usage ? used.reduce((n, u) => n + u.tokensOut, 0) : null,
      ]
        .map(csvField)
        .join(","),
    );
  }
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", `attachment; filename="peerlens-evaluation-run-${run.id}.csv"`);
  // The byte-order mark makes spreadsheet programs read the file as UTF-8.
  res.send("\ufeff" + lines.join("\r\n") + "\r\n");
});

router.post("/admin/eval/runs/:id/stop", async (req, res) => {
  if (!admin(req, res)) return;
  const id = idOf(req, res);
  if (id === null) return;
  requestStop(id);
  // A run that is still waiting in line stops straight away.
  await db.update(evalRunsTable).set({ status: "stopped", stopReason: "stopped_by_admin" }).where(and(eq(evalRunsTable.id, id), eq(evalRunsTable.status, "queued")));
  const run = await oneRun(id);
  if (!run) res.status(404).json({ error: "Not found" });
  else res.json(run);
});

router.post("/admin/eval/runs/:id/continue", async (req, res) => {
  if (!admin(req, res)) return;
  const id = idOf(req, res);
  if (id === null) return;
  const [queued] = await db
    .update(evalRunsTable)
    .set({ status: "queued", stopReason: null, judgeModels: currentJudgeModels() })
    .where(and(eq(evalRunsTable.id, id), eq(evalRunsTable.status, "stopped")))
    .returning({ id: evalRunsTable.id });
  if (queued) enqueueEvalRun(id);
  const run = await oneRun(id);
  if (!run) res.status(404).json({ error: "Not found" });
  else res.json(run);
});

router.delete("/admin/eval/runs/:id", async (req, res) => {
  if (!admin(req, res)) return;
  const id = idOf(req, res);
  if (id === null) return;
  requestStop(id);
  await db.delete(evalRunsTable).where(eq(evalRunsTable.id, id));
  res.status(204).end();
});

export default router;

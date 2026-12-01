import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetEvalRunQueryKey,
  getListEvalDatasetsQueryKey,
  getListEvalResultsQueryKey,
  getListEvalRunsQueryKey,
  useContinueEvalRun,
  useCreateEvalRun,
  useDeleteEvalDataset,
  useDeleteEvalRun,
  useGetEvalRun,
  useListEvalDatasets,
  useListEvalRuns,
  useStopEvalRun,
  type EvalDataset,
  type EvalMode,
  type EvalRun,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { EvalResultsTable } from "./eval-results-table";
import { EvalScorecard, MODE_TEXT } from "./eval-scorecard";

// The Evaluation tab of the admin page: upload a labelled dataset, run the
// checker on it, read the scorecard.

const mono = "font-mono text-[11px] uppercase tracking-[0.08em]";
const api = (path: string) => `${import.meta.env.BASE_URL}api${path}`;
const field = "h-9 w-full rounded-sm border border-input bg-background px-2 text-sm";

const STATUS_TEXT: Record<EvalRun["status"], string> = { queued: "Waiting to start", running: "Running", done: "Finished", stopped: "Stopped" };
const STOP_TEXT: Record<string, string> = {
  stopped_by_admin: "Stopped by an admin.",
  ai_service_not_answering: "The AI service stopped answering. The daily limit of the free plan is probably used up. Continue the run later.",
  server_restarted: "The server restarted while this run was going.",
  ai_service_not_set_up: "The AI service is not set up (LLM secrets are missing).",
};

function HelpNote() {
  return (
    <details className="max-w-3xl border-l-2 border-primary bg-accent/50 px-4 py-3 text-sm leading-relaxed" data-testid="panel-eval-help">
      <summary className="cursor-pointer font-medium text-foreground">Which datasets to load, and what the CSV must look like</summary>
      <div className="mt-3 space-y-3 text-foreground">
        <p>
          Columns: <code className="font-mono text-xs">id, dataset_name, citing_sentence, reference_title, doi_or_arxiv, source_text, true_label, chatgpt_answer, claude_answer</code>.
          The last three and <code className="font-mono text-xs">source_text</code> may be left empty.
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li><code className="font-mono text-xs">true_label</code> is "wrong" or "correct".</li>
          <li><code className="font-mono text-xs">source_text</code>, when given, is used instead of fetching the source.</li>
          <li><code className="font-mono text-xs">chatgpt_answer</code> and <code className="font-mono text-xs">claude_answer</code> are "flag" or "fine": what each said when the example was pasted in by hand.</li>
          <li>One file may hold several datasets; rows are grouped by <code className="font-mono text-xs">dataset_name</code>.</li>
        </ul>
        <p className="font-medium">Datasets we plan to load</p>
        <ul className="list-disc space-y-1 pl-5">
          <li><span className="font-medium">Team 504 Test 2</span>: our 90 examples (40 wrong, 50 correct).</li>
          <li><span className="font-medium">Sarol citation integrity</span>: the publicly released annotated citation corpus from Sarol et al. (2024).</li>
          <li><span className="font-medium">SciFact</span>: scientific claims with paper abstracts as source_text. SUPPORT = correct, CONTRADICT = wrong. NOT ENOUGH INFO rows are skipped (you can leave those three words in the true_label column).</li>
          <li><span className="font-medium">Wikipedia failed verification</span>: sentences that Wikipedia editors tagged {"{{failed verification}}"} (wrong) plus untagged cited sentences from the same articles (correct), with the cited page's main text as source_text.</li>
        </ul>
        <p className="text-muted-foreground">
          Evaluation data is not deleted after 24 hours and is visible to every admin. Never put text from a real user's draft in a dataset.
        </p>
      </div>
    </details>
  );
}

function UploadDataset() {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function upload(file: File) {
    setBusy(true);
    setProblems(null);
    setMessage(null);
    try {
      const response = await fetch(api("/admin/eval/datasets"), { method: "POST", credentials: "include", headers: { "content-type": "text/csv" }, body: await file.text() });
      const body = (await response.json().catch(() => null)) as { datasets?: EvalDataset[]; error?: string; problems?: string[] } | null;
      if (!response.ok) {
        setProblems(body?.problems?.length ? body.problems : [response.status === 413 ? "The file is larger than 60 MB." : (body?.error ?? "The file could not be uploaded. Please try again.")]);
        return;
      }
      const loaded = body?.datasets ?? [];
      setMessage(`Loaded ${loaded.map((d) => `"${d.name}" (${d.rowCount} rows: ${d.wrongCount} wrong, ${d.correctCount} correct${d.skippedCount ? `; ${d.skippedCount} skipped` : ""})`).join(", ")}.`);
      await queryClient.invalidateQueries({ queryKey: getListEvalDatasetsQueryKey() });
    } catch {
      setProblems(["The file could not be uploaded. Please try again."]);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div data-testid="panel-eval-upload">
      <input
        ref={input}
        type="file"
        accept=".csv,text/csv"
        className="sr-only"
        id="eval-csv"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void upload(file);
        }}
        data-testid="input-eval-csv"
      />
      <Button variant="outline" className="rounded-sm" disabled={busy} onClick={() => input.current?.click()} data-testid="button-eval-upload">
        {busy ? "Uploading…" : "Upload a CSV dataset"}
      </Button>
      {message && <p className="mt-3 text-sm text-foreground" role="status" data-testid="text-eval-upload-result">{message}</p>}
      {problems && (
        <div className="mt-3 max-w-prose border-l-2 border-destructive pl-4 text-sm text-destructive" role="alert" data-testid="panel-eval-upload-problems">
          <p className="font-medium">The file has problems. Nothing was saved.</p>
          <ul className="mt-1 list-disc pl-5">
            {problems.map((problem, i) => (
              <li key={i}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Settings({
  threshold, setThreshold, rule, setRule, idPrefix,
}: { threshold: string; setThreshold: (v: string) => void; rule: EvalMode; setRule: (v: EvalMode) => void; idPrefix: string }) {
  return (
    <>
      <label className="block text-sm">
        <span className="text-muted-foreground">Confidence threshold (0 to 1)</span>
        <Input type="number" min={0} max={1} step={0.05} value={threshold} onChange={(e) => setThreshold(e.target.value)} className="mt-1 rounded-sm" data-testid={`input-${idPrefix}-threshold`} />
      </label>
      <label className="block text-sm">
        <span className="text-muted-foreground">Voting rule</span>
        <select value={rule} onChange={(e) => setRule(e.target.value as EvalMode)} className={cn(field, "mt-1")} data-testid={`select-${idPrefix}-rule`}>
          {(Object.keys(MODE_TEXT) as EvalMode[]).map((key) => (
            <option key={key} value={key}>{MODE_TEXT[key]}</option>
          ))}
        </select>
      </label>
    </>
  );
}

const validThreshold = (value: string) => value.trim() !== "" && Number(value) >= 0 && Number(value) <= 1;

function NewRun({ datasets, onStarted }: { datasets: EvalDataset[]; onStarted: (run: EvalRun) => void }) {
  const queryClient = useQueryClient();
  const create = useCreateEvalRun();
  const [datasetId, setDatasetId] = useState<number | "">(datasets[0]?.id ?? "");
  const [sample, setSample] = useState("");
  const [threshold, setThreshold] = useState("0.8");
  const [rule, setRule] = useState<EvalMode>("unanimous");
  const [priceIn, setPriceIn] = useState("0");
  const [priceOut, setPriceOut] = useState("0");

  useEffect(() => {
    if (datasetId === "" || !datasets.some((d) => d.id === datasetId)) setDatasetId(datasets[0]?.id ?? "");
  }, [datasets, datasetId]);

  const dataset = datasets.find((d) => d.id === datasetId);
  const sampleSize = sample.trim() === "" ? null : Number(sample);
  const valid = !!dataset && validThreshold(threshold) && (sampleSize === null || (Number.isInteger(sampleSize) && sampleSize >= 1)) && Number(priceIn) >= 0 && Number(priceOut) >= 0;
  const rows = dataset ? Math.min(sampleSize ?? dataset.rowCount, dataset.rowCount) : 0;

  return (
    <form
      className="max-w-3xl border border-border p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid || !dataset) return;
        create.mutate(
          { data: { datasetId: dataset.id, sampleSize, mismatchMinConfidence: Number(threshold), votingRule: rule, priceInPerMillion: Number(priceIn), priceOutPerMillion: Number(priceOut) } },
          {
            onSuccess: async (run) => {
              await queryClient.invalidateQueries({ queryKey: getListEvalRunsQueryKey() });
              onStarted(run);
            },
          },
        );
      }}
      data-testid="form-eval-run"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm sm:col-span-2">
          <span className="text-muted-foreground">Dataset</span>
          <select value={datasetId} onChange={(e) => setDatasetId(Number(e.target.value))} className={cn(field, "mt-1")} data-testid="select-eval-dataset">
            {datasets.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} · {d.rowCount} rows · uploaded {formatDateTime(d.createdAt)}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="text-muted-foreground">Sample size (empty = every row)</span>
          <Input type="number" min={1} step={1} value={sample} onChange={(e) => setSample(e.target.value)} placeholder="for example 200" className="mt-1 rounded-sm" data-testid="input-eval-sample" />
        </label>
        <div className="hidden sm:block" />
        <Settings threshold={threshold} setThreshold={setThreshold} rule={rule} setRule={setRule} idPrefix="eval" />
        <label className="block text-sm">
          <span className="text-muted-foreground">Price per million input tokens (US$)</span>
          <Input type="number" min={0} step="any" value={priceIn} onChange={(e) => setPriceIn(e.target.value)} className="mt-1 rounded-sm" data-testid="input-eval-price-in" />
        </label>
        <label className="block text-sm">
          <span className="text-muted-foreground">Price per million output tokens (US$)</span>
          <Input type="number" min={0} step="any" value={priceOut} onChange={(e) => setPriceOut(e.target.value)} className="mt-1 rounded-sm" data-testid="input-eval-price-out" />
        </label>
      </div>
      <p className="mt-4 text-sm leading-relaxed text-muted-foreground" data-testid="text-eval-run-note">
        {dataset ? `${rows} row${rows === 1 ? "" : "s"} will be checked, chosen at random if this is a sample. ` : ""}
        Each row needs about 2 to 5 requests to the AI service; the free plan allows about 1,000 a day per model. All three voting rules are scored from the same run.
        The voting rule you choose is the one the results table and the CSV use. Leave the prices at 0 on the free plan.
      </p>
      <Button type="submit" className="mt-4 rounded-sm" disabled={!valid || create.isPending} data-testid="button-eval-start">
        {create.isPending ? "Starting…" : "Start run"}
      </Button>
      {create.isError && <p className="mt-3 text-sm text-destructive" role="alert">The run could not be started. Please try again.</p>}
    </form>
  );
}

function Datasets({ datasets }: { datasets: EvalDataset[] }) {
  const queryClient = useQueryClient();
  const remove = useDeleteEvalDataset();
  return (
    <div className="overflow-x-auto border border-border">
      <table className="w-full min-w-[640px] border-collapse text-sm" data-testid="table-eval-datasets">
        <thead>
          <tr className="border-b border-border bg-card text-left">
            <th scope="col" className="p-3 font-medium">Dataset</th>
            <th scope="col" className="p-3 font-medium">Uploaded</th>
            <th scope="col" className="p-3 font-medium">Rows</th>
            <th scope="col" className="p-3 font-medium">With source text</th>
            <th scope="col" className="p-3" />
          </tr>
        </thead>
        <tbody>
          {datasets.map((d) => (
            <tr key={d.id} className="border-b border-border last:border-b-0" data-testid={`row-eval-dataset-${d.id}`}>
              <td className="p-3 font-medium">{d.name}</td>
              <td className="p-3 text-muted-foreground">{formatDateTime(d.createdAt)}</td>
              <td className="p-3">
                {d.rowCount} <span className="text-muted-foreground">({d.wrongCount} wrong, {d.correctCount} correct{d.skippedCount ? `; ${d.skippedCount} skipped` : ""})</span>
              </td>
              <td className="p-3">{d.rowsWithSourceText}</td>
              <td className="p-3 text-right">
                <Button
                  variant="ghost"
                  size="sm"
                  className="rounded-sm text-destructive"
                  disabled={remove.isPending}
                  onClick={() => {
                    if (!window.confirm(`Delete the dataset "${d.name}" and all its saved runs?`)) return;
                    remove.mutate(
                      { id: d.id },
                      {
                        onSuccess: () => {
                          void queryClient.invalidateQueries({ queryKey: getListEvalDatasetsQueryKey() });
                          void queryClient.invalidateQueries({ queryKey: getListEvalRunsQueryKey() });
                        },
                      },
                    );
                  }}
                  data-testid={`button-eval-delete-dataset-${d.id}`}
                >
                  Delete
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RunStatus({ run }: { run: EvalRun }) {
  return (
    <span className={cn(mono, run.status === "stopped" ? "text-red-800" : "text-foreground")} data-testid={`status-eval-run-${run.id}`}>
      {STATUS_TEXT[run.status]} · {run.rowsDone} of {run.totalRows}
    </span>
  );
}

function RunView({ runId, onDeleted, onOpen }: { runId: number; onDeleted: () => void; onOpen: (run: EvalRun) => void }) {
  const queryClient = useQueryClient();
  const q = useGetEvalRun(runId, {
    query: {
      queryKey: getGetEvalRunQueryKey(runId),
      retry: false,
      refetchInterval: (query) => (query.state.data?.run.status === "running" || query.state.data?.run.status === "queued" ? 3000 : false),
    },
  });
  const stop = useStopEvalRun();
  const resume = useContinueEvalRun();
  const remove = useDeleteEvalRun();
  const rescore = useCreateEvalRun();
  const [threshold, setThreshold] = useState("");
  const [rule, setRule] = useState<EvalMode>("unanimous");

  const run = q.data?.run;
  const status = run?.status;
  useEffect(() => {
    if (run) {
      setThreshold(String(run.mismatchMinConfidence));
      setRule(run.votingRule);
    }
    // Only when another run is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.id]);
  // The list and the table show the final state once the run ends.
  useEffect(() => {
    if (status === "done" || status === "stopped") {
      void queryClient.invalidateQueries({ queryKey: getListEvalRunsQueryKey() });
      void queryClient.invalidateQueries({ queryKey: getListEvalResultsQueryKey(runId) });
    }
  }, [status, runId, queryClient]);

  if (q.isLoading) return <div className="h-40 animate-pulse rounded-sm bg-muted" aria-busy="true" />;
  if (q.isError || !q.data || !run) return <p className="text-sm text-destructive" role="alert">This run could not be loaded. It may have been deleted.</p>;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: getGetEvalRunQueryKey(runId) });
    void queryClient.invalidateQueries({ queryKey: getListEvalRunsQueryKey() });
  };
  const going = run.status === "running" || run.status === "queued";
  const percent = run.totalRows > 0 ? Math.round((run.rowsDone / run.totalRows) * 100) : 0;
  const changed = validThreshold(threshold) && (Number(threshold) !== run.mismatchMinConfidence || rule !== run.votingRule);

  return (
    <section className="space-y-6" aria-labelledby="eval-run-heading" data-testid={`panel-eval-run-${run.id}`}>
      <div>
        <h3 id="eval-run-heading" className="font-serif text-xl font-medium">
          Run {run.id}: {run.datasetName}
        </h3>
        <p className="mt-1 text-sm text-muted-foreground" data-testid="text-eval-run-settings">
          {formatDateTime(run.createdAt)} · {run.sampleSize ? `random sample of ${run.sampleSize}` : `all ${run.totalRows} rows`} · confidence threshold {run.mismatchMinConfidence} · {MODE_TEXT[run.votingRule]}
          {run.rescoredFromRunId ? ` · re-scored from run ${run.rescoredFromRunId} (models not asked again)` : ""}
        </p>
        {run.judgeModels && (
          <p className="mt-1 break-words text-xs text-muted-foreground">Judges: {run.judgeModels.map((model, i) => `${i + 1} = ${model ?? "not set up"}`).join(" · ")}</p>
        )}
      </div>

      <div className="max-w-3xl" data-testid="panel-eval-progress">
        <div className="flex items-baseline justify-between gap-4 text-sm">
          <RunStatus run={run} />
          <span className="text-muted-foreground" data-testid="text-eval-progress">{percent}%{run.rowsError ? ` · ${run.rowsError} without an answer` : ""}</span>
        </div>
        <Progress value={percent} className="mt-2 h-2 rounded-sm" aria-label="Rows checked" />
        {run.status === "stopped" && run.stopReason && (
          <p className="mt-3 border-l-2 border-destructive pl-4 text-sm text-foreground" role="status" data-testid="text-eval-stop-reason">
            {STOP_TEXT[run.stopReason]} The scorecard below counts only the {run.rowsDone} finished rows.
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {going && (
            <Button variant="outline" size="sm" className="rounded-sm" disabled={stop.isPending} onClick={() => stop.mutate({ id: run.id }, { onSuccess: refresh })} data-testid="button-eval-stop">
              Stop
            </Button>
          )}
          {run.status === "stopped" && run.rowsDone < run.totalRows && (
            <Button variant="outline" size="sm" className="rounded-sm" disabled={resume.isPending} onClick={() => resume.mutate({ id: run.id }, { onSuccess: refresh })} data-testid="button-eval-continue">
              Continue with the {run.totalRows - run.rowsDone} unfinished rows
            </Button>
          )}
          <Button asChild variant="outline" size="sm" className="rounded-sm">
            <a href={api(`/admin/eval/runs/${run.id}/results.csv`)} download data-testid="link-eval-download">Download results as CSV</a>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="rounded-sm text-destructive"
            disabled={remove.isPending}
            onClick={() => {
              if (!window.confirm(`Delete run ${run.id}?`)) return;
              remove.mutate({ id: run.id }, { onSuccess: () => { void queryClient.invalidateQueries({ queryKey: getListEvalRunsQueryKey() }); onDeleted(); } });
            }}
            data-testid="button-eval-delete-run"
          >
            Delete run
          </Button>
        </div>
      </div>

      <div>
        <h4 className={cn(mono, "mb-3 text-muted-foreground")}>Scorecard</h4>
        {q.data.scorecard.rowsScored === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="text-eval-no-score">No row is finished yet.</p>
        ) : (
          <EvalScorecard detail={q.data} />
        )}
      </div>

      {!going && run.rowsDone > 0 && (
        <form
          className="max-w-3xl border border-border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!changed) return;
            rescore.mutate(
              { data: { rescoreRunId: run.id, mismatchMinConfidence: Number(threshold), votingRule: rule, priceInPerMillion: run.priceInPerMillion, priceOutPerMillion: run.priceOutPerMillion } },
              { onSuccess: async (created) => { await queryClient.invalidateQueries({ queryKey: getListEvalRunsQueryKey() }); onOpen(created); } },
            );
          }}
          data-testid="form-eval-rescore"
        >
          <h4 className="font-medium">Change the settings and score again</h4>
          <p className="mt-1 text-sm text-muted-foreground">
            Uses the judges' saved votes from this run, so the AI models are not asked again and it costs nothing. The result is saved as a new run.
            To ask the models again, start a new run above.
          </p>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Settings threshold={threshold} setThreshold={setThreshold} rule={rule} setRule={setRule} idPrefix="eval-rescore" />
          </div>
          <Button type="submit" variant="outline" className="mt-4 rounded-sm" disabled={!changed || rescore.isPending} data-testid="button-eval-rescore">
            {rescore.isPending ? "Scoring…" : "Score again with these settings"}
          </Button>
          {rescore.isError && <p className="mt-3 text-sm text-destructive" role="alert">Could not score again. Please try again.</p>}
        </form>
      )}

      <div>
        <h4 className={cn(mono, "mb-3 text-muted-foreground")}>Results</h4>
        <EvalResultsTable key={run.id} run={run} />
      </div>
    </section>
  );
}

export function EvaluationTab() {
  const datasets = useListEvalDatasets({ query: { queryKey: getListEvalDatasetsQueryKey() } });
  const runs = useListEvalRuns({
    query: { queryKey: getListEvalRunsQueryKey(), refetchInterval: (query) => (query.state.data?.some((run) => run.status === "running" || run.status === "queued") ? 5000 : false) },
  });
  const [openRunId, setOpenRunId] = useState<number | null>(null);
  const view = useRef<HTMLDivElement>(null);
  const open = (run: EvalRun) => {
    setOpenRunId(run.id);
    requestAnimationFrame(() => view.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  return (
    <div className="space-y-12" data-testid="section-evaluation">
      <section className="space-y-5">
        <div className="max-w-prose">
          <h2 className="text-xl font-medium">Evaluation</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            Test the checker on examples that other people have already labelled as wrong or correct. Every row goes through the same steps as a citation in a real draft; only reading a PDF is skipped.
            These rows are not counted as uploads.
          </p>
        </div>
        <HelpNote />
        <UploadDataset />
        {datasets.isError && <p className="text-sm text-destructive" role="alert">The datasets could not be loaded.</p>}
        {datasets.data && datasets.data.length === 0 && <p className="text-sm text-muted-foreground" data-testid="text-eval-no-datasets">No dataset has been uploaded yet.</p>}
        {datasets.data && datasets.data.length > 0 && <Datasets datasets={datasets.data} />}
      </section>

      {datasets.data && datasets.data.length > 0 && (
        <section className="space-y-4">
          <h2 className="text-xl font-medium">Start a run</h2>
          <NewRun datasets={datasets.data} onStarted={open} />
        </section>
      )}

      <section className="space-y-4">
        <h2 className="text-xl font-medium">Saved runs</h2>
        {runs.isError && <p className="text-sm text-destructive" role="alert">The runs could not be loaded.</p>}
        {runs.data && runs.data.length === 0 && <p className="text-sm text-muted-foreground" data-testid="text-eval-no-runs">No run has been saved yet.</p>}
        {runs.data && runs.data.length > 0 && (
          <div className="overflow-x-auto border border-border">
            <table className="w-full min-w-[760px] border-collapse text-sm" data-testid="table-eval-runs">
              <thead>
                <tr className="border-b border-border bg-card text-left">
                  <th scope="col" className="p-3 font-medium">Run</th>
                  <th scope="col" className="p-3 font-medium">Date</th>
                  <th scope="col" className="p-3 font-medium">Dataset</th>
                  <th scope="col" className="p-3 font-medium">Settings</th>
                  <th scope="col" className="p-3 font-medium">Status</th>
                  <th scope="col" className="p-3" />
                </tr>
              </thead>
              <tbody>
                {runs.data.map((run) => (
                  <tr key={run.id} className={cn("border-b border-border last:border-b-0", run.id === openRunId && "bg-accent/50")} data-testid={`row-eval-run-${run.id}`}>
                    <td className="p-3 font-mono text-xs">{run.id}</td>
                    <td className="p-3 text-muted-foreground">{formatDateTime(run.createdAt)}</td>
                    <td className="p-3 font-medium">{run.datasetName}</td>
                    <td className="p-3 text-muted-foreground">
                      {run.sampleSize ? `sample of ${run.sampleSize}` : "all rows"} · threshold {run.mismatchMinConfidence} · {MODE_TEXT[run.votingRule]}
                      {run.rescoredFromRunId ? ` · from run ${run.rescoredFromRunId}` : ""}
                    </td>
                    <td className="p-3"><RunStatus run={run} /></td>
                    <td className="p-3 text-right">
                      <Button variant="outline" size="sm" className="rounded-sm" onClick={() => open(run)} data-testid={`button-eval-open-run-${run.id}`}>
                        Open
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div ref={view} className="scroll-mt-6">
        {openRunId !== null && <RunView key={openRunId} runId={openRunId} onDeleted={() => setOpenRunId(null)} onOpen={open} />}
      </div>
    </div>
  );
}

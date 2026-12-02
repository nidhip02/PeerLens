import { useMemo, useState } from "react";
import { getListEvalResultsQueryKey, useListEvalResults, type EvalMode, type EvalResultRow, type EvalRun, type JudgeAnswer } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { LabelBadge } from "@/components/citation-results";
import { cn } from "@/lib/utils";
import { MODE_TEXT } from "./eval-scorecard";

// Every row of a run: what it really is, what PeerLens labelled it, how each
// judge voted, the explanation and the passage.

const mono = "font-mono text-[11px] uppercase tracking-[0.08em]";
const PAGE_SIZE = 25;

type Filter = "all" | "wrong_exact" | "wrong_missed" | "correct_flagged" | "not_finished";
const FILTER_TEXT: Record<Filter, string> = {
  all: "All rows",
  wrong_exact: "Wrong but labelled Exact passage",
  wrong_missed: "Wrong and not flagged",
  correct_flagged: "Correct but flagged",
  not_finished: "Not finished",
};

const VERDICT_TEXT: Record<JudgeAnswer["verdict"], string> = { matches: "Matches", mismatch: "Mismatch", unclear: "Unclear", skipped: "Not asked" };

function Votes({ answers }: { answers: JudgeAnswer[] | null }) {
  if (!answers) return <span className="text-xs text-muted-foreground">Judges not asked</span>;
  return (
    <ul className="space-y-0.5 text-xs">
      {[1, 2, 3].map((n) => {
        const a = answers.find((answer) => answer.judge === n);
        return (
          <li key={n}>
            <span className="text-muted-foreground">Judge {n}:</span>{" "}
            {a ? (
              <>
                <span className={cn("font-medium", a.verdict === "mismatch" && "text-red-800")}>{VERDICT_TEXT[a.verdict]}</span>
                {a.confidence !== null && <span className="text-muted-foreground"> ({a.confidence.toFixed(2)})</span>}
                {a.problem && <span className="text-muted-foreground"> · no usable answer</span>}
              </>
            ) : (
              <span className="text-muted-foreground">not asked</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function matches(row: EvalResultRow, filter: Filter, mode: EvalMode) {
  const label = row.labels?.[mode].label;
  if (filter === "all") return true;
  if (filter === "not_finished") return row.status !== "done";
  if (!label) return false;
  if (filter === "wrong_exact") return row.trueLabel === "wrong" && label === "exact_passage";
  if (filter === "wrong_missed") return row.trueLabel === "wrong" && label !== "citation_not_supported";
  return row.trueLabel === "correct" && label === "citation_not_supported";
}

export function EvalResultsTable({ run }: { run: EvalRun }) {
  const going = run.status === "running" || run.status === "queued";
  const q = useListEvalResults(run.id, { query: { queryKey: getListEvalResultsQueryKey(run.id), refetchInterval: going ? 8000 : false } });
  const [filter, setFilter] = useState<Filter>("all");
  const [mode, setMode] = useState<EvalMode>(run.votingRule);
  const [page, setPage] = useState(0);

  const all = q.data ?? [];
  const counts = useMemo(() => {
    const out = {} as Record<Filter, number>;
    for (const key of Object.keys(FILTER_TEXT) as Filter[]) out[key] = all.filter((row) => matches(row, key, mode)).length;
    return out;
  }, [all, mode]);
  const shown = useMemo(() => all.filter((row) => matches(row, filter, mode)), [all, filter, mode]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const visible = shown.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);

  if (q.isLoading) return <div className="h-24 animate-pulse rounded-sm bg-muted" aria-busy="true" />;
  if (q.isError) return <p className="text-sm text-destructive" role="alert">The results could not be loaded.</p>;

  return (
    <div data-testid="panel-eval-results">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show these rows">
          {(Object.keys(FILTER_TEXT) as Filter[]).map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => {
                setFilter(key);
                setPage(0);
              }}
              data-testid={`button-eval-filter-${key}`}
              className={cn(
                "rounded-sm border px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                filter === key ? "border-foreground bg-foreground text-background" : "border-border text-foreground hover:bg-muted",
              )}
            >
              {FILTER_TEXT[key]} <span className={cn("ml-1 font-mono text-xs", filter === key ? "text-background/80" : "text-muted-foreground")}>{counts[key]}</span>
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">PeerLens label by</span>
          <select
            value={mode}
            onChange={(e) => {
              setMode(e.target.value as EvalMode);
              setPage(0);
            }}
            className="h-9 rounded-sm border border-input bg-background px-2 text-sm"
            data-testid="select-eval-table-mode"
          >
            {(Object.keys(MODE_TEXT) as EvalMode[]).map((key) => (
              <option key={key} value={key}>{MODE_TEXT[key]}</option>
            ))}
          </select>
        </label>
      </div>

      {shown.length === 0 ? (
        <p className="mt-4 border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground" data-testid="text-eval-no-rows">No rows here.</p>
      ) : (
        <div className="mt-4 overflow-x-auto border border-border">
          <table className="w-full min-w-[980px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border bg-card text-left">
                <th scope="col" className="w-[9%] p-3 font-medium">Row</th>
                <th scope="col" className="w-[9%] p-3 font-medium">True label</th>
                <th scope="col" className="w-[14%] p-3 font-medium">PeerLens label</th>
                <th scope="col" className="w-[14%] p-3 font-medium">Votes</th>
                <th scope="col" className="w-[27%] p-3 font-medium">Sentence and explanation</th>
                <th scope="col" className="w-[27%] p-3 font-medium">Passage</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => {
                const label = row.labels?.[mode] ?? null;
                return (
                  <tr key={row.id} className="border-b border-border align-top last:border-b-0" data-testid={`row-eval-result-${row.rowKey}`}>
                    <td className="break-all p-3 font-mono text-xs">{row.rowKey}</td>
                    <td className="p-3">
                      <span className={cn(mono, row.trueLabel === "wrong" ? "text-red-800" : "text-foreground")} data-testid={`text-true-label-${row.rowKey}`}>{row.trueLabel}</span>
                      {(row.chatgptAnswer || row.claudeAnswer) && (
                        <div className="mt-1.5 space-y-0.5 text-xs text-muted-foreground">
                          {row.chatgptAnswer && <div>ChatGPT: {row.chatgptAnswer}</div>}
                          {row.claudeAnswer && <div>Claude: {row.claudeAnswer}</div>}
                        </div>
                      )}
                    </td>
                    <td className="p-3">
                      {label ? (
                        <LabelBadge label={label.label} testId={`badge-eval-label-${row.rowKey}`} />
                      ) : (
                        <span className={cn(mono, "text-muted-foreground")}>{row.status === "error" ? "No answer yet" : "Waiting"}</span>
                      )}
                      {label?.mismatchType && <div className={cn(mono, "mt-1.5 text-red-800")}>{label.mismatchType}</div>}
                    </td>
                    <td className="p-3"><Votes answers={row.judgeAnswers} /></td>
                    <td className="p-3">
                      <p className="font-serif text-[15px] leading-relaxed">{row.citingSentence}</p>
                      {row.referenceTitle && <p className="mt-1 text-xs text-muted-foreground">Cites: {row.referenceTitle}</p>}
                      {label && <p className="mt-2 text-[13px] leading-relaxed text-foreground" data-testid={`text-eval-explanation-${row.rowKey}`}>{label.explanation}</p>}
                    </td>
                    <td className="p-3">
                      {row.passage ? (
                        <>
                          <p className="font-serif text-[15px] leading-relaxed">{row.passage}</p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {row.sourceFrom === "csv" ? "From the file's source_text" : `From the fetched source${row.passageLocation ? ` · ${row.passageLocation}` : ""}`}
                            {row.passageVerbatim === false && <span className="font-medium text-red-800"> · not word for word</span>}
                          </p>
                        </>
                      ) : (
                        <span className="text-xs text-muted-foreground">No passage</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && (
        <div className="mt-3 flex items-center justify-between text-sm">
          <span className="text-muted-foreground" data-testid="text-eval-page">Page {current + 1} of {pages} · {shown.length} rows</span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="rounded-sm" disabled={current === 0} onClick={() => setPage(current - 1)} data-testid="button-eval-prev">Previous</Button>
            <Button variant="outline" size="sm" className="rounded-sm" disabled={current >= pages - 1} onClick={() => setPage(current + 1)} data-testid="button-eval-next">Next</Button>
          </div>
        </div>
      )}
    </div>
  );
}

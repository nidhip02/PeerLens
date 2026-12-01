import type { EvalLlmComparison, EvalMode, EvalModeScore, EvalRunDetail, EvalShare } from "@workspace/api-client-react";
import { cn } from "@/lib/utils";

// The scorecard of one run: the three voting rules side by side, each number
// with its count, and a mark against the team's thresholds.
// A met threshold is shown in plain navy text, never in green: it says a
// number was reached on this dataset, not that the checker is safe.

export const MODE_TEXT: Record<EvalMode, string> = {
  judge1: "Judge 1 only",
  majority: "Majority vote",
  unanimous: "Unanimous vote",
};
const MODE_HINT: Record<EvalMode, string> = {
  judge1: "Judge 1 alone decides the label.",
  majority: "2 of 3 judges are enough for \"Exact passage\".",
  unanimous: "All 3 judges are needed for \"Exact passage\". Real drafts use this.",
};

const mono = "font-mono text-[11px] uppercase tracking-[0.08em]";

const pct = (share: number | null) => (share === null ? "–" : `${(share * 100).toFixed(1)}%`);

function ShareText({ value, testId }: { value: EvalShare; testId?: string }) {
  return (
    <span data-testid={testId}>
      <span className="font-medium text-foreground">{pct(value.share)}</span>{" "}
      <span className="text-muted-foreground">({value.count} of {value.of})</span>
    </span>
  );
}

function Mark({ met, testId }: { met: boolean | null; testId?: string }) {
  if (met === null) return <span className={cn(mono, "text-muted-foreground")} data-testid={testId}>No data</span>;
  return (
    <span
      data-testid={testId}
      className={cn("inline-block rounded-sm border px-1.5 py-0.5", mono, met ? "border-foreground/40 text-foreground" : "border-red-700/40 bg-red-50 text-red-800")}
    >
      {met ? "Threshold met" : "Threshold missed"}
    </span>
  );
}

function LlmCell({ name, value, minLead, testId }: { name: string; value: EvalLlmComparison | null; minLead: number; testId: string }) {
  if (!value) return <span className="text-muted-foreground">No {name} answers in this dataset</span>;
  const lead = value.leadPoints;
  return (
    <div className="space-y-1" data-testid={testId}>
      <div>{name} flagged <ShareText value={value.wrongFlagged} /> of wrong examples</div>
      <div>{name} flagged <ShareText value={value.correctFlagged} /> of correct examples</div>
      <div>PeerLens on the same wrong examples: <ShareText value={value.peerlensWrongFlagged} /></div>
      <div>
        Difference:{" "}
        <span className="font-medium" data-testid={`${testId}-lead`}>
          {lead === null ? "–" : `${lead >= 0 ? "+" : "−"}${Math.abs(lead).toFixed(1)} points`}
        </span>{" "}
        <span className="text-muted-foreground">(needs +{minLead})</span>
      </div>
    </div>
  );
}

export function EvalScorecard({ detail }: { detail: EvalRunDetail }) {
  const { scorecard, thresholds, run } = detail;
  const modes = scorecard.modes;
  const money = (value: number) => (value === 0 ? "$0" : value < 0.01 ? `$${value.toFixed(5)}` : `$${value.toFixed(3)}`);

  const rows: { key: string; name: string; rule: string; cell: (m: EvalModeScore) => React.ReactNode; mark?: (m: EvalModeScore) => boolean | null }[] = [
    {
      key: "wrong-flagged",
      name: "Wrong examples flagged",
      rule: `at least ${thresholds.wrongFlaggedMin * 100}%`,
      cell: (m) => <ShareText value={m.wrongFlagged} testId={`score-wrong-flagged-${m.mode}`} />,
      mark: (m) => m.meets.wrongFlagged,
    },
    {
      key: "correct-flagged",
      name: "Correct examples flagged",
      rule: `at most ${thresholds.correctFlaggedMax * 100}% (15 of 50)`,
      cell: (m) => <ShareText value={m.correctFlagged} testId={`score-correct-flagged-${m.mode}`} />,
      mark: (m) => m.meets.correctFlagged,
    },
    {
      key: "wrong-exact",
      name: "Wrong examples labelled \"Exact passage\"",
      rule: `at most ${thresholds.wrongExactMax * 100}%`,
      cell: (m) => <ShareText value={m.wrongExactPassage} testId={`score-wrong-exact-${m.mode}`} />,
      mark: (m) => m.meets.wrongExactPassage,
    },
    {
      key: "verbatim",
      name: "Passages word for word from the source",
      rule: `at least ${thresholds.verbatimMin * 100}%`,
      cell: (m) => <ShareText value={scorecard.verbatim} testId={`score-verbatim-${m.mode}`} />,
      mark: (m) => m.meets.verbatim,
    },
    {
      key: "couldnt-check",
      name: "Labelled \"Couldn't check\"",
      rule: "no threshold",
      cell: (m) => <ShareText value={m.couldntCheck} testId={`score-couldnt-check-${m.mode}`} />,
    },
    {
      key: "cost",
      name: "Average cost per row",
      rule: "no threshold",
      cell: (m) => (
        <span data-testid={`score-cost-${m.mode}`}>
          <span className="font-medium">{money(m.costPerRow)}</span>{" "}
          <span className="text-muted-foreground">({Math.round(m.tokensPerRow).toLocaleString()} tokens, {m.requestsPerRow.toFixed(1)} requests)</span>
        </span>
      ),
    },
    {
      key: "llms",
      name: "Compared with ChatGPT and Claude",
      rule: `beat both by ${thresholds.llmLeadMinPoints} points on wrong examples flagged`,
      cell: (m) => (
        <div className="space-y-3">
          <LlmCell name="ChatGPT" value={m.chatgpt} minLead={thresholds.llmLeadMinPoints} testId={`score-chatgpt-${m.mode}`} />
          <LlmCell name="Claude" value={m.claude} minLead={thresholds.llmLeadMinPoints} testId={`score-claude-${m.mode}`} />
        </div>
      ),
      mark: (m) => m.meets.beatsLlms,
    },
  ];

  return (
    <div data-testid="panel-scorecard">
      <p className="text-sm text-muted-foreground" data-testid="text-scorecard-rows">
        Scored on {scorecard.rowsScored} finished row{scorecard.rowsScored === 1 ? "" : "s"}: {scorecard.wrong} wrong, {scorecard.correct} correct.
        "Flagged" means labelled "Citation not supported". Confidence threshold {run.mismatchMinConfidence}.
        {run.priceInPerMillion === 0 && run.priceOutPerMillion === 0 ? " No token price was entered, so the cost is $0 (free plan)." : ""}
      </p>
      <div className="mt-4 overflow-x-auto border border-border">
        <table className="w-full min-w-[820px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-border bg-card text-left align-bottom">
              <th scope="col" className="w-[22%] p-3 font-medium">Measure</th>
              {modes.map((m) => (
                <th key={m.mode} scope="col" className={cn("w-[26%] p-3 font-medium", m.mode === run.votingRule && "bg-accent")} data-testid={`heading-mode-${m.mode}`}>
                  {MODE_TEXT[m.mode]}
                  {m.mode === run.votingRule && <span className={cn(mono, "ml-2 text-primary")}>This run's rule</span>}
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">{MODE_HINT[m.mode]}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-b border-border align-top last:border-b-0">
                <th scope="row" className="p-3 text-left font-normal">
                  <span className="font-medium text-foreground">{row.name}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">Threshold: {row.rule}</span>
                </th>
                {modes.map((m) => (
                  <td key={m.mode} className={cn("p-3", m.mode === run.votingRule && "bg-accent/40")}>
                    {row.cell(m)}
                    {row.mark && (
                      <div className="mt-1.5">
                        <Mark met={row.mark(m)} testId={`mark-${row.key}-${m.mode}`} />
                      </div>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

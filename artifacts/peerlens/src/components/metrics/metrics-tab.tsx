import { useGetMetrics, type MetricsCounts } from "@workspace/api-client-react";
import { cn } from "@/lib/utils";

// The Metrics tab of the admin page. Counts only: nothing here comes from
// draft text.

const mono = "font-mono text-[11px] uppercase tracking-[0.08em]";

const COLUMNS: { key: keyof MetricsCounts; text: string }[] = [
  { key: "visits", text: "Home page visits" },
  { key: "signups", text: "Sign-ups" },
  { key: "consents", text: "Consents" },
  { key: "uploads", text: "Drafts uploaded" },
  { key: "reuploads", text: "Re-uploads" },
  { key: "fixes", text: "Fixes" },
  { key: "feedbackRight", text: "Feedback: right" },
  { key: "feedbackWrong", text: "Feedback: wrong" },
];

const n = (value: number) => value.toLocaleString("en-US");

export function MetricsTab() {
  const q = useGetMetrics({ query: { queryKey: ["metrics"], refetchOnWindowFocus: true } });
  if (q.isLoading) return <div className="h-40 animate-pulse rounded-sm bg-muted" aria-busy="true" />;
  if (q.isError || !q.data) return <p className="text-sm text-destructive" role="alert">The metrics could not be loaded.</p>;
  const { totals, days, labels } = q.data;
  const labelTotal = labels.exactPassage + labels.citationNotSupported + labels.couldntCheck + labels.notLabelled;

  return (
    <div className="space-y-12" data-testid="section-metrics">
      <section className="space-y-4">
        <div className="max-w-prose">
          <h2 className="text-xl font-medium">Metrics</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            Counts only, from the usage events. No draft text or citation sentences appear here. Days are New York time. "Drafts uploaded" includes re-uploads.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="border border-border p-4 sm:p-5" data-testid="panel-conversion">
            <h3 className="font-medium">Test 1: sign-ups</h3>
            <p className="mt-1 text-sm text-muted-foreground">The number of people who signed up.</p>
            <p className="mt-3 font-serif text-3xl" data-testid="text-signups">{n(totals.signups)}</p>
          </div>
          <div className="border border-border p-4 sm:p-5" data-testid="panel-uploads">
            <h3 className="font-medium">Drafts uploaded</h3>
            <p className="mt-1 text-sm text-muted-foreground">Includes re-uploads.</p>
            <p className="mt-3 font-serif text-3xl" data-testid="text-uploads">{n(totals.uploads)}</p>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-medium">Totals and by day</h2>
        <div className="overflow-x-auto border border-border">
          <table className="w-full min-w-[820px] border-collapse text-sm" data-testid="table-metrics-days">
            <thead>
              <tr className="border-b border-border bg-card text-left">
                <th scope="col" className="p-3 font-medium">Day</th>
                {COLUMNS.map((c) => <th key={c.key} scope="col" className="p-3 text-right font-medium">{c.text}</th>)}
              </tr>
            </thead>
            <tbody>
              <tr className="border-b border-border bg-accent/50 font-medium" data-testid="row-metrics-total">
                <th scope="row" className="p-3 text-left font-medium">Total</th>
                {COLUMNS.map((c) => <td key={c.key} className="p-3 text-right" data-testid={`total-${c.key}`}>{n(totals[c.key])}</td>)}
              </tr>
              {days.map((d) => (
                <tr key={d.date} className="border-b border-border last:border-b-0" data-testid={`row-metrics-day-${d.date}`}>
                  <th scope="row" className="p-3 text-left font-normal">{d.date}</th>
                  {COLUMNS.map((c) => <td key={c.key} className="p-3 text-right">{n(d.counts[c.key])}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {days.length === 0 && <p className="text-sm text-muted-foreground">No events yet.</p>}
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <div className="border border-border p-4 sm:p-5" data-testid="panel-label-totals">
          <h3 className="font-medium">Labels across all drafts</h3>
          <p className="mt-1 text-sm text-muted-foreground">Counts of checked citations, kept after the drafts are deleted.</p>
          <dl className="mt-3 space-y-1 text-sm">
            {[
              ["Exact passage", labels.exactPassage, "label-exact"],
              ["Citation not supported", labels.citationNotSupported, "label-not-supported"],
              ["Couldn't check", labels.couldntCheck, "label-couldnt-check"],
              ["Not labelled yet", labels.notLabelled, "label-none"],
            ].map(([text, value, id]) => (
              <div key={id as string} className="flex justify-between gap-4">
                <dt>{text}</dt>
                <dd className="font-medium" data-testid={`total-${id}`}>{n(value as number)}</dd>
              </div>
            ))}
            <div className="flex justify-between gap-4 border-t border-border pt-1"><dt>All citations</dt><dd className="font-medium">{n(labelTotal)}</dd></div>
          </dl>
        </div>
        <div className="border border-border p-4 sm:p-5" data-testid="panel-cost">
          <h3 className="font-medium">Cost so far</h3>
          <p className="mt-1 text-sm text-muted-foreground">Requests to the AI service for real drafts. Counts only, never content. Evaluation runs are not included.</p>
          <dl className="mt-3 space-y-1 text-sm">
            <div className="flex justify-between gap-4"><dt>LLM calls</dt><dd className="font-medium" data-testid="total-llmCalls">{n(totals.llmCalls)}</dd></div>
            <div className="flex justify-between gap-4"><dt>Tokens in</dt><dd className="font-medium" data-testid="total-tokensIn">{n(totals.tokensIn)}</dd></div>
            <div className="flex justify-between gap-4"><dt>Tokens out</dt><dd className="font-medium" data-testid="total-tokensOut">{n(totals.tokensOut)}</dd></div>
          </dl>
        </div>
      </section>
    </div>
  );
}

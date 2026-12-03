import { useGetMetrics } from "@workspace/api-client-react";
import { cn } from "@/lib/utils";

// The Metrics tab of the admin page. Counts only: nothing here comes from
// draft text.

const mono = "font-mono text-[11px] uppercase tracking-[0.08em]";

const n = (value: number) => value.toLocaleString("en-US");

export function MetricsTab() {
  const q = useGetMetrics({ query: { queryKey: ["metrics"], refetchOnWindowFocus: true } });
  if (q.isLoading) return <div className="h-40 animate-pulse rounded-sm bg-muted" aria-busy="true" />;
  if (q.isError || !q.data) return <p className="text-sm text-destructive" role="alert">The metrics could not be loaded.</p>;
  const { totals, labels } = q.data;
  const labelTotal = labels.exactPassage + labels.citationNotSupported + labels.couldntCheck + labels.notLabelled;

  return (
    <div className="space-y-12" data-testid="section-metrics">
      <section className="space-y-4">
        <div className="max-w-prose">
          <h2 className="text-xl font-medium">Metrics</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            Counts only, from the usage events. No draft text or citation sentences appear here. "Drafts uploaded" includes re-uploads.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="border border-border p-4 sm:p-5" data-testid="panel-conversion">
            <h3 className="font-medium">Test 1</h3>
            <dl className="mt-3 space-y-3">
              <div><dt className="text-sm text-muted-foreground">Home page visits</dt><dd className="font-serif text-3xl" data-testid="text-visits">{n(totals.visits)}</dd></div>
              <div><dt className="text-sm text-muted-foreground">People who signed up</dt><dd className="font-serif text-3xl" data-testid="text-signups">{n(totals.signups)}</dd></div>
            </dl>
          </div>
          <div className="border border-border p-4 sm:p-5" data-testid="panel-uploads">
            <h3 className="font-medium">Drafts uploaded</h3>
            <p className="mt-1 text-sm text-muted-foreground">Includes re-uploads.</p>
            <p className="mt-3 font-serif text-3xl" data-testid="text-uploads">{n(totals.uploads)}</p>
          </div>
        </div>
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

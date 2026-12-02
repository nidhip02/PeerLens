import { useQuery } from "@tanstack/react-query";

// The last 10 checks of your own drafts: how long each step took and how many
// outside requests each catalogue got. Numbers only.

interface Row {
  id: number;
  createdAt: string;
  status: string;
  checkTimings: { stepsMs: Record<string, number>; counts: Record<string, number>; requests: Record<string, number> };
}

const STEPS: [string, string][] = [
  ["pdf_extraction", "PDF extraction"],
  ["reference_parsing", "Reference parsing"],
  ["existence_lookups", "Existence lookups"],
  ["trust_signals", "Trust signals"],
  ["full_text_fetching", "Full-text fetching"],
  ["passage_search", "Passage search"],
  ["judges", "Judges"],
  ["total", "Total"],
];

const seconds = (ms: number | undefined) => (ms === undefined ? "-" : (ms / 1000).toFixed(1) + " s");

export function TimingsViewer() {
  const q = useQuery({
    queryKey: ["admin-check-timings"],
    queryFn: async (): Promise<Row[]> => {
      const r = await fetch(`${import.meta.env.BASE_URL}api/admin/check-timings`);
      if (!r.ok) throw new Error("failed");
      return r.json();
    },
  });
  return (
    <section className="mt-12" data-testid="section-timings">
      <h2 className="font-serif text-xl font-medium text-foreground">How long the last checks took</h2>
      <p className="mt-2 max-w-prose text-sm text-muted-foreground">Your last 10 checked drafts. Times are seconds; counts are numbers only, never text.</p>
      {q.isLoading ? (
        <p className="mt-4 text-sm text-muted-foreground">Loading…</p>
      ) : q.isError ? (
        <p className="mt-4 text-sm text-muted-foreground" role="alert">The timings could not be loaded.</p>
      ) : q.data!.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">No timed checks yet. Check a draft to see them.</p>
      ) : (
        <div className="mt-4 space-y-4">
          {q.data!.map((d) => (
            <div key={d.id} className="border border-border p-4 text-sm" data-testid={`timing-draft-${d.id}`}>
              <p className="font-medium text-foreground">Draft {d.id} <span className="font-normal text-muted-foreground">· {new Date(d.createdAt).toLocaleString()}</span></p>
              <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1">
                {STEPS.map(([key, text]) => (
                  <span key={key} className={key === "total" ? "font-medium text-foreground" : "text-foreground"}>{text}: {seconds(d.checkTimings.stepsMs[key])}</span>
                ))}
              </div>
              <p className="mt-2 text-muted-foreground">
                {Object.entries(d.checkTimings.counts).map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`).join(" · ")}
              </p>
              <p className="mt-1 text-muted-foreground">
                Outside requests: {Object.keys(d.checkTimings.requests).length === 0 ? "none" : Object.entries(d.checkTimings.requests).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(" · ")}
              </p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

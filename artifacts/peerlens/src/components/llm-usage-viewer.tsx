import { useQuery } from "@tanstack/react-query";
import type { LlmModelUsage } from "@workspace/api-client-react";

// Tokens each AI model has used today (counted by PeerLens) and what the service
// reported about its limits. Numbers only.

const number = (n: number | null) => (n === null ? "unknown" : n.toLocaleString());

export function LlmUsageViewer() {
  const q = useQuery({
    queryKey: ["admin-llm-usage"],
    refetchInterval: 15000,
    queryFn: async (): Promise<LlmModelUsage[]> => {
      const r = await fetch(`${import.meta.env.BASE_URL}api/admin/llm-usage`);
      if (!r.ok) throw new Error("failed");
      return r.json();
    },
  });
  return (
    <section className="mt-12" data-testid="section-llm-usage">
      <h2 className="font-serif text-xl font-medium text-foreground">AI model allowance today</h2>
      <p className="mt-2 max-w-prose text-sm text-muted-foreground">
        Counted by PeerLens since the day began (UTC). The daily limit is learned the first time the service refuses, or set with LLM_DAILY_TOKEN_LIMITS. New checks wait when a model has too little left.
      </p>
      {q.isLoading ? (
        <p className="mt-4 text-sm text-muted-foreground">Loading…</p>
      ) : q.isError ? (
        <p className="mt-4 text-sm text-muted-foreground" role="alert">The usage could not be loaded.</p>
      ) : q.data!.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">No AI model is set up.</p>
      ) : (
        <div className="mt-4 space-y-3">
          {q.data!.map((m) => (
            <div key={m.model} className="border border-border p-4 text-sm" data-testid={`llm-usage-${m.model}`}>
              <p className="font-medium text-foreground">{m.model}</p>
              <p className="mt-1 text-foreground">
                Used today: {(m.tokensInToday + m.tokensOutToday).toLocaleString()} tokens ({m.tokensInToday.toLocaleString()} in, {m.tokensOutToday.toLocaleString()} out) in {m.requestsToday} requests
              </p>
              <p className="mt-1 text-muted-foreground">
                Daily limit: {number(m.dailyTokenLimit)} · Left today: {number(m.tokensLeftToday)} · Per-minute limit: {number(m.tokensPerMinuteLimit)} · Left this minute: {number(m.remainingTokensMinute)} · Requests left today: {number(m.remainingRequestsDay)}
              </p>
              {m.blockedUntil && <p className="mt-1 font-medium text-destructive">Refused until {new Date(m.blockedUntil).toLocaleString()}</p>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

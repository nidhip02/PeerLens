import { Link, useParams } from "wouter";
import { useAuth } from "@workspace/replit-auth-web";
import { useGetDraft, getGetDraftQueryKey } from "@workspace/api-client-react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageShell, Note } from "@/components/page-shell";
import { LoginPrompt, AuthSkeleton } from "@/components/login-prompt";
import { StatusLabel } from "@/components/status-label";
import { CitationResults } from "@/components/citation-results";
import { formatDateTime } from "@/lib/format";
import { usePageTitle } from "@/hooks/use-page-title";

export default function DraftDetail() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const validId = Number.isInteger(id) && id > 0 ? id : 0;
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const q = useGetDraft(validId, { query: { enabled: !!validId && isAuthenticated, queryKey: getGetDraftQueryKey(validId), retry: false, refetchInterval: (query) => (query.state.data?.status === "checking" || query.state.data?.status === "uploaded" ? 4000 : false) } });
  usePageTitle(q.data?.filename ?? "Draft");

  const notFound = !validId || (q.error as { status?: number } | null)?.status === 404;

  let title = "Draft";
  let body;
  if (authLoading) body = <AuthSkeleton />;
  else if (!isAuthenticated) body = <LoginPrompt />;
  else if (notFound) {
    title = "Draft not found";
    body = (
      <div data-testid="panel-not-found">
        <Note>This draft does not exist, belongs to another account, or has already been deleted.</Note>
      </div>
    );
  } else if (q.isLoading) {
    body = (
      <div className="space-y-4" aria-busy="true">
        <div className="h-6 w-72 animate-pulse rounded-sm bg-muted" />
        <div className="h-4 w-48 animate-pulse rounded-sm bg-muted" />
      </div>
    );
  } else if (q.isError || !q.data) {
    body = (
      <div data-testid="panel-error">
        <p className="text-sm text-muted-foreground">This draft could not be loaded.</p>
        <Button variant="outline" className="mt-4 rounded-sm" onClick={() => q.refetch()} data-testid="button-retry">Try again</Button>
      </div>
    );
  } else {
    const d = q.data;
    title = d.filename;
    body = (
      <div className="space-y-10">
        <dl className="grid gap-6 sm:grid-cols-3">
          <div><dt className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">Status</dt><dd className="mt-2"><StatusLabel status={d.status} testId="status-draft" /></dd></div>
          <div><dt className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">Uploaded</dt><dd className="mt-2 text-sm" data-testid="text-uploaded">{formatDateTime(d.createdAt)}</dd></div>
          <div><dt className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">File deleted</dt><dd className="mt-2 text-sm" data-testid="text-delete-after">{formatDateTime(d.deleteAfter)}</dd></div>
        </dl>
        {d.status === "failed" && d.errorMessage && (
          <p className="max-w-prose border-l-2 border-destructive pl-4 text-sm text-destructive" data-testid="text-error-message">{d.errorMessage}</p>
        )}
        {d.status === "checking" && d.checksPaused && (
          <p className="max-w-prose border-l-2 border-primary bg-accent px-4 py-3 text-[15px] leading-relaxed" role="status" data-testid="text-paused-message">
            Checking is paused for now. Your draft is saved and will be checked when checking resumes.
          </p>
        )}
        {d.status === "checking" && !d.checksPaused && d.waitingForLimit && (
          <p className="max-w-prose border-l-2 border-primary bg-accent px-4 py-3 text-[15px] leading-relaxed" role="status" data-testid="text-limit-message">
            PeerLens has reached today's checking limit. Your draft is saved and will be checked when the limit resets.
            {d.waitingUntil && ` We'll try again at about ${new Date(d.waitingUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}; that is an estimate, and it may take longer.`}
          </p>
        )}
        {d.status === "checking" && !d.checksPaused && !d.waitingForLimit && (
          <p className="max-w-prose border-l-2 border-primary bg-accent px-4 py-3 text-[15px] leading-relaxed" role="status" data-testid="text-checking-message">
            We're checking your citations. This can take a few minutes. You can leave this page.
          </p>
        )}
        {d.status === "done" && d.citationsFound !== null && (
          <div className="max-w-prose space-y-3 text-[15px] leading-relaxed" data-testid="panel-citation-counts">
            <p data-testid="text-citations-found">
              {d.citationsFound === 0
                ? "We did not find any citations in the body of this draft."
                : `We found ${d.citationsFound} citation${d.citationsFound === 1 ? "" : "s"} in this draft.`}
            </p>
            {d.citationsChecked !== null && d.citationsFound > d.citationsChecked && (
              <p className="border-l-2 border-primary bg-accent px-4 py-3" data-testid="text-citation-limit">
                We check at most {d.citationsChecked} citations per draft. Only the first {d.citationsChecked} of the {d.citationsFound} in this draft are checked.
              </p>
            )}
            {!!d.citationMarkersMissed && (
              <p className="text-sm text-muted-foreground" data-testid="text-citations-missed">
                {d.citationMarkersMissed} citation{d.citationMarkersMissed === 1 ? "" : "s"} in the text could not be matched to an entry in your reference list and {d.citationMarkersMissed === 1 ? "was" : "were"} skipped.
              </p>
            )}
          </div>
        )}
        {d.status === "uploaded" && <Note>This draft is waiting to be checked.</Note>}
        {d.status === "done" && <CitationResults draftId={d.id} />}
      </div>
    );
  }

  return (
    <>
      <div className="mx-auto w-full max-w-5xl px-5 pt-8 sm:px-8">
        <Link href="/drafts" data-testid="link-back" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground">
          <ArrowLeft className="h-3.5 w-3.5" /> My drafts
        </Link>
      </div>
      <PageShell kicker="Draft" title={title}>{body}</PageShell>
    </>
  );
}

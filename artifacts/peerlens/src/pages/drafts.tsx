import { Link } from "wouter";
import { useAuth } from "@workspace/replit-auth-web";
import { useListDrafts, getListDraftsQueryKey } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { PageShell } from "@/components/page-shell";
import { LoginPrompt, AuthSkeleton } from "@/components/login-prompt";
import { StatusLabel } from "@/components/status-label";
import { DeleteAccount } from "@/components/delete-account";
import { UploadPanel } from "@/components/upload-panel";
import { useConsent } from "@/hooks/use-consent";
import { formatDateTime, formatRelative } from "@/lib/format";
import { usePageTitle } from "@/hooks/use-page-title";

export default function Drafts() {
  usePageTitle("My drafts");
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const { hasConsented, isLoading: consentLoading } = useConsent();
  const q = useListDrafts({
    query: {
      enabled: isAuthenticated,
      queryKey: getListDraftsQueryKey(),
      // While a draft is being checked, ask again every few seconds so the
      // status changes on screen without a reload.
      refetchInterval: (query) => (query.state.data?.some((d) => d.status === "checking" || d.status === "uploaded") ? 4000 : false),
    },
  });

  let body;
  if (authLoading) body = <AuthSkeleton />;
  else if (!isAuthenticated) body = <LoginPrompt />;
  else if (q.isLoading) {
    body = (
      <div className="divide-y divide-border border-b border-border" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center justify-between py-5">
            <div className="h-4 w-56 animate-pulse rounded-sm bg-muted" />
            <div className="h-4 w-24 animate-pulse rounded-sm bg-muted" />
          </div>
        ))}
      </div>
    );
  } else if (q.isError) {
    body = (
      <div className="max-w-md" data-testid="panel-error">
        <h2 className="text-xl font-medium">Your drafts could not be loaded</h2>
        <p className="mt-2 text-sm text-muted-foreground">Something went wrong on our side. Your files are unaffected.</p>
        <Button variant="outline" className="mt-5 rounded-sm" onClick={() => q.refetch()} data-testid="button-retry">Try again</Button>
      </div>
    );
  } else if (!q.data || q.data.length === 0) {
    body = (
      <div className="max-w-lg border border-dashed border-border px-6 py-10 sm:px-10" data-testid="panel-empty">
        <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">No drafts yet</p>
        <h2 className="mt-3 text-2xl font-medium">Nothing has been uploaded.</h2>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
          Each draft you submit will be listed here with its status. Files are deleted within 24 hours of upload.
        </p>
      </div>
    );
  } else {
    body = (
      <div>
        <div className="hidden sm:grid grid-cols-[1fr_8rem_12rem] gap-4 pb-3 font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground border-b border-border">
          <span>File</span><span>Status</span><span>Uploaded</span>
        </div>
        <ul className="divide-y divide-border border-b border-border">
          {q.data.map((d) => (
            <li key={d.id}>
              <Link
                href={"/drafts/" + d.id}
                data-testid={"link-draft-" + d.id}
                className="group grid gap-2 py-5 sm:grid-cols-[1fr_8rem_12rem] sm:items-center sm:gap-4 transition-colors hover:bg-card -mx-3 px-3"
              >
                <span className="truncate font-serif text-lg text-foreground group-hover:text-primary transition-colors" data-testid={"text-filename-" + d.id}>{d.filename}</span>
                <span><StatusLabel status={d.status} testId={"status-draft-" + d.id} /></span>
                <span className="text-sm text-muted-foreground" title={formatDateTime(d.createdAt)}>
                  {formatDateTime(d.createdAt)}
                  <span className="block text-xs">{d.fileDeletedAt ? "File deleted" : formatRelative(d.createdAt)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <PageShell kicker="Dashboard" title="My drafts">
      {isAuthenticated && !consentLoading && (
        <div className="mb-8">
          {hasConsented ? (
            <UploadPanel />
          ) : (
            // Not agreed yet: the consent screen comes first.
            <Button asChild className="rounded-sm">
              <Link href="/upload" data-testid="link-upload">Upload a draft</Link>
            </Button>
          )}
        </div>
      )}
      {isAuthenticated && q.data?.some((d) => d.status === "checking") && (
        <p className="mb-8 max-w-prose border-l-2 border-primary bg-accent px-4 py-3 text-[15px] leading-relaxed text-foreground" role="status" data-testid="text-checking-message">
          We're checking your citations. This can take a few minutes. You can leave this page.
        </p>
      )}
      {body}
      {isAuthenticated && <DeleteAccount />}
    </PageShell>
  );
}

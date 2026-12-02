import { useState } from "react";
import { useAuth } from "@workspace/replit-auth-web";
import { useRunCleanup } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { PageShell } from "@/components/page-shell";
import { AuthSkeleton } from "@/components/login-prompt";
import { ExtractionViewer } from "@/components/extraction-viewer";
import { EvaluationTab } from "@/components/evaluation/evaluation-tab";
import { PauseSwitch } from "@/components/pause-switch";
import { LlmUsageViewer } from "@/components/llm-usage-viewer";
import { TimingsViewer } from "@/components/timings-viewer";
import { MetricsTab } from "@/components/metrics/metrics-tab";
import { cn } from "@/lib/utils";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { usePageTitle } from "@/hooks/use-page-title";

function CleanupTool() {
  const cleanup = useRunCleanup();
  return (
    <section className="max-w-prose" data-testid="section-cleanup">
      <h2 className="text-xl font-medium">File cleanup</h2>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
        Uploaded files and the text read out of them are deleted once they are more than 24 hours old. This runs by itself every hour. You can also run it now.
      </p>
      <Button variant="outline" className="mt-5 rounded-sm" disabled={cleanup.isPending} onClick={() => cleanup.mutate()} data-testid="button-run-cleanup">
        {cleanup.isPending ? "Running…" : "Run cleanup now"}
      </Button>
      {cleanup.isError && (
        <p className="mt-3 text-sm text-destructive" role="alert" data-testid="text-cleanup-error">Cleanup could not be run. Please try again.</p>
      )}
      {cleanup.data && (
        <p className="mt-3 text-sm text-foreground" role="status" data-testid="text-cleanup-result">
          Deleted {cleanup.data.deletedDraftFiles} draft file{cleanup.data.deletedDraftFiles === 1 ? "" : "s"},{" "}
          {cleanup.data.deletedExtractedTexts} extracted text{cleanup.data.deletedExtractedTexts === 1 ? "" : "s"} and{" "}
          {cleanup.data.deletedUnfinishedUploads} unfinished upload{cleanup.data.deletedUnfinishedUploads === 1 ? "" : "s"}.
        </p>
      )}
    </section>
  );
}

type Tab = "drafts" | "evaluation" | "metrics";
const TABS: { key: Tab; text: string }[] = [
  { key: "drafts", text: "Drafts and cleanup" },
  { key: "evaluation", text: "Evaluation" },
  { key: "metrics", text: "Metrics" },
];

function AdminTabs() {
  // The tab is kept in the address (#evaluation), so a reload stays on it.
  const [tab, setTab] = useState<Tab>(() => (window.location.hash === "#evaluation" ? "evaluation" : window.location.hash === "#metrics" ? "metrics" : "drafts"));
  const choose = (next: Tab) => {
    setTab(next);
    window.history.replaceState(null, "", next !== "drafts" ? `#${next}` : window.location.pathname + window.location.search);
  };
  return (
    <>
      <PauseSwitch />
      <div role="tablist" aria-label="Admin sections" className="mb-10 flex gap-6 border-b border-border">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            id={`tab-${t.key}`}
            aria-selected={tab === t.key}
            aria-controls={`tabpanel-${t.key}`}
            onClick={() => choose(t.key)}
            data-testid={`tab-admin-${t.key}`}
            className={cn(
              "-mb-px border-b-2 px-1 pb-3 text-[15px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              tab === t.key ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.text}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`tabpanel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === "drafts" ? (
          <>
            <CleanupTool />
            <ExtractionViewer />
            <LlmUsageViewer />
            <TimingsViewer />
          </>
        ) : tab === "metrics" ? (
          <MetricsTab />
        ) : (
          <EvaluationTab />
        )}
      </div>
    </>
  );
}

export default function Admin() {
  usePageTitle("Admin");
  const { login } = useAuth();
  const { isAuthenticated, isLoading, isError, isAdmin } = useIsAdmin();

  let body;
  if (isLoading) body = <AuthSkeleton />;
  else if (!isAuthenticated) {
    body = (
      <div className="max-w-md" data-testid="panel-admin-login">
        <h2 className="text-xl font-medium">Log in to continue</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">This page is only for PeerLens administrators.</p>
        <Button className="mt-5 rounded-sm" onClick={login} data-testid="button-admin-login">Log in</Button>
      </div>
    );
  } else if (isError) {
    body = (
      <div className="max-w-md" data-testid="panel-admin-error">
        <h2 className="text-xl font-medium">This page could not be loaded</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">Something went wrong on our side. Please try again.</p>
      </div>
    );
  } else if (!isAdmin) {
    body = (
      <div className="max-w-md" data-testid="panel-admin-denied">
        <h2 className="text-xl font-medium">You do not have access to this page</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">This page is only for PeerLens administrators.</p>
      </div>
    );
  } else {
    body = <AdminTabs />;
  }

  return (
    <PageShell kicker="Administration" title="Admin">
      {body}
    </PageShell>
  );
}

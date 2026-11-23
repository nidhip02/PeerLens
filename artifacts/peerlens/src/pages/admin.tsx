import { useAuth } from "@workspace/replit-auth-web";
import { Button } from "@/components/ui/button";
import { PageShell, Note } from "@/components/page-shell";
import { AuthSkeleton } from "@/components/login-prompt";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { usePageTitle } from "@/hooks/use-page-title";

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
  } else body = <Note>Admin tools will appear here.</Note>;

  return (
    <PageShell kicker="Administration" title="Admin">
      {body}
    </PageShell>
  );
}

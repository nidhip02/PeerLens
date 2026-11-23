import { useAuth } from "@workspace/replit-auth-web";
import { Button } from "@/components/ui/button";

export function LoginPrompt() {
  const { login } = useAuth();
  return (
    <div className="max-w-md" data-testid="panel-login-prompt">
      <h2 className="text-xl font-medium">Log in to continue</h2>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">Drafts are private to your account, so you need to log in first.</p>
      <Button className="mt-5 rounded-sm" onClick={login} data-testid="button-login-prompt">Log in</Button>
    </div>
  );
}

export function AuthSkeleton() {
  return (
    <div className="space-y-3" aria-busy="true">
      <div className="h-5 w-64 animate-pulse rounded-sm bg-muted" />
      <div className="h-4 w-80 animate-pulse rounded-sm bg-muted" />
    </div>
  );
}

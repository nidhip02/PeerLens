import { Link, useLocation } from "wouter";
import { useAuth } from "@workspace/replit-auth-web";
import { cn } from "@/lib/utils";
import { useIsAdmin } from "@/hooks/use-is-admin";

const DRAFTS_LINK = { href: "/drafts", label: "My drafts" };
const ADMIN_LINK = { href: "/admin", label: "Admin" };

export function SiteHeader() {
  const { isAuthenticated, isLoading, login, logout, user } = useAuth();
  const [location] = useLocation();
  // Only admins see the Admin link. The server still checks on /admin itself.
  const { isAdmin } = useIsAdmin();
  const NAV = isAdmin ? [DRAFTS_LINK, ADMIN_LINK] : [DRAFTS_LINK];
  return (
    <header className="border-b border-border bg-background">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
        <Link href="/" data-testid="link-home" className="flex items-baseline gap-2">
          <span className="font-serif text-xl font-semibold tracking-tight text-foreground">PeerLens</span>
        </Link>
        <nav className="flex items-center gap-1 sm:gap-5 text-sm">
          {NAV.map((n) => {
            const active = location === n.href || location.startsWith(n.href + "/");
            return (
              <Link
                key={n.href}
                href={n.href}
                data-testid={"link-nav-" + n.label.toLowerCase().replace(/\s+/g, "-")}
                className={cn(
                  "px-2 py-1 transition-colors border-b",
                  active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {n.label}
              </Link>
            );
          })}
          <span className="hidden h-4 w-px bg-border sm:block" />
          {isLoading ? (
            <span className="h-4 w-14 animate-pulse rounded-sm bg-muted" />
          ) : isAuthenticated ? (
            <div className="flex items-center gap-3">
              {user?.email && <span className="hidden md:inline text-xs text-muted-foreground font-mono" data-testid="text-user-email">{user.email}</span>}
              <button onClick={logout} data-testid="button-logout" className="px-2 py-1 text-muted-foreground transition-colors hover:text-foreground">Log out</button>
            </div>
          ) : (
            <button onClick={login} data-testid="button-login" className="px-2 py-1 font-medium text-primary transition-colors hover:text-foreground">Log in</button>
          )}
        </nav>
      </div>
    </header>
  );
}

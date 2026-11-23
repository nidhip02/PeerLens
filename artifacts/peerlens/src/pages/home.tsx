import { useLocation } from "wouter";
import { useAuth } from "@workspace/replit-auth-web";
import { Button } from "@/components/ui/button";
import { usePageTitle } from "@/hooks/use-page-title";

export default function Home() {
  usePageTitle("");
  const { isAuthenticated, isLoading, login } = useAuth();
  const [, setLocation] = useLocation();
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 items-center px-5 py-20 sm:px-8 sm:py-28">
      <div className="max-w-3xl pl-fade">
        <h1 className="text-[2.6rem] leading-[1.08] sm:text-6xl font-medium text-foreground" data-testid="text-headline">
          Does the source really say that?
        </h1>
        <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground" data-testid="text-subline">
          Check every citation in your draft before it goes to your advisor or a journal.
        </p>
        <Button
          size="lg"
          className="mt-10 rounded-sm px-7"
          disabled={isLoading}
          onClick={() => (isAuthenticated ? setLocation("/drafts") : login())}
          data-testid="button-check-draft"
        >
          Check my draft
        </Button>
      </div>
    </main>
  );
}

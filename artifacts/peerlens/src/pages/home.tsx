import { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useRecordEvent } from "@workspace/api-client-react";
import { useAuth } from "@workspace/replit-auth-web";
import { Button } from "@/components/ui/button";
import { usePageTitle } from "@/hooks/use-page-title";
import { useConsent } from "@/hooks/use-consent";

export default function Home() {
  usePageTitle("");
  const { isAuthenticated, isLoading, login } = useAuth();
  const [, setLocation] = useLocation();

  // Log in returns people to this page. If they have not agreed to the consent
  // screen yet, take them straight to it.
  const { hasConsented, isLoading: consentLoading, isError: consentError } = useConsent();
  useEffect(() => {
    if (isAuthenticated && !consentLoading && !consentError && !hasConsented) {
      setLocation("/upload", { replace: true });
    }
  }, [isAuthenticated, consentLoading, consentError, hasConsented, setLocation]);

  // Count one visit each time the home page loads. Nothing else is sent.
  const { mutate: recordEvent } = useRecordEvent();
  const recorded = useRef(false);
  useEffect(() => {
    if (recorded.current) return;
    recorded.current = true;
    recordEvent({ data: { type: "visit" } }, { onError: () => {} });
  }, [recordEvent]);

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
          onClick={() => (isAuthenticated ? setLocation(hasConsented ? "/drafts" : "/upload") : login())}
          data-testid="button-check-draft"
        >
          Check my draft
        </Button>
      </div>
    </main>
  );
}

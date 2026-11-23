import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetConsentQueryKey, useGiveConsent } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { PageShell } from "@/components/page-shell";
import { LoginPrompt, AuthSkeleton } from "@/components/login-prompt";
import { useConsent } from "@/hooks/use-consent";
import { CONTACT_EMAIL } from "@/lib/contact";

const TERMS = [
  "Your draft is used only to check its citations.",
  "Your draft and all text taken from it, including the citing sentences, are deleted within 24 hours. The list of cited references and their results stays until you delete it.",
  "Your draft is never used to train AI models.",
  "Parts of your draft (citing sentences) are sent to an AI model to compare them with sources.",
  "PeerLens can be wrong. \"Exact passage\" is not a guarantee that the citation is correct. Always read the source yourself.",
];

function ConsentForm() {
  const [ticked, setTicked] = useState(false);
  const queryClient = useQueryClient();
  const give = useGiveConsent({
    mutation: {
      onSuccess: (data) => queryClient.setQueryData(getGetConsentQueryKey(), data),
    },
  });

  return (
    <div className="max-w-2xl" data-testid="panel-consent">
      <ul className="space-y-4 text-[15px] leading-relaxed text-foreground">
        {TERMS.map((t) => (
          <li key={t} className="border-l-2 border-primary pl-4">{t}</li>
        ))}
        <li className="border-l-2 border-primary pl-4" data-testid="text-consent-contact">
          Contact:{" "}
          {CONTACT_EMAIL ? (
            <a className="text-primary underline underline-offset-2" href={"mailto:" + CONTACT_EMAIL}>{CONTACT_EMAIL}</a>
          ) : (
            "[our team email]"
          )}
        </li>
      </ul>

      <label className="mt-8 flex cursor-pointer items-start gap-3 text-[15px] leading-relaxed" htmlFor="consent-box">
        <Checkbox
          id="consent-box"
          className="mt-1 h-5 w-5"
          checked={ticked}
          onCheckedChange={(v) => setTicked(v === true)}
          data-testid="checkbox-consent"
        />
        <span>I have read this and I agree.</span>
      </label>

      {give.isError && (
        <p className="mt-4 text-sm text-destructive" role="alert" data-testid="text-consent-error">
          Your answer could not be saved. Please try again.
        </p>
      )}

      <Button
        className="mt-6 rounded-sm px-7"
        disabled={!ticked || give.isPending}
        onClick={() => give.mutate({ data: { agreed: true } })}
        data-testid="button-consent-agree"
      >
        {give.isPending ? "Saving…" : "I agree"}
      </Button>
    </div>
  );
}

// Wrap any page that lets a user submit a draft. Signed-out visitors see the
// log in prompt; signed-in users who have not agreed see the consent screen.
export function ConsentGate({ kicker, title, children }: { kicker?: string; title: string; children: ReactNode }) {
  const { isAuthenticated, isLoading, isError, hasConsented, refetch } = useConsent();

  if (isLoading) return <PageShell kicker={kicker} title={title}><AuthSkeleton /></PageShell>;
  if (!isAuthenticated) return <PageShell kicker={kicker} title={title}><LoginPrompt /></PageShell>;
  if (isError) {
    return (
      <PageShell kicker={kicker} title={title}>
        <div className="max-w-md" data-testid="panel-consent-load-error">
          <h2 className="text-xl font-medium">This page could not be loaded</h2>
          <p className="mt-2 text-sm text-muted-foreground">Something went wrong on our side. Please try again.</p>
          <Button variant="outline" className="mt-5 rounded-sm" onClick={() => refetch()}>Try again</Button>
        </div>
      </PageShell>
    );
  }
  if (!hasConsented) {
    return (
      <PageShell kicker="Before you upload" title="How PeerLens uses your draft">
        <ConsentForm />
      </PageShell>
    );
  }
  return <PageShell kicker={kicker} title={title}>{children}</PageShell>;
}

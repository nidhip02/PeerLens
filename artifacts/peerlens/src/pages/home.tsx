import { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useRecordEvent } from "@workspace/api-client-react";
import { useAuth } from "@workspace/replit-auth-web";
import { Button } from "@/components/ui/button";
import { LabelBadge } from "@/components/citation-results";
import { usePageTitle } from "@/hooks/use-page-title";
import { useConsent } from "@/hooks/use-consent";
import { CONTACT_EMAIL } from "@/lib/contact";
import { cn } from "@/lib/utils";

const mono = "font-mono text-[11px] uppercase tracking-[0.08em]";

const STEPS = [
  { title: "Upload your PDF", text: "Your draft, exactly as you would send it." },
  { title: "We check every citation against the source", text: "We find the cited paper and look for the passage your sentence relies on." },
  { title: "See the exact passage and decide", text: "The passage sits next to your sentence. You read it and make the call." },
];

const LABELS = [
  { label: "exact_passage" as const, text: "We found the passage your sentence seems to rely on. It does not mean your citation is correct. Read it and decide." },
  { label: "citation_not_supported" as const, text: "The source appears to say something different from your sentence, for example another number, a narrower scope or weaker evidence. We show you where." },
  { label: "couldnt_check" as const, text: "We could not read the source, or could not find the passage, or the answer was not clear. When we are unsure, we say so." },
];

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
    <main className="flex-1">
      <section className="mx-auto w-full max-w-5xl px-5 py-16 sm:px-8 sm:py-28">
        <div className="max-w-3xl pl-fade">
          <h1 className="text-[2.6rem] leading-[1.08] sm:text-6xl font-medium text-foreground" data-testid="text-headline">
            Does the source really say that?
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground" data-testid="text-subline">
            Catch a wrong citation before your draft goes to your advisor or a journal.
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
      </section>

      <section className="border-y border-border bg-card" aria-label="The problem">
        <div className="mx-auto max-w-5xl px-5 py-10 sm:px-8 sm:py-14">
          <p className="max-w-3xl font-serif text-2xl leading-snug text-foreground sm:text-3xl" data-testid="text-problem">
            About 1 in 6 citations misstate their source.
          </p>
          <p className="mt-3 text-sm text-muted-foreground" data-testid="text-problem-source">Baethge &amp; Jergas, 2025</p>
        </div>
      </section>

      <section className="mx-auto max-w-5xl px-5 py-14 sm:px-8 sm:py-20" aria-labelledby="how-heading">
        <h2 id="how-heading" className="text-2xl font-medium sm:text-3xl">How it works</h2>
        <ol className="mt-8 grid gap-8 sm:grid-cols-3 sm:gap-6" data-testid="list-steps">
          {STEPS.map((step, i) => (
            <li key={step.title} className="border-t-2 border-primary pt-4">
              <span className={cn(mono, "text-primary")}>Step {i + 1}</span>
              <h3 className="mt-2 text-lg font-medium leading-snug">{step.title}</h3>
              <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">{step.text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="border-y border-border bg-card" aria-labelledby="labels-heading">
        <div className="mx-auto max-w-5xl px-5 py-14 sm:px-8 sm:py-20">
          <h2 id="labels-heading" className="text-2xl font-medium sm:text-3xl">Three labels, and no green one</h2>
          <ul className="mt-8 space-y-5" data-testid="list-labels">
            {LABELS.map((item) => (
              <li key={item.label} className="flex flex-col gap-2 sm:flex-row sm:items-baseline sm:gap-6">
                <div className="sm:w-52 sm:shrink-0">
                  <LabelBadge label={item.label} />
                </div>
                <p className="max-w-2xl text-[15px] leading-relaxed text-foreground">{item.text}</p>
              </li>
            ))}
          </ul>
          <p className="mt-8 max-w-2xl border-l-2 border-primary pl-4 text-[15px] leading-relaxed text-foreground" data-testid="text-no-green">
            There is no green "supported" label on purpose. A tool cannot tell you that a citation is right, and a green mark would tempt you to stop reading. We show you the evidence and you decide.
          </p>
        </div>
      </section>

      <section className="mx-auto max-w-5xl px-5 py-14 sm:px-8 sm:py-20" aria-labelledby="privacy-heading">
        <h2 id="privacy-heading" className="text-2xl font-medium sm:text-3xl">Your draft stays private</h2>
        <ul className="mt-6 max-w-2xl list-disc space-y-2 pl-5 text-[15px] leading-relaxed text-foreground" data-testid="list-privacy">
          <li>Your draft and its text are deleted within 24 hours.</li>
          <li>Your draft is never used for training.</li>
          <li>To find passages, we send the citing sentence to Semantic Scholar's search.</li>
        </ul>
        <Button
          size="lg"
          className="mt-10 rounded-sm px-7"
          disabled={isLoading}
          onClick={() => (isAuthenticated ? setLocation(hasConsented ? "/drafts" : "/upload") : login())}
          data-testid="button-check-draft-bottom"
        >
          Check my draft
        </Button>
      </section>

      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-5xl flex-col gap-2 px-5 py-8 text-sm text-muted-foreground sm:flex-row sm:justify-between sm:px-8" data-testid="footer-home">
          <p>Team 504 – Divya Gattani, Nidhi Patel, Mingyuan (Iris) Pang</p>
          <p>
            Contact:{" "}
            <a href={`mailto:${CONTACT_EMAIL}`} className="text-foreground underline underline-offset-2" data-testid="link-contact">
              {CONTACT_EMAIL}
            </a>
          </p>
        </div>
      </footer>
    </main>
  );
}

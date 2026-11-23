import type { ReactNode } from "react";

export function PageShell({ kicker, title, children }: { kicker?: string; title: string; children: ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-5xl px-5 py-10 sm:px-8 sm:py-14 pl-fade">
      {kicker && <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-primary mb-3">{kicker}</p>}
      <h1 className="text-3xl sm:text-4xl font-medium text-foreground" data-testid="text-page-title">{title}</h1>
      <div className="mt-8 rule-top pt-8">{children}</div>
    </main>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="max-w-prose border-l-2 border-primary pl-4 text-[15px] leading-relaxed text-muted-foreground">{children}</p>;
}

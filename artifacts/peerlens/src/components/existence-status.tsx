// Says whether the open catalogues (Crossref, arXiv, OpenAlex) know a cited
// work. "Found" only means the work exists: it says nothing about whether
// the citation is right, so it gets no special colour.

interface Props {
  status: "found" | "not_found" | "ambiguous" | null | undefined;
  kind: "paper" | "other" | null | undefined;
  matchedTitle?: string | null;
  foundVia?: string | null;
}

const VIA: Record<string, string> = { crossref: "Crossref", arxiv: "arXiv", openalex: "OpenAlex", "doi.org": "doi.org", semanticscholar: "Semantic Scholar" };
const tag = "font-mono text-[11px] uppercase tracking-[0.08em]";

export function ExistenceStatus({ status, kind, matchedTitle, foundVia }: Props) {
  if (status === "found") {
    return (
      <p className="mt-1 text-xs text-muted-foreground" data-testid="status-existence-found">
        <span className={tag + " text-foreground"}>Found</span>
        {foundVia ? ` in ${VIA[foundVia] ?? foundVia}` : ""}
        {matchedTitle ? <span> as “{matchedTitle}”</span> : null}
      </p>
    );
  }
  if (status === "not_found") {
    return kind === "paper" ? (
      <p className="mt-1 text-xs text-destructive" data-testid="status-existence-not-found" role="note">
        <span className={tag}>Not found</span> · This looks like a paper, but Crossref and OpenAlex do not list it. It may not exist.
      </p>
    ) : (
      <p className="mt-1 text-xs text-muted-foreground" data-testid="status-existence-not-found-other">
        <span className={tag + " text-foreground"}>Not found</span> · Books, websites and software are often not listed, so this only means we couldn't check.
      </p>
    );
  }
  if (status === "ambiguous") {
    return (
      <p className="mt-1 text-xs text-muted-foreground" data-testid="status-existence-ambiguous">
        <span className={tag + " text-foreground"}>Ambiguous</span> · A similar work exists, but the title, year or authors do not line up
        {matchedTitle ? <span>. Closest: “{matchedTitle}”</span> : null}.
      </p>
    );
  }
  return (
    <p className="mt-1 text-xs text-muted-foreground" data-testid="status-existence-none">
      <span className={tag}>Not looked up</span> · The catalogues could not be reached, or the daily limit was used up. Run the check again later.
    </p>
  );
}

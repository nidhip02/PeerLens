import { useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useListDraftCitations, getListDraftCitationsQueryKey, requestDraftUpload, uploadCitedSource, useMarkCitationFixed, useSendCitationFeedback, type Citation } from "@workspace/api-client-react";
import { ChevronDown, ExternalLink, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

// The results of a checked draft: one row per citing sentence and reference.
//
// Rules of this page (the user's):
//  - Only three labels exist. Red, amber and blue; never green, and nothing
//    here may say or suggest that a citation is correct.
//  - Problems come first: not supported, then couldn't check, then exact passage.
//  - Evidence, not a score: the passage and the source facts are shown as they are.

type Label = "citation_not_supported" | "couldnt_check" | "exact_passage";

const ORDER: Label[] = ["citation_not_supported", "couldnt_check", "exact_passage"];
const LABEL_TEXT: Record<Label, string> = {
  citation_not_supported: "Citation not supported",
  couldnt_check: "Couldn't check",
  exact_passage: "Exact passage",
};
const BADGE: Record<Label, string> = {
  citation_not_supported: "border-red-700/40 bg-red-50 text-red-800",
  couldnt_check: "border-amber-700/40 bg-amber-50 text-amber-900",
  exact_passage: "border-blue-700/40 bg-blue-50 text-blue-800",
};
const EDGE: Record<Label, string> = {
  citation_not_supported: "border-l-red-700",
  couldnt_check: "border-l-amber-600",
  exact_passage: "border-l-blue-700",
};
const TYPE_LABEL: Record<string, string> = {
  journal: "Peer-reviewed journal",
  conference: "Conference paper",
  preprint: "Preprint",
  book: "Book",
  website: "Website",
  news: "News",
  other: "Other",
};

// Cornell Library addresses. Change them here if Cornell's format is different.
const CORNELL_PROXY_BASE = "https://proxy.library.cornell.edu/login?url=";
const CORNELL_SEARCH_BASE = "https://cornell.primo.exlibrisgroup.com/discovery/search?vid=01CORNELL_INST:CORNELL&query=any,contains,";

// Link to the paper through the Cornell Library: by DOI if there is one,
// otherwise a library search for the title.
function cornellLink(c: Citation): string | null {
  if (c.doi) return CORNELL_PROXY_BASE + "https://doi.org/" + encodeURIComponent(c.doi);
  if (c.referenceTitle) return CORNELL_SEARCH_BASE + encodeURIComponent(c.referenceTitle);
  return null;
}

// A citation we could not check because the source was found but its full
// text is not available to us (or only its abstract was compared).
function needsPaper(c: Citation): boolean {
  if (c.label !== "couldnt_check" && c.label !== null) return false;
  if (c.existenceStatus !== "found") return false;
  return c.fullTextStatus === "no_open_version" || c.fullTextStatus === "fetch_failed" || c.sourceBasis === "abstract";
}

export const EXACT_PASSAGE_NOTE =
  "Exact passage means we found the passage your sentence seems to rely on. It does not mean your citation is correct. Read it and decide.";

const mono = "font-mono text-[11px] uppercase tracking-[0.08em]";

// A citation without a label was not checked: that is "Couldn't check".
const labelOf = (c: Citation): Label => (c.label as Label | null) ?? "couldnt_check";

export function LabelBadge({ label, testId }: { label: Label; testId?: string }) {
  return (
    <span data-testid={testId} className={cn("inline-flex shrink-0 items-center rounded-sm border px-2 py-0.5", mono, BADGE[label])}>
      {LABEL_TEXT[label]}
    </span>
  );
}

// The citing sentence with the citation marker highlighted.
function Sentence({ text, marker }: { text: string; marker: string | null }) {
  if (!marker || !text.includes(marker)) return <>{text}</>;
  const parts = text.split(marker);
  const out: ReactNode[] = [];
  parts.forEach((part, i) => {
    out.push(part);
    if (i < parts.length - 1) {
      out.push(
        <mark key={i} className="rounded-sm bg-primary/15 px-0.5 font-medium text-foreground" data-testid="mark-citation">
          {marker}
        </mark>,
      );
    }
  });
  return <>{out}</>;
}

function sourceLink(c: Citation): { href: string; text: string } | null {
  if (c.doi) return { href: "https://doi.org/" + c.doi, text: "Open the source (DOI)" };
  if (c.arxivId) return { href: "https://arxiv.org/abs/" + c.arxivId, text: "Open the source (arXiv)" };
  return null;
}

function authorsText(authors: string[] | null | undefined) {
  if (!authors?.length) return null;
  return authors.length > 3 ? authors.slice(0, 3).join(", ") + " et al." : authors.join(", ");
}

function Chip({ children, tone = "plain", testId }: { children: ReactNode; tone?: "plain" | "alert" | "notice"; testId?: string }) {
  return (
    <li
      data-testid={testId}
      className={cn(
        "rounded-sm border px-2 py-0.5 text-xs",
        tone === "alert" ? "border-red-700/40 bg-red-50 font-medium text-red-800"
        : tone === "notice" ? "border-amber-700/40 bg-amber-50 text-amber-900"
        : "border-border text-muted-foreground",
      )}
    >
      {children}
    </li>
  );
}

// What the catalogues report about the source. Facts only, no score.
function TrustChips({ c }: { c: Citation }) {
  const venue = c.sourceVenue || c.publisher;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="About the source" data-testid={`list-trust-${c.id}`}>
      {c.sourceType && <Chip testId={`chip-type-${c.id}`}>{TYPE_LABEL[c.sourceType] ?? c.sourceType}</Chip>}
      {venue && <Chip testId={`chip-venue-${c.id}`}>{venue}</Chip>}
      {c.publisher && c.sourceVenue && c.publisher !== c.sourceVenue && <Chip testId={`chip-publisher-${c.id}`}>{c.publisher}</Chip>}
      {c.retractionStatus === "retracted" ? (
        <Chip tone="alert" testId={`chip-retraction-${c.id}`}>Retracted</Chip>
      ) : c.retractionStatus === "has_notice" ? (
        <Chip tone="notice" testId={`chip-retraction-${c.id}`}>Has correction/expression of concern</Chip>
      ) : c.retractionStatus === "none_found" ? (
        <Chip testId={`chip-retraction-${c.id}`}>No retraction notice listed</Chip>
      ) : (
        <Chip testId={`chip-retraction-${c.id}`}>Retraction not checked</Chip>
      )}
      {typeof c.citedByCount === "number" && <Chip testId={`chip-cited-${c.id}`}>Cited by {c.citedByCount.toLocaleString()}</Chip>}
    </ul>
  );
}

// Two small questions under each citation. They only count answers; nothing
// typed by the user is sent.
function RowActions({ c, draftId }: { c: Citation; draftId: number }) {
  const queryClient = useQueryClient();
  const feedback = useSendCitationFeedback();
  const fix = useMarkCitationFixed();
  const refresh = () => void queryClient.invalidateQueries({ queryKey: getListDraftCitationsQueryKey(draftId) });
  return (
    <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border pt-3 text-sm" data-testid={`panel-actions-${c.id}`}>
      <div className="flex flex-wrap items-center gap-2">
        {c.feedback ? (
          <span className="text-muted-foreground" data-testid={`text-feedback-${c.id}`}>You said this label was {c.feedback}.</span>
        ) : (
          <>
            <span className="text-muted-foreground">Was this label right?</span>
            <Button variant="outline" size="sm" className="rounded-sm" disabled={feedback.isPending} onClick={() => feedback.mutate({ id: c.id, data: { wasRight: true } }, { onSuccess: refresh })} data-testid={`button-feedback-right-${c.id}`}>
              Right
            </Button>
            <Button variant="outline" size="sm" className="rounded-sm" disabled={feedback.isPending} onClick={() => feedback.mutate({ id: c.id, data: { wasRight: false } }, { onSuccess: refresh })} data-testid={`button-feedback-wrong-${c.id}`}>
              Wrong
            </Button>
          </>
        )}
      </div>
      <div>
        {c.fixed ? (
          <span className="text-muted-foreground" data-testid={`text-fixed-${c.id}`}>You marked this as fixed.</span>
        ) : (
          <Button variant="outline" size="sm" className="rounded-sm" disabled={fix.isPending} onClick={() => fix.mutate({ id: c.id }, { onSuccess: refresh })} data-testid={`button-fixed-${c.id}`}>
            I fixed this
          </Button>
        )}
      </div>
    </div>
  );
}

// Lets the user add a PDF of the cited paper (for papers that are not openly
// available). It is used for this check only and deleted with the draft.
function UploadSource({ c, draftId }: { c: Citation; draftId: number }) {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (c.referenceIndex === null || !c.citingSentence || c.sourceBasis === "uploaded") return null;
  if (!needsPaper(c) && c.sourceBasis !== "abstract") return null;
  const cornell = cornellLink(c);
  const referenceIndex = c.referenceIndex;

  async function send(file: File) {
    setError(null);
    if (file.type !== "application/pdf" || !file.name.toLowerCase().endsWith(".pdf")) return setError("Only PDF files can be uploaded.");
    if (file.size > 20 * 1024 * 1024) return setError("This file is larger than 20 MB.");
    setBusy(true);
    try {
      const ticket = await requestDraftUpload({ filename: file.name, sizeBytes: file.size, contentType: file.type });
      const sent = await fetch(ticket.uploadUrl, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
      if (!sent.ok) throw new Error("upload failed");
      await uploadCitedSource(draftId, { referenceIndex, uploadId: ticket.uploadId });
      await queryClient.invalidateQueries({ queryKey: getListDraftCitationsQueryKey(draftId) });
    } catch (e) {
      const message = (e as { data?: { error?: unknown } } | null)?.data?.error;
      setError(typeof message === "string" ? message : "The upload did not finish. Please try again.");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="mt-4 border-t border-border pt-3 text-sm" data-testid={`panel-upload-source-${c.id}`}>
      <input ref={input} type="file" accept="application/pdf,.pdf" className="sr-only" tabIndex={-1} onChange={(e) => e.target.files?.[0] && void send(e.target.files[0])} />
      <div className="flex flex-wrap items-center gap-3">
        {cornell && (
          <a href={cornell} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary underline underline-offset-2" data-testid={`link-cornell-${c.id}`}>
            Open through Cornell Library <ExternalLink className="h-3 w-3" aria-hidden />
          </a>
        )}
        <Button variant="outline" size="sm" className="rounded-sm" disabled={busy} onClick={() => input.current?.click()} data-testid={`button-upload-source-${c.id}`}>
          {busy ? "Uploading…" : "Upload this PDF"}
        </Button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">If you can download it (for example through the Cornell Library), we compare your sentence with it. The file is only used for this check, never shared, and deleted with your draft within 24 hours.</p>
      {error && <p role="alert" className="mt-2 text-red-800" data-testid={`text-upload-source-error-${c.id}`}>{error}</p>}
    </div>
  );
}

function Row({ c, draftId }: { c: Citation; draftId: number }) {
  const [open, setOpen] = useState(false);
  const label = labelOf(c);
  const link = sourceLink(c);
  const authors = authorsText(c.referenceAuthors);
  const panelId = `passage-${c.id}`;

  return (
    <li className={cn("border border-l-4 border-border bg-background p-4 sm:p-5", EDGE[label])} data-testid={`row-citation-${c.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <LabelBadge label={label} testId={`badge-label-${c.id}`} />
        {c.page !== null && <span className={cn(mono, "text-muted-foreground")}>Page {c.page} of your draft</span>}
      </div>

      <blockquote className="mt-3 font-serif text-[17px] leading-relaxed text-foreground" data-testid={`text-sentence-${c.id}`}>
        {c.citingSentence ? (
          <Sentence text={c.citingSentence} marker={c.marker} />
        ) : (
          <span className="font-sans text-sm italic text-muted-foreground">Your sentence was deleted with your draft after 24 hours.</span>
        )}
      </blockquote>

      <p className="mt-3 text-[15px] leading-relaxed text-foreground" data-testid={`text-explanation-${c.id}`}>
        {c.mismatchType && <span className={cn(mono, "mr-2 text-red-800")}>{c.mismatchType}</span>}
        {c.explanation ?? "This citation was not checked."}
      </p>

      <div className="mt-4 border-t border-border pt-3">
        <p className={cn(mono, "text-muted-foreground")}>Reference{c.referenceIndex ? ` ${c.referenceIndex}` : ""}</p>
        <p className="mt-1 break-words text-sm text-foreground" data-testid={`text-reference-${c.id}`}>
          {c.referenceTitle ? (
            <>
              <span className="font-medium">{c.referenceTitle}</span>
              {authors ? <span className="text-muted-foreground"> · {authors}</span> : null}
              {c.referenceYear ? <span className="text-muted-foreground"> · {c.referenceYear}</span> : null}
            </>
          ) : (
            c.referenceText ?? "Reference text not available."
          )}
        </p>
        {link && (
          <a
            href={link.href}
            target="_blank"
            rel="noreferrer"
            className="mt-1 inline-flex items-center gap-1 text-sm text-primary underline underline-offset-2"
            data-testid={`link-source-${c.id}`}
          >
            {link.text} <ExternalLink className="h-3 w-3" aria-hidden />
          </a>
        )}
        <div className="mt-3">
          <TrustChips c={c} />
        </div>
      </div>

      {c.passage && (
        <div className="mt-4">
          <Button
            variant="outline"
            size="sm"
            className="rounded-sm"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((v) => !v)}
            data-testid={`button-see-source-${c.id}`}
          >
            {open ? "Hide the source" : "See the source"}
            <ChevronDown className={cn("ml-1 h-3.5 w-3.5 transition-transform", open && "rotate-180")} aria-hidden />
          </Button>
          {open && (
            <div id={panelId} className="mt-3 grid gap-px border border-border bg-border md:grid-cols-2" data-testid={`panel-passage-${c.id}`}>
              <div className="bg-background p-4">
                <p className={cn(mono, "text-muted-foreground")}>Your sentence</p>
                <p className="mt-2 font-serif text-[15px] leading-relaxed">
                  {c.citingSentence ? <Sentence text={c.citingSentence} marker={c.marker} /> : <span className="font-sans text-sm italic text-muted-foreground">Deleted after 24 hours.</span>}
                </p>
              </div>
              <div className="bg-card p-4">
                <p className={cn(mono, "text-muted-foreground")}>
                  {c.sourceBasis === "abstract" ? "Abstract of the source (full text not available)" : c.sourceBasis === "uploaded" ? "Passage from the PDF you uploaded" : c.sourceBasis === "snippets" ? "Short passage from the paper (found by Semantic Scholar)" : c.passageDiffers ? "Closest passage in the source (it may not be about this claim)" : "Passage from the source"}{c.passageLocation ? ` · ${c.passageLocation}` : ""}
                </p>
                <p className="mt-2 font-serif text-[15px] leading-relaxed" data-testid={`text-passage-${c.id}`}>{c.passage}</p>
                <p className="mt-2 text-xs text-muted-foreground">Copied word for word from the source. […] marks text that was left out between two pieces.</p>
              </div>
            </div>
          )}
        </div>
      )}
      {c.rechecking ? (
        <p className="mt-4 border-t border-border pt-3 text-sm text-muted-foreground" data-testid={`text-rechecking-${c.id}`}>Checking this citation against the PDF you uploaded…</p>
      ) : (
        <UploadSource c={c} draftId={draftId} />
      )}
      <RowActions c={c} draftId={draftId} />
    </li>
  );
}

export function CitationResults({ draftId }: { draftId: number }) {
  const q = useListDraftCitations(draftId, {
    query: {
      queryKey: getListDraftCitationsQueryKey(draftId),
      retry: false,
      // While a citation is being checked against an uploaded PDF, look again every few seconds.
      refetchInterval: (query) => (query.state.data?.some((c) => c.rechecking) ? 3000 : false),
    },
  });
  const [filter, setFilter] = useState<Label | "all">("all");
  const [search, setSearch] = useState("");

  const all = q.data ?? [];
  const counts = useMemo(() => {
    const n: Record<Label, number> = { citation_not_supported: 0, couldnt_check: 0, exact_passage: 0 };
    for (const c of all) n[labelOf(c)]++;
    return n;
  }, [all]);

  const needPaperCount = all.filter(needsPaper).length;

  const shown = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return all
      .filter((c) => filter === "all" || labelOf(c) === filter)
      .filter((c) => {
        if (words.length === 0) return true;
        const text = [c.citingSentence, c.referenceTitle, c.referenceText, c.referenceAuthors?.join(" "), c.explanation, c.passage, c.sourceVenue, c.publisher]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return words.every((w) => text.includes(w));
      })
      .sort((a, b) => ORDER.indexOf(labelOf(a)) - ORDER.indexOf(labelOf(b)) || (a.position ?? 0) - (b.position ?? 0) || a.id - b.id);
  }, [all, filter, search]);

  if (q.isLoading) {
    return (
      <div className="space-y-3" aria-busy="true" data-testid="panel-results-loading">
        <div className="h-5 w-96 max-w-full animate-pulse rounded-sm bg-muted" />
        <div className="h-32 animate-pulse rounded-sm bg-muted" />
        <div className="h-32 animate-pulse rounded-sm bg-muted" />
      </div>
    );
  }
  if (q.isError || !q.data) {
    return (
      <div data-testid="panel-results-error">
        <p className="text-sm text-muted-foreground" role="alert">The results could not be loaded.</p>
        <Button variant="outline" className="mt-4 rounded-sm" onClick={() => q.refetch()} data-testid="button-retry-results">Try again</Button>
      </div>
    );
  }
  if (all.length === 0) return null;

  const filters: { key: Label | "all"; text: string; count: number }[] = [
    { key: "all", text: "All", count: all.length },
    ...ORDER.map((key) => ({ key, text: LABEL_TEXT[key], count: counts[key] })),
  ];

  return (
    <section aria-labelledby="results-heading" data-testid="section-results">
      <h2 id="results-heading" className="font-serif text-2xl font-medium text-foreground">Results</h2>
      <p className="mt-3 max-w-prose text-[17px] leading-relaxed text-foreground" data-testid="text-results-summary">
        We checked {all.length} citation{all.length === 1 ? "" : "s"}: {counts.citation_not_supported} Citation not supported, {counts.couldnt_check} Couldn't check, {counts.exact_passage} Exact passage.
      </p>
      {needPaperCount > 0 && (
        <p className="mt-4 max-w-prose text-[15px] leading-relaxed text-foreground" data-testid="text-need-paper">
          {needPaperCount} citation{needPaperCount === 1 ? "" : "s"} couldn't be checked because the paper isn't free to read. Open {needPaperCount === 1 ? "it" : "them"} through Cornell Library and upload the PDFs to check them.
        </p>
      )}
      <p className="mt-4 max-w-prose border-l-2 border-blue-700 bg-blue-50 px-4 py-3 text-[15px] leading-relaxed text-foreground" role="note" data-testid="text-exact-passage-note">
        {EXACT_PASSAGE_NOTE}
      </p>

      <div className="mt-8 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show citations with this label">
          {filters.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
              data-testid={`button-filter-${f.key}`}
              className={cn(
                "rounded-sm border px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                filter === f.key ? "border-foreground bg-foreground text-background" : "border-border text-foreground hover:bg-muted",
              )}
            >
              {f.text} <span className={cn("ml-1 font-mono text-xs", filter === f.key ? "text-background/80" : "text-muted-foreground")}>{f.count}</span>
            </button>
          ))}
        </div>
        <div className="relative w-full lg:w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search sentences and references"
            aria-label="Search sentences and references"
            className="rounded-sm pl-8"
            data-testid="input-search-citations"
          />
        </div>
      </div>

      <p className="mt-4 text-sm text-muted-foreground" aria-live="polite" data-testid="text-results-shown">
        {shown.length === all.length ? `Showing all ${all.length}.` : `Showing ${shown.length} of ${all.length}.`} Problems are listed first.
      </p>

      {shown.length === 0 ? (
        <p className="mt-6 border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground" data-testid="text-no-matches">
          No citations match. Clear the search or choose "All".
        </p>
      ) : (
        <ol className="mt-4 space-y-4" data-testid="list-citations">
          {shown.map((c) => (
            <Row key={c.id} c={c} draftId={draftId} />
          ))}
        </ol>
      )}
    </section>
  );
}

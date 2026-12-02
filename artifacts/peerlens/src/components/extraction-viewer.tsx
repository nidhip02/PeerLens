import { useState } from "react";
import { ExistenceStatus } from "@/components/existence-status";
import { SourceTextStatus } from "@/components/source-text";
import { TrustSignals } from "@/components/trust-signals";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetDraftExtractionQueryKey,
  getListDraftCitationsQueryKey,
  getListDraftsQueryKey,
  useGetDraftExtraction,
  useListDraftCitations,
  useListDrafts,
  useRecheckDraft,
  type Draft,
  type ExtractedBlock,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/status-label";

const KIND_LABEL: Record<string, string> = {
  heading: "Section heading",
  front_matter: "Title, authors, abstract",
  header_footer: "Header or footer",
  page_number: "Page number",
  caption: "Figure or table caption",
  small_print: "Footnote or small print",
  table_or_equation: "Table or formula",
  other: "Other (low score)",
};

function Blocks({ blocks, showKind }: { blocks: ExtractedBlock[]; showKind?: boolean }) {
  return (
    <ol className="divide-y divide-border border-y border-border">
      {blocks.map((b, i) => (
        <li key={i} className="grid gap-1 py-3 sm:grid-cols-[9rem_1fr] sm:gap-4">
          <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
            Page {b.page}
            {showKind ? <span className="block normal-case tracking-normal">{KIND_LABEL[b.kind] ?? b.kind}</span> : null}
            {b.kind === "body" || b.score > 0 ? <span className="block normal-case tracking-normal">score {b.score.toFixed(2)}</span> : null}
          </span>
          <span className="text-sm leading-relaxed break-words">{b.text}</span>
        </li>
      ))}
    </ol>
  );
}

const LABEL_TEXT = { exact_passage: "Exact passage", citation_not_supported: "Citation not supported", couldnt_check: "Couldn't check" } as const;
const VERDICT_TEXT = { matches: "matches", mismatch: "mismatch", unclear: "unclear", skipped: "not asked" } as const;
const PROBLEM_TEXT = {
  invalid_answer: "answer was not in the form asked for, counted as unclear",
  no_answer: "no answer in time, counted as unclear",
  not_set_up: "no model set for this judge, counted as unclear",
} as const;

// The citations table: one row per citing sentence and cited reference.
function Citations({ draft }: { draft: Draft }) {
  const q = useListDraftCitations(draft.id, { query: { queryKey: getListDraftCitationsQueryKey(draft.id), retry: false } });
  if (q.isLoading) return <div className="mt-6 h-4 w-48 animate-pulse rounded-sm bg-muted" aria-busy="true" />;
  if (q.isError || !q.data) return <p className="mt-6 text-sm text-destructive" role="alert">The citations could not be loaded.</p>;
  const found = draft.citationsFound ?? q.data.length;
  return (
    <section className="mt-8" data-testid="section-citations">
      <h3 className="text-lg font-medium">Citations</h3>
      <p className="mt-2 text-sm text-muted-foreground" data-testid="text-citations-summary">
        {found} citing sentence + reference pair{found === 1 ? "" : "s"} found. {q.data.length} saved as rows
        {found > q.data.length ? " (the limit per draft)" : ""}. {draft.citationMarkersMissed ?? 0} citation
        {draft.citationMarkersMissed === 1 ? "" : "s"} in the text could not be linked to a reference and were skipped.
      </p>
      <p className="mt-1 text-sm text-muted-foreground" data-testid="text-passages-summary">
        Passages: {q.data.filter((c) => c.passageRound === 1).length} found in round 1, {q.data.filter((c) => c.passageRound === 2).length} in round 2,{" "}
        {q.data.filter((c) => c.fullTextStatus === "stored" && !c.passage && c.label === "couldnt_check").length} not found or not finished.
      </p>
      <p className="mt-1 text-sm text-muted-foreground" data-testid="text-labels-summary">
        Labels: {q.data.filter((c) => c.label === "exact_passage").length} Exact passage, {q.data.filter((c) => c.label === "citation_not_supported").length}{" "}
        Citation not supported, {q.data.filter((c) => c.label === "couldnt_check").length} Couldn't check. The judges disagreed on{" "}
        {q.data.filter((c) => c.judgeAnswers?.length === 3 && new Set(c.judgeAnswers.map((j) => j.verdict)).size > 1).length} citations.
      </p>
      {q.data.length > 0 && (
        <ol className="mt-3 divide-y divide-border border-y border-border">
          {q.data.map((c) => (
            <li key={c.id} className="grid gap-1 py-4 sm:grid-cols-[4rem_1fr] sm:gap-4" data-testid={"row-citation-" + c.id}>
              <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
                {c.position}
                <span className="block normal-case tracking-normal">p. {c.page}</span>
              </span>
              <div className="min-w-0 text-sm leading-relaxed">
                {c.citingSentence === null ? (
                  <p className="italic text-muted-foreground">Sentence deleted 24 hours after upload.</p>
                ) : (
                  <p className="break-words text-foreground">{c.citingSentence}</p>
                )}
                <p className="mt-2 break-words text-xs text-muted-foreground">
                  <span className="font-mono uppercase tracking-[0.08em]">Reference {c.referenceIndex}</span>
                  {c.referenceTitle ? <span className="font-serif text-sm text-foreground"> · {c.referenceTitle}</span> : null}
                  <span className="block">{c.referenceText}</span>
                </p>
                <ExistenceStatus status={c.existenceStatus} kind={c.referenceKind} />
                {c.existenceStatus === "found" && (
                  <TrustSignals
                    retractionStatus={c.retractionStatus}
                    notices={c.retractionNotices}
                    sourceType={c.sourceType}
                    publisher={c.publisher}
                    venue={c.sourceVenue}
                    citedByCount={c.citedByCount}
                  />
                )}
                {c.label && (
                  <p
                    className={"mt-3 border-l-2 pl-3 text-sm " + (c.label === "citation_not_supported" ? "border-destructive" : "border-foreground/30")}
                    data-testid={"text-citation-label-" + c.id}
                  >
                    <span className={"font-mono text-[11px] uppercase tracking-[0.08em] " + (c.label === "citation_not_supported" ? "text-destructive" : "")}>
                      {LABEL_TEXT[c.label]}
                      {c.mismatchType ? " · " + c.mismatchType : ""}
                    </span>
                    {c.explanation ? <span className="block text-muted-foreground">{c.explanation}</span> : null}
                  </p>
                )}
                {c.passage && (
                  <figure className="mt-3 border-l-2 border-primary/50 pl-3" data-testid={"text-citation-passage-" + c.id}>
                    <figcaption className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
                      Passage in the source · {c.passageLocation} · {c.passageSentenceIds?.join(", ")} · found in round {c.passageRound}
                    </figcaption>
                    {/* Pieces that are not next to each other in the source are shown apart. */}
                    {c.passage.split(" […] ").map((piece, i) => (
                      <blockquote key={i} className="mt-1 break-words font-serif text-sm text-foreground">“{piece}”</blockquote>
                    ))}
                    <p className="mt-1 text-xs text-muted-foreground">Word for word from the source.</p>
                  </figure>
                )}
                {c.judgeAnswers && (
                  <div className="mt-3 text-xs" data-testid={"text-citation-judges-" + c.id}>
                    <p className="font-mono uppercase tracking-[0.08em] text-muted-foreground">
                      AI judges
                      {c.judgeRules ? ` · rule: ${c.judgeRules.exactPassageRule}, mismatch confidence at least ${c.judgeRules.mismatchMinConfidence}` : ""}
                    </p>
                    <ul className="mt-1 space-y-1">
                      {c.judgeAnswers.map((j) => (
                        <li key={j.judge} className="break-words">
                          <span className="text-foreground">
                            Judge {j.judge} ({j.model ?? "no model set"}): {VERDICT_TEXT[j.verdict]}
                            {j.mismatchType ? `, ${j.mismatchType}` : ""}
                            {j.confidence !== null ? `, confidence ${j.confidence.toFixed(2)}` : ""}
                          </span>
                          {j.problem ? <span className="text-muted-foreground"> · {PROBLEM_TEXT[j.problem]}</span> : null}
                          {j.explanation ? <span className="block text-muted-foreground">{j.explanation}</span> : null}
                        </li>
                      ))}
                      {c.judgeAnswers.length === 1 && <li className="text-muted-foreground">Judges 2 and 3 were not asked, because judge 1 was not sure.</li>}
                    </ul>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Extraction({ draftId }: { draftId: number }) {
  const q = useGetDraftExtraction(draftId, { query: { queryKey: getGetDraftExtractionQueryKey(draftId), retry: false } });
  const [showLeftOut, setShowLeftOut] = useState(false);

  if (q.isLoading) return <div className="mt-6 h-4 w-48 animate-pulse rounded-sm bg-muted" aria-busy="true" />;
  if ((q.error as { status?: number } | null)?.status === 404) {
    return (
      <p className="mt-6 text-sm text-muted-foreground" data-testid="text-extraction-missing">
        No extracted text for this draft. Either it has not been checked yet, the check failed, or the text was deleted after 24 hours.
      </p>
    );
  }
  if (q.isError || !q.data) {
    return <p className="mt-6 text-sm text-destructive" role="alert">The extracted text could not be loaded.</p>;
  }

  const x = q.data;
  const parsed = x.references.filter((r) => r.parseStatus === "parsed").length;
  const count = (status: string) => x.references.filter((r) => r.existenceStatus === status).length;
  return (
    <div className="mt-8 space-y-10" data-testid="panel-extraction">
      <p className="text-sm text-muted-foreground" data-testid="text-extraction-summary">
        {x.pageCount} pages. {x.body.length} body blocks kept, {x.leftOut.length} blocks left out, {x.references.length} references ({parsed} parsed,{" "}
        {x.references.length - parsed} kept as raw text).
      </p>
      {!x.llmConfigured && (
        <p className="max-w-prose border-l-2 border-destructive pl-4 text-sm" data-testid="text-llm-missing">
          The LLM secrets (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL) are not set, so references are kept as raw text with only the DOI and arXiv id filled in.
        </p>
      )}

      <section>
        <h3 className="text-lg font-medium">References</h3>
        <p className="mt-2 text-sm text-muted-foreground" data-testid="text-existence-summary">
          {count("found")} found, {count("not_found")} not found ({x.references.filter((r) => r.existenceStatus === "not_found" && r.kind === "paper").length} of
          them look like papers), {count("ambiguous")} ambiguous, {x.references.filter((r) => !r.existenceStatus).length} not looked up. Of the found
          sources, {x.references.filter((r) => r.trust?.retractionStatus === "retracted").length} retracted and{" "}
          {x.references.filter((r) => r.trust?.retractionStatus === "has_notice").length} with a correction or expression of concern. Full text
          stored for {x.references.filter((r) => r.fullText?.status === "stored").length} cited sources;{" "}
          {x.references.filter((r) => r.fullText?.status === "no_open_version").length} have no open version and{" "}
          {x.references.filter((r) => r.fullText?.status === "fetch_failed").length} could not be downloaded or read.
        </p>
        <ol className="mt-3 divide-y divide-border border-y border-border">
          {x.references.map((r) => (
            <li key={r.index} className="grid gap-1 py-4 sm:grid-cols-[4rem_1fr] sm:gap-4" data-testid={"row-reference-" + r.index}>
              <span className="font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
                {r.index}
                <span className="block normal-case tracking-normal">p. {r.page}</span>
              </span>
              <div className="min-w-0 text-sm leading-relaxed">
                {r.parseStatus === "parsed" ? (
                  <>
                    <p className="font-serif text-base text-foreground">{r.title}</p>
                    <p className="mt-1 text-muted-foreground">
                      {r.authors.length ? r.authors.join("; ") : "No authors found"} · {r.year ?? "no year"} · {r.venue ?? "no venue"}
                    </p>
                  </>
                ) : (
                  <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-destructive">Kept as raw text</p>
                )}
                {(r.doi || r.arxivId || r.openalexId) && (
                  <p className="mt-1 font-mono text-xs break-all">
                    {[r.doi && "DOI " + r.doi, r.arxivId && "arXiv " + r.arxivId, r.openalexId && "OpenAlex " + r.openalexId].filter(Boolean).join(" · ")}
                  </p>
                )}
                <ExistenceStatus status={r.existenceStatus} kind={r.kind} matchedTitle={r.matchedTitle} foundVia={r.foundVia} />
                {r.trust && (
                  <TrustSignals
                    retractionStatus={r.trust.retractionStatus}
                    notices={r.trust.retractionNotices}
                    sourceType={r.trust.sourceType}
                    sourceTypeBasis={r.trust.sourceTypeBasis}
                    publisher={r.trust.publisher}
                    venue={r.trust.venue}
                    citedByCount={r.trust.citedByCount}
                    checkedIn={r.trust.checkedIn}
                  />
                )}
                <SourceTextStatus fullText={r.fullText} />
                <p className="mt-2 break-words text-xs text-muted-foreground">{r.raw}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section>
        <h3 className="text-lg font-medium">Body text</h3>
        <div className="mt-3"><Blocks blocks={x.body} /></div>
      </section>

      <section>
        <h3 className="text-lg font-medium">Left out of the body</h3>
        <Button variant="outline" className="mt-3 rounded-sm" onClick={() => setShowLeftOut((v) => !v)} data-testid="button-toggle-left-out">
          {showLeftOut ? "Hide" : "Show"} {x.leftOut.length} blocks
        </Button>
        {showLeftOut && <div className="mt-4"><Blocks blocks={x.leftOut} showKind /></div>}
      </section>
    </div>
  );
}

// Lets an admin look at what was read out of their own drafts.
export function ExtractionViewer() {
  const queryClient = useQueryClient();
  const drafts = useListDrafts({
    query: {
      queryKey: getListDraftsQueryKey(),
      refetchInterval: (query) => (query.state.data?.some((d) => d.status === "checking") ? 4000 : false),
    },
  });
  const [selected, setSelected] = useState<number | null>(null);
  const recheck = useRecheckDraft({
    mutation: {
      onSuccess: (_, vars) => {
        void queryClient.invalidateQueries({ queryKey: getListDraftsQueryKey() });
        queryClient.removeQueries({ queryKey: getGetDraftExtractionQueryKey(vars.id) });
        queryClient.removeQueries({ queryKey: getListDraftCitationsQueryKey(vars.id) });
      },
    },
  });
  const current = drafts.data?.find((d) => d.id === selected);

  return (
    <section className="mt-14" data-testid="section-extraction">
      <h2 className="text-xl font-medium">Extracted text</h2>
      <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted-foreground">
        What the check read out of your own drafts: the main body and the reference list. Drafts of other users are never shown here. This text is
        deleted 24 hours after upload.
      </p>

      {drafts.isLoading ? (
        <div className="mt-6 h-4 w-48 animate-pulse rounded-sm bg-muted" aria-busy="true" />
      ) : !drafts.data || drafts.data.length === 0 ? (
        <p className="mt-6 text-sm text-muted-foreground" data-testid="text-no-drafts">You have not uploaded a draft yet. Upload one on My drafts.</p>
      ) : (
        <ul className="mt-6 divide-y divide-border border-y border-border">
          {drafts.data.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
              <span className="min-w-0 flex-1 truncate font-serif text-base">{d.filename}</span>
              <StatusLabel status={d.status} />
              <Button variant="outline" size="sm" className="rounded-sm" onClick={() => setSelected(d.id)} data-testid={"button-show-extraction-" + d.id}>
                Show text
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="rounded-sm"
                disabled={recheck.isPending || d.status === "checking" || !!d.fileDeletedAt}
                onClick={() => recheck.mutate({ id: d.id })}
                data-testid={"button-recheck-" + d.id}
              >
                Check again
              </Button>
            </li>
          ))}
        </ul>
      )}
      {recheck.isError && <p className="mt-3 text-sm text-destructive" role="alert">The check could not be started again.</p>}

      {current && (
        <div className="mt-10">
          <h3 className="font-serif text-2xl">{current.filename}</h3>
          {current.status === "checking" ? (
            <p className="mt-4 text-sm text-muted-foreground" role="status">This draft is being checked. The text appears here when it finishes.</p>
          ) : (
            <>
              {current.status === "done" && <Citations key={"c" + current.id + current.status} draft={current} />}
              <Extraction key={current.id + current.status} draftId={current.id} />
            </>
          )}
        </div>
      )}
    </section>
  );
}

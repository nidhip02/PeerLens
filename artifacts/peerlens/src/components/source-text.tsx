import { useState } from "react";
import { getGetSourceTextQueryKey, useGetSourceText, type FullTextInfo } from "@workspace/api-client-react";

const PROBLEM: Record<string, string> = {
  timeout: "the download took longer than 30 seconds",
  refused: "the website refused the download",
  too_large: "the file is too large",
  not_a_pdf: "the link led to a web page, not a PDF",
  unreadable: "the PDF could not be opened",
  too_long: "the PDF has too many pages",
  no_text: "the PDF has no readable text (it may be a scan)",
  wrong_document: "the downloaded file is a different document",
  catalogue_unreachable: "the catalogues could not be asked for a link",
  no_identifier: "the source has no DOI or arXiv id",
  bad_address: "the link is not a public web address",
};

const host = (url: string | null) => {
  try {
    return url ? new URL(url).hostname : null;
  } catch {
    return null;
  }
};

// The stored paragraphs and sentences of one source, with their numbers.
function StoredText({ sourceKey }: { sourceKey: string }) {
  const q = useGetSourceText({ key: sourceKey }, { query: { queryKey: getGetSourceTextQueryKey({ key: sourceKey }), retry: false, staleTime: Infinity } });
  if (q.isLoading) return <div className="mt-3 h-4 w-48 animate-pulse rounded-sm bg-muted" aria-busy="true" />;
  if (q.isError || !q.data) return <p className="mt-3 text-xs text-destructive" role="alert">The stored text could not be loaded.</p>;
  return (
    <ol className="mt-3 max-h-[28rem] divide-y divide-border overflow-y-auto border border-border px-3" data-testid="list-source-paragraphs">
      {q.data.paragraphs.map((p) => (
        <li key={p.n} className="grid gap-1 py-2 sm:grid-cols-[7rem_1fr] sm:gap-3">
          <span className="font-mono text-[11px] text-muted-foreground">
            ¶ {p.n} · p. {p.page}
            {p.section ? <span className="block break-words">{p.section}</span> : null}
          </span>
          <span className="text-xs leading-relaxed break-words">
            {p.sentences.map((s) => (
              <span key={s.n}>
                <sup className="font-mono text-[10px] text-primary">{s.n}</sup> {s.text}{" "}
              </span>
            ))}
          </span>
        </li>
      ))}
    </ol>
  );
}

// Whether a source's open-access full text is stored, and where it came from.
// Neutral styling on purpose: stored text says nothing yet about the citation.
export function SourceTextStatus({ fullText }: { fullText: FullTextInfo | null | undefined }) {
  const [open, setOpen] = useState(false);
  if (!fullText) return null;
  if (fullText.status !== "stored") {
    return (
      <p className="mt-2 text-xs text-muted-foreground" data-testid="text-source-text-status">
        <span className="font-mono uppercase tracking-[0.08em] text-foreground">Full text · </span>
        {fullText.status === "no_open_version"
          ? "No open-access version listed by OpenAlex or Semantic Scholar."
          : `Not stored: ${PROBLEM[fullText.problem ?? ""] ?? "the download failed"}.`}
      </p>
    );
  }
  return (
    <div className="mt-2 text-xs text-muted-foreground" data-testid="text-source-text-status">
      <span className="font-mono uppercase tracking-[0.08em] text-foreground">Full text · </span>
      Stored: {fullText.paragraphCount} paragraphs, {fullText.sentenceCount} sentences, {fullText.pageCount} pages
      {host(fullText.fetchedFrom) ? `, downloaded from ${host(fullText.fetchedFrom)}` : ""}.{" "}
      {fullText.sourceKey && (
        <button type="button" className="text-primary underline underline-offset-2" onClick={() => setOpen((v) => !v)} data-testid="button-toggle-source-text">
          {open ? "Hide text" : "Show text"}
        </button>
      )}
      {open && fullText.sourceKey && <StoredText sourceKey={fullText.sourceKey} />}
    </div>
  );
}

import type { RetractionNotice } from "@workspace/api-client-react";

// What Crossref and OpenAlex report about a found source: retraction and
// correction notices, the kind of publication, publisher, citation count.
// Each fact is shown with where it comes from. There is no score, and
// "None found" gets no reassuring colour: it only says no notice is listed.

interface Props {
  retractionStatus: "retracted" | "has_notice" | "none_found" | null | undefined;
  notices: RetractionNotice[] | null | undefined;
  sourceType: string | null | undefined;
  sourceTypeBasis?: string | null;
  publisher: string | null | undefined;
  venue: string | null | undefined;
  citedByCount: number | null | undefined;
  // Catalogues that answered. Not saved on citation rows.
  checkedIn?: string[];
}

const TYPE_LABEL: Record<string, string> = {
  journal: "Peer-reviewed journal",
  conference: "Conference paper",
  preprint: "Preprint",
  book: "Book",
  website: "Website",
  news: "News",
  other: "Other",
};
const REPORTER: Record<string, string> = { publisher: "the publisher", "retraction-watch": "Retraction Watch", openalex: "OpenAlex" };
const CATALOGUE: Record<string, string> = { crossref: "Crossref", openalex: "OpenAlex" };
const tag = "font-mono text-[11px] uppercase tracking-[0.08em]";

function formatDate(date: string | null) {
  if (!date) return null;
  const parsed = new Date(date + "T00:00:00Z");
  return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

function Notices({ notices }: { notices: RetractionNotice[] }) {
  return (
    <ul className="mt-1 space-y-0.5 text-xs text-foreground" data-testid="list-retraction-notices">
      {notices.map((n, i) => (
        <li key={i} className="break-words">
          {n.label}
          {formatDate(n.date) ? `, ${formatDate(n.date)}` : ""}, reported by {REPORTER[n.reportedBy] ?? n.reportedBy}
          {n.catalogue === "crossref" && n.reportedBy !== "crossref" ? " (listed in Crossref)" : ""}
          {n.noticeDoi ? (
            <>
              {" · "}
              <a className="underline underline-offset-2" href={"https://doi.org/" + n.noticeDoi} target="_blank" rel="noreferrer">
                read the notice
              </a>
            </>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function TrustSignals({ retractionStatus, notices, sourceType, sourceTypeBasis, publisher, venue, citedByCount, checkedIn }: Props) {
  const list = notices ?? [];
  const asked = checkedIn?.length ? checkedIn.map((c) => CATALOGUE[c] ?? c).join(" and ") : "Crossref or OpenAlex";
  const facts = [
    sourceType ? TYPE_LABEL[sourceType] ?? sourceType : null,
    venue,
    publisher && publisher !== venue ? publisher : null,
    typeof citedByCount === "number" ? `cited by ${citedByCount.toLocaleString()} (OpenAlex)` : null,
  ].filter(Boolean);

  return (
    <div className="mt-2 border-l border-border pl-3" data-testid="panel-trust-signals">
      {retractionStatus === "retracted" ? (
        <div className="text-xs text-destructive" role="note" data-testid="status-retraction-retracted">
          <span className={tag}>Retracted</span>
          <Notices notices={list} />
        </div>
      ) : retractionStatus === "has_notice" ? (
        <div className="text-xs" role="note" data-testid="status-retraction-notice">
          <span className={tag + " text-foreground"}>Has correction/expression of concern</span>
          <Notices notices={list} />
        </div>
      ) : retractionStatus === "none_found" ? (
        <p className="text-xs text-muted-foreground" data-testid="status-retraction-none">
          <span className={tag}>Retraction: none found</span> · No retraction or correction notice is listed in {asked}.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground" data-testid="status-retraction-unchecked">
          <span className={tag}>Retraction: not checked</span> · Crossref and OpenAlex do not list this source, or could not be reached.
        </p>
      )}
      {facts.length > 0 && (
        <p className="mt-1 break-words text-xs text-muted-foreground" data-testid="text-source-facts">
          {facts.join(" · ")}
          {sourceTypeBasis ? <span className="block">Type from: {sourceTypeBasis}</span> : null}
        </p>
      )}
    </div>
  );
}

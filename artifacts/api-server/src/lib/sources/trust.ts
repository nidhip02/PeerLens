import { db, sourcesTable, type RetractionNotice, type RetractionStatus, type Source, type SourceType } from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import type { ParsedReference, TrustSignals } from "../extract/parseReferences";
import { crossrefTrustByDois, openAlexWork, type CrossrefTrust, type OpenAlexTrust } from "./catalogues";
import { LookupFailedError } from "./http";

// Step 4 of the check: for every reference that was found, record what the
// catalogues report about the source: retraction and correction notices, what
// kind of publication it is, who published it, how often it is cited.
//
// These are shown to the user as evidence, each with where it comes from.
// They are never added up into a score.
//
// Everything is saved in the sources table next to the lookup result, so a
// paper is only asked about once (and again after RECHECK_AFTER_MS, because a
// paper can be retracted later). Only DOIs and catalogue ids are sent, never
// text from a draft. Nothing is logged.

const RECHECK_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

// Crossref's notice types that mean the work was taken back.
const RETRACTION_KINDS = new Set(["retraction", "withdrawal", "removal"]);
// A new version or edition is not a warning about the work.
const IGNORED_KINDS = new Set(["new_version", "new_edition"]);

const CONFERENCE_WORDS = /\b(conference|proceedings|workshop|symposium|congress|lecture notes in|meeting of|colloquium)\b/i;
const BOOK_TYPES = new Set(["book", "book-chapter", "book-section", "book-part", "monograph", "edited-book", "reference-book", "reference-entry", "book-set", "book-series"]);

export interface TrustSummary {
  // Found references that got trust signals.
  recorded: number;
  retracted: number;
  hasNotice: number;
  // Found references whose notices could not be checked.
  notChecked: number;
  fromCache: number;
}

const arxivDoi = (arxivId: string) => "10.48550/arxiv." + arxivId.toLowerCase();

function typeFromCrossref(c: CrossrefTrust): { type: SourceType; basis: string } {
  const basis = `Crossref type: ${c.type ?? "none"}`;
  const conferenceLike = c.containers.some((name) => CONFERENCE_WORDS.test(name));
  if (c.type === "proceedings-article") return { type: "conference", basis };
  if (c.type === "posted-content") return { type: "preprint", basis };
  if (c.type === "journal-article") return { type: "journal", basis };
  if (c.type && BOOK_TYPES.has(c.type)) {
    // Conference papers printed in a book series (for example Lecture Notes
    // in Computer Science) are registered as book chapters.
    return conferenceLike ? { type: "conference", basis: `${basis}, in a conference proceedings volume` } : { type: "book", basis };
  }
  return { type: "other", basis };
}

function typeFromOpenAlex(o: OpenAlexTrust): { type: SourceType; basis: string } {
  const basis = `OpenAlex type: ${o.type ?? "none"}${o.sourceType ? `, hosted by a ${o.sourceType}` : ""}`;
  if (o.type === "conference-paper" || o.sourceType === "conference") return { type: "conference", basis };
  if (o.type === "preprint") {
    // Mainly on a preprint server, but OpenAlex also lists a journal or conference.
    if (o.publishedIn) return { type: o.publishedIn.type === "conference" ? "conference" : "journal", basis: `${basis}; OpenAlex also lists it in a ${o.publishedIn.type}` };
    return { type: "preprint", basis };
  }
  if (o.type === "book" || o.type === "book-chapter") return { type: "book", basis };
  if (o.sourceType === "journal" && ["article", "review", "letter", "editorial"].includes(o.type ?? "")) return { type: "journal", basis };
  if (o.sourceType === "repository" && o.type === "article") return { type: "preprint", basis };
  return { type: "other", basis };
}

function combine(row: Source, crossref: CrossrefTrust | null, openalex: OpenAlexTrust | null, checkedIn: string[]): TrustSignals {
  const notices: RetractionNotice[] = [];
  const seen = new Set<string>();
  for (const n of crossref?.notices ?? []) {
    if (IGNORED_KINDS.has(n.type)) continue;
    const key = `${n.type}|${n.doi}|${n.source}`;
    if (seen.has(key)) continue;
    seen.add(key);
    notices.push({ kind: n.type, label: n.label, noticeDoi: n.doi, date: n.date, reportedBy: n.source, catalogue: "crossref" });
  }
  if (openalex?.isRetracted) {
    notices.push({ kind: "is_retracted", label: "Marked as retracted", noticeDoi: null, date: null, reportedBy: "openalex", catalogue: "openalex" });
  }
  // Retractions first, then newest first.
  const rank = (n: RetractionNotice) => (RETRACTION_KINDS.has(n.kind) || n.kind === "is_retracted" ? 0 : 1);
  notices.sort((a, b) => rank(a) - rank(b) || (b.date ?? "").localeCompare(a.date ?? ""));

  let retractionStatus: RetractionStatus | null = null;
  if (notices.some((n) => rank(n) === 0)) retractionStatus = "retracted";
  else if (notices.length > 0) retractionStatus = "has_notice";
  else if (checkedIn.length > 0) retractionStatus = "none_found";

  // The kind of publication. A reference that was matched through its arXiv
  // id cites the arXiv version, which is a preprint whatever happened later.
  let kind: { type: SourceType; basis: string } | null = null;
  if (row.foundVia === "arxiv") {
    const later = openalex?.publishedIn ? `; OpenAlex also lists it in a ${openalex.publishedIn.type}` : "";
    kind = { type: "preprint", basis: `Matched by its arXiv id${later}` };
  } else if (crossref) kind = typeFromCrossref(crossref);
  else if (openalex) kind = typeFromOpenAlex(openalex);

  const arxivHosted = row.foundVia === "arxiv" || (!crossref && !!row.arxivId && !openalex?.publishedIn);
  return {
    retractionStatus,
    retractionNotices: notices,
    checkedIn,
    sourceType: kind?.type ?? null,
    sourceTypeBasis: kind?.basis ?? null,
    publisher: crossref?.publisher ?? (arxivHosted ? "arXiv (Cornell University)" : (openalex?.publishedIn?.organisation ?? openalex?.sourceOrganisation ?? null)),
    venue: row.venue ?? crossref?.containers.at(-1) ?? openalex?.publishedIn?.name ?? openalex?.sourceName ?? null,
    citedByCount: openalex?.citedByCount ?? null,
  };
}

const fromRow = (row: Source): TrustSignals => ({
  retractionStatus: row.retractionStatus,
  retractionNotices: row.retractionNotices ?? [],
  checkedIn: row.trustCheckedIn ?? [],
  sourceType: row.sourceType,
  sourceTypeBasis: row.sourceTypeBasis,
  publisher: row.publisher,
  venue: row.venue,
  citedByCount: row.citedByCount,
});

// Writes reference.trust for every found reference. foundKeys says which row
// of the sources table each found reference was matched to (reference index
// → lookup key). Never throws for a single reference.
export async function recordTrustSignals(references: ParsedReference[], foundKeys: Map<number, string>): Promise<TrustSummary> {
  const summary: TrustSummary = { recorded: 0, retracted: 0, hasNotice: 0, notChecked: 0, fromCache: 0 };
  const keys = [...new Set(foundKeys.values())];
  const rows = new Map<string, Source>();
  for (let start = 0; start < keys.length; start += 500) {
    for (const row of await db.select().from(sourcesTable).where(inArray(sourcesTable.lookupKey, keys.slice(start, start + 500)))) {
      if (row.status === "found") rows.set(row.lookupKey, row);
    }
  }

  const fresh = Date.now() - RECHECK_AFTER_MS;
  // Rows from before open-access links were recorded are asked again too.
  const toAsk = [...rows.values()].filter((row) => !row.trustCheckedAt || row.trustCheckedAt.getTime() < fresh || row.oaCheckedIn === null);
  const cached = new Set([...rows.keys()].filter((key) => !toAsk.some((row) => row.lookupKey === key)));

  // Crossref: all DOIs together, a few requests for the whole draft.
  // arXiv's own DOIs are not registered with Crossref.
  const crossrefDois = toAsk.map((row) => row.doi?.toLowerCase()).filter((doi): doi is string => !!doi && !doi.startsWith("10.48550/"));
  let crossref: Map<string, CrossrefTrust | null> | null = null;
  if (crossrefDois.length > 0) {
    try {
      crossref = await crossrefTrustByDois(crossrefDois);
    } catch (error) {
      if (!(error instanceof LookupFailedError)) throw error;
    }
  }

  // OpenAlex: one work at a time. Two rows about the same work share a request.
  const openalexAsked = new Map<string, Promise<OpenAlexTrust | null | "failed">>();
  const askOpenAlex = (row: Source) => {
    const id = row.openalexId ? { openalexId: row.openalexId } : row.doi ? { doi: row.doi } : row.arxivId ? { doi: arxivDoi(row.arxivId) } : null;
    if (!id) return Promise.resolve(null);
    const key = JSON.stringify(id);
    let pending = openalexAsked.get(key);
    if (!pending) {
      pending = openAlexWork(id).catch((error) => {
        if (error instanceof LookupFailedError) return "failed" as const;
        throw error;
      });
      openalexAsked.set(key, pending);
    }
    return pending;
  };

  await Promise.all(
    toAsk.map(async (row) => {
      try {
        const doi = row.doi?.toLowerCase();
        const fromCrossref = doi && crossref?.has(doi) ? (crossref.get(doi) ?? null) : null;
        const fromOpenAlex = await askOpenAlex(row);
        const openalex = fromOpenAlex === "failed" ? null : fromOpenAlex;
        // A catalogue "answered" only if it knows the work: a catalogue that
        // does not list it cannot tell us it has no notices.
        const checkedIn = [fromCrossref ? "crossref" : null, openalex ? "openalex" : null].filter((c): c is string => c !== null);
        const trust = combine(row, fromCrossref, openalex, checkedIn);
        const couldAskAll = (!doi || doi.startsWith("10.48550/") || crossref !== null) && fromOpenAlex !== "failed";
        const values = {
          retractionStatus: trust.retractionStatus,
          retractionNotices: trust.retractionNotices,
          sourceType: trust.sourceType,
          sourceTypeBasis: trust.sourceTypeBasis,
          publisher: trust.publisher,
          venue: trust.venue,
          citedByCount: trust.citedByCount,
          trustCheckedIn: checkedIn,
          openalexId: row.openalexId ?? openalex?.openalexId ?? null,
          // Open-access PDF links, used by the full-text step. Left unknown
          // (null) when OpenAlex could not be reached.
          oaPdfUrls: fromOpenAlex === "failed" ? null : (openalex?.oaPdfUrls ?? []),
          oaCheckedIn: fromOpenAlex === "failed" ? null : ["openalex"],
          // If a catalogue could not be reached, ask again next time.
          trustCheckedAt: couldAskAll ? new Date() : null,
        };
        await db.update(sourcesTable).set(values).where(eq(sourcesTable.id, row.id));
        rows.set(row.lookupKey, { ...row, ...values });
      } catch {
        // This source keeps whatever it had; the draft goes on.
      }
    }),
  );

  for (const reference of references) {
    const key = foundKeys.get(reference.index);
    const row = key ? rows.get(key) : undefined;
    if (reference.existenceStatus !== "found" || !row) continue;
    reference.trust = fromRow(row);
    reference.openalexId ??= row.openalexId;
    summary.recorded++;
    if (reference.trust.retractionStatus === "retracted") summary.retracted++;
    else if (reference.trust.retractionStatus === "has_notice") summary.hasNotice++;
    else if (reference.trust.retractionStatus === null) summary.notChecked++;
    if (cached.has(key!)) summary.fromCache++;
  }
  return summary;
}

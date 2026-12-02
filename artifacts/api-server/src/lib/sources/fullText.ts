import { db, sourcesTable, sourceTextsTable, type FullTextStatus, type Source } from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import { extractSourceText, PdfTooLongError, PdfUnreadableError } from "../extract";
import type { FullTextInfo, ParsedReference } from "../extract/parseReferences";
import { semanticScholarBatch } from "./catalogues";
import { abstractParagraphs, findAbstract } from "./abstracts";
import { webLookupLinks } from "./webLookup";
import { DownloadError, downloadPdf, hasKey, LookupFailedError } from "./http";
import { containedSimilarity, normalise } from "./similarity";

// Step 5 of the check: get the full text of each cited source that is
// legally open access, and store it as numbered paragraphs and sentences.
//
// Rules:
//  - Only these links are downloaded: arXiv's own PDF for a source with an
//    arXiv id, the open-access PDF links returned by OpenAlex and Semantic
//    Scholar, and, when those give nothing that works, the open copies listed
//    by the web lookup (webLookup.ts: Unpaywall, Europe PMC, ACL Anthology,
//    arXiv by title, HAL, CORE, the citation_pdf_url tag of the landing page,
//    and a web search). Page bodies are never scraped; only the standard
//    bibliographic tags are read, and robots.txt is obeyed.
//  - 30 seconds per file, at most.
//  - The stored text is the source's main body plus its abstract. Its
//    reference list is never stored, so no passage can come from it.
//  - Stored once per work in the source_texts table and reused by every
//    later draft. These are public papers, not draft text.
//  - Nothing is logged except counts.

export const DOWNLOAD_TIMEOUT_MS = 30_000;
const MAX_PDF_BYTES = 40 * 1024 * 1024;
const MAX_LINKS_TRIED = 6;
// "No open version" is asked again after a month (papers become open later);
// a failed download is tried again after a day.
const NO_OPEN_VERSION_RECHECK_MS = 30 * 24 * 60 * 60 * 1000;
const FAILED_RECHECK_MS = 24 * 60 * 60 * 1000;
// More places to look were added on this date (CORE, HAL, landing pages, web
// search, more abstract sources). Anything not stored as full text before it
// is looked for again, instead of waiting out the month above.
const FINDERS_UPDATED_AT = new Date("2026-12-02T00:00:00Z").getTime();
// Marks a source as looked up on the web with the current set of places.
const WEB_ASKED = "web2";
// Less text than this is not a readable paper (a scan, a cover sheet).
const MIN_PARAGRAPHS = 5;
const MIN_CHARACTERS = 1500;
// The catalogue's title has to appear at the start of the downloaded file.
const TITLE_SIMILARITY = 0.8;
const AT_ONCE = 3;

// Shown to the user on a citation whose source could not be read.
export const NO_OPEN_VERSION_EXPLANATION = "The source isn't openly available (it may be paywalled). Check it through the Cornell Library.";
export const FETCH_FAILED_EXPLANATION = "An open version of the source is listed, but we couldn't download or read it. Check it through the Cornell Library.";

export const CATALOGUE_UNREACHABLE_EXPLANATION = "We couldn't reach the services that list this source right now. Try checking again later, or check it through the Cornell Library.";

export interface FullTextSummary {
  stored: number;
  noOpenVersion: number;
  failed: number;
  fromCache: number;
}

export function sourceKeyOf(row: Pick<Source, "arxivId" | "doi" | "openalexId">): string | null {
  if (row.arxivId) return "arxiv:" + row.arxivId.toLowerCase();
  if (row.doi) return "doi:" + row.doi.toLowerCase();
  if (row.openalexId) return "openalex:" + row.openalexId;
  return null;
}

const arxivPdf = (arxivId: string) => `https://arxiv.org/pdf/${arxivId}`;

// The columns without the text itself, which is large.
const infoColumns = {
  sourceKey: sourceTextsTable.sourceKey,
  status: sourceTextsTable.status,
  problem: sourceTextsTable.problem,
  pageCount: sourceTextsTable.pageCount,
  paragraphCount: sourceTextsTable.paragraphCount,
  sentenceCount: sourceTextsTable.sentenceCount,
  fetchedFrom: sourceTextsTable.fetchedFrom,
  checkedAt: sourceTextsTable.checkedAt,
  kind: sourceTextsTable.kind,
};

const failed = (sourceKey: string | null, problem: string): FullTextInfo => ({
  status: "fetch_failed", sourceKey, problem, pageCount: null, paragraphCount: null, sentenceCount: null, fetchedFrom: null,
});

async function save(info: FullTextInfo, paragraphs: unknown[] | null) {
  if (!info.sourceKey) return;
  const values = {
    status: info.status,
    problem: info.problem,
    paragraphs: paragraphs as never,
    pageCount: info.pageCount,
    paragraphCount: info.paragraphCount,
    sentenceCount: info.sentenceCount,
    fetchedFrom: info.fetchedFrom,
    kind: info.kind ?? ("full_text" as const),
    checkedAt: new Date(),
  };
  await db.insert(sourceTextsTable).values({ sourceKey: info.sourceKey, ...values }).onConflictDoUpdate({ target: sourceTextsTable.sourceKey, set: values });
}

// Downloads and reads one source. Tries its links in order until one works.
async function fetchOne(row: Source, sourceKey: string, links: string[]): Promise<{ info: FullTextInfo; paragraphs: unknown[] | null }> {
  let problem = "refused";
  const title = row.title ? normalise(row.title) : "";
  for (const link of links.slice(0, MAX_LINKS_TRIED)) {
    try {
      const data = await downloadPdf(link, DOWNLOAD_TIMEOUT_MS, MAX_PDF_BYTES);
      const text = await extractSourceText(data);
      const characters = text.paragraphs.reduce((n, p) => n + p.sentences.reduce((m, s) => m + s.text.length, 0), 0);
      if (text.paragraphs.length < MIN_PARAGRAPHS || characters < MIN_CHARACTERS) {
        problem = "no_text";
        continue;
      }
      // Is this the paper we wanted? arXiv's own file for the cited arXiv id
      // needs no check; any other link could point at the wrong document.
      const ownArxivFile = !!row.arxivId && link === arxivPdf(row.arxivId);
      if (!ownArxivFile && title.length >= 12 && containedSimilarity(title, normalise(text.openingText)) < TITLE_SIMILARITY) {
        problem = "wrong_document";
        continue;
      }
      return {
        info: {
          status: "stored", sourceKey, problem: null, pageCount: text.pageCount, paragraphCount: text.paragraphs.length,
          sentenceCount: text.paragraphs.reduce((n, p) => n + p.sentences.length, 0), fetchedFrom: link,
        },
        paragraphs: text.paragraphs,
      };
    } catch (error) {
      if (error instanceof DownloadError) problem = error.problem;
      else if (error instanceof PdfTooLongError) problem = "too_long";
      else if (error instanceof PdfUnreadableError) problem = "unreadable";
      else problem = "unreadable";
    }
  }
  return { info: failed(sourceKey, problem), paragraphs: null };
}

// Writes reference.fullText for every found reference whose index is in
// `wanted` (the references that are actually cited in the body). foundKeys
// is the same map the trust step uses. Never throws for a single source.
export async function fetchSourceTexts(references: ParsedReference[], foundKeys: Map<number, string>, wanted: Set<number>): Promise<FullTextSummary> {
  const summary: FullTextSummary = { stored: 0, noOpenVersion: 0, failed: 0, fromCache: 0 };
  const targets = references.filter((r) => r.existenceStatus === "found" && wanted.has(r.index) && foundKeys.has(r.index));
  if (targets.length === 0) return summary;

  const lookupKeys = [...new Set(targets.map((r) => foundKeys.get(r.index)!))];
  const rows = new Map<string, Source>();
  for (const row of await db.select().from(sourcesTable).where(inArray(sourcesTable.lookupKey, lookupKeys))) rows.set(row.lookupKey, row);

  // One piece of work per source, however many references point at it.
  const bySourceKey = new Map<string, Source>();
  for (const row of rows.values()) {
    const key = sourceKeyOf(row);
    if (key && !bySourceKey.has(key)) bySourceKey.set(key, row);
  }

  // What is already stored, or was tried recently.
  const results = new Map<string, FullTextInfo>();
  const cached = new Set<string>();
  const now = Date.now();
  if (bySourceKey.size > 0) {
    for (const known of await db.select(infoColumns).from(sourceTextsTable).where(inArray(sourceTextsTable.sourceKey, [...bySourceKey.keys()]))) {
      const age = now - known.checkedAt.getTime();
      if (!(known.status === "stored" && known.kind === "full_text") && known.checkedAt.getTime() < FINDERS_UPDATED_AT) continue;
      // An abstract stands in for a full text that was not open: look again after a month.
      const fresh =
        known.status === "stored" ? known.kind === "full_text" || age < NO_OPEN_VERSION_RECHECK_MS
        : known.status === "no_open_version" ? age < NO_OPEN_VERSION_RECHECK_MS
        : age < FAILED_RECHECK_MS;
      if (!fresh) continue;
      const { checkedAt: _checkedAt, ...info } = known;
      results.set(known.sourceKey, info);
      cached.add(known.sourceKey);
    }
  }
  const todo = [...bySourceKey.entries()].filter(([key]) => !results.has(key));

  // Ask Semantic Scholar about all sources it has not been asked about, in one
  // batch request: it returns PDF links, its paper id and the abstract, which
  // are saved so no separate abstract request is needed later. Only used with
  // an API key (without one it refuses too often).
  const needS2 = hasKey("SEMANTIC_SCHOLAR_API_KEY")
    ? todo.map(([, row]) => row).filter((row) => (row.doi || row.arxivId) && !row.oaCheckedIn?.includes("semanticscholar"))
    : [];
  if (needS2.length > 0) {
    const idOf = (row: Source) => (row.doi ? "DOI:" + row.doi : "ARXIV:" + row.arxivId);
    try {
      const found = await semanticScholarBatch(needS2.map(idOf));
      for (const row of needS2) {
        const entry = found.get(idOf(row));
        row.oaPdfUrls = [...new Set([...(row.oaPdfUrls ?? []), ...(entry?.urls ?? [])])];
        row.oaCheckedIn = [...(row.oaCheckedIn ?? []), "semanticscholar"];
        row.s2PaperId = entry?.paperId ?? row.s2PaperId;
        row.s2Abstract = entry?.abstract ?? row.s2Abstract;
        await db
          .update(sourcesTable)
          .set({ oaPdfUrls: row.oaPdfUrls, oaCheckedIn: row.oaCheckedIn, s2PaperId: row.s2PaperId, s2Abstract: row.s2Abstract })
          .where(eq(sourcesTable.id, row.id));
      }
    } catch (error) {
      if (!(error instanceof LookupFailedError)) throw error;
      // Left as they are: those sources are reported as "could not ask" below.
    }
  }

  // No full text: keep the abstract instead, if a catalogue has one. The
  // original outcome stays if there is none or the catalogues cannot be asked.
  const abstractInstead = async (key: string, row: Source, outcome: FullTextInfo): Promise<FullTextInfo> => {
    try {
      const found = await findAbstract({ ...row, savedAbstract: row.s2Abstract, semanticScholarAsked: !!row.oaCheckedIn?.includes("semanticscholar") });
      if (!found) return outcome;
      const paragraphs = abstractParagraphs(found.text);
      const info: FullTextInfo = {
        status: "stored", sourceKey: key, problem: null, pageCount: 1, paragraphCount: 1, sentenceCount: paragraphs[0].sentences.length,
        fetchedFrom: "abstract from " + found.from, kind: "abstract",
      };
      await save(info, paragraphs);
      return info;
    } catch (error) {
      if (error instanceof LookupFailedError) return outcome;
      throw error;
    }
  };

  let next = 0;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      while (next < todo.length) {
        const [key, row] = todo[next++];
        try {
          const known = () => [...(row.arxivId ? [arxivPdf(row.arxivId)] : []), ...(row.oaPdfUrls ?? [])].filter((link, i, all) => all.indexOf(link) === i);
          let links = known();
          const askedBefore = row.oaCheckedIn ?? [];
          // "No open version" is only claimed when the catalogues really were asked.
          // If one could not be asked, the web lookup and the abstract still run,
          // but nothing is saved, so the source is tried again with the next draft.
          const allAsked = askedBefore.includes("openalex") && (!row.doi || askedBefore.includes("semanticscholar") || !hasKey("SEMANTIC_SCHOLAR_API_KEY"));
          // Nothing listed: look on the web. Also when the listed links fail below.
          const webLinks = async () => {
            if (askedBefore.includes(WEB_ASKED)) return false;
            try {
              const more = await webLookupLinks(row);
              row.oaCheckedIn = [...(row.oaCheckedIn ?? []), WEB_ASKED];
              row.oaPdfUrls = [...new Set([...(row.oaPdfUrls ?? []), ...more])];
              await db.update(sourcesTable).set({ oaPdfUrls: row.oaPdfUrls, oaCheckedIn: row.oaCheckedIn }).where(eq(sourcesTable.id, row.id));
              return true;
            } catch (error) {
              if (error instanceof LookupFailedError) return null;
              throw error;
            }
          };
          if (links.length === 0) {
            const asked = await webLinks();
            if (asked === null) {
              results.set(key, await abstractInstead(key, row, failed(key, "catalogue_unreachable")));
              continue;
            }
            links = known();
            if (links.length === 0 && !allAsked) {
              results.set(key, await abstractInstead(key, row, failed(key, "catalogue_unreachable")));
              continue;
            }
            if (links.length === 0) {
              const info: FullTextInfo = { status: "no_open_version", sourceKey: key, problem: null, pageCount: null, paragraphCount: null, sentenceCount: null, fetchedFrom: null };
              await save(info, null);
              results.set(key, await abstractInstead(key, row, info));
              continue;
            }
          }
          let result = await fetchOne(row, key, links);
          if (result.info.status !== "stored" && (await webLinks())) {
            const extra = known().filter((link) => !links.includes(link));
            if (extra.length > 0) result = await fetchOne(row, key, extra);
          }
          if (result.info.status === "stored") {
            await save(result.info, result.paragraphs);
            results.set(key, result.info);
          } else {
            await save(result.info, result.paragraphs);
            results.set(key, await abstractInstead(key, row, result.info));
          }
          continue;
        } catch {
          results.set(key, failed(key, "unreadable"));
        }
      }
    }),
  );

  for (const reference of targets) {
    const row = rows.get(foundKeys.get(reference.index)!);
    const key = row ? sourceKeyOf(row) : null;
    const info = key ? results.get(key) : undefined;
    // A found source with no identifier at all cannot be fetched.
    reference.fullText = info ?? failed(null, "no_identifier");
    const status: FullTextStatus = reference.fullText.status;
    if (status === "stored") summary.stored++;
    else if (status === "no_open_version") summary.noOpenVersion++;
    else summary.failed++;
    if (key && cached.has(key)) summary.fromCache++;
  }
  return summary;
}

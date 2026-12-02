import { createHash } from "node:crypto";
import { db, sourcesTable, type ExistenceStatus, type Source } from "@workspace/db";
import { inArray } from "drizzle-orm";
import type { ParsedReference } from "../extract/parseReferences";
import { arxivByIds, crossrefByDoi, crossrefSearch, doiIsRegistered, openAlexSearch, semanticScholarTitleMatch, type CatalogueRecord } from "./catalogues";
import { hasKey, LookupFailedError } from "./http";
import { landingPageAt } from "./landingPage";
import { webSearch } from "./webLookup";
import { guessTitle, referenceKind } from "./referenceKind";
import { containedSimilarity, normalise, similarity } from "./similarity";

// Step 3 of the check: does each reference exist? Asks free, open catalogues
// (Crossref, arXiv, OpenAlex) and remembers every answer in the sources
// table, so a paper is looked up once, whatever draft cites it.
//
// Nothing here is logged: search phrases are text from a draft.

// A title counts as the same when at least this similar (1 = identical).
export const TITLE_SIMILARITY = 0.9;
// A DOI or arXiv id that leads to a clearly different title is suspicious.
const ID_TITLE_SIMILARITY = 0.75;
// "Not found" and "ambiguous" answers are asked again after this long: a
// new paper can take a while to appear in the catalogues.
const RECHECK_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const AT_ONCE = 3;

interface Entry {
  status: ExistenceStatus;
  record: CatalogueRecord | null;
}

export interface ExistenceSummary {
  found: number;
  notFound: number;
  ambiguous: number;
  // References whose lookup did not work, left without a status.
  failed: number;
  // Answers taken from the sources table instead of asking a catalogue.
  fromCache: number;
  // For each found reference (by its index): the lookup key of the sources
  // row it was matched to.
  foundKeys: Map<number, string>;
}

const fingerprint = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 40);
const stripLabel = (raw: string) => raw.replace(/^\s*(\[[^\]]{1,24}\]|\d{1,3}[.)])\s*/, "");
const yearsIn = (text: string) => [...new Set([...text.matchAll(/(?<!\d)((?:19|20)\d{2})[a-z]?(?!\d)/g)].map((m) => Number(m[1])))];

function titleKey(reference: ParsedReference): string {
  // With a separated title: title + year + first author. Without: the whole entry.
  const basis = reference.title
    ? [normalise(reference.title), reference.year ?? "", normalise(reference.authors[0] ?? "")].join("|")
    : normalise(stripLabel(reference.raw));
  return "title:" + fingerprint(basis);
}

function toEntry(row: Source): Entry {
  if (row.status !== "found" && !row.title) return { status: row.status, record: null };
  return {
    status: row.status,
    record: {
      via: (row.foundVia as CatalogueRecord["via"]) ?? "crossref",
      title: row.title,
      titleVariants: [],
      authors: row.authors ?? [],
      year: row.year,
      venue: row.venue,
      doi: row.doi,
      arxivId: row.arxivId,
      openalexId: row.openalexId,
    },
  };
}

async function save(key: string, entry: Entry) {
  const r = entry.record;
  const values = {
    status: entry.status,
    doi: r?.doi ?? null,
    arxivId: r?.arxivId ?? null,
    openalexId: r?.openalexId ?? null,
    title: r?.title ?? null,
    authors: r?.authors ?? null,
    year: r?.year ?? null,
    venue: r?.venue ?? null,
    foundVia: r?.via ?? null,
    checkedAt: new Date(),
    ...(r?.s2PaperId ? { s2PaperId: r.s2PaperId } : {}),
  };
  await db.insert(sourcesTable).values({ lookupKey: key, ...values }).onConflictDoUpdate({ target: sourcesTable.lookupKey, set: values });
}

// How a catalogue record compares with a reference found by searching.
function judge(reference: ParsedReference, entryText: string, record: CatalogueRecord): "same" | "title_only" | "different" {
  const titles = [record.title, ...record.titleVariants].filter((t): t is string => !!t).map(normalise);
  const own = reference.title ? normalise(reference.title) : null;
  let best = 0;
  for (const title of titles) {
    if (own) best = Math.max(best, similarity(own, title));
    // No separated title: the record's title has to appear in the entry. Very
    // short titles are skipped, they would "appear" in many entries.
    else if (title.length >= 12 && title.split(" ").length >= 3) best = Math.max(best, containedSimilarity(title, entryText));
  }
  const years = reference.year ? [reference.year] : yearsIn(reference.raw);
  const yearFits = record.year !== null && years.some((y) => Math.abs(y - record.year!) <= 1);
  // At least one of the record's first authors is named in the entry.
  const words = ` ${entryText} `;
  const authorFits = record.authors.length > 0 && record.authors.slice(0, 3).some((a) => normalise(a) && words.includes(` ${normalise(a)} `));

  if (best < TITLE_SIMILARITY) {
    // The entry gives only the start of a longer title ("A decomposable
    // attention model" for "A decomposable attention model for ..."), by the
    // same authors in the same year: probably that paper, but not certain.
    const short = own ?? normalise(guessTitle(reference.raw) ?? "");
    const shortened = short.length >= 12 && titles.some((t) => t.startsWith(short + " "));
    return shortened && yearFits && authorFits ? "title_only" : "different";
  }
  return yearFits && (authorFits || record.authors.length === 0) ? "same" : "title_only";
}

// A record reached through a DOI or arXiv id: does its title belong to this entry?
function idTitleFits(reference: ParsedReference, entryText: string, record: CatalogueRecord): boolean {
  const titles = [record.title, ...record.titleVariants].filter((t): t is string => !!t).map(normalise).filter(Boolean);
  if (titles.length === 0) return true; // The catalogue gave no title to compare.
  const own = reference.title ? normalise(reference.title) : null;
  return titles.some((t) => (own ? similarity(own, t) : 0) >= ID_TITLE_SIMILARITY || containedSimilarity(t, entryText) >= ID_TITLE_SIMILARITY);
}

const WEB_DOIS = 4;
const WEB_PAGES_READ = 2;

async function recordsFromWeb(title: string, reference: ParsedReference): Promise<CatalogueRecord[]> {
  if (normalise(title).split(" ").length < 4) return [];
  const query = [`"${title.replace(/"/g, "")}"`, reference.authors[0], reference.year].filter(Boolean).join(" ");
  const urls = await webSearch(query);
  const dois: string[] = [];
  const add = (doi: string | null | undefined) => {
    const clean = doi?.replace(/[.,;)]+$/, "").toLowerCase();
    if (clean && !dois.includes(clean)) dois.push(clean);
  };
  const decoded = (url: string) => {
    try {
      return decodeURIComponent(url);
    } catch {
      return url;
    }
  };
  for (const url of urls) add(decoded(url).match(/10\.\d{4,9}\/[^\s?#&]+/)?.[0]);
  for (const url of urls.slice(0, WEB_PAGES_READ)) {
    if (dois.length >= WEB_DOIS) break;
    add((await landingPageAt(url, title))?.doi);
  }
  const records: CatalogueRecord[] = [];
  for (const doi of dois.slice(0, WEB_DOIS)) {
    const record = await crossrefByDoi(doi);
    if (record) records.push(record);
  }
  return records;
}

async function searchByTitle(reference: ParsedReference, entryText: string): Promise<Entry> {
  let titleOnly: CatalogueRecord | null = null;
  const consider = (records: CatalogueRecord[]): CatalogueRecord | null => {
    for (const record of records) {
      const verdict = judge(reference, entryText, record);
      if (verdict === "same") return record;
      if (verdict === "title_only") titleOnly ??= record;
    }
    return null;
  };

  const query = reference.title
    ? [reference.title, reference.authors[0], reference.year].filter(Boolean).join(" ")
    : stripLabel(reference.raw);
  const viaCrossref = consider(await crossrefSearch(query));
  if (viaCrossref) return { status: "found", record: viaCrossref };

  const title = reference.title ?? guessTitle(reference.raw);
  if (title) {
    const years = reference.year ? [reference.year] : yearsIn(reference.raw);
    const viaOpenAlex = consider(await openAlexSearch(title, years.length === 1 ? years[0] : null));
    if (viaOpenAlex) return { status: "found", record: viaOpenAlex };
  }
  // Semantic Scholar's title match (only with its API key). Its answer is judged
  // exactly like the others (title, year, authors). If it names a DOI, that DOI
  // is looked up in Crossref and the Crossref record is preferred.
  if (title && hasKey("SEMANTIC_SCHOLAR_API_KEY")) {
    const match = await semanticScholarTitleMatch(title);
    if (match) {
      const viaCrossref = match.doi ? await crossrefByDoi(match.doi) : null;
      const checked = consider([...(viaCrossref ? [{ ...viaCrossref, s2PaperId: match.s2PaperId }] : []), match]);
      if (checked) return { status: "found", record: checked };
    }
  }
  // Last resort, only with a web search key: search the web for the title and
  // take the DOIs that the result pages carry (in their address or their
  // citation_doi tag). Each DOI is then looked up in Crossref and judged
  // exactly like a catalogue answer, so the web search never decides on its
  // own that a reference exists. This rescues references whose details are
  // wrong (another first author, the wrong journal name).
  if (title && hasKey("BRAVE_SEARCH_API_KEY")) {
    const viaWeb = consider(await recordsFromWeb(title, reference));
    if (viaWeb) return { status: "found", record: viaWeb };
  }
  // Same title but another year or other authors: cannot tell.
  return titleOnly ? { status: "ambiguous", record: titleOnly } : { status: "not_found", record: null };
}

// Checks every reference and writes the result onto it. Never throws for a
// single reference: one that cannot be looked up is left without a status.
export async function checkReferencesExist(references: ParsedReference[]): Promise<ExistenceSummary> {
  const summary: ExistenceSummary = { found: 0, notFound: 0, ambiguous: 0, failed: 0, fromCache: 0, foundKeys: new Map() };
  for (const r of references) r.kind = referenceKind(r.raw, r.venue, !!(r.doi || r.arxivId));

  // What we already know.
  const keys = new Set<string>();
  for (const r of references) {
    if (r.doi) keys.add("doi:" + r.doi);
    if (r.arxivId) keys.add("arxiv:" + r.arxivId);
    keys.add(titleKey(r));
  }
  const known = new Map<string, Promise<Entry>>();
  const fresh = Date.now() - RECHECK_AFTER_MS;
  const keyList = [...keys];
  for (let start = 0; start < keyList.length; start += 500) {
    const rows = await db.select().from(sourcesTable).where(inArray(sourcesTable.lookupKey, keyList.slice(start, start + 500)));
    for (const row of rows) {
      if (row.status === "found" || row.checkedAt.getTime() > fresh) known.set(row.lookupKey, Promise.resolve(toEntry(row)));
    }
  }
  const cached = new Set(known.keys());

  // One answer per key: taken from the table, or asked once and then saved.
  // Two references to the same paper share the same request.
  const answer = (key: string, ask: () => Promise<Entry>): Promise<Entry> => {
    let pending = known.get(key);
    if (!pending) {
      pending = ask().then(async (entry) => {
        await save(key, entry);
        return entry;
      });
      known.set(key, pending);
      // A failed lookup is not remembered, so it is tried again next time.
      pending.catch(() => known.delete(key));
    }
    return pending;
  };

  // All unknown arXiv ids in one go: arXiv wants few, well-spaced requests.
  const arxivIds = [...new Set(references.map((r) => r.arxivId).filter((id): id is string => !!id && !known.has("arxiv:" + id)))];
  if (arxivIds.length > 0) {
    const batch = arxivByIds(arxivIds);
    batch.catch(() => undefined);
    for (const id of arxivIds) {
      void answer("arxiv:" + id, async () => {
        const record = (await batch).get(id) ?? null;
        return record ? { status: "found", record } : { status: "not_found", record: null };
      }).catch(() => undefined);
    }
  }

  const checkOne = async (reference: ParsedReference) => {
    const entryText = normalise(reference.raw);
    let failed = false;
    let usedCacheOnly = true;
    let ambiguous: CatalogueRecord | null = null;
    let idGone = false;

    const attempt = async (key: string, ask: () => Promise<Entry>): Promise<CatalogueRecord | null> => {
      if (!cached.has(key)) usedCacheOnly = false;
      try {
        const entry = await answer(key, ask);
        if (entry.status === "ambiguous") ambiguous ??= entry.record;
        if (entry.status === "not_found" && (key.startsWith("doi:") || key.startsWith("arxiv:"))) idGone = true;
        return entry.status === "found" ? entry.record : null;
      } catch (error) {
        if (!(error instanceof LookupFailedError)) throw error;
        failed = true;
        return null;
      }
    };
    const accept = (record: CatalogueRecord, key: string) => {
      summary.foundKeys.set(reference.index, key);
      reference.existenceStatus = "found";
      reference.doi ??= record.doi;
      reference.arxivId ??= record.arxivId;
      reference.openalexId = record.openalexId;
      reference.matchedTitle = record.title;
      reference.foundVia = record.via;
      summary.found++;
      if (usedCacheOnly) summary.fromCache++;
    };

    try {
      const byId: [string, () => Promise<Entry>][] = [];
      if (reference.doi) {
        const doi = reference.doi;
        byId.push([
          "doi:" + doi,
          async () => {
            const record = await crossrefByDoi(doi);
            if (record) return { status: "found", record };
            if (await doiIsRegistered(doi)) {
              return { status: "found", record: { via: "doi.org", title: null, titleVariants: [], authors: [], year: null, venue: null, doi, arxivId: null, openalexId: null } };
            }
            return { status: "not_found", record: null };
          },
        ]);
      }
      // Already asked above, in the batch.
      if (reference.arxivId) byId.push(["arxiv:" + reference.arxivId, () => Promise.reject(new LookupFailedError("arxiv"))]);

      for (const [key, ask] of byId) {
        const record = await attempt(key, ask);
        if (!record) continue;
        if (idTitleFits(reference, entryText, record)) return accept(record, key);
        // The id exists but belongs to a work with another title.
        ambiguous ??= record;
      }

      const record = await attempt(titleKey(reference), () => searchByTitle(reference, entryText));
      if (record) return accept(record, titleKey(reference));

      if (ambiguous) {
        reference.existenceStatus = "ambiguous";
        reference.matchedTitle = (ambiguous as CatalogueRecord).title;
        reference.foundVia = (ambiguous as CatalogueRecord).via;
        summary.ambiguous++;
      } else if (failed) {
        // A catalogue could not be asked, so "not found" would be unfair.
        summary.failed++;
        return;
      } else {
        reference.existenceStatus = "not_found";
        reference.idDoesNotExist = idGone;
        summary.notFound++;
      }
      if (usedCacheOnly) summary.fromCache++;
    } catch {
      reference.existenceStatus = null;
      summary.failed++;
    }
  };

  let next = 0;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      while (next < references.length) await checkOne(references[next++]);
    }),
  );
  return summary;
}

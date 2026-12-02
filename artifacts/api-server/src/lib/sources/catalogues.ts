import { CONTACT_EMAIL } from "../contact";
import { LookupFailedError, politeGet } from "./http";

// One paper as a catalogue describes it.
export interface CatalogueRecord {
  via: "crossref" | "arxiv" | "openalex" | "doi.org" | "semanticscholar";
  title: string | null;
  // Other ways the title may be written, such as "title: subtitle".
  titleVariants: string[];
  // Family names, in order.
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxivId: string | null;
  openalexId: string | null;
  // Set when Semantic Scholar knows the work.
  s2PaperId?: string | null;
}

function parseJson(body: string): any {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

const arxivIdFromDoi = (doi: string | null) => doi?.match(/^10\.48550\/arxiv\.(.+)$/i)?.[1] ?? null;
const lastWord = (name: string) => name.trim().split(/\s+/).pop() ?? "";

// ---------------------------------------------------------------------------
// Crossref

const CROSSREF = "https://api.crossref.org/works";
const CROSSREF_FIELDS = "DOI,title,subtitle,author,issued,container-title,type";

function fromCrossref(item: any): CatalogueRecord | null {
  if (!item || typeof item.DOI !== "string") return null;
  const title: string | null = item.title?.[0] ?? null;
  const subtitle: string | null = item.subtitle?.[0] || null;
  const doi = item.DOI.toLowerCase();
  return {
    via: "crossref",
    title,
    titleVariants: title && subtitle ? [`${title}: ${subtitle}`] : [],
    authors: (item.author ?? []).map((a: any) => a.family ?? a.name ?? "").filter(Boolean),
    year: item.issued?.["date-parts"]?.[0]?.[0] ?? null,
    venue: item["container-title"]?.[0] ?? null,
    doi,
    arxivId: arxivIdFromDoi(doi),
    openalexId: null,
  };
}

// Null means Crossref answered and does not know this DOI.
export async function crossrefByDoi(doi: string): Promise<CatalogueRecord | null> {
  const answer = await politeGet("crossref", `${CROSSREF}/${encodeURIComponent(doi)}?mailto=${encodeURIComponent(CONTACT_EMAIL)}`);
  if (answer.status !== 200) return null;
  return fromCrossref(parseJson(answer.body)?.message);
}

// Crossref's search made for whole reference strings.
export async function crossrefSearch(query: string): Promise<CatalogueRecord[]> {
  const params = new URLSearchParams({ "query.bibliographic": query.slice(0, 600), rows: "5", select: CROSSREF_FIELDS, mailto: CONTACT_EMAIL });
  const answer = await politeGet("crossref", `${CROSSREF}?${params}`);
  if (answer.status !== 200) return [];
  const items: any[] = parseJson(answer.body)?.message?.items ?? [];
  return items.map(fromCrossref).filter((r): r is CatalogueRecord => r !== null);
}

// ---------------------------------------------------------------------------
// OpenAlex

export async function openAlexSearch(title: string, year: number | null): Promise<CatalogueRecord[]> {
  const params = new URLSearchParams({
    // Commas and colons have a special meaning in OpenAlex searches.
    search: title.replace(/[,:|]/g, " ").slice(0, 300),
    "per-page": "5",
    select: "id,doi,title,publication_year,authorships,primary_location",
    mailto: CONTACT_EMAIL,
  });
  if (year) params.set("filter", `publication_year:${year - 1}-${year + 1}`);
  // Optional. A free OpenAlex key raises the daily allowance.
  const key = process.env.OPENALEX_API_KEY?.trim();
  if (key) params.set("api_key", key);
  const answer = await politeGet("openalex", `https://api.openalex.org/works?${params}`);
  if (answer.status !== 200) return [];
  const results: any[] = parseJson(answer.body)?.results ?? [];
  return results
    .filter((w) => typeof w?.id === "string")
    .map((w) => {
      const doi: string | null = typeof w.doi === "string" ? w.doi.replace(/^https?:\/\/doi\.org\//i, "").toLowerCase() : null;
      return {
        via: "openalex" as const,
        title: w.title ?? null,
        titleVariants: [],
        authors: (w.authorships ?? []).map((a: any) => lastWord(a?.author?.display_name ?? "")).filter(Boolean),
        year: w.publication_year ?? null,
        venue: w.primary_location?.source?.display_name ?? null,
        doi: arxivIdFromDoi(doi) ? null : doi,
        arxivId: arxivIdFromDoi(doi),
        openalexId: w.id.replace(/^https?:\/\/openalex\.org\//i, ""),
      };
    });
}

// ---------------------------------------------------------------------------
// arXiv

const ARXIV_ID = /^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?\/\d{7})$/;
const unescapeXml = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

async function arxivRequest(ids: string[]): Promise<Map<string, CatalogueRecord> | null> {
  const answer = await politeGet("arxiv", `https://export.arxiv.org/api/query?id_list=${ids.map(encodeURIComponent).join(",")}&max_results=${ids.length}`);
  if (answer.status !== 200) return null;
  const found = new Map<string, CatalogueRecord>();
  for (const entry of answer.body.split("<entry>").slice(1)) {
    const id = entry.match(/<id>https?:\/\/arxiv\.org\/abs\/([^<]+?)(?:v\d+)?<\/id>/)?.[1];
    const title = entry.match(/<title>([\s\S]*?)<\/title>/)?.[1];
    if (!id || !title) continue;
    const doi = entry.match(/<arxiv:doi[^>]*>([^<]+)<\/arxiv:doi>/)?.[1]?.trim().toLowerCase() ?? null;
    found.set(id, {
      via: "arxiv",
      title: unescapeXml(title),
      titleVariants: [],
      authors: [...entry.matchAll(/<name>([^<]+)<\/name>/g)].map((m) => lastWord(unescapeXml(m[1]))),
      year: Number(entry.match(/<published>(\d{4})/)?.[1]) || null,
      venue: "arXiv",
      doi,
      arxivId: id,
      openalexId: null,
    });
  }
  return found;
}

// Looks up many arXiv ids in as few requests as possible (arXiv asks for one
// request every 3 seconds). An id missing from the result does not exist.
export async function arxivByIds(ids: string[]): Promise<Map<string, CatalogueRecord | null>> {
  const result = new Map<string, CatalogueRecord | null>();
  const valid = [...new Set(ids)].filter((id) => {
    if (ARXIV_ID.test(id)) return true;
    result.set(id, null);
    return false;
  });
  for (let start = 0; start < valid.length; start += 40) {
    const chunk = valid.slice(start, start + 40);
    const found = await arxivRequest(chunk);
    if (found) {
      for (const id of chunk) result.set(id, found.get(id) ?? null);
      continue;
    }
    // arXiv rejects a whole request for one id it dislikes: ask one by one.
    for (const id of chunk) result.set(id, (await arxivRequest([id]))?.get(id) ?? null);
  }
  return result;
}

// ---------------------------------------------------------------------------
// doi.org: knows every DOI, including the ones Crossref does not issue
// (datasets, software, some publishers). It says only whether the DOI exists.

export async function doiIsRegistered(doi: string): Promise<boolean> {
  const answer = await politeGet("doi.org", `https://doi.org/api/handles/${encodeURIComponent(doi)}?type=URL`);
  return answer.status === 200 && parseJson(answer.body)?.responseCode === 1;
}

// ---------------------------------------------------------------------------
// Trust signals: what Crossref and OpenAlex report about a work they know.

export interface CrossrefNotice {
  type: string;
  label: string;
  doi: string | null;
  date: string | null;
  // "publisher" or "retraction-watch".
  source: string;
}

export interface CrossrefTrust {
  type: string | null;
  publisher: string | null;
  // All container titles: a conference paper in a book series has two.
  containers: string[];
  // Notices that point to this DOI ("updated-by"). Crossref includes the
  // Retraction Watch data here.
  notices: CrossrefNotice[];
}

function crossrefTrust(item: any): CrossrefTrust {
  const notices: CrossrefNotice[] = (Array.isArray(item["updated-by"]) ? item["updated-by"] : []).map((u: any) => {
    const parts: number[] | undefined = u?.updated?.["date-parts"]?.[0];
    const type = String(u?.type ?? "notice").toLowerCase();
    return {
      type,
      label: typeof u?.label === "string" && u.label ? u.label : type.replace(/_/g, " "),
      doi: typeof u?.DOI === "string" ? u.DOI.toLowerCase() : null,
      date: parts?.[0] ? [parts[0], parts[1] ?? 1, parts[2] ?? 1].map((n, i) => String(n).padStart(i === 0 ? 4 : 2, "0")).join("-") : null,
      source: typeof u?.source === "string" ? u.source : "publisher",
    };
  });
  return {
    type: typeof item.type === "string" ? item.type : null,
    publisher: typeof item.publisher === "string" ? item.publisher : null,
    containers: (item["container-title"] ?? []).filter((c: unknown): c is string => typeof c === "string" && !!c),
    notices,
  };
}

const CROSSREF_TRUST_FIELDS = "DOI,type,publisher,container-title,updated-by";

// Several DOIs per request. A DOI missing from the result is one Crossref
// does not know (null). Throws LookupFailedError when Crossref cannot be asked.
export async function crossrefTrustByDois(dois: string[]): Promise<Map<string, CrossrefTrust | null>> {
  const result = new Map<string, CrossrefTrust | null>();
  const unique = [...new Set(dois.map((d) => d.toLowerCase()))];
  // A comma separates filters, so a DOI with a comma is asked for by itself.
  const single = unique.filter((d) => d.includes(","));
  const batchable = unique.filter((d) => !d.includes(","));
  for (let start = 0; start < batchable.length; start += 20) {
    const chunk = batchable.slice(start, start + 20);
    const params = new URLSearchParams({ filter: chunk.map((d) => "doi:" + d).join(","), rows: String(chunk.length), select: CROSSREF_TRUST_FIELDS, mailto: CONTACT_EMAIL });
    const answer = await politeGet("crossref", `${CROSSREF}?${params}`);
    if (answer.status !== 200) {
      // Crossref refused the whole group (for example one odd DOI): ask one by one.
      single.push(...chunk);
      continue;
    }
    for (const doi of chunk) result.set(doi, null);
    for (const item of (parseJson(answer.body)?.message?.items ?? []) as any[]) {
      if (typeof item?.DOI === "string") result.set(item.DOI.toLowerCase(), crossrefTrust(item));
    }
  }
  for (const doi of single) {
    const answer = await politeGet("crossref", `${CROSSREF}/${encodeURIComponent(doi)}?mailto=${encodeURIComponent(CONTACT_EMAIL)}`);
    const item = answer.status === 200 ? parseJson(answer.body)?.message : null;
    result.set(doi, item ? crossrefTrust(item) : null);
  }
  return result;
}

export interface OpenAlexTrust {
  openalexId: string;
  isRetracted: boolean;
  type: string | null;
  citedByCount: number | null;
  // Where OpenAlex says the work mainly lives.
  sourceName: string | null;
  sourceType: string | null;
  sourceOrganisation: string | null;
  // A journal or conference the work also appears in, when the main place is
  // a repository such as arXiv.
  publishedIn: { name: string | null; type: string; organisation: string | null } | null;
  // Links to open-access PDFs that OpenAlex lists, best first.
  oaPdfUrls: string[];
}

// One work, by OpenAlex id or DOI. Null: OpenAlex does not know it. Looking
// up a single work does not use up the daily search allowance.
export async function openAlexWork(id: { openalexId?: string | null; doi?: string | null }): Promise<OpenAlexTrust | null> {
  const which = id.openalexId ? encodeURIComponent(id.openalexId) : id.doi ? "https://doi.org/" + encodeURIComponent(id.doi).replace(/%2F/gi, "/") : null;
  if (!which) return null;
  const params = new URLSearchParams({ select: "id,type,is_retracted,cited_by_count,primary_location,locations,open_access,best_oa_location", mailto: CONTACT_EMAIL });
  const key = process.env.OPENALEX_API_KEY?.trim();
  if (key) params.set("api_key", key);
  const answer = await politeGet("openalex", `https://api.openalex.org/works/${which}?${params}`);
  if (answer.status !== 200) return null;
  const w = parseJson(answer.body);
  if (typeof w?.id !== "string") return null;
  const main = w.primary_location?.source ?? null;
  const published = (Array.isArray(w.locations) ? w.locations : [])
    .map((l: any) => l?.source)
    .find((s: any) => s && (s.type === "journal" || s.type === "conference"));
  // Only links OpenAlex marks as open access, and only direct PDF links.
  const oaPdfUrls: string[] = [];
  if (w.open_access?.is_oa === true) {
    for (const location of [w.best_oa_location, ...(Array.isArray(w.locations) ? w.locations : [])]) {
      if (location?.is_oa === true && typeof location.pdf_url === "string" && !oaPdfUrls.includes(location.pdf_url)) oaPdfUrls.push(location.pdf_url);
    }
  }
  return {
    oaPdfUrls,
    openalexId: w.id.replace(/^https?:\/\/openalex\.org\//i, ""),
    isRetracted: w.is_retracted === true,
    type: typeof w.type === "string" ? w.type : null,
    citedByCount: typeof w.cited_by_count === "number" ? w.cited_by_count : null,
    sourceName: main?.display_name ?? null,
    sourceType: main?.type ?? null,
    sourceOrganisation: main?.host_organization_name ?? null,
    publishedIn: published ? { name: published.display_name ?? null, type: published.type, organisation: published.host_organization_name ?? null } : null,
  };
}

// ---------------------------------------------------------------------------
// Semantic Scholar: open-access PDF links, for works OpenAlex has no link for.

export interface SemanticScholarEntry {
  urls: string[];
  paperId: string | null;
  abstract: string | null;
}

// Asks about many works in one request (up to 100 ids; the request carries
// the API key). ids are "DOI:<doi>" or "ARXIV:<id>". Returns, per id, the PDF
// links Semantic Scholar lists (possibly none), its paper id and the abstract.
export async function semanticScholarBatch(ids: string[]): Promise<Map<string, SemanticScholarEntry>> {
  const result = new Map<string, SemanticScholarEntry>();
  for (let start = 0; start < ids.length; start += 100) {
    const chunk = ids.slice(start, start + 100);
    const answer = await politeGet("semanticscholar", "https://api.semanticscholar.org/graph/v1/paper/batch?fields=paperId,title,abstract,openAccessPdf,externalIds", { ids: chunk });
    if (answer.status !== 200) throw new LookupFailedError("semanticscholar");
    const papers = parseJson(answer.body);
    if (!Array.isArray(papers)) throw new LookupFailedError("semanticscholar");
    chunk.forEach((id, i) => {
      const urls: string[] = [];
      const paper = papers[i];
      if (typeof paper?.openAccessPdf?.url === "string" && paper.openAccessPdf.url) urls.push(paper.openAccessPdf.url);
      // Semantic Scholar knows the arXiv version of this work.
      const arxiv = paper?.externalIds?.ArXiv;
      if (typeof arxiv === "string" && ARXIV_ID.test(arxiv)) urls.push(`https://arxiv.org/pdf/${arxiv}`);
      result.set(id, {
        urls: [...new Set(urls)],
        paperId: typeof paper?.paperId === "string" ? paper.paperId : null,
        abstract: typeof paper?.abstract === "string" && paper.abstract.trim() ? paper.abstract.replace(/\s+/g, " ").trim() : null,
      });
    });
  }
  return result;
}

// Semantic Scholar's title search: the single best match, or null.
export async function semanticScholarTitleMatch(title: string): Promise<CatalogueRecord | null> {
  const params = new URLSearchParams({ query: title.slice(0, 300), fields: "paperId,title,year,authors,externalIds,venue" });
  const answer = await politeGet("semanticscholar", `https://api.semanticscholar.org/graph/v1/paper/search/match?${params}`);
  if (answer.status === 404) return null;
  if (answer.status !== 200) throw new LookupFailedError("semanticscholar");
  const paper = parseJson(answer.body)?.data?.[0];
  if (!paper || typeof paper.title !== "string") return null;
  const doi = typeof paper.externalIds?.DOI === "string" ? paper.externalIds.DOI.toLowerCase() : null;
  const arxiv = typeof paper.externalIds?.ArXiv === "string" && ARXIV_ID.test(paper.externalIds.ArXiv) ? paper.externalIds.ArXiv : null;
  return {
    via: "semanticscholar",
    title: paper.title,
    titleVariants: [],
    authors: (Array.isArray(paper.authors) ? paper.authors : [])
      .map((a: any) => (typeof a?.name === "string" ? a.name.trim().split(/\s+/).slice(-1)[0] : ""))
      .filter(Boolean),
    year: typeof paper.year === "number" ? paper.year : null,
    venue: typeof paper.venue === "string" && paper.venue ? paper.venue : null,
    doi,
    arxivId: arxiv,
    openalexId: null,
    s2PaperId: typeof paper.paperId === "string" ? paper.paperId : null,
  };
}

import { CONTACT_EMAIL } from "../contact";
import { politeGet } from "./http";

// One paper as a catalogue describes it.
export interface CatalogueRecord {
  via: "crossref" | "arxiv" | "openalex" | "doi.org";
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

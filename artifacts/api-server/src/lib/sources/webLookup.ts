import { CONTACT_EMAIL } from "../contact";
import { hasKey, LookupFailedError, politeGet, publicAddress } from "./http";
import { landingPageAt, landingPageForDoi } from "./landingPage";
import { normalise, similarity } from "./similarity";

// The web lookup of step 5: when OpenAlex and Semantic Scholar list no open
// PDF of a cited source (or their links did not work), look for an open copy
// in more places. Tried in order, cheapest and most reliable first:
//
//  1. Unpaywall, by DOI: open copies in repositories and on publisher sites.
//  2. Europe PMC, by DOI: open full text of biomedical papers.
//  3. ACL Anthology: every ACL paper (DOI 10.18653/v1/...) has an open PDF
//     at a fixed address. No request is needed to build the link.
//  4. arXiv, by title: a preprint copy of a paper that was cited under its
//     journal or conference version. Accepted only if the title matches.
//  5. HAL (the French open archive), by DOI or title, through its official
//     API. Its web pages are behind bot protection; the API is the way in.
//  6. CORE, by DOI or title: open copies held by university repositories
//     worldwide. Works without a key; CORE_API_KEY makes it faster.
//  7. The paper's landing page (where its DOI leads): the citation_pdf_url
//     tag that publishers and repositories publish for Google Scholar.
//  8. A web search for the title (only with BRAVE_SEARCH_API_KEY), for
//     author copies, preprint servers and course pages that no catalogue
//     lists. Shadow libraries and upload sites are never used.
//
// Every link found here is still checked after download: it must be a PDF
// and the paper's title must appear at its start (fullText.ts), so a wrong
// link costs a download, never a wrong passage.
//
// Requests carry reference titles: nothing about them is ever logged.

const TITLE_MATCH = 0.9;
// A web search costs a request from a small monthly allowance, and each page
// read takes time: keep both small.
const WEB_RESULTS = 10;
const WEB_PAGES_READ = 3;

// Sites that host copies without the right to share them, or that hide files
// behind sign-in. Never used, whatever a search returns.
const NEVER_USE = /(^|\.)(sci-hub\.[a-z.]+|libgen\.[a-z.]+|library\.lol|z-lib(rary)?\.[a-z.]+|annas-archive\.[a-z.]+|scribd\.com|coursehero\.com|studocu\.com|dokumen\.pub|pdfcoffee\.com|vdoc\.pub|epdf\.pub|researchgate\.net|academia\.edu)$/i;

function parseJson(body: string): any {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

const isLink = (value: unknown): value is string => typeof value === "string" && /^https?:\/\//i.test(value);
const allowedSite = (url: string) => {
  const address = publicAddress(url);
  return !!address && !NEVER_USE.test(address.hostname);
};
const titleFits = (found: unknown, wanted: string) => typeof found === "string" && similarity(normalise(found), normalise(wanted)) >= TITLE_MATCH;

async function unpaywallLinks(doi: string): Promise<string[]> {
  const answer = await politeGet("unpaywall", `https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(CONTACT_EMAIL)}`);
  // 404: Unpaywall does not know this DOI. That is an answer, not a failure.
  if (answer.status === 404) return [];
  if (answer.status !== 200) throw new LookupFailedError("unpaywall");
  const work = parseJson(answer.body);
  if (!work) throw new LookupFailedError("unpaywall");
  const places = [work.best_oa_location, ...(Array.isArray(work.oa_locations) ? work.oa_locations : [])];
  const links: string[] = [];
  for (const place of places) if (isLink(place?.url_for_pdf) && !links.includes(place.url_for_pdf)) links.push(place.url_for_pdf);
  return links;
}

async function europePmcLinks(doi: string): Promise<string[]> {
  const query = encodeURIComponent(`DOI:"${doi}"`);
  const answer = await politeGet("europepmc", `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${query}&format=json&resultType=core&pageSize=1`);
  if (answer.status !== 200) throw new LookupFailedError("europepmc");
  const body = parseJson(answer.body);
  const hit = body?.resultList?.result?.[0];
  const entries = hit?.fullTextUrlList?.fullTextUrl;
  if (!Array.isArray(entries)) return [];
  return entries
    .filter((e: any) => e?.documentStyle === "pdf" && e?.availability === "Open access" && isLink(e?.url))
    .map((e: any) => e.url as string);
}

function aclAnthologyLink(doi: string): string | null {
  const id = doi.match(/^10\.18653\/v1\/(.+)$/i)?.[1];
  if (!id || !/^[\w.\-]+$/.test(id)) return null;
  // Old ids such as N19-1423 are capital letters; new ones (2020.acl-main.1) are lower case.
  return `https://aclanthology.org/${/^[a-z]\d\d-\d+$/i.test(id) ? id.toUpperCase() : id}.pdf`;
}

async function arxivLinkByTitle(title: string): Promise<string[]> {
  const words = normalise(title).split(" ").filter(Boolean);
  if (words.length < 3) return [];
  const query = encodeURIComponent(`ti:"${words.join(" ")}"`);
  const answer = await politeGet("arxiv", `https://export.arxiv.org/api/query?search_query=${query}&max_results=3`);
  if (answer.status !== 200) throw new LookupFailedError("arxiv");
  for (const entry of answer.body.split("<entry>").slice(1)) {
    const id = entry.match(/<id>https?:\/\/arxiv\.org\/abs\/([^<]+?)(?:v\d+)?<\/id>/)?.[1];
    const found = entry.match(/<title>([\s\S]*?)<\/title>/)?.[1]?.replace(/\s+/g, " ").trim();
    if (id && found && similarity(normalise(found), normalise(title)) >= TITLE_MATCH) return [`https://arxiv.org/pdf/${id}`];
  }
  return [];
}

// HAL search API. fileMain_s is the main PDF of a record that has a file.
export async function halLinks(doi: string | null, title: string | null): Promise<string[]> {
  const words = title ? normalise(title).split(" ").filter(Boolean) : [];
  const query = doi ? `doiId_s:"${doi.replace(/"/g, "")}"` : words.length >= 3 ? `title_t:"${words.join(" ")}"` : null;
  if (!query) return [];
  const params = new URLSearchParams({ q: query, fl: "fileMain_s,title_s", rows: "3", wt: "json" });
  const answer = await politeGet("hal", `https://api.archives-ouvertes.fr/search/?${params}`);
  if (answer.status !== 200) throw new LookupFailedError("hal");
  const docs: any[] = parseJson(answer.body)?.response?.docs ?? [];
  const links: string[] = [];
  for (const doc of docs) {
    if (!isLink(doc?.fileMain_s)) continue;
    // A DOI match is enough; a title search must name the same title.
    const titles: unknown[] = Array.isArray(doc.title_s) ? doc.title_s : [doc.title_s];
    if (doi || (title && titles.some((t) => titleFits(t, title)))) links.push(doc.fileMain_s);
  }
  return [...new Set(links)];
}

// CORE search API (v3). downloadUrl is CORE's own cached copy of the PDF;
// sourceFulltextUrls are the repositories it came from.
export async function coreLinks(doi: string | null, title: string | null): Promise<string[]> {
  const words = title ? normalise(title).split(" ").filter(Boolean) : [];
  const query = doi ? `doi:"${doi.replace(/"/g, "")}"` : words.length >= 3 ? `title:"${words.join(" ")}"` : null;
  if (!query) return [];
  const params = new URLSearchParams({ q: query, limit: "3" });
  const answer = await politeGet("core", `https://api.core.ac.uk/v3/search/works?${params}`);
  if (answer.status === 401 || answer.status === 403) return []; // Key wrong or refused: treated as "not used".
  if (answer.status !== 200) throw new LookupFailedError("core");
  const results: any[] = parseJson(answer.body)?.results ?? [];
  const links: string[] = [];
  for (const work of results) {
    if (!doi && !(title && titleFits(work?.title, title))) continue;
    if (isLink(work?.downloadUrl)) links.push(work.downloadUrl);
    for (const url of Array.isArray(work?.sourceFulltextUrls) ? work.sourceFulltextUrls : []) if (isLink(url)) links.push(url);
  }
  return [...new Set(links)];
}

// Brave web search. Returns result addresses, best first.
export async function webSearch(query: string): Promise<string[]> {
  if (!hasKey("BRAVE_SEARCH_API_KEY")) return [];
  const params = new URLSearchParams({ q: query.slice(0, 380), count: String(WEB_RESULTS), safesearch: "strict" });
  const answer = await politeGet("websearch", `https://api.search.brave.com/res/v1/web/search?${params}`);
  if (answer.status === 401 || answer.status === 403 || answer.status === 422) return [];
  if (answer.status !== 200) throw new LookupFailedError("websearch");
  const results: any[] = parseJson(answer.body)?.web?.results ?? [];
  return results.map((r) => r?.url).filter((url): url is string => isLink(url) && allowedSite(url));
}

// Searches the web for the title and keeps what could be the paper: direct
// PDF links as they are, and the PDF links named by a few result pages.
async function webSearchLinks(title: string): Promise<string[]> {
  const words = normalise(title).split(" ").filter(Boolean);
  if (words.length < 4) return []; // Short titles find too many other things.
  const results = await webSearch(`"${title.replace(/"/g, "")}" pdf`);
  const looksLikePdf = (url: string) => /\.pdf($|[?#])|\/pdf\/|\/download\b|\/document$|\/bitstream\//i.test(url);
  const links = results.filter(looksLikePdf);
  for (const url of results.filter((u) => !looksLikePdf(u)).slice(0, WEB_PAGES_READ)) {
    const page = await landingPageAt(url, title);
    if (page) links.push(...page.pdfUrls.filter(allowedSite));
  }
  return [...new Set(links)];
}

// Open-copy links for one source, from the places above. Throws
// LookupFailedError only if a service could not be asked and nothing was
// found anywhere else (so "nothing found" is only claimed when all answered).
export async function webLookupLinks(source: { doi: string | null; title: string | null; arxivId: string | null }): Promise<string[]> {
  const links: string[] = [];
  let couldNotAsk: LookupFailedError | null = null;
  const attempt = async (task: () => Promise<string[]>) => {
    try {
      links.push(...(await task()));
    } catch (error) {
      if (!(error instanceof LookupFailedError)) throw error;
      couldNotAsk = error;
    }
  };

  if (source.doi) {
    const acl = aclAnthologyLink(source.doi);
    if (acl) links.push(acl);
    await attempt(() => unpaywallLinks(source.doi!));
    await attempt(() => europePmcLinks(source.doi!));
  }
  if (!source.arxivId && source.title) await attempt(() => arxivLinkByTitle(source.title!));
  await attempt(() => halLinks(source.doi, source.title));
  await attempt(() => coreLinks(source.doi, source.title));
  if (source.doi) {
    const doi = source.doi;
    await attempt(async () => (await landingPageForDoi(doi, source.title))?.pdfUrls ?? []);
  }
  // The web search is the slowest and has the smallest allowance: only when
  // nothing else turned up.
  if (links.length === 0 && source.title) await attempt(() => webSearchLinks(source.title!));

  const unique = [...new Set(links)].filter(allowedSite);
  if (unique.length === 0 && couldNotAsk) throw couldNotAsk;
  return unique;
}

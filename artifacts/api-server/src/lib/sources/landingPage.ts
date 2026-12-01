import { fetchPage, publicAddress } from "./http";
import { containedSimilarity, normalise } from "./similarity";

// A paper's landing page (where its DOI leads, or a repository record) almost
// always carries the bibliographic tags Google Scholar asks publishers for:
// citation_title, citation_abstract, citation_pdf_url, and the Dublin Core
// and Open Graph equivalents. Reading those tags gives an abstract that the
// catalogues leave out (IEEE, Elsevier and Springer have their abstracts
// removed from Semantic Scholar and OpenAlex) and sometimes a direct PDF.
//
// Only the tags are read, never the page body. fetchPage obeys robots.txt.
// The page has to name the same paper (citation_title) or nothing is used.

const TITLE_MATCH = 0.8;

export interface LandingPageInfo {
  // Where the page was, after redirects.
  url: string;
  title: string | null;
  abstract: string | null;
  doi: string | null;
  pdfUrls: string[];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export function decodeHtml(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (whole, name) => ENTITIES[name.toLowerCase()] ?? whole);
}

// Removes markup (JATS <jats:p>, <p>, <i>) and squeezes white space.
export function plainText(text: string): string {
  return decodeHtml(text.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

// Every <meta> tag as [name or property, content], in page order.
export function metaTags(html: string): [string, string][] {
  const tags: [string, string][] = [];
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const attr = (name: string) => tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
    const key = attr("name") ?? attr("property");
    const content = attr("content");
    if (!key || !content) continue;
    tags.push([(key[1] ?? key[2] ?? key[3]).toLowerCase(), plainText(content[1] ?? content[2] ?? content[3])]);
  }
  return tags;
}

const first = (tags: [string, string][], names: string[]) => {
  for (const name of names) {
    const found = tags.find(([key, value]) => key === name && value);
    if (found) return found[1];
  }
  return null;
};

// Reads the tags of an already fetched page. Exported for testing.
export function readLandingPage(url: string, html: string): LandingPageInfo {
  const tags = metaTags(html.slice(0, 1_500_000));
  const title = first(tags, ["citation_title", "dc.title", "eprints.title", "og:title"]);
  // Order matters: the scholarly tags hold the whole abstract, the generic
  // "description" tags are often cut short or are marketing text.
  let abstract = first(tags, ["citation_abstract", "dc.description", "dcterms.abstract", "eprints.abstract", "og:description", "description"]);
  // Pages often start their abstract with the word itself.
  if (abstract) abstract = abstract.replace(/^abstract[\s:.-]+/i, "").trim() || null;
  const doiTag = first(tags, ["citation_doi", "dc.identifier", "prism.doi", "bepress_citation_doi"]);
  const doi = doiTag?.match(/10\.\d{4,9}\/[^\s"<>]+/)?.[0]?.replace(/[.,;]$/, "").toLowerCase() ?? null;
  const pdfUrls: string[] = [];
  for (const [key, value] of tags) {
    if (key !== "citation_pdf_url" && key !== "eprints.document_url") continue;
    try {
      const absolute = new URL(value, url).toString();
      if (publicAddress(absolute) && !pdfUrls.includes(absolute)) pdfUrls.push(absolute);
    } catch {
      // Not a usable address.
    }
  }
  return { url, title, abstract, doi, pdfUrls };
}

// Does the page describe the paper we mean? With no title on either side we
// cannot tell, so the answer is no.
export function samePaper(page: LandingPageInfo, wantedTitle: string | null): boolean {
  if (!page.title || !wantedTitle) return false;
  const want = normalise(wantedTitle);
  const have = normalise(page.title);
  if (want.length < 12 || !have) return false;
  return containedSimilarity(want, have) >= TITLE_MATCH || containedSimilarity(have, want) >= TITLE_MATCH;
}

// The landing page where a DOI leads, if it names the same paper. Null when
// the page cannot be read, refuses us, or is about another paper.
// The same page is wanted twice per source (once for a PDF link, once for an
// abstract), so recent answers are kept for an hour. Public pages only.
const CACHE_MS = 60 * 60 * 1000;
const recent = new Map<string, { at: number; page: Promise<LandingPageInfo | null> }>();

export async function landingPageForDoi(doi: string, title: string | null): Promise<LandingPageInfo | null> {
  const key = doi.toLowerCase();
  const now = Date.now();
  for (const [k, v] of recent) if (now - v.at > CACHE_MS) recent.delete(k);
  let entry = recent.get(key);
  if (!entry) {
    const page = fetchPage("https://doi.org/" + encodeURIComponent(doi).replace(/%2F/gi, "/")).then((p) => (p ? readLandingPage(p.url, p.html) : null));
    entry = { at: now, page };
    recent.set(key, entry);
  }
  const info = await entry.page;
  return info && samePaper(info, title) ? info : null;
}

// The same for any page address (a repository record found elsewhere).
export async function landingPageAt(url: string, title: string | null): Promise<LandingPageInfo | null> {
  const page = await fetchPage(url);
  if (!page) return null;
  const info = readLandingPage(page.url, page.html);
  return samePaper(info, title) ? info : null;
}

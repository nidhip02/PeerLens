import { CONTACT_EMAIL } from "../contact";
import { LookupFailedError, politeGet } from "./http";
import { normalise, similarity } from "./similarity";

// The web lookup of step 5: when OpenAlex and Semantic Scholar list no open
// PDF of a cited source (or their links did not work), look for an open copy
// in four more places. All of them are services that list legal open copies;
// no publisher page is ever scraped and no search engine is used.
//
//  1. Unpaywall, by DOI: open copies in repositories and on publisher sites.
//  2. Europe PMC, by DOI: open full text of biomedical papers.
//  3. ACL Anthology: every ACL paper (DOI 10.18653/v1/...) has an open PDF
//     at a fixed address. No request is needed to build the link.
//  4. arXiv, by title: a preprint copy of a paper that was cited under its
//     journal or conference version. Accepted only if the title matches.
//
// Requests carry reference titles: nothing about them is ever logged.

const TITLE_MATCH = 0.9;

function parseJson(body: string): any {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

const isLink = (value: unknown): value is string => typeof value === "string" && /^https?:\/\//i.test(value);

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

// Open-copy links for one source, from the four places above. Throws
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

  const unique = [...new Set(links)];
  if (unique.length === 0 && couldNotAsk) throw couldNotAsk;
  return unique;
}

import { CONTACT_EMAIL } from "../contact";
import { splitSentences } from "../extract/citations";
import { LookupFailedError, politeGet } from "./http";

// Fallback of step 5: when the full text of a source is not openly available,
// use its public abstract, which the catalogues publish for almost every
// paper. It is stored like a one-paragraph source text, marked as an abstract,
// so the same passage search and judges work on it. Results that rest on an
// abstract are labelled as such and judged more carefully (see decide.ts).

const MIN_CHARACTERS = 200;
const MIN_SENTENCES = 2;

function parseJson(body: string): any {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

export interface AbstractText {
  text: string;
  from: "semanticscholar" | "openalex";
}

// OpenAlex lists abstracts as { word: [positions] }.
function fromInvertedIndex(index: unknown): string | null {
  if (!index || typeof index !== "object") return null;
  const words: string[] = [];
  for (const [word, positions] of Object.entries(index as Record<string, unknown>)) {
    if (Array.isArray(positions)) for (const p of positions) if (typeof p === "number") words[p] = word;
  }
  const text = words.filter((w) => typeof w === "string").join(" ").replace(/\s+/g, " ").trim();
  return text || null;
}

const usable = (text: string | null): text is string => !!text && text.length >= MIN_CHARACTERS && splitSentences(text).length >= MIN_SENTENCES;

async function semanticScholarAbstract(doi: string): Promise<string | null> {
  const answer = await politeGet("semanticscholar", `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi).replace(/%2F/gi, "/")}?fields=abstract`);
  if (answer.status === 404) return null;
  if (answer.status !== 200) throw new LookupFailedError("semanticscholar");
  const text = parseJson(answer.body)?.abstract;
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim() : null;
}

async function openAlexAbstract(id: { openalexId: string | null; doi: string | null }): Promise<string | null> {
  const which = id.openalexId ? encodeURIComponent(id.openalexId) : id.doi ? "https://doi.org/" + encodeURIComponent(id.doi).replace(/%2F/gi, "/") : null;
  if (!which) return null;
  const params = new URLSearchParams({ select: "abstract_inverted_index", mailto: CONTACT_EMAIL });
  const key = process.env.OPENALEX_API_KEY?.trim();
  if (key) params.set("api_key", key);
  const answer = await politeGet("openalex", `https://api.openalex.org/works/${which}?${params}`);
  if (answer.status === 404) return null;
  if (answer.status !== 200) throw new LookupFailedError("openalex");
  return fromInvertedIndex(parseJson(answer.body)?.abstract_inverted_index);
}

// The abstract of one source, or null if no catalogue has a usable one.
// Throws LookupFailedError only if nothing was found and a catalogue could not be asked.
export async function findAbstract(source: { doi: string | null; openalexId: string | null }): Promise<AbstractText | null> {
  let couldNotAsk: LookupFailedError | null = null;
  const tries: [AbstractText["from"], () => Promise<string | null>][] = [
    ...(source.doi ? ([["semanticscholar", () => semanticScholarAbstract(source.doi!)]] as [AbstractText["from"], () => Promise<string | null>][]) : []),
    ["openalex", () => openAlexAbstract(source)],
  ];
  for (const [from, ask] of tries) {
    try {
      const text = await ask();
      if (usable(text)) return { text, from };
    } catch (error) {
      if (!(error instanceof LookupFailedError)) throw error;
      couldNotAsk = error;
    }
  }
  if (couldNotAsk) throw couldNotAsk;
  return null;
}

// One paragraph with numbered sentences, the shape every source text has.
export function abstractParagraphs(text: string) {
  return [{ n: 1, page: 1, section: "Abstract", sentences: splitSentences(text).map((t, i) => ({ n: i + 1, text: t })) }];
}

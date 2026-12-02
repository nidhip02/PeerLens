import { createHash } from "node:crypto";
import { db, draftSnippetsTable, sourcesTable, type SourceParagraph } from "@workspace/db";
import { and, eq, or } from "drizzle-orm";
import { splitSentences } from "../extract/citations";
import { hasKey, LookupFailedError, politeGet } from "./http";

// Passages from inside a paper that has no open full text, found with Semantic
// Scholar's snippet search (api.semanticscholar.org/graph/v1/snippet/search).
// The query is the citing sentence, which is draft text: it is sent to Semantic
// Scholar and nowhere else, never logged, and never stored (only a one-way hash
// of it is kept, to remember the answer for this draft).

const LIMIT = 5;
const KINDS = new Set(["body", "abstract"]);

const sentenceHash = (sentence: string) => createHash("sha256").update(sentence.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 40);

// Semantic Scholar's id of a work: from the sources table (saved by the batch
// lookup), else asked once and saved.
async function paperIdOf(source: { doi: string | null; arxivId: string | null }): Promise<string | null> {
  const where = or(source.doi ? eq(sourcesTable.doi, source.doi) : undefined, source.arxivId ? eq(sourcesTable.arxivId, source.arxivId) : undefined);
  if (!where) return null;
  const [row] = await db.select({ id: sourcesTable.id, paperId: sourcesTable.s2PaperId }).from(sourcesTable).where(where).limit(1);
  if (row?.paperId) return row.paperId;
  const which = source.doi ? "DOI:" + encodeURIComponent(source.doi).replace(/%2F/gi, "/") : "ARXIV:" + source.arxivId;
  const answer = await politeGet("semanticscholar", `https://api.semanticscholar.org/graph/v1/paper/${which}?fields=paperId`);
  if (answer.status === 404) return null;
  if (answer.status !== 200) throw new LookupFailedError("semanticscholar");
  let paperId: unknown = null;
  try {
    paperId = JSON.parse(answer.body)?.paperId;
  } catch {
    /* not JSON */
  }
  if (typeof paperId !== "string") return null;
  if (row) await db.update(sourcesTable).set({ s2PaperId: paperId }).where(eq(sourcesTable.id, row.id));
  return paperId;
}

// Returns the key of the draft_snippets row ("snippets:<id>") holding the
// snippets for this sentence and source, or null when there are none or
// Semantic Scholar could not be asked. Answers are remembered per draft.
export async function snippetsFor(draftId: number, referenceIndex: number, sentence: string, source: { doi: string | null; arxivId: string | null }): Promise<string | null> {
  if (!hasKey("SEMANTIC_SCHOLAR_API_KEY")) return null;
  const hash = sentenceHash(sentence);
  const cached = (await db.select().from(draftSnippetsTable).where(and(eq(draftSnippetsTable.draftId, draftId), eq(draftSnippetsTable.referenceIndex, referenceIndex), eq(draftSnippetsTable.sentenceHash, hash)))).find((r) => r.referenceIndex === referenceIndex && r.sentenceHash === hash);
  if (cached) return cached.paragraphs.length > 0 ? `snippets:${cached.id}` : null;

  try {
    const paperId = await paperIdOf(source);
    if (!paperId) return null;
    // The citation marker says nothing about the content.
    const query = sentence.replace(/\[\s*\d+(\s*[,;–-]\s*\d+)*\s*\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 500);
    const params = new URLSearchParams({ query, paperIds: paperId, limit: String(LIMIT) });
    const answer = await politeGet("semanticscholar", `https://api.semanticscholar.org/graph/v1/snippet/search?${params}`);
    if (answer.status !== 200) throw new LookupFailedError("semanticscholar");
    let data: any[] = [];
    try {
      data = JSON.parse(answer.body)?.data ?? [];
    } catch {
      /* not JSON */
    }
    // One paragraph per snippet, with its section name. The text is copied from the paper.
    const paragraphs: SourceParagraph[] = [];
    for (const item of Array.isArray(data) ? data : []) {
      const snippet = item?.snippet;
      if (!snippet || typeof snippet.text !== "string" || !KINDS.has(snippet.snippetKind)) continue;
      const sentences = splitSentences(snippet.text.replace(/\s+/g, " ").trim()).map((text, i) => ({ n: i + 1, text }));
      if (sentences.length === 0) continue;
      paragraphs.push({ n: paragraphs.length + 1, page: 1, section: typeof snippet.section === "string" && snippet.section ? snippet.section : snippet.snippetKind === "abstract" ? "Abstract" : null, sentences });
    }
    const [row] = await db
      .insert(draftSnippetsTable)
      .values({ draftId, referenceIndex, sentenceHash: hash, paragraphs })
      .onConflictDoUpdate({ target: [draftSnippetsTable.draftId, draftSnippetsTable.referenceIndex, draftSnippetsTable.sentenceHash], set: { paragraphs } })
      .returning({ id: draftSnippetsTable.id });
    return paragraphs.length > 0 ? `snippets:${row.id}` : null;
  } catch (error) {
    // Semantic Scholar could not be asked: the citation keeps its earlier basis.
    if (error instanceof LookupFailedError) return null;
    throw error;
  }
}

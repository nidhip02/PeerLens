import type { SourceParagraph } from "@workspace/db";
import { rerankScores } from "./rerank";

// Finding the parts of a source that are about the same thing as a sentence
// or question. No AI model writes anything here: this only ranks text that
// is already stored.

// A piece of one stored paragraph: at most CHUNK_SENTENCES sentences that
// follow each other. Long paragraphs are cut into several pieces so that
// what is sent to the AI model stays small. Sentence numbers are unchanged.
export interface Chunk {
  // Position in the source, for stable ordering and de-duplication.
  order: number;
  paragraph: number;
  page: number;
  sentences: { n: number; text: string }[];
  text: string;
}

const CHUNK_SENTENCES = 6;
const KEYWORD_CANDIDATES = 20;

const STOPWORDS = new Set(
  ("a an and are as at be been being but by can could did do does for from had has have how however if in into is it its may might more most no nor not of on or our " +
    "such than that the their them then there these they this those to was we were what when where which while who whose why will with would also et al e g i e " +
    "paper work show shown shows use used using propose proposed based approach method methods results result").split(" "),
);

// Lower-case words with simple endings removed, so "networks" matches "network".
export function keywords(text: string): string[] {
  const words = text
    .toLowerCase()
    // Citation markers such as [13] or [3, 5] say nothing about the content.
    .replace(/\[\s*\d+(\s*[,;–-]\s*\d+)*\s*\]/g, " ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .match(/[a-z0-9]+/g);
  if (!words) return [];
  const out: string[] = [];
  for (let word of words) {
    if (word.length < 2 || STOPWORDS.has(word)) continue;
    if (word.length > 5 && word.endsWith("ing")) word = word.slice(0, -3);
    else if (word.length > 4 && word.endsWith("ies")) word = word.slice(0, -3) + "y";
    else if (word.length > 4 && word.endsWith("ed")) word = word.slice(0, -2);
    else if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) word = word.slice(0, -1);
    out.push(word);
  }
  return out;
}

export interface SourceIndex {
  chunks: Chunk[];
  // Per chunk: how often each keyword occurs.
  counts: Map<string, number>[];
  lengths: number[];
  averageLength: number;
  // In how many chunks each keyword occurs.
  chunkFrequency: Map<string, number>;
}

export function buildIndex(paragraphs: SourceParagraph[]): SourceIndex {
  const chunks: Chunk[] = [];
  for (const paragraph of paragraphs) {
    for (let start = 0; start < paragraph.sentences.length; start += CHUNK_SENTENCES) {
      const sentences = paragraph.sentences.slice(start, start + CHUNK_SENTENCES);
      chunks.push({ order: chunks.length, paragraph: paragraph.n, page: paragraph.page, sentences, text: sentences.map((s) => s.text).join(" ") });
    }
  }
  const counts: Map<string, number>[] = [];
  const lengths: number[] = [];
  const chunkFrequency = new Map<string, number>();
  for (const chunk of chunks) {
    const words = keywords(chunk.text);
    const count = new Map<string, number>();
    for (const word of words) count.set(word, (count.get(word) ?? 0) + 1);
    for (const word of count.keys()) chunkFrequency.set(word, (chunkFrequency.get(word) ?? 0) + 1);
    counts.push(count);
    lengths.push(words.length);
  }
  return { chunks, counts, lengths, averageLength: lengths.reduce((a, b) => a + b, 0) / Math.max(1, lengths.length), chunkFrequency };
}

// BM25, the standard keyword-search score: a chunk scores higher when it
// contains the query's words, more so for words that are rare in the source.
const K1 = 1.2;
const B = 0.75;
export function keywordRank(index: SourceIndex, query: string): { chunk: Chunk; score: number }[] {
  const words = [...new Set(keywords(query))];
  const total = index.chunks.length;
  const ranked: { chunk: Chunk; score: number }[] = [];
  index.chunks.forEach((chunk, i) => {
    let score = 0;
    for (const word of words) {
      const frequency = index.counts[i].get(word);
      if (!frequency) continue;
      const inChunks = index.chunkFrequency.get(word) ?? 0;
      const rarity = Math.log(1 + (total - inChunks + 0.5) / (inChunks + 0.5));
      score += (rarity * frequency * (K1 + 1)) / (frequency + K1 * (1 - B + (B * index.lengths[i]) / (index.averageLength || 1)));
    }
    if (score > 0) ranked.push({ chunk, score });
  });
  return ranked.sort((a, b) => b.score - a.score || a.chunk.order - b.chunk.order);
}

// Keyword search first, then the reranker model on the best 20, keep `keep`.
// Without the model, the keyword order is used.
export async function retrieve(index: SourceIndex, query: string, keep: number, exclude?: Set<number>): Promise<Chunk[]> {
  const candidates = keywordRank(index, query)
    .filter((r) => !exclude?.has(r.chunk.order))
    .slice(0, KEYWORD_CANDIDATES)
    .map((r) => r.chunk);
  if (candidates.length <= 1) return candidates;
  const scores = await rerankScores(
    query,
    candidates.map((c) => c.text),
  );
  if (!scores) return candidates.slice(0, keep);
  return candidates
    .map((chunk, i) => ({ chunk, score: scores[i] }))
    .sort((a, b) => b.score - a.score)
    .slice(0, keep)
    .map((r) => r.chunk);
}

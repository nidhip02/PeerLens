import { db, draftSourceUploadsTable, sourceTextsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { llmConfigured } from "../llm";
import { findPassage, squashedSource, type PassageResult } from "./find";
import { buildIndex, type SourceIndex } from "./retrieve";

// Shown to the user on a citation.
export const NO_PASSAGE_EXPLANATION = "We couldn't find the part of the source this sentence relies on.";
export const PASSAGE_ERROR_EXPLANATION = "We couldn't finish looking for the passage in the source (the AI service didn't answer). Try again later.";

export interface PassageRequest {
  sentence: string;
  marker: string | null;
  // Row of source_texts, or null when the source's text is not stored.
  sourceKey: string | null;
}

export interface PassageSummary {
  tried: number;
  round1: number;
  round2: number;
  none: number;
  errors: number;
  // Sentence numbers the model returned, and how many of them were thrown away.
  idsReturned: number;
  idsRejected: number;
}

// Looks for a passage for every request that has stored source text, one
// after the other (the free AI service limits requests per minute). Returns
// one result per request, null where nothing was tried. Never throws.
export async function findPassages(requests: PassageRequest[]): Promise<{ results: (PassageResult | null)[]; summary: PassageSummary }> {
  const summary: PassageSummary = { tried: 0, round1: 0, round2: 0, none: 0, errors: 0, idsReturned: 0, idsRejected: 0 };
  const results: (PassageResult | null)[] = requests.map(() => null);
  if (!llmConfigured()) return { results, summary };

  const sources = new Map<string, { index: SourceIndex; text: string } | null>();
  const done = new Map<string, PassageResult>();
  for (const [i, request] of requests.entries()) {
    if (!request.sourceKey) continue;
    let source = sources.get(request.sourceKey);
    if (source === undefined) {
      // "upload:<id>" is a paper the user uploaded for their own draft.
      const uploadId = request.sourceKey.startsWith("upload:") ? Number(request.sourceKey.slice(7)) : null;
      const [row] =
        uploadId !== null
          ? await db.select({ paragraphs: draftSourceUploadsTable.paragraphs }).from(draftSourceUploadsTable).where(eq(draftSourceUploadsTable.id, uploadId)).catch(() => [])
          : await db
              .select({ paragraphs: sourceTextsTable.paragraphs })
              .from(sourceTextsTable)
              .where(and(eq(sourceTextsTable.sourceKey, request.sourceKey), eq(sourceTextsTable.status, "stored")))
              .catch(() => []);
      source = row?.paragraphs ? { index: buildIndex(row.paragraphs), text: squashedSource(row.paragraphs) } : null;
      sources.set(request.sourceKey, source);
    }
    if (!source) continue;

    // The same sentence can cite the same source twice.
    const key = request.sourceKey + "\u0000" + request.sentence;
    let result = done.get(key);
    if (!result) {
      result = await findPassage(request.sentence, request.marker, source.index, source.text);
      done.set(key, result);
      summary.tried++;
      summary.idsReturned += result.idsReturned;
      summary.idsRejected += result.idsRejected;
      if (result.status === "found") summary[result.round === 1 ? "round1" : "round2"]++;
      else if (result.status === "none") summary.none++;
      else summary.errors++;
    }
    results[i] = result;
  }
  return { results, summary };
}

import os from "node:os";
import path from "node:path";
import { logger } from "../logger";

// A small reranker model that runs inside our own server (no fee, and the
// text never leaves the server). Given a question and some passages, it
// scores how well each passage answers the question.
//
// The model (about 23 MB) is downloaded once from huggingface.co and kept in
// a temporary folder. If it cannot be loaded, ranking falls back to the
// keyword search alone.

const MODEL = "Xenova/ms-marco-MiniLM-L-6-v2";

type Scorer = (query: string, passages: string[]) => Promise<number[]>;
let loading: Promise<Scorer | null> | null = null;

async function load(): Promise<Scorer | null> {
  try {
    const { AutoModelForSequenceClassification, AutoTokenizer, env } = await import("@huggingface/transformers");
    env.cacheDir = process.env.MODEL_CACHE_DIR?.trim() || path.join(os.tmpdir(), "peerlens-models");
    const tokenizer = await AutoTokenizer.from_pretrained(MODEL);
    const model = await AutoModelForSequenceClassification.from_pretrained(MODEL, { dtype: "q8" });
    return async (query, passages) => {
      const inputs = tokenizer(new Array(passages.length).fill(query), { text_pair: passages, padding: true, truncation: true, max_length: 512 });
      const output = await model(inputs);
      return Array.from(output.logits.data as Float32Array);
    };
  } catch (error) {
    logger.warn({ errorType: error instanceof Error ? error.constructor.name : "unknown" }, "reranker model could not be loaded; using keyword search only");
    return null;
  }
}

// One at a time: the model uses all processor cores by itself.
let line: Promise<unknown> = Promise.resolve();

// Null when the model is not available.
export async function rerankScores(query: string, passages: string[]): Promise<number[] | null> {
  loading ??= load();
  const scorer = await loading;
  if (!scorer || passages.length === 0) return null;
  const run = line.then(() => scorer(query, passages));
  line = run.catch(() => undefined);
  try {
    const scores = await run;
    return scores.length === passages.length ? scores : null;
  } catch {
    return null;
  }
}

export async function rerankerAvailable(): Promise<boolean> {
  loading ??= load();
  return (await loading) !== null;
}

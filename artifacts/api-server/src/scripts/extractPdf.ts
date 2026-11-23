// Prints what the extraction finds in a PDF file on this computer.
// Usage: pnpm --filter @workspace/api-server run extract -- path/to/file.pdf [--all]
import { readFileSync } from "node:fs";
import { extractDraftText } from "../lib/extract";
import { findArxivId, findDoi } from "../lib/extract/identifiers";
import { llmConfigured } from "../lib/llm";
import { parseReferences } from "../lib/extract/parseReferences";

const args = process.argv.slice(2).filter((a) => a !== "--");
const file = args.find((a) => !a.startsWith("--"));
if (!file) {
  console.error("Give the path of a PDF file.");
  process.exit(1);
}
const showAll = args.includes("--all");
const short = (s: string, n = 160) => (showAll || s.length <= n ? s : s.slice(0, n) + " …");

const text = await extractDraftText(new Uint8Array(readFileSync(file)));
console.log(`\n${file}: ${text.pageCount} pages, ${text.body.length} body blocks, ${text.leftOut.length} left out, ${text.references.length} references`);

console.log("\n=== BODY TEXT ===");
for (const b of text.body) console.log(`[p${b.page} score ${b.score.toFixed(2)}] ${short(b.text)}`);

console.log("\n=== LEFT OUT OF THE BODY ===");
for (const b of text.leftOut) console.log(`[p${b.page} ${b.kind}${b.score ? " score " + b.score.toFixed(2) : ""}] ${short(b.text, 110)}`);

console.log("\n=== REFERENCES ===");
if (args.includes("--no-llm") || !llmConfigured()) {
  if (!llmConfigured()) console.log("(LLM secrets are not set: showing raw entries with DOI / arXiv id only)");
  text.references.forEach((r, i) => {
    console.log(`${i + 1}. [p${r.page}] ${short(r.raw, 220)}`);
    const doi = findDoi(r.raw);
    const arxiv = findArxivId(r.raw);
    if (doi || arxiv) console.log(`     doi: ${doi ?? "-"}   arxiv: ${arxiv ?? "-"}`);
  });
} else {
  const parsed = await parseReferences(text.references);
  parsed.forEach((r, i) => {
    console.log(`${i + 1}. [p${r.page}] ${r.parseStatus === "parsed" ? "" : "(kept as raw text) "}${short(r.raw, 220)}`);
    if (r.parseStatus === "parsed") {
      console.log(`     title:   ${r.title}`);
      console.log(`     authors: ${r.authors.join("; ")}`);
      console.log(`     year: ${r.year ?? "-"}   venue: ${r.venue ?? "-"}`);
    }
    if (r.doi || r.arxivId) console.log(`     doi: ${r.doi ?? "-"}   arxiv: ${r.arxivId ?? "-"}`);
  });
  const ok = parsed.filter((r) => r.parseStatus === "parsed").length;
  console.log(`\nParsed ${ok} of ${parsed.length} references; the rest are kept as raw text.`);
}

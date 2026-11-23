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

// Add --citations to list the in-text citations found in the body.
if (args.includes("--citations")) {
  const { findCitations, MAX_CITATIONS_PER_DRAFT } = await import("../lib/extract/citations");
  const references = text.references.map((r, i) => ({ index: i + 1, raw: r.raw, authors: [], year: null }));
  const found = findCitations(text.body, references);
  console.log(`\n=== CITATIONS (${found.style === "numeric" ? "numbered style" : "author-year style"}) ===`);
  console.log(
    `${found.pairs.length} sentence + reference pairs; ${found.markersMatched} citations linked, ${found.markersMissed} could not be linked.` +
      (found.pairs.length > MAX_CITATIONS_PER_DRAFT ? ` Only the first ${MAX_CITATIONS_PER_DRAFT} would be checked.` : ""),
  );
  const every = showAll ? 1 : Math.max(1, Math.floor(found.pairs.length / 12));
  found.pairs.forEach((p, i) => {
    if (i % every !== 0) return;
    console.log(`\n#${i + 1} [p${p.page}] marker ${p.marker}`);
    console.log(`   sentence:  ${short(p.sentence, 400)}`);
    console.log(`   reference: ${p.referenceIndex}. ${short(text.references[p.referenceIndex - 1].raw, 200)}`);
  });
}

// Add --exists to look every reference up in Crossref, arXiv and OpenAlex.
// Uses (and fills) the same sources table as the app.
if (args.includes("--exists")) {
  const { checkReferencesExist } = await import("../lib/sources/existence");
  const references = await parseReferences(args.includes("--no-llm") ? [] : text.references);
  if (references.length === 0) {
    for (const [i, r] of text.references.entries()) {
      references.push({
        index: i + 1, page: r.page, raw: r.raw, parseStatus: "raw", title: null, authors: [], year: null, venue: null,
        doi: findDoi(r.raw), arxivId: findArxivId(r.raw), openalexId: null, kind: "other", existenceStatus: null, matchedTitle: null, foundVia: null,
      });
    }
  }
  const started = Date.now();
  const summary = await checkReferencesExist(references);
  const { recordTrustSignals } = await import("../lib/sources/trust");
  const trustSummary = await recordTrustSignals(references, summary.foundKeys);
  console.log("\n=== DO THE REFERENCES EXIST? ===");
  const label = { found: "Found", not_found: "NOT FOUND", ambiguous: "Ambiguous" } as const;
  for (const r of references) {
    const status = r.existenceStatus ? label[r.existenceStatus] : "lookup failed";
    const how = r.foundVia ? ` via ${r.foundVia}` : "";
    console.log(`${r.index}. ${status}${how} (${r.kind}) ${short(r.raw, 150)}`);
    if (r.trust) {
      const t = r.trust;
      const retraction = { retracted: "RETRACTED", has_notice: "Has correction/expression of concern", none_found: "None found" } as const;
      console.log(
        `     retraction: ${t.retractionStatus ? retraction[t.retractionStatus] : "not checked"} (asked: ${t.checkedIn.join(", ") || "nobody"})` +
          `  type: ${t.sourceType ?? "-"} [${t.sourceTypeBasis ?? "-"}]  venue: ${short(t.venue ?? "-", 60)}  publisher: ${t.publisher ?? "-"}  cited by: ${t.citedByCount ?? "-"}`,
      );
      for (const n of t.retractionNotices) console.log(`       notice: ${n.label}, ${n.date ?? "no date"}, reported by ${n.reportedBy} (${n.catalogue})${n.noticeDoi ? ", doi " + n.noticeDoi : ""}`);
    }
    if (r.existenceStatus === "ambiguous" && r.matchedTitle) console.log(`     closest: ${short(r.matchedTitle, 150)}`);
    if (args.includes("--all") && r.existenceStatus === "found") console.log(`     matched: ${short(r.matchedTitle ?? "(no title given)", 120)}  doi: ${r.doi ?? "-"}  arxiv: ${r.arxivId ?? "-"}  openalex: ${r.openalexId ?? "-"}`);
  }
  console.log(
    `\n${summary.found} found, ${summary.notFound} not found, ${summary.ambiguous} ambiguous, ${summary.failed} could not be looked up. ` +
      `${summary.fromCache} answered from the saved lookups. Took ${Math.round((Date.now() - started) / 1000)} s.`,
  );
  // Add --sources to also download the open-access full text of the cited sources.
  if (args.includes("--sources")) {
    const { fetchSourceTexts } = await import("../lib/sources/fullText");
    const { findCitations } = await import("../lib/extract/citations");
    const cited = new Set(findCitations(text.body, references).pairs.map((p) => p.referenceIndex));
    const t0 = Date.now();
    const fullText = await fetchSourceTexts(references, summary.foundKeys, cited);
    console.log("\n=== FULL TEXT OF THE CITED SOURCES ===");
    for (const r of references) {
      if (!cited.has(r.index)) console.log(`${r.index}. not cited in the body`);
      else if (!r.fullText) console.log(`${r.index}. not tried (reference is ${r.existenceStatus ?? "not looked up"})`);
      else if (r.fullText.status === "stored") console.log(`${r.index}. STORED ${r.fullText.paragraphCount} paragraphs, ${r.fullText.sentenceCount} sentences, ${r.fullText.pageCount} pages, from ${r.fullText.fetchedFrom}`);
      else console.log(`${r.index}. ${r.fullText.status === "no_open_version" ? "NO OPEN VERSION" : "FETCH FAILED (" + r.fullText.problem + ")"}  ${short(r.matchedTitle ?? "", 80)}`);
    }
    console.log(`\n${fullText.stored} stored, ${fullText.noOpenVersion} not openly available, ${fullText.failed} could not be fetched; ${fullText.fromCache} already saved. Took ${Math.round((Date.now() - t0) / 1000)} s.`);
  }
  console.log(`Trust signals: ${trustSummary.recorded} sources, ${trustSummary.retracted} retracted, ${trustSummary.hasNotice} with a correction or concern, ${trustSummary.notChecked} not checked.`);
  process.exit(0);
}

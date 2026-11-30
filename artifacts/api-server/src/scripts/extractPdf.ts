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

    // Add --passages=10 to also look for the passage of the first 10
    // citations that have source text. Needs the LLM secrets, except with
    // --retrieval-only, which shows what the search finds and asks no AI model.
    const wanted = args.find((a) => a.startsWith("--passages"));
    if (wanted) {
      const limit = Number(wanted.split("=")[1]) || 10;
      const pairs = findCitations(text.body, references)
        .pairs.filter((p) => references[p.referenceIndex - 1].fullText?.status === "stored")
        .slice(0, limit);
      console.log(`\n=== PASSAGES for the first ${pairs.length} citations with source text ===`);
      if (args.includes("--retrieval-only")) {
        const { db, sourceTextsTable } = await import("@workspace/db");
        const { eq } = await import("drizzle-orm");
        const { buildIndex, retrieve } = await import("../lib/passages/retrieve");
        const { rerankerAvailable } = await import("../lib/passages/rerank");
        console.log(`Reranker model available: ${await rerankerAvailable()}`);
        for (const [i, p] of pairs.entries()) {
          const [row] = await db.select().from(sourceTextsTable).where(eq(sourceTextsTable.sourceKey, references[p.referenceIndex - 1].fullText!.sourceKey!));
          const chunks = await retrieve(buildIndex(row.paragraphs ?? []), p.sentence, 5);
          console.log(`\n${i + 1}. ${p.marker} ${short(p.sentence, 200)}`);
          for (const c of chunks) console.log(`     P${c.paragraph}-S${c.sentences[0].n}..S${c.sentences.at(-1)!.n} p.${c.page}: ${short(c.text, 150)}`);
        }
      } else {
        const { findPassages } = await import("../lib/passages");
        const t1 = Date.now();
        const { results, summary: found } = await findPassages(pairs.map((p) => ({ sentence: p.sentence, marker: p.marker, sourceKey: references[p.referenceIndex - 1].fullText!.sourceKey })));
        pairs.forEach((p, i) => {
          const r = results[i];
          console.log(`\n${i + 1}. ${p.marker} ref ${p.referenceIndex} (${references[p.referenceIndex - 1].fullText!.fetchedFrom})\n   SENTENCE: ${short(p.sentence, 300)}`);
          if (!r) console.log("   not tried (LLM secrets not set?)");
          else if (r.status === "found") console.log(`   ROUND ${r.round}, ${r.location}, ${r.sentenceIds.join(" ")}\n   PASSAGE: ${r.passage}`);
          else console.log(r.status === "none" ? "   NOT FOUND after 2 rounds" : "   NOT FINISHED (the AI model could not be asked)");
        });
        // Add --judge to also ask the three judges and decide the labels.
        if (args.includes("--judge")) {
          const { decideLabel, judgeCitations, judgeRules } = await import("../lib/judges");
          const { judgeProviders } = await import("../lib/judges/config");
          const rules = judgeRules();
          console.log(`\n=== LABELS (rule for Exact passage: ${rules.exactPassageRule}; mismatch confidence at least ${rules.mismatchMinConfidence}) ===`);
          console.log("Judges: " + judgeProviders().map((p, i) => `${i + 1} = ${p ? p.model + " at " + new URL(p.baseUrl).host : "not set"}`).join("; "));
          const judged = await judgeCitations(
            pairs.map((p, i) => {
              const r = results[i];
              const retracted = references[p.referenceIndex - 1].trust?.retractionStatus === "retracted";
              return { sentence: p.sentence, marker: p.marker, passage: r?.status === "found" && !retracted ? r.passage : null };
            }),
          );
          const counts: Record<string, number> = {};
          pairs.forEach((p, i) => {
            const reference = references[p.referenceIndex - 1];
            const r = results[i];
            const decision = decideLabel(
              {
                retracted: reference.trust?.retractionStatus === "retracted",
                existenceStatus: reference.existenceStatus,
                referenceKind: reference.kind,
                noPassageExplanation: r?.status === "none" ? "No passage found." : r?.status === "error" ? "Passage search not finished." : null,
                hasPassage: r?.status === "found",
                answers: judged.answers[i],
              },
              rules,
            );
            counts[decision.label] = (counts[decision.label] ?? 0) + 1;
            console.log(`\n${i + 1}. ${p.marker} ref ${p.referenceIndex}: ${decision.label.toUpperCase()}${decision.mismatchType ? " (" + decision.mismatchType + ")" : ""} [rule: ${decision.rule}]`);
            console.log(`   SENTENCE: ${short(p.sentence, 300)}`);
            if (r?.status === "found") console.log(`   PASSAGE:  ${short(r.passage, 400)}`);
            console.log(`   WHY: ${decision.explanation}`);
            for (const a of judged.answers[i] ?? []) {
              console.log(`   judge ${a.judge} (${a.model ?? "not set"}): ${a.verdict}${a.mismatchType ? ", " + a.mismatchType : ""}${a.confidence !== null ? ", confidence " + a.confidence : ""}${a.problem ? " [" + a.problem + "]" : ""}${a.explanation ? " — " + a.explanation : ""}`);
            }
          });
          const s = judged.summary;
          console.log(`\nLabels: ${counts.exact_passage ?? 0} Exact passage, ${counts.citation_not_supported ?? 0} Citation not supported, ${counts.couldnt_check ?? 0} Couldn't check.`);
          console.log(`Judges asked about ${s.judged} citations (all three for ${s.fullPanel}); disagreed on ${s.disagreed}; ${s.votesWithoutAnswer} votes without a usable answer.`);
        }
        console.log(`\n${found.round1} found in round 1, ${found.round2} in round 2, ${found.none} not found, ${found.errors} not finished. ${found.idsRejected} of ${found.idsReturned} sentence numbers rejected. Took ${Math.round((Date.now() - t1) / 1000)} s.`);
      }
    }
  }
  console.log(`Trust signals: ${trustSummary.recorded} sources, ${trustSummary.retracted} retracted, ${trustSummary.hasNotice} with a correction or concern, ${trustSummary.notChecked} not checked.`);
  process.exit(0);
}

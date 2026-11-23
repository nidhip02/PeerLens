// Looks up one source by DOI or arXiv id and prints what the app would
// record about it: whether it exists, and its trust signals.
//
//   pnpm --filter @workspace/api-server run lookup -- 10.1016/S0140-6736(20)31180-6
//   pnpm --filter @workspace/api-server run lookup -- arXiv:1412.6980
//
// Uses (and fills) the same sources table as the app.
import type { ParsedReference } from "../lib/extract/parseReferences";
import { checkReferencesExist } from "../lib/sources/existence";
import { recordTrustSignals } from "../lib/sources/trust";

const ids = process.argv.slice(2).filter((a) => a !== "--");
if (ids.length === 0) {
  console.error("Give one or more DOIs or arXiv ids, for example: 10.1109/cvpr.2016.90 arXiv:1412.6980");
  process.exit(1);
}

const RETRACTION = { retracted: "Retracted", has_notice: "Has correction/expression of concern", none_found: "None found" } as const;
const TYPE = { journal: "peer-reviewed journal", conference: "conference paper", preprint: "preprint", book: "book", website: "website", news: "news", other: "other" } as const;

const make = (id: string, index: number, raw: string): ParsedReference => {
  const arxiv = id.match(/^arxiv:(.+)$/i)?.[1] ?? null;
  return {
    index, page: 1, raw, parseStatus: "raw", title: null, authors: [], year: null, venue: null,
    doi: arxiv ? null : id.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").toLowerCase(), arxivId: arxiv,
    openalexId: null, kind: "paper", existenceStatus: null, matchedTitle: null, foundVia: null,
  };
};

// First pass finds the catalogue's title; the second uses it as the reference
// text, the way a real reference would name its own title.
const first = ids.map((id, i) => make(id, i + 1, id));
await checkReferencesExist(first);
const references = ids.map((id, i) => make(id, i + 1, `${first[i].matchedTitle ?? ""}. ${id}`));
const existence = await checkReferencesExist(references);
await recordTrustSignals(references, existence.foundKeys);

for (const [i, r] of references.entries()) {
  console.log(`\n${ids[i]}`);
  console.log(`  existence:   ${r.existenceStatus ?? "could not be looked up"}${r.foundVia ? " (via " + r.foundVia + ")" : ""}`);
  if (r.matchedTitle) console.log(`  title:       ${r.matchedTitle}`);
  const t = r.trust;
  if (!t) continue;
  console.log(`  retraction:  ${t.retractionStatus ? RETRACTION[t.retractionStatus] : "Not checked"}  (asked: ${t.checkedIn.join(", ") || "no catalogue answered"})`);
  for (const n of t.retractionNotices) {
    console.log(`     - ${n.label}${n.date ? ", " + n.date : ""}, reported by ${n.reportedBy}, listed in ${n.catalogue}${n.noticeDoi ? ", notice DOI " + n.noticeDoi : ""}`);
  }
  console.log(`  source type: ${t.sourceType ? TYPE[t.sourceType] : "-"}  (${t.sourceTypeBasis ?? "-"})`);
  console.log(`  venue:       ${t.venue ?? "-"}`);
  console.log(`  publisher:   ${t.publisher ?? "-"}`);
  console.log(`  cited by:    ${t.citedByCount ?? "-"}${t.citedByCount !== null ? " (OpenAlex)" : ""}`);
}
process.exit(0);

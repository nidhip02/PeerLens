// Two small judgements about a reference entry, made from its text alone.

export type ReferenceKind = "paper" | "other";

const VENUE_WORDS =
  /\b(proceedings|proc\.|conference|conf\.|journal|transactions|trans\.|letters|workshop|symposium|arxiv|preprint|corr|advances in|annals|bulletin|review|magazine|communications of)\b/i;
const VENUE_ACRONYMS =
  /\b(NeurIPS|NIPS|ICML|ICLR|CVPR|ICCV|ECCV|WACV|ACL|EMNLP|NAACL|COLING|EACL|AAAI|IJCAI|KDD|SIGIR|SIGGRAPH|SIGMOD|VLDB|STOC|FOCS|SODA|ICASSP|INTERSPEECH|COLT|UAI|AISTATS|JMLR|TMLR|TACL|TPAMI|PAMI|IJCV|CHI|UIST|OSDI|SOSP|NSDI|PLDI|POPL|ICSE|FSE|CCS|USENIX|MICCAI|ICRA|IROS|CoRL|RSS|PMLR|LNCS|IEEE|ACM)\b/;
// "12(3):45–67", "12:45-67", "pp. 45-67", "pages 45–67".
const VOLUME_PAGES = /\b\d+\s*\(\d+\)\s*[:,]\s*\d+|\b\d+\s*[:,]\s*\d+\s*[–-]\s*\d+|\bpp?\.\s*\d+|\bpages?\s+\d+/i;
const NOT_A_PAPER =
  /\b(thesis|dissertation|technical report|tech\.? rep|white ?paper|github|gitlab|software|library|toolkit|package|version \d|release \d|blog|website|web ?page|accessed|retrieved|isbn|edition|press|publishers?|publishing|o'reilly|wiley|book)\b/i;

// Does the entry look like a journal or conference paper? Used only to decide
// how seriously to take "not found": a paper the catalogues do not know may
// be made up, while books, websites and software are often simply not listed.
export function referenceKind(raw: string, venue: string | null, hasId: boolean): ReferenceKind {
  if (hasId) return "paper";
  const paperSignals = VENUE_WORDS.test(raw) || VENUE_ACRONYMS.test(raw) || VOLUME_PAGES.test(raw) || /[.,”"]\s+In\s+[A-Z]/.test(raw);
  if (paperSignals) return "paper";
  if (NOT_A_PAPER.test(raw) || /https?:\/\/|www\./i.test(raw)) return "other";
  if (venue && !NOT_A_PAPER.test(venue)) return "paper";
  // Nothing either way: be careful and do not call it a paper.
  return "other";
}

const stripLabel = (raw: string) => raw.replace(/^\s*(\[[^\]]{1,24}\]|\d{1,3}[.)])\s*/, "");

function looksLikeAuthors(part: string): boolean {
  if (/\bet al\b/i.test(part)) return true;
  const words = part.split(/\s+/);
  const initials = words.filter((w) => /^([A-Z]\.)+,?$/.test(w) || /^[A-Z],$/.test(w)).length;
  const commas = (part.match(/,/g) ?? []).length;
  const capitalised = words.filter((w) => /^\p{Lu}/u.test(w) || /^(and|&|van|von|de|der|di|da|la|le)$/i.test(w)).length;
  if (initials >= 1 && initials >= words.length / 5) return true;
  // A list of names: almost every word capitalised, and commas or "and".
  return capitalised >= words.length * 0.85 && (commas >= 1 || /\band\b|&/.test(part));
}

// A best guess at the title inside a reference entry, for when the AI model
// did not separate it out. Only used as a search phrase: whether a search
// result is accepted is decided by comparing it with the whole entry.
export function guessTitle(raw: string): string | null {
  let entry = stripLabel(raw);
  // "Smith, J., Lee, K.: Title here. In: ..." (the colon ends the authors).
  const colon = entry.indexOf(": ");
  if (colon > 0 && colon < 400 && !/\p{Ll}\.\s+[\p{Lu}\d]/u.test(entry.slice(0, colon)) && looksLikeAuthors(entry.slice(0, colon))) entry = entry.slice(colon + 2);
  const quoted = entry.match(/[“"]([^”"]{12,300})[”"]/);
  if (quoted) return quoted[1].replace(/[.,]$/, "").trim();
  const parts = entry
    .split(/(?<=[\p{Ll}\d)\]”"?!])[.?!]\s+(?=[“"(\p{Lu}\d]|arXiv)/u)
    .map((p) => p.trim())
    .filter(Boolean);
  for (const part of parts) {
    const words = part.split(/\s+/);
    if (words.length < 2) continue;
    // Two words, both capitalised: more likely a name than a title.
    if (words.length === 2 && words.every((w) => /^\p{Lu}/u.test(w))) continue;
    if (/^(in|proceedings|proc\.|arxiv|corr|advances|journal|ieee|acm|url|http|available|pp\.|pages|vol\.|volume)\b/i.test(part)) continue;
    if (/^\(?\d{4}[a-z]?\)?$/.test(part)) continue;
    if (looksLikeAuthors(part)) continue;
    // "Smith, J. (2020). Title here" leaves the year in front.
    return part.replace(/^\(?(19|20)\d{2}[a-z]?\)?[.,]?\s*/, "").replace(/[.,]$/, "").trim() || null;
  }
  return null;
}

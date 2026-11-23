// DOIs and arXiv ids have a fixed shape, so they are found by pattern
// matching: exact, and no AI model needed.

function tidy(text: string): string {
  // A DOI or link broken over two lines comes out as "10.1000/abc- def".
  return text.replace(/(10\.\d{4,9}\/\S*[-/._])\s+(?=[a-z0-9])/gi, "$1");
}

export function findDoi(text: string): string | null {
  const match = tidy(text).match(/\b10\.\d{4,9}\/[^\s"<>{}|\\^]+/);
  if (!match) return null;
  let doi = match[0].replace(/[.,;:)\]'"]+$/, "");
  // Keep a closing bracket only if it was opened inside the DOI.
  while (doi.endsWith(")") && !doi.includes("(")) doi = doi.slice(0, -1);
  // arXiv's own DOIs are better recorded as arXiv ids.
  if (/^10\.48550\/arxiv\./i.test(doi)) return null;
  return doi.toLowerCase();
}

export function findArxivId(text: string): string | null {
  const t = tidy(text);
  const modern =
    t.match(/arxiv(?:\.org\/(?:abs|pdf)\/|\s*preprint\s*(?:arxiv)?\s*[:.]?\s*|\s*[:.]\s*|\s+)(\d{4}\.\d{4,5})(?:v\d+)?/i) ??
    t.match(/\babs\/(\d{4}\.\d{4,5})(?:v\d+)?/i) ??
    t.match(/10\.48550\/arxiv\.(\d{4}\.\d{4,5})/i);
  if (modern) return modern[1];
  const old =
    t.match(/arxiv(?:\.org\/(?:abs|pdf)\/|\s*[:.]\s*|\s+)([a-z-]+(?:\.[A-Z]{2})?\/\d{7})/i) ??
    t.match(/\babs\/([a-z-]+(?:\.[A-Z]{2})?\/\d{7})/i);
  return old ? old[1] : null;
}

// Comparing titles. "Fuzzy similarity" here is 1 minus the edit distance
// (letters added, removed or changed) divided by the longer length: 1 means
// identical, 0.9 means about one letter in ten differs.

// Lower case, accents and punctuation removed, single spaces.
export function normalise(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
}

// Both arguments must already be normalised.
export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  return 1 - editDistance(a, b) / Math.max(a.length, b.length);
}

// How well a title appears somewhere inside a longer text (a whole reference
// entry). Used when the title of the reference was not separated out.
// Both arguments must already be normalised.
export function containedSimilarity(title: string, text: string): number {
  if (!title || !text) return 0;
  if (text.includes(title)) return 1;
  const words = text.split(" ");
  const size = title.split(" ").length;
  let best = 0;
  for (let length = Math.max(1, size - 1); length <= size + 1; length++) {
    for (let start = 0; start + length <= words.length; start++) {
      const window = words.slice(start, start + length).join(" ");
      // Cheap skip: very different lengths cannot be similar.
      if (Math.abs(window.length - title.length) > title.length * 0.25) continue;
      best = Math.max(best, similarity(title, window));
    }
  }
  return best;
}

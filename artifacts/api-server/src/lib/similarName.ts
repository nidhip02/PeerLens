// Words and numbers people add when saving a new version of the same paper.
const VERSION_WORDS = new Set([
  "final", "draft", "copy", "new", "old", "latest", "revised", "revision", "rev",
  "version", "updated", "update", "edit", "edited", "submission", "camera", "ready",
]);

// "Thesis_v2 (final).pdf" and "thesis.PDF" both become "thesis".
export function normalizeDraftName(filename: string): string {
  const withoutExtension = filename.toLowerCase().replace(/\.[a-z0-9]{1,5}$/, "");
  const words = withoutExtension
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((word) => word.length > 0)
    .filter((word) => !VERSION_WORDS.has(word))
    .filter((word) => !/^(v|rev|ver)?\d+$/.test(word));
  const normalized = words.join(" ");
  // If nothing is left (for example "final_v2.pdf"), compare the plain name.
  return normalized || withoutExtension.trim();
}

export function isSimilarDraftName(a: string, b: string): boolean {
  return normalizeDraftName(a) === normalizeDraftName(b);
}

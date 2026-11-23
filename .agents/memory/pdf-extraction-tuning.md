---
name: PDF body/reference extraction tuning
description: How the layout rules were tested, known weak spots, and what is still unmeasured
---
The layout rules were tuned only on public arXiv/JMLR papers (single-column NeurIPS, two-column ACL/CVPR/IEEE, LNCS, JMLR with running headers). The user's own test PDFs were never available in the project.

**Why it matters:** rules that look fine on those can still fail on Word exports, theses or drafts with line numbers. When the user reports a bad extraction, reproduce with the console `extract` script on their file before changing scores, and re-run the public set afterwards to catch regressions.

Known weak spots: sentences that wrap around a display formula are kept in pieces (the formula itself is left out); short bullet lines can sit right at the threshold; algorithm boxes set in body-size type can leak a line; a reference list without a "References"/"Bibliography" heading fails the draft with the "no reference list" message.

Reference-title accuracy with the LLM (target: 90%) was not measured as of 2026-11-23 because the LLM secrets were not set.

Inspecting a real user's draft for debugging: print structure only (counts, sizes, whether a heading matches), never the text.

Some PDFs contain NUL and other control characters in their text; PostgreSQL rejects them in text and jsonb, which failed the whole draft with a generic error. They are stripped where lines are read. If a new text source is added, strip them there too.

Citation finding: superscript-number citations (no brackets) are not detected, because the text layer does not mark superscripts.

Source full text (step 5), observed 2026-11-23 on the 40 references of "Attention Is All You Need": 29 of 33 cited sources stored. Known weak spots seen in stored text: algorithm boxes and stray formula lines are kept as body paragraphs; section labels stay on the previous heading when a paper's headings are not recognised (Adam paper: most paragraphs labelled "1 INTRODUCTION"); very long paragraphs occur in two-column papers (30+ sentences). OpenAlex and Semantic Scholar both list JMLR "Dropout" and "Long Short-Term Memory" as having no open PDF, though free copies exist on the web; by the user's rule those are not fetched.

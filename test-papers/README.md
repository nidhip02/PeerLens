# Test papers

Small made-up PDFs for trying PeerLens. Upload them on the My drafts page, then open Admin → Extracted text → Show text.

- `fake-reference-test.pdf`: five references. Reference 3 ("Recursive gradient folding for sparse attention in hyperbolic transformers") is invented and should show "Not found". The other four are real and should show "Found". Reference 5 is cited by its arXiv id and should show "Preprint".
- `retracted-reference-test.pdf`: four references. Reference 1 is a real paper in The Lancet that was retracted in 2020 and should show "Retracted" with its notices. Reference 2 is an arXiv paper and should show "Preprint".

These files are not confidential and contain no real draft text.

## Planted errors (for the judges)

- `planted-errors-test.pdf` (made from `planted-errors-test.html`; print that page to PDF to change it): ten citing sentences about five real arXiv papers. The five in section 2 repeat what the source says. The five in section 3 were changed on purpose:
  1. `[1]` number and scope: 41.8 BLEU is the source's English-to-French score, not English-to-German.
  2. `[2]` strength of wording: "proven to converge faster than every other optimizer on all problems".
  3. `[3]` number: 90.5% and 17.7 points instead of 80.5% and 7.7.
  4. `[4]` scope: a single 20-layer net on CIFAR-10 instead of an ensemble on ImageNet.
  5. `[5]` strength of wording: "eliminates the need for Dropout in all cases".
- Expected: none of the five changed sentences is labelled "Exact passage".
- From the Shell: `pnpm --filter @workspace/api-server run extract ../../test-papers/planted-errors-test.pdf --no-llm --exists --sources --passages=10 --judge`

## eval-sample-10.csv
A made-up dataset of 10 rows (5 wrong, 5 correct) for the Evaluation tab on /admin. Eight rows bring their own short source text; two (s09, s10) name a real arXiv paper, so the source is fetched. The ChatGPT and Claude columns are invented, only there to check the scorecard arithmetic.

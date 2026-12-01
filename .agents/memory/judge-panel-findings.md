---
name: Judge panel findings
description: What the first real-model runs of passage finding + three judges showed, and which failure upstream produced a false "Exact passage"
---
First real runs (2026-11-30, Groq: gpt-oss-120b, qwen3.8-27b, gpt-oss-20b):

- A false "Exact passage" on a planted error came from upstream, not from the judges: the citing sentence had been cut at a decimal point ("28." | "4 BLEU …"), so the judges saw a fragment without the wrong number and all agreed. **How to apply:** when a planted error passes, first look at the exact citing sentence the judges received; anything that shortens or truncates the sentence removes the claim being checked.
- Planted errors in numbers or scope mostly end as "Couldn't check" because the passage finder returns no passage (the source has no sentence saying the wrong thing). Only overstated wording reached the judges as a mismatch.
- General background citations ("X has become established [3, 5, 7]") in a real paper came out "Citation not supported" for 8 of 10. The user agreed (2026-11-30) that a passage that is merely silent should be "unclear"; after tightening the judges' instructions it was still 7 of 10. qwen switched to "unclear", but the two OpenAI-family judges (1 and 3) kept saying "mismatch" and form the 2-of-3 majority by themselves. **How to apply:** prompt wording alone did not fix this; the levers left are a third judge from another family or a stricter mismatch rule, both the user's decision.
- qwen sometimes returns an unusable answer (counted as unclear); the three models rarely differ on verdict but often on mismatch type.
- Passages can skip a displayed equation inside a sentence (the stored text leaves equations out), so an independent word-for-word search in the PDF can miss them even though every word is the source's.

## Passage chooser must be told the sentence may be wrong
Telling the chooser "choose none if nothing relates" made it return nothing for citing sentences whose number or scope was changed, so wrong citations ended as "Couldn't check" and never reached the judges. After telling it the sentence may be wrong and to pick the sentences that report the matching result anyway, all 10 planted-error test sentences got a passage and the judges separated them (5 and 5). Tested with qwen as judges 1 and 2; the production panel was not run.

**How to apply:** if wrong examples drift back to "Couldn't check", look at the chooser instruction first.

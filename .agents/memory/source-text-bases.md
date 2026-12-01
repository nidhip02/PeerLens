---
name: Source text bases
description: Rules for checking citations against abstracts or user-uploaded cited PDFs
---
Abstract-only checks may say "Exact passage" (unanimous judges, labelled abstract-only) but only number or wrong-population mismatches may give "Citation not supported"; not mentioned, scope and wording stay "Couldn't check".
**Why:** an abstract omits most claims; absence there proves nothing, and a wrong "not supported" is a false accusation.
Uploaded cited PDFs are draft-scoped (`draft_source_uploads`), deleted at 24 h, never in shared `source_texts`. The title check only needs the title anywhere in the first two pages, so a short document that lists the paper in its references passes (seen in a test).
**How to apply:** keep both rules when touching decide.ts or the upload flow.

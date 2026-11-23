---
name: Catalogue lookups (Crossref, OpenAlex, arXiv)
description: Rate limits and coverage observed when checking that references exist; read before changing lookup speed or testing a lot
---
Observed 2026-11-23 from this workspace:

- Crossref (polite pool, email sent) advertises 3 requests a second but answered 429 at about 2.5 a second and with 3 at once. One request at a time with a 0.5 s pause works, with occasional 429s that a retry absorbs.
- OpenAlex without a key allows about 100 searches a day (each search costs 10 of 1000 daily credits, shown in the `x-ratelimit-remaining` header). A 40-reference ML paper used 12 to 20 searches. Testing uses up the same allowance as real drafts.
- Crossref does not list NeurIPS, ICLR or most arXiv-only papers; OpenAlex does. So when OpenAlex is unavailable, many ML references cannot be confirmed.
- Crossref often returns a later reprint (different year) for classic papers, which gives "ambiguous".

**Why:** the first attempts produced many "lookup failed" results from 429s, and the OpenAlex allowance is easy to burn while testing.

**How to apply:** test against papers already in the `sources` table where possible; do not clear that table casually; before a large test, read the remaining OpenAlex credits from the response header.

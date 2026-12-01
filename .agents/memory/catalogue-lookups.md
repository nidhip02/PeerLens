---
name: Catalogue lookups (Crossref, OpenAlex, arXiv)
description: Rate limits and coverage observed when checking that references exist; read before changing lookup speed or testing a lot
---
Observed 2026-11-23 from this workspace:

- Crossref (polite pool, email sent) advertises 3 requests a second but answered 429 at about 2.5 a second and with 3 at once. One request at a time with a 0.5 s pause works, with occasional 429s that a retry absorbs.
- OpenAlex without a key allows about 100 searches a day (each search costs 10 of 1000 daily credits, shown in the `x-ratelimit-remaining` header). A 40-reference ML paper used 12 to 20 searches. Testing uses up the same allowance as real drafts.
- OpenAlex single-work lookups (`/works/<id or doi>`) cost 0 credits; filter requests cost 1; searches cost 10. Its `filter=doi:a|b` returned nothing for DOIs that Crossref and the single-work lookup both resolve (seen with DOIs containing brackets, and a whole group came back empty), so do not batch DOIs through the filter.
- Crossref accepts `filter=doi:a,doi:b` with `select=...,updated-by` and returns retraction/correction notices (incl. Retraction Watch) per work in one request.
- OpenAlex can hold two work records for one arXiv DOI, with different citation counts.
- Crossref does not list NeurIPS, ICLR or most arXiv-only papers; OpenAlex does. So when OpenAlex is unavailable, many ML references cannot be confirmed.
- Crossref often returns a later reprint (different year) for classic papers, which gives "ambiguous".

**Why:** the first attempts produced many "lookup failed" results from 429s, and the OpenAlex allowance is easy to burn while testing.

**How to apply:** test against papers already in the `sources` table where possible; do not clear that table casually; before a large test, read the remaining OpenAlex credits from the response header.

## Web lookup for open PDFs
Unpaywall (needs only a contact email) and Europe PMC answer without a key; ACL Anthology links can be built from the DOI (old ids upper case, new ids lower case; DOIs are stored lower case). Publisher PDF links that Unpaywall lists (for example The Lancet) usually refuse server downloads, so they still end as fetch failed. Paywalled books/journals (MIT Press) have no open copy anywhere.

## More places to look (added 2026-12-01)
Full text: HAL search API (fileMain_s), CORE v3 (no key needed, 5 requests per 10 s), the DOI landing page's citation_pdf_url tag, then a Brave web search (key; no free plan since Feb 2026, $5/month credit) only when nothing else gave a link. Abstracts: Semantic Scholar, OpenAlex, then Crossref's `abstract` (JATS) and the landing page's citation_abstract. Landing pages: only meta tags are read, robots.txt obeyed (Disallow only, Allow ignored), redirects followed by hand, page title must match the source title. Shadow libraries and upload sites (Sci-Hub, LibGen, Scribd, ResearchGate, Academia...) are on a never-use list. Existence: when Crossref and OpenAlex find nothing, a web search's DOIs are looked up in Crossref and judged like any catalogue answer.
**Why:** IEEE/Elsevier/Springer abstracts are missing from Semantic Scholar and OpenAlex; a test paper ended with 9 of 12 citations "Couldn't check".
**How to apply:** `oaCheckedIn` marker is now "web2"; sources not stored as full text before FINDERS_UPDATED_AT (fullText.ts) are looked up again. Not yet tested live against these services from this workspace.

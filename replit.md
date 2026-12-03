# PeerLens

PeerLens checks every citation in a researcher's uploaded PDF draft and labels each one "Exact passage", "Citation not supported" or "Couldn't check".

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 8080 in Replit; set via `PORT`)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- `artifacts/peerlens` — React frontend (pages in `src/pages`, theme in `src/index.css`)
- `artifacts/api-server` — Express API (routes in `src/routes`)
- `lib/db/src/schema` — database tables (source of truth)
- `lib/api-spec/openapi.yaml` — API contract (source of truth); run codegen after editing
- `lib/replit-auth-web` — `useAuth()` hook for sign-in state

## Architecture decisions

- Only three citation labels exist: exact_passage, citation_not_supported, couldnt_check. There is no "supported" label; anything uncertain is couldnt_check.
- The `events` table has no free-text column on purpose, so draft text cannot end up in it. Browsers may only post `visit` (home page loads); other event types are written by the server.
- The `users` table has extra sign-in columns (name, picture, updated_at) required by the login system, beyond the requested id/email/created_at/consented_at.
- LLM provider will be Groq through its OpenAI-compatible API (user's choice).

## Product

- Users: CS/ML grad and undergrad researchers at Cornell.
- Built so far: home page, sign-in, drafts dashboard, results page, admin page limited to emails in the `ADMIN_EMAILS` secret (comma-separated). Upload and steps 1 to 7 of the check are built (see the sections below); the results page for users is built (see its section below).
- Privacy rules: drafts are confidential; delete uploaded files and extracted text within 24 hours; never use drafts for training; never log draft text.
- Budget: close to $0. Use free APIs (Crossref, OpenAlex, arXiv, Semantic Scholar).

## User preferences

- The user is a beginner: explain changes in plain language.
- No green or "success" styling or wording anywhere; the app never tells users a citation is safe.
- Design: white background, dark navy text, deep teal accent, serif headings, sans-serif body, mobile friendly.

## Gotchas

_Populate as you build — sharp edges, "always run X before Y" rules._

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details

## Consent and account deletion
- A signed-in user must agree to the consent screen before uploading. The date is saved in `users.consented_at`.
- Every server route that accepts a draft (upload, re-upload) must use `requireConsent` from `artifacts/api-server/src/lib/consent.ts`. Pages that submit a draft are wrapped in `ConsentGate`.
- "Delete my account and all my data" removes the user row, drafts, citations, feedback and sessions. Usage events are kept as anonymous counts. Account deletion deletes the stored files before the rows.
- The consent screen's contact email is set in `artifacts/peerlens/src/lib/contact.ts`.

## Draft upload and file cleanup
- PDF only, 20 MB maximum. The browser asks the server for a private upload address, sends the file straight to private object storage, then asks the server to create the draft. The server checks the stored file itself (size and PDF header) before creating the row.
- Draft files live only under the private object storage directory. There is deliberately no route that serves a draft file back, and the object storage template's public and generic serving routes are not mounted. Do not add them.
- Every stored file must have a row that points at it (`drafts.storage_key` or `pending_uploads`), otherwise nothing will ever delete it. Delete the file before deleting the row.
- Events: `upload` for every draft; `reupload` as well when the same user already has a draft with the same or a similar file name (`earlier_draft_id` points at it). "Similar" compares file names only; the paper's title is not read yet.
- Cleanup (`artifacts/api-server/src/lib/cleanup.ts`) runs when the server starts and every hour after. It deletes files of drafts past `delete_after` and unfinished uploads older than one hour, and keeps draft and citation rows (minus the citing sentence). It logs only "deleted draft id X". It also deletes extracted text (see below).
- Admins can run cleanup from the /admin page.
- `@google-cloud/storage` must stay on version 7 (see `.agents/memory`).

## Background check of a draft
- Starts by itself after upload (`artifacts/api-server/src/lib/checkJob.ts`). It runs inside the API server, one draft at a time, outside any web request. Drafts left unfinished by a restart are picked up when the server starts; a draft is given up on after 3 real failures (`drafts.check_failures`); picking a check up again after a restart is not a failure (`check_resumes`, safety stop at 20).
- Status goes Checking → Done, or Failed with a message from `CHECK_ERRORS`. Messages must never contain draft text. Logs carry only the draft id and the kind of error.
- One bad reference or citation must never fail the draft: keep it as raw text / "Couldn't check" and continue.
- Steps 1 to 4 exist so far (step 3: do references exist; step 4: trust signals; both described below). Step 1: read the PDF, separate the main body from headers, footers, captions, footnotes, title block and tables (`lib/extract/`), split the reference list, find DOIs and arXiv ids by pattern, and ask the LLM for title, authors, year, venue. Step 2 (`lib/extract/citations.ts`, pattern matching only, no LLM): split the body into sentences, find numbered and author-year citations, link each to a reference, and save one `citations` row per sentence + reference pair, at most 150 per draft in reading order. Citations that cannot be linked are skipped and counted in `drafts.citation_markers_missed`; the total found is in `drafts.citations_found`. "Done" does not yet mean citations were checked: rows have no label yet. Later steps go where the comment in `checkJob.ts` says.
- LLM settings come from the secrets `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` (OpenAI-compatible, temperature 0). Without them references are kept as raw text and the draft still finishes. Only reference-list entries are sent to the LLM in this step, never body text.
- Extracted text is stored only in the `draft_extractions` table. Cleanup deletes the row once the draft is past `delete_after`; deleting the account deletes it too. Do not store draft text anywhere else (not in events, not in logs).
- Admins can view the extracted text of their own drafts on /admin, and run the check again. Admins cannot see other users' drafts; keep it that way.
- To try the extraction on a PDF file from the Shell: `pnpm --filter @workspace/api-server run extract -- path/to/file.pdf` (add `--all` to print everything, `--no-llm` to skip the LLM).
- `citations.citing_sentence` is draft text. Cleanup sets it to null once the draft is past `delete_after` (user's decision); the reference and label on the row are kept. Any later column that quotes the draft (for example an explanation) must be blanked there too, or must not quote the draft.
- Add `--citations` to the extract command to list the citations found.

## Checking that references exist (step 3)
- Code in `artifacts/api-server/src/lib/sources/`. Runs in the background check after the references are parsed, for every reference in the list (not only cited ones).
- Order: DOI in Crossref (then doi.org for DOIs Crossref does not issue) → arXiv id in the arXiv API (all ids of a draft in one request) → search Crossref, then OpenAlex. A search result counts only if the title similarity is 0.9 or more, the year is within 1 and a first author is named in the entry.
- Statuses: `found`, `not_found`, `ambiguous` (same title but year or authors do not fit; a DOI or arXiv id that leads to a different title; an entry that gives only the start of a longer title). No status (null) means a catalogue could not be asked; never turn that into `not_found`.
- `kind` is `paper` or `other`. "Not found" is a warning only for `paper`; for books, websites and software it means "couldn't check". "Found" gets no special colour or wording: it only says the work exists.
- Every request carries the contact email (`artifacts/api-server/src/lib/contact.ts`, keep equal to the frontend's `contact.ts`), goes one at a time per catalogue with a pause, and is retried. Requests are never logged: they contain reference titles.
- Results are cached in the `sources` table, shared across users and never deleted with an account. So nothing from a draft may be stored there: title lookups are keyed by a one-way hash, and all other columns come from the catalogue. `not_found` and `ambiguous` are asked again after 7 days.
- Without the LLM secrets there is no separated title; the search then uses a guessed title and accepts a result only if its title appears in the entry text.
- OpenAlex allows about 100 searches a day without a key. Optional secret `OPENALEX_API_KEY` is sent when set.
- Results are stored on the references in `draft_extractions` (deleted at 24 hours) and on the `citations` rows. A reference that is not cited in the body therefore has no lasting record yet.
- Add `--exists` to the extract command to run this check from the Shell.

## Trust signals of found sources (step 4)
- Code in `artifacts/api-server/src/lib/sources/trust.ts`. Runs after step 3, only for references with status `found`.
- Show evidence, not a score (user's rule): every fact is shown with where it comes from, and facts are never added up or ranked. "None found" gets no reassuring colour or wording.
- `retraction_status`: `retracted`, `has_notice` (shown as "Has correction/expression of concern"), `none_found`. Null means no catalogue that knows the work could be asked; never turn that into `none_found`. Evidence: Crossref's `updated-by` notices for the DOI (includes Retraction Watch) and OpenAlex's `is_retracted`. The notices themselves are saved (`retraction_notices`).
- `source_type`: journal, conference, preprint, book, website, news, other, from the Crossref type, else the OpenAlex type; a reference matched by its arXiv id is always `preprint`. The basis is saved in `source_type_basis`. `website` and `news` are in the list but nothing produces them yet: the catalogues do not list such sources.
- "journal" is shown as "Peer-reviewed journal" (user's wording), but the catalogues only say "journal article"; they do not confirm peer review.
- Also saved: publisher, venue, `cited_by_count` (OpenAlex).
- Cached on the `sources` row and asked again after 30 days, because papers are retracted later. Copied to the references in `draft_extractions` (with evidence) and to the `citations` rows.
- Only DOIs and catalogue ids are sent in this step. OpenAlex is asked one work at a time, which does not use the daily search allowance.
- To look up one source from the Shell: `pnpm --filter @workspace/api-server run lookup -- "10.1016/S0140-6736(20)31180-6" arXiv:1412.6980` (quote DOIs that contain brackets).
- `test-papers/` holds small made-up PDFs for trying the app (see its README).

## Full text of open-access sources (step 5)
- Code in `artifacts/api-server/src/lib/sources/fullText.ts`. Runs after the citations are found, only for found references that are cited in the body.
- Only these links are ever downloaded (user's rule): arXiv's own PDF for a source with an arXiv id, the open-access PDF links returned by OpenAlex (`open_access`, `best_oa_location`, `locations`) and Semantic Scholar (`openAccessPdf`, or the arXiv id it lists), and the web lookup below. Publisher pages are never scraped and no search engine is used.
- Web lookup (`sources/webLookup.ts`, user's request to reduce "Couldn't check"): when OpenAlex and Semantic Scholar list no PDF, or their links fail, ask Unpaywall and Europe PMC by DOI, build the ACL Anthology link for DOIs 10.18653/v1/..., and search arXiv by title (accepted only at title similarity 0.9). Asked once per source (`oa_checked_in` contains "web"); a service that cannot be reached gives `catalogue_unreachable`, never "no open version". Downloaded files still go through the same title check. Many publishers (Lancet, MIT Press) still refuse bots or have no open copy; those stay "Couldn't check" with the Cornell Library message. 30 seconds per file at most; 40 MB at most; the file must be a PDF.
- A file from a link other than the cited arXiv id's own PDF must show the catalogue's title on its first two pages, otherwise it is rejected as `wrong_document`.
- The text is read with the step 1 layout rules (`extractSourceText` in `lib/extract/index.ts`): main body plus abstract. Headers, footers, captions, footnotes, acknowledgements and the source's own reference list are left out. Passages must never come from the source's reference list (user's rule).
- Stored in the `source_texts` table as numbered paragraphs (with page and section), each with numbered sentences. One row per work (`arxiv:<id>`, `doi:<doi>` or `openalex:<id>`), shared by all drafts, never deleted with an account. It holds public papers only, never draft text.
- Status per source: `stored`, `no_open_version` (asked again after 30 days), `fetch_failed` (tried again after 1 day; the reason is in `problem`).
- Citations of a source that is not stored get the label `couldnt_check`. For `no_open_version` the explanation is the user's exact sentence: "The source isn't openly available (it may be paywalled). Check it through the Cornell Library." For `fetch_failed` a second sentence is used (`FETCH_FAILED_EXPLANATION`).
- Admin page: each reference shows what was stored and from which website, with "Show text" for the numbered text.
- Add `--exists --sources` to the extract command to run this step from the Shell.

## Finding the passage in the source (step 6)
- Code in `artifacts/api-server/src/lib/passages/`. Runs after step 5, for every citation whose source text is stored. Needs the LLM settings; without them no passage is looked for and the citation keeps no label.
- Works like a featured snippet (user's rule): the passage is picked from text that already exists in the source. The AI model never writes passage text. It is shown numbered sentences (`P3-S2`) and replies only with `{ "sentence_ids": [...] }`; the app builds the passage from the stored sentences.
- The choosing instruction says the citing sentence may be wrong (another number, scope or wording) and the model must still choose the matching sentences, including ones that contradict it; "none" only when the source does not discuss the subject. Without that wording wrong sentences ended as "Couldn't check" because the model found nothing that "matched".
- Round 1: keyword search (BM25) over the source, the best 20 pieces re-ranked by a small reranker model that runs inside the server (`Xenova/ms-marco-MiniLM-L-6-v2`, downloaded once from huggingface.co; falls back to keyword order if it cannot load), the best 3 shown to the AI model, which chooses 1–3 sentences or none.
- Round 2, only if round 1 chose nothing: the AI model writes 2–3 search questions, the source is searched with each, the results are merged without the pieces already shown, and the model chooses once more. Never more than 2 rounds (cost).
- Long paragraphs are shown in pieces of at most 4 sentences (sentences cut at 350 characters) to keep requests small; sentence numbers stay those of the stored paragraph.
- Safety net in code: ids that do not exist or were not shown are thrown away and counted; every piece of the passage must appear in the stored source text (ignoring whitespace and hyphens). The counts are logged per draft and saved per citation (`passage_ids_rejected`).
- Saved on the citation: `passage` (pieces that are not adjacent are separated by " […] "), `passage_location` ("Page 4"), `passage_sentence_ids`, `passage_round` (1 or 2).
- No passage after 2 rounds: label `couldnt_check`, explanation "We couldn't find the part of the source this sentence relies on." (user's sentence). AI service unreachable: `couldnt_check` with `PASSAGE_ERROR_EXPLANATION`. A found passage gets no label yet; judging it is a later step.
- The search questions come from draft text: they are never stored or logged.
- From the Shell: add `--exists --sources --passages=10` to the extract command (`--retrieval-only` shows the search results without asking the AI model).

## Deciding the label with three AI judges (step 7)
- Code in `artifacts/api-server/src/lib/judges/`. Runs after step 6. Every citation row now gets one of the three labels; no other label may ever be created.
- User's rule: a wrong "looks fine" is much worse than a missed problem, so anything unsure is `couldnt_check`.
- Judges: judge 1 = `LLM_MODEL` (`LLM_BASE_URL`, `LLM_API_KEY`); judges 2 and 3 = `LLM_MODEL_2` / `LLM_MODEL_3` with `LLM_BASE_URL_n` and `LLM_API_KEY_n`. If a base URL or key is missing, the judge uses judge 1's provider with its own model name. A judge with no model name votes "unclear".
- All judges get the same instructions (`panel.ts`, temperature 0) and return `{ verdict, mismatch_type, explanation, confidence }`. An answer that is not valid, or that does not arrive in time, counts as "unclear".
- Cost: judge 1 is asked first; if it says "unclear" the others are not asked. Judges are not asked at all when the source is retracted or there is no passage.
- The label is decided in code (`decide.ts`), in this order: 1 source retracted → not supported; 2 paper-like reference not found → not supported; 3 no source text or no passage → couldn't check; 4 at least 2 judges say "mismatch" with average confidence ≥ 0.8 → not supported, with the most common mismatch type and judge 1's sentence (or the next mismatch judge's); 5 all 3 judges say "matches" → exact passage; 6 everything else → couldn't check.
- The two values to compare in tests are settings, not code: `JUDGE_EXACT_PASSAGE_RULE` (`unanimous`, the default, or `majority`) and `JUDGE_MISMATCH_MIN_CONFIDENCE` (default 0.8). The values used are saved on each row (`judge_rules`).
- Saved on the citation: `label`, `explanation`, `label_rule` (which rule decided), `mismatch_type`, `judge_answers` (every judge's answer).
- A judge's sentence can repeat words of the draft. The cleanup therefore removes the judges' sentences at 24 hours and replaces the explanation of "mismatch" rows with a general sentence; verdicts, types and confidences stay. Judge input and output are never logged.
- The citing sentence and the passage are sent to every judge's provider.
- From the Shell: add `--judge` after `--passages=10` on the extract command.

## Results page (/drafts/:id)
- `artifacts/peerlens/src/components/citation-results.tsx`, shown on the draft page once the status is Done.
- Summary sentence is the user's wording: "We checked N citations: X Citation not supported, Y Couldn't check, Z Exact passage." Rows are ordered not supported → couldn't check → exact passage, then by position in the draft.
- This note is always shown under the summary and must stay (user's wording, in `EXACT_PASSAGE_NOTE`): "Exact passage means we found the passage your sentence seems to rely on. It does not mean your citation is correct. Read it and decide."
- Badge colours: red for not supported, amber for couldn't check, blue for exact passage. Never green.
- Each row: citing sentence with the marker highlighted, explanation, reference (title, authors, year) with a link to doi.org or the arXiv page, trust chips, and "See the source" (sentence and passage side by side, with the source's page). The button is only shown when there is a passage.
- `citations.marker`, `reference_authors` and `reference_year` exist for this page. The marker is draft text and is removed with the citing sentence at 24 hours; after that the row says the sentence was deleted.
- Authors and year come from the AI model's reading of the reference entry; without them the row shows the entry's raw text.
- A citation with no label is shown as "Couldn't check".
- The judges' individual votes are shown on the admin page only.

## Evaluation tab (/admin#evaluation)
- For testing the checker on labelled datasets. Admins only. Server code in `artifacts/api-server/src/lib/evaluation/` and `routes/evaluation.ts`; page in `artifacts/peerlens/src/components/evaluation/`.
- Tables `eval_datasets`, `eval_rows`, `eval_runs`, `eval_results` are kept apart from drafts: no `upload` events, not touched by the 24-hour cleanup, shared by all admins. They must hold only public or team-made examples, never text from a real user's draft.
- CSV columns: id, dataset_name, citing_sentence, reference_title, doi_or_arxiv, source_text (optional), true_label (wrong/correct; SUPPORT/CONTRADICT are accepted, NOT ENOUGH INFO rows are skipped and counted), chatgpt_answer and claude_answer (flag/fine/empty). A file with any unusable row is rejected whole, with the row numbers. One dataset per dataset_name. 60 MB and 20,000 rows at most.
- Each row goes through the real steps (exists → trust signals → source text → passage → judges) with the same functions the draft check uses. With `source_text` the source is not fetched and never stored in `source_texts`; such a row is looked up in the catalogues only if it has a DOI or arXiv id (title searches are slow and limited to about 100 a day), and "not found" does not decide its label.
- One run at a time, rows one after another, in the background. A row the AI service did not answer for is "error" and is left out of the scorecard; after 5 such rows in a row the run stops and can be continued later. Runs going when the server restarts are marked stopped, not restarted.
- `eval_results` stores the facts (passage, each judge's vote), not a label. Labels for the three voting rules (judge 1 only, majority, unanimous) are worked out from the same votes in `score.ts`, so one run gives all three columns, and "Score again" with another confidence threshold or rule makes a new saved run without asking the models.
- "Flagged" = labelled "Citation not supported". Thresholds are in `THRESHOLDS` in `score.ts` (user's numbers): 70% of wrong flagged, 5 points ahead of ChatGPT and of Claude, at most 30% of correct flagged, at most 10% of wrong labelled "Exact passage", at least 98% of passages word for word. A met threshold is shown in navy text, never green.
- The verbatim check here is stricter than the one in step 6: every piece of the passage must be in the source text, treating only runs of whitespace as equal.
- Cost per row = tokens reported by the AI service × the prices entered for the run (0 on the free plan). "Judge 1 only" counts the main model's tokens only.
- `test-papers/eval-sample-10.csv` is a made-up 10-row file for trying the tab.

## Metrics tab (/admin#metrics) and events
- `events.type` is one of visit, signup, consent, upload, reupload, fix, feedback_right, feedback_wrong, llm_call. The table has no text column; `llm_call` rows carry only `tokens_in` / `tokens_out` numbers. Browsers may still only post `visit`.
- "Drafts uploaded" counts every `upload` event, re-uploads included (a re-upload writes both `upload` and `reupload`). Days are New York time.
- Test 1 threshold (uploads ÷ visits at least 20%) and the Checkpoint 2 rule (10 uploads before the end of Wed 25 Nov 2026, New York time) are constants at the top of `routes/metrics.ts`.
- `llm_call` is written from `countUsage` in `lib/llm.ts` for every request outside `meterUsage()`. Evaluation requests are metered and therefore not counted there. This includes requests made from the Shell scripts.
- Label totals count rows of `citations` by `label`; those rows outlive the 24-hour cleanup.
- Results page: each citation has "Was this label right?" (Right / Wrong) and "I fixed this". Only the first answer counts (`feedback` has a unique index on citation + user; `citations.fixed_at`). Both record an event with the draft id.
- Consent is counted once, when `consented_at` is first set.

## Home page
- Sections: hero, "About 1 in 6 citations misstate their source." (Baethge & Jergas, 2025), three steps, the three labels with the reason there is no green label, privacy (24 hours, never used for training), footer with team names and the contact email from `lib/contact.ts`.

## Abstract fallback and uploaded cited papers (user's request to reduce "Couldn't check")
- Abstract fallback (`sources/abstracts.ts`, called from `fullText.ts`): when no open full text exists (no link, or every download failed), the public abstract from Semantic Scholar (by DOI) or OpenAlex is stored in `source_texts` as one paragraph with `kind = "abstract"` (a full text replaces it; abstracts are looked at again after 30 days). Needs at least 200 characters and 2 sentences. If the catalogues cannot be asked, the original "no open version" outcome stays.
- Citations checked this way have `citations.source_basis = "abstract"`. Rules in `decide.ts`: "Exact passage" still needs all 3 judges, with a message that only the abstract was compared; only a mismatch of type "number" or "wrong population or setting" can give "Citation not supported" (with a note that only the abstract was used); "not mentioned", "scope" and "strength of wording" become "Couldn't check" because the body may cover them.
- Upload of a cited paper (`lib/sourceUpload.ts`, `POST /drafts/{id}/sources`, button "Upload a PDF of this paper" on couldn't-check and abstract-only rows): same two-step private upload as drafts. The PDF is deleted as soon as its text is read; the text lives only in `draft_source_uploads` (private to the draft, deleted by cleanup at 24 hours and with the draft/account). It is never written to `source_texts`. The PDF's opening pages must show the reference's title (same test as downloaded files). Only that reference's citations are checked again, in the background (`citations.rechecking` while running; results page polls). Source basis `uploaded`.

## More places to find cited papers (branch improve-source-access)
- Semantic Scholar is used only when `SEMANTIC_SCHOLAR_API_KEY` is set (without a key it refuses too often). Other optional keys: `CORE_API_KEY`, `BRAVE_SEARCH_API_KEY`. The new finders (Crossref and landing-page abstracts, HAL, CORE, landing-page `citation_pdf_url`, optional Brave search) read only bibliographic meta tags and obey robots.txt; this relaxes the earlier "never scrape publisher pages" rule at the user's request.
- If a catalogue could not be asked, the web lookup and the abstract fallback still run; nothing is saved as "no open version", so the source is tried again next time.
- Results page: couldn't-check citations whose source was found but whose full text we lack show "Open through Cornell Library" (constants at the top of `citation-results.tsx`) and "Upload this PDF".

## Check timings
- Every check saves numbers only (step times in ms, counts, outside requests per catalogue) in `drafts.check_timings` (`lib/timing.ts`); the last 10 of the admin's own drafts show on /admin under "How long the last checks took".
- Slowest step is passage search: Groq's ~8,000 tokens a minute limit makes calls wait and retry. Smaller requests (3 pieces of 4 sentences) helped only a little; a provider with a higher allowance is the real fix.

## Saved progress, passage cache, per-model limits (branch speed-and-reliability)
- The database pool has an `error` handler (`lib/db/src/index.ts`). Without it, Postgres closing an idle connection crashed the whole server, which produced the 500s on health checks.
- Steps 1 to 5 are saved in `draft_extractions` (`steps_done = 'sources'`) and empty `citations` rows are created. Each citation's passage, judge answers and label are saved when that citation finishes. After a restart the check skips the saved steps and carries on with the first citation without a label. Re-running from admin clears `steps_done`.
- `passage_cache` (shared table): key = one-way hash of source text + citing sentence; value = sentence numbers and round only. The passage is rebuilt from the stored source and re-checked word for word. Judge answers are NOT cached in a shared table because their sentences can repeat draft words. Uploaded papers are never cached there.
- Each piece shown to the passage model is cut at about 1,200 characters; top 3 pieces by BM25 + local reranker.
- `lib/llm.ts` reads Groq's `x-ratelimit-remaining-tokens` / `reset-tokens` per model and waits only when a question would not fit. Optional secret `LLM_MODEL_PASSAGE` gives the passage step its own model (same provider and key). Counts `ai_calls`, `ai_tokens_in/out`, `ai_429`, `ai_waits_for_limit` go in `check_timings.requests`.

## Free access improvements (branch free-access-improvements)
- `SEMANTIC_SCHOLAR_API_KEY` is sent as `x-api-key` for every Semantic Scholar call (1.1 s pause, one at a time). Batch lookup (`semanticScholarBatch`) saves `s2_paper_id` and `s2_abstract` on `sources`; `findAbstract` uses the saved abstract first. `/paper/search/match` is a title fallback in `existence.ts`; its result is judged like any catalogue record.
- Snippets (`sources/snippets.ts`): for citations with no full text, the citing sentence is sent to `snippet/search` for that paper. Kinds body/abstract only, stored per draft in `draft_snippets` (hash of the sentence, never the sentence), deleted by cleanup. Basis `snippets`: Exact passage allowed; Not supported only for a clear clash (not "not mentioned"/"scope"); otherwise Couldn't check.
- When no passage matches, the closest one is judged (`passage_differs`); it can never be Exact passage. Mismatch type "contradicts" added.

## Token limits, daily allowance, judge order (branch free-access-improvements)
- Judge replies are capped at 400 tokens (`JUDGE_MAX_TOKENS`); a reply cut off is asked once more with double the cap (max 1,000), only a second cut-off counts as "unclear". Passage calls are capped at 300. gpt-oss models run with reasoning "low", qwen3 with "none" (dropped for a model that answers 400). Per-model judge output tokens are saved in `check_timings.requests` (`judge_out_tokens:<model>`, `judge_replies:<model>`, `judge_out_max:<model>`, also `tokens_in/out:<model>`).
- Order: judge 1 and judge 2 are always asked (no shortcut on "unclear"); judge 3 only if `needsThirdJudge` says it can change the label, else recorded as "skipped".
- "Citation not supported" for existence needs positive evidence: a DOI that does not resolve or an arXiv id that does not exist (`idDoesNotExist`, set in `existence.ts`). A reference merely missing from the catalogues is "Couldn't check".
- Optional secrets `LLM_MODEL_PARSE` (reference parsing) and `LLM_MODEL_PASSAGE` fall back to `LLM_MODEL`. `LLM_DAILY_TOKEN_LIMITS="model=limit,..."` is optional: the daily limit is otherwise learned from the service's first "tokens per day" refusal.
- `lib/llmLimits.ts` counts tokens per model and UTC day (`llm_model_usage`) and keeps the rate-limit headers and any refusal (`llm_model_state`); shown on /admin. A new check is held when a model is refused or has under max(10%, 20,000) tokens left; a refusal mid-check (`LlmLimitError`) also holds it, without counting a failure. `drafts.waiting_for_limit_until` drives the user message; a timer restarts the check after the reset.
- Admin "Check again" keeps parsed references, source texts, passages and judge answers; only citations whose judges gave no usable answer are redone.
- Waiting after a daily refusal (`llmLimits.ts`): wait at least the "try again in" time (or retry-after header); with none, 30, then 60, then 120 minutes (longest). A refusal's Limit/Used/Requested numbers give the free tokens and how fast they come back (Groq's daily allowance is a rolling 24 hours); a draft starts only when its share of the estimated need (2,000 per unfinished citation, +3,000 for reference parsing, split equally over the models in use) fits. Groq does not report daily tokens in headers, so this comes from refusals only. The draft page shows the estimated retry time (`waitingUntil`).
- Kill switch (`lib/pause.ts`, table `app_settings`, card at the top of /admin): while on, no draft check starts, a running check stops before its next step or AI call (`ChecksPausedError`, a kind of `LlmLimitError`, so nothing becomes "Couldn't check"), and `askProvider` makes no call. Held drafts poll every minute. With no saved choice it counts as paused, so after a restart or first deploy nothing starts until an admin presses Resume.
- Metrics tab: Test 1 shows only the number of sign-ups, plus a Drafts uploaded count. No thresholds and no Checkpoint 2 (user's request).

---
name: LLM provider limits (Groq free tier)
description: Observed free-tier limits that decide which model and how many AI requests a draft can afford
---
Groq's published free-tier limits, re-read on 2026-11-30 (console.groq.com/docs/rate-limits.md): the chat models offered are `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`, each 30 requests/min, 1,000 requests/day, 8,000 tokens/min, 200,000 tokens/day, counted per model. The llama models from earlier lists are no longer in the table.

**Why:** the user's budget is about $0 and they chose Groq, so these limits cap how many citations can be checked per day (a passage search is 1–3 requests of roughly 1.3k tokens; judging adds 1–3 short requests).

**How to apply:** keep requests per citation small and bounded; process citations one after another; re-read the limits page before choosing a model name, because the list changes. Groq alone offers only two model families, so a third judge from a different family needs a second provider.

A real Groq key starts with `gsk_` and is about 56 characters. On 2026-11-30 the stored `LLM_API_KEY` was 11 characters and Groq answered 401; check the key's shape (never its value) before debugging "the AI model could not be asked".

## Other providers checked for a third judge (2026-11-30)
The user's rule is that drafts are never used for training, so a free tier that trains on inputs is out.
- Google Gemini API free tier: pricing page says content is "used to improve our products" on the free tier (not on paid). Not usable for draft text.
- Mistral API: inputs may be used for training by default, but there is an opt-out toggle in the Admin panel ("Data usage for improving our services"); separate from the Vibe toggle. Usable only after the user turns it off. Free-plan limits are shown only inside the account (admin.mistral.ai/plateforme/limits).
- Cerebras: no permanent free tier ($5 credits, 30 days) and it serves the same model families as Groq, so no extra diversity.
- Groq: does not retain inference inputs by default; Zero Data Retention can be switched on in Data Controls.
**How to apply:** re-read the provider's own data-use page before sending draft text to any new AI service.
- Mistral, 2026-11-30: a fresh key lists models (200 on /models) but chat requests return 402 "You need a subscription to access this API" (`billing_no_api_budget_configured`) until the user activates a plan in the console. Listing models is therefore not proof a key can be used; send one tiny chat request. Model picked for judge 3 once it works: `mistral-medium-2604` (pinned version so test runs stay comparable).

## Daily token cap of the main Groq model
openai/gpt-oss-120b has about 200,000 tokens a day (rolling). A few full test runs use it up, after which every request answers 429 and shell scripts look "stuck" for many minutes (retries). Check with one request and read the error text. For tests, override the main model inline (`LLM_MODEL=qwen/qwen3.8-27b`).

Groq on this key (checked Dec 2026): chat models are only gpt-oss-120b, gpt-oss-20b, qwen3.8-27b (8,000 tokens/min each), gpt-oss-safeguard-20b (2,000/min, rejects JSON mode) and allam-2-7b (6,000/min, weak). Daily limit appears only in 429 messages (120b: 200,000/day, rolling window); the app learns it from there.
Groq's daily token allowance is a rolling 24 h, not a midnight reset; a refusal's "try again in" is for the size of that request only, so a bigger request gets a longer wait.

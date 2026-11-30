---
name: LLM provider limits (Groq free tier)
description: Observed free-tier limits that decide which model and how many AI requests a draft can afford
---
Groq's published free-tier limits, re-read on 2026-11-30 (console.groq.com/docs/rate-limits.md): the chat models offered are `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`, each 30 requests/min, 1,000 requests/day, 8,000 tokens/min, 200,000 tokens/day, counted per model. The llama models from earlier lists are no longer in the table.

**Why:** the user's budget is about $0 and they chose Groq, so these limits cap how many citations can be checked per day (a passage search is 1–3 requests of roughly 1.3k tokens; judging adds 1–3 short requests).

**How to apply:** keep requests per citation small and bounded; process citations one after another; re-read the limits page before choosing a model name, because the list changes. Groq alone offers only two model families, so a third judge from a different family needs a second provider.

A real Groq key starts with `gsk_` and is about 56 characters. On 2026-11-30 the stored `LLM_API_KEY` was 11 characters and Groq answered 401; check the key's shape (never its value) before debugging "the AI model could not be asked".

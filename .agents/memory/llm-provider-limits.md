---
name: LLM provider limits (Groq free tier)
description: Observed free-tier limits that decide which model and how many AI requests a draft can afford
---
Groq's published free-tier limits on 2026-11-23 (console.groq.com/docs/rate-limits.md): the chat models offered are `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`, each 30 requests/min, 1,000 requests/day, 8,000 tokens/min, 200,000 tokens/day. The llama models from earlier lists are no longer in the table.

**Why:** the user's budget is about $0 and they chose Groq, so these limits cap how many citations can be checked per day (a passage search is 1–3 requests of roughly 1.3k tokens).

**How to apply:** keep requests per citation small and bounded; process citations one after another; re-read the limits page before choosing a model name, because the list changes.

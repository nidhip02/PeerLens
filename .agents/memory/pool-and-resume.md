---
name: Pool error crash and resume design
description: Why the published server crashed and how check resume/caching decisions were made
---
Published server crashed when Postgres closed an idle pooled connection: an unhandled pool 'error' event exits Node. Health-check 500s were the restart gap, not a blocked event loop.
**Why:** PDF reading measured ~0.2 s, so it was not moved off the main thread.
**How to apply:** keep `pool.on('error')`. Check progress is saved per citation; only real thrown errors count toward the 3-failure limit. Shared `passage_cache` holds hashes + sentence ids only; never put judge explanations there (they quote draft words).

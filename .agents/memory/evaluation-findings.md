---
name: Evaluation tab findings
description: What the first evaluation run showed about the checker, and pitfalls met while building the evaluation
---
- First run (made-up 10-row sample, 2026-11-30): 4 of 5 wrong examples ended as "Couldn't check" because the passage step chose no sentence when the claim's number or scope differed from the source; only 1 of 5 was flagged. All 5 correct ones got "Exact passage". The weak point for the "70% of wrong flagged" threshold is the passage step, not the judges.
  **How to apply:** to raise the flag rate, look first at the passage chooser's instruction ("choose none if unrelated") before touching judge prompts or voting rules.
- A catalogue outage (OpenAlex answering 503) makes each title search take minutes because of polite retries. Evaluation rows with their own source text therefore skip title searches.
- Drizzle renders columns without their table name in a single-table select, so a correlated subquery written with `${table.column}` silently compares the wrong columns. Write the table names out in such subqueries.
- A second API server started from the shell for admin tests must not use `pkill -f` with a pattern that is also in its own command line (it kills the shell).

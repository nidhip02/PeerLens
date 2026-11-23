# PeerLens

PeerLens checks every citation in a researcher's uploaded PDF draft and labels each one "Exact passage", "Citation not supported" or "Couldn't check".

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 5000)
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
- Built so far: home page, sign-in, drafts dashboard, placeholder results page, admin page limited to emails in the `ADMIN_EMAILS` secret (comma-separated). No upload or citation checking yet.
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
- "Delete my account and all my data" removes the user row, drafts, citations, feedback and sessions. Usage events are kept as anonymous counts. When file storage is added, account deletion must also delete the stored files.
- The consent screen's contact email is set in `artifacts/peerlens/src/lib/contact.ts`.

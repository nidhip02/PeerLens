# PeerLens

PeerLens checks every citation in a researcher's uploaded PDF draft. For each citation it finds the passage in the cited paper and labels it "Exact passage", "Citation not supported" or "Couldn't check". It is built for computer science and machine learning researchers at Cornell.

## Prerequisites

- Node.js 24
- pnpm (`npm install -g pnpm`)
- A PostgreSQL database (version 16 was used)

## Install

```bash
pnpm install
```

## Settings (environment variables)

Copy the names from [`.env.example`](.env.example) into your environment. Never commit real values.

| Name | What it is for | Required? | Example |
|---|---|---|---|
| `DATABASE_URL` | Connection to your PostgreSQL database | Required | `postgres://user:password@localhost:5432/peerlens` |
| `PORT` | Port a service listens on. Set it for each service separately | Required | API `8080`, web `24240` |
| `BASE_PATH` | URL prefix of the web frontend | Required (web only) | `/` |
| `NODE_ENV` | `development` or `production` | Optional | `production` |
| `LOG_LEVEL` | How much the API server logs | Optional (default `info`) | `info` |
| `LLM_BASE_URL` | AI service address (OpenAI-compatible) | Needed for checking | `https://api.groq.com/openai/v1` |
| `LLM_API_KEY` | Key for the AI service | Needed for checking | `your-key-here` |
| `LLM_MODEL` | Model name for judge 1 and the other AI steps | Needed for checking | `openai/gpt-oss-120b` |
| `LLM_MODEL_2`, `LLM_MODEL_3` | Model names for judges 2 and 3 | Optional | `your-model-name` |
| `LLM_BASE_URL_2`, `LLM_BASE_URL_3` | Address for judge 2 / 3 (falls back to judge 1's) | Optional | `https://api.example.com/v1` |
| `LLM_API_KEY_2`, `LLM_API_KEY_3` | Key for judge 2 / 3 (falls back to judge 1's) | Optional | `your-key-here` |
| `JUDGE_EXACT_PASSAGE_RULE` | `unanimous` (default) or `majority` | Optional | `unanimous` |
| `JUDGE_MISMATCH_MIN_CONFIDENCE` | Minimum average confidence for "not supported" | Optional (default `0.8`) | `0.8` |
| `ADMIN_EMAILS` | Comma-separated emails allowed to open the admin page | Optional | `you@example.edu` |
| `OPENALEX_API_KEY` | Raises the OpenAlex search allowance | Optional | `your-key-here` |
| `MODEL_CACHE_DIR` | Where the small reranker model is downloaded and kept | Optional (default: system temp folder) | `/var/cache/peerlens-models` |
| `ISSUER_URL` | Sign-in provider address | Replit only, optional | `https://replit.com/oidc` |
| `REPL_ID` | Id of the Replit project, used for sign-in | Replit only | `your-repl-id` |
| `PRIVATE_OBJECT_DIR` | Private folder for uploaded PDFs | Replit only | `/your-bucket/private` |
| `PUBLIC_OBJECT_SEARCH_PATHS` | Public file folders (storage template setting) | Replit only | `/your-bucket/public` |

## Create the database tables

With `DATABASE_URL` set:

```bash
pnpm --filter @workspace/db run push
```

## Run it (development)

Two programs must run **at the same time**:

```bash
# 1. API server, port 8080
PORT=8080 pnpm --filter @workspace/api-server run dev

# 2. Web frontend, port 24240
PORT=24240 BASE_PATH=/ pnpm --filter @workspace/peerlens run dev
```

The frontend calls the API at `/api/...` on its own address, and the frontend does not forward those requests itself. Something in front of both (on Replit, its built-in router) must send `/api` requests to the API server (port 8080) and everything else to the frontend (port 24240). Without that, run a small reverse proxy such as nginx or Caddy.

## Production

```bash
pnpm run build                      # typecheck, then build every package
```

- Start the built API server: `PORT=8080 NODE_ENV=production node --enable-source-maps artifacts/api-server/dist/index.mjs`
- Serve the built frontend: either `PORT=24240 BASE_PATH=/ pnpm --filter @workspace/peerlens run serve`, or host the files in `artifacts/peerlens/dist/public` on any static host (send unknown paths to `index.html`).
- Health check for the API: `/api/healthz`

## Other useful commands

| Command | What it does |
|---|---|
| `pnpm run typecheck` | Checks types in all packages |
| `pnpm --filter @workspace/api-spec run codegen` | Regenerates the API client and validation code from `lib/api-spec/openapi.yaml` |
| `pnpm --filter @workspace/api-server run extract -- path/to/file.pdf` | Tries PDF extraction on a file (add `--all`, `--no-llm`, `--citations`, `--exists`, `--sources`, `--passages=10`, `--judge`) |
| `pnpm --filter @workspace/api-server run lookup -- "10.1016/S0140-6736(20)31180-6" arXiv:1412.6980` | Looks up sources by DOI or arXiv id |

`test-papers/` has small made-up PDFs for trying the app.

## Limitations outside Replit

- **Sign-in uses Replit login.** It will not work elsewhere unless you replace it.
- **Uploaded PDFs use Replit file storage.** Uploading will not work elsewhere unless you replace it.

Everything else (database, AI service, source lookups) is portable. Without sign-in and upload you can still run the code and the command-line scripts above.

## Keeping the app live

The running app is hosted by publishing from Replit. This GitHub repository holds the code only; it does not host or update the live app, and nothing syncs automatically between the two.

## Folder layout

- `artifacts/peerlens` — the web frontend (React)
- `artifacts/api-server` — the API server (Express): routes, background check, scripts
- `artifacts/mockup-sandbox` — design preview tool (not part of the product)
- `lib/db` — database tables (Drizzle)
- `lib/api-spec` — the API description (OpenAPI) and code generation
- `lib/api-zod`, `lib/api-client-react` — generated validation and client code
- `lib/replit-auth-web` — sign-in hook for the frontend
- `test-papers` — made-up PDFs for testing
- `scripts` — workspace helper scripts

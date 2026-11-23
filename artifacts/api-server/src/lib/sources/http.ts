import { CONTACT_EMAIL } from "../contact";

// Polite requests to the open catalogues: our contact email on every request,
// a pause between requests to the same catalogue, and a few retries.
//
// Nothing about a request is ever logged: the address contains the title of
// a reference from a draft.

export type Catalogue = "crossref" | "openalex" | "arxiv" | "doi.org";

// Pause after each request to the same catalogue.
// Crossref allows 3 a second; arXiv asks for one every 3 seconds.
const PAUSE_MS: Record<Catalogue, number> = { crossref: 500, openalex: 150, arxiv: 3000, "doi.org": 200 };
const ATTEMPTS = 4;
const TIMEOUT_MS = 20_000;

// The catalogue could not be asked (down, too busy, daily limit used up).
// This is different from "the catalogue answered: no such paper".
export class LookupFailedError extends Error {
  constructor(public catalogue: Catalogue) {
    super(`lookup failed: ${catalogue}`);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// Set when a catalogue says our allowance is used up, so we stop asking.
const blockedUntil = new Map<Catalogue, number>();

// One request at a time per catalogue, with a pause after each. The
// catalogues limit both how often and how many at once we may ask.
const lines = new Map<Catalogue, Promise<unknown>>();
function inTurn<T>(catalogue: Catalogue, task: () => Promise<T>): Promise<T> {
  const run = (lines.get(catalogue) ?? Promise.resolve()).then(task);
  lines.set(
    catalogue,
    run.then(
      () => sleep(PAUSE_MS[catalogue]),
      () => sleep(PAUSE_MS[catalogue]),
    ),
  );
  return run;
}

export interface Answer {
  status: number;
  body: string;
}

// Returns the answer for any status below 500 except 429. Throws
// LookupFailedError when the catalogue cannot be reached after the retries.
export async function politeGet(catalogue: Catalogue, url: string): Promise<Answer> {
  if ((blockedUntil.get(catalogue) ?? 0) > Date.now()) throw new LookupFailedError(catalogue);

  for (let attempt = 1; ; attempt++) {
    let wait = 1500 * 2 ** (attempt - 1);
    try {
      const response = await inTurn(catalogue, () =>
        fetch(url, {
          headers: { "User-Agent": `PeerLens/1.0 (mailto:${CONTACT_EMAIL})`, Accept: "application/json, application/atom+xml" },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        }),
      );
      if (response.status !== 429 && response.status < 500) return { status: response.status, body: await response.text() };

      const retryAfter = Number(response.headers.get("retry-after"));
      if (response.status === 429 && (retryAfter > 30 || response.headers.get("x-ratelimit-remaining") === "0")) {
        // The allowance for the day is gone. Waiting a few seconds will not help.
        blockedUntil.set(catalogue, Date.now() + 60 * 60 * 1000);
        throw new LookupFailedError(catalogue);
      }
      if (retryAfter > 0) wait = Math.max(wait, retryAfter * 1000);
      // Still "too many requests" after every retry: leave it alone for a while.
      if (response.status === 429 && attempt >= ATTEMPTS) blockedUntil.set(catalogue, Date.now() + 10 * 60 * 1000);
    } catch (error) {
      if (error instanceof LookupFailedError) throw error;
      // Network problem or timeout: retried below.
    }
    if (attempt >= ATTEMPTS) throw new LookupFailedError(catalogue);
    await sleep(wait);
  }
}

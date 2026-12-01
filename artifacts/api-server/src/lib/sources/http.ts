import { CONTACT_EMAIL } from "../contact";

// Polite requests to the open catalogues: our contact email on every request,
// a pause between requests to the same catalogue, and a few retries.
//
// Nothing about a request is ever logged: the address contains the title of
// a reference from a draft.

export type Catalogue = "crossref" | "openalex" | "arxiv" | "doi.org" | "semanticscholar" | "unpaywall" | "europepmc";

// Pause after each request to the same catalogue.
// Crossref allows 3 a second; arXiv asks for one every 3 seconds.
// Semantic Scholar allows about one a second without a key.
const PAUSE_MS: Record<Catalogue, number> = { crossref: 500, openalex: 150, arxiv: 3000, "doi.org": 200, semanticscholar: 1100, unpaywall: 200, europepmc: 200 };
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
const lines = new Map<string, Promise<unknown>>();
function inTurn<T>(line: string, pauseMs: number, task: () => Promise<T>): Promise<T> {
  const run = (lines.get(line) ?? Promise.resolve()).then(task);
  lines.set(
    line,
    run.then(
      () => sleep(pauseMs),
      () => sleep(pauseMs),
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
// With jsonBody the request is a POST.
export async function politeGet(catalogue: Catalogue, url: string, jsonBody?: unknown): Promise<Answer> {
  if ((blockedUntil.get(catalogue) ?? 0) > Date.now()) throw new LookupFailedError(catalogue);

  for (let attempt = 1; ; attempt++) {
    let wait = 1500 * 2 ** (attempt - 1);
    try {
      const response = await inTurn(catalogue, PAUSE_MS[catalogue], () =>
        fetch(url, {
          method: jsonBody === undefined ? "GET" : "POST",
          body: jsonBody === undefined ? undefined : JSON.stringify(jsonBody),
          headers: {
            "User-Agent": `PeerLens/1.0 (mailto:${CONTACT_EMAIL})`,
            Accept: "application/json, application/atom+xml",
            ...(jsonBody === undefined ? {} : { "Content-Type": "application/json" }),
          },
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

// ---------------------------------------------------------------------------
// Downloading an open-access PDF.

export type DownloadProblem = "bad_address" | "timeout" | "refused" | "too_large" | "not_a_pdf";
export class DownloadError extends Error {
  constructor(public problem: DownloadProblem) {
    super(`download failed: ${problem}`);
  }
}

// A link from a catalogue must be an ordinary public web address.
function publicAddress(url: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const host = parsed.hostname.toLowerCase();
  // No bare machine names, no numeric addresses, nothing inside a private network.
  if (!host.includes(".") || /^[\d.]+$/.test(host) || host.includes(":") || /(^|\.)(localhost|local|internal|lan|home|corp)$/.test(host)) return null;
  return parsed;
}

// Downloads one file. One download at a time per website, with a pause after
// each (arXiv asks for 3 seconds). The time limit covers the whole download.
export async function downloadPdf(url: string, timeoutMs: number, maxBytes: number): Promise<Uint8Array> {
  const address = publicAddress(url);
  if (!address) throw new DownloadError("bad_address");
  const site = address.hostname.toLowerCase().split(".").slice(-2).join(".");
  return inTurn("download:" + site, site === "arxiv.org" ? 3000 : 500, async () => {
    try {
      const response = await fetch(address, {
        headers: { "User-Agent": `PeerLens/1.0 (mailto:${CONTACT_EMAIL})`, Accept: "application/pdf,*/*;q=0.5" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok || !response.body) throw new DownloadError("refused");
      // A redirect must not lead somewhere private either.
      if (!publicAddress(response.url)) throw new DownloadError("bad_address");
      if (Number(response.headers.get("content-length") ?? 0) > maxBytes) throw new DownloadError("too_large");
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > maxBytes) throw new DownloadError("too_large");
        chunks.push(chunk);
      }
      const data = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        data.set(chunk, offset);
        offset += chunk.byteLength;
      }
      // Publishers often answer with a web page instead of the PDF.
      if (new TextDecoder("latin1").decode(data.subarray(0, 1024)).indexOf("%PDF-") < 0) throw new DownloadError("not_a_pdf");
      return data;
    } catch (error) {
      if (error instanceof DownloadError) throw error;
      const name = error instanceof Error ? error.name : "";
      throw new DownloadError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "refused");
    }
  });
}

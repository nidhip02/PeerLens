import { CONTACT_EMAIL } from "../contact";
import { countRequest } from "../timing";

// Polite requests to the open catalogues: our contact email on every request,
// a pause between requests to the same catalogue, and a few retries.
//
// Nothing about a request is ever logged: the address contains the title of
// a reference from a draft.

export type Catalogue =
  | "crossref"
  | "openalex"
  | "arxiv"
  | "doi.org"
  | "semanticscholar"
  | "unpaywall"
  | "europepmc"
  | "core"
  | "hal"
  | "websearch";

// Pause after each request to the same catalogue.
// Crossref allows 3 a second; arXiv asks for one every 3 seconds.
// Semantic Scholar allows about one a second without a key.
// CORE allows 5 single requests per 10 seconds without a key; Brave 1 a second on its smallest plan.
const PAUSE_MS: Record<Catalogue, number> = {
  crossref: 500,
  openalex: 150,
  arxiv: 3000,
  "doi.org": 200,
  semanticscholar: 1100,
  unpaywall: 200,
  europepmc: 200,
  core: 2100,
  hal: 300,
  websearch: 1100,
};

// Optional API keys. Each one raises a free allowance; none is required.
//  - SEMANTIC_SCHOLAR_API_KEY: without it every app shares one small pool and
//    gets "too many requests" often (free key: semanticscholar.org/product/api).
//  - CORE_API_KEY: CORE (open copies from university repositories) works
//    without one; a registered key is faster (core.ac.uk/services/api).
//  - BRAVE_SEARCH_API_KEY: the web search used as a last resort. Brave has no
//    free plan any more, but every plan includes $5 of credit a month (about
//    1,000 searches); a card is needed to sign up (brave.com/search/api).
function keyHeaders(catalogue: Catalogue): Record<string, string> {
  const env = (name: string) => process.env[name]?.trim() || null;
  if (catalogue === "semanticscholar") {
    const key = env("SEMANTIC_SCHOLAR_API_KEY");
    return key ? { "x-api-key": key } : {};
  }
  if (catalogue === "core") {
    const key = env("CORE_API_KEY");
    return key ? { Authorization: `Bearer ${key}` } : {};
  }
  if (catalogue === "websearch") {
    const key = env("BRAVE_SEARCH_API_KEY");
    return key ? { "X-Subscription-Token": key } : {};
  }
  return {};
}

// Whether an optional service can be used at all.
export const hasKey = (name: "CORE_API_KEY" | "BRAVE_SEARCH_API_KEY" | "SEMANTIC_SCHOLAR_API_KEY") => !!process.env[name]?.trim();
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
      const response = await inTurn(catalogue, PAUSE_MS[catalogue], () => {
        countRequest(catalogue);
        return fetch(url, {
          method: jsonBody === undefined ? "GET" : "POST",
          body: jsonBody === undefined ? undefined : JSON.stringify(jsonBody),
          headers: {
            "User-Agent": `PeerLens/1.0 (mailto:${CONTACT_EMAIL})`,
            Accept: "application/json, application/atom+xml",
            ...keyHeaders(catalogue),
            ...(jsonBody === undefined ? {} : { "Content-Type": "application/json" }),
          },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      });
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
export function publicAddress(url: string): URL | null {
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
      countRequest("pdf_downloads");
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

// ---------------------------------------------------------------------------
// Reading one public web page (a paper's landing page), politely.
//
// Used only to read the standard bibliographic tags that publishers and
// repositories put in their pages for Google Scholar (citation_abstract,
// citation_pdf_url, ...). Rules: the site's robots.txt is obeyed, one page at
// a time per site, a size limit, and nothing is retried. A page that refuses
// us (bot protection, sign-in) is simply left alone.

const PAGE_TIMEOUT_MS = 15_000;
const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const ROBOTS_TTL_MS = 24 * 60 * 60 * 1000;
const robotsCache = new Map<string, { rules: string[]; at: number }>();

// The Disallow rules that apply to us: the group for "PeerLens" if there is
// one, otherwise the group for "*".
export function disallowRules(robots: string): string[] {
  const groups: { agents: string[]; rules: string[] }[] = [];
  let current: { agents: string[]; rules: string[] } | null = null;
  let lastWasAgent = false;
  for (const rawLine of robots.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    const match = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!match) continue;
    const field = match[1].toLowerCase();
    const value = match[2].trim();
    if (field === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (current && field === "disallow" && value) current.rules.push(value);
    }
  }
  const ours = groups.find((g) => g.agents.some((a) => a.includes("peerlens")));
  return (ours ?? groups.find((g) => g.agents.includes("*")))?.rules ?? [];
}

export function pathAllowed(rules: string[], path: string): boolean {
  return !rules.some((rule) => {
    // "*" matches anything, "$" anchors the end, as the major crawlers read them.
    const pattern = "^" + rule.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$");
    try {
      return new RegExp(pattern).test(path);
    } catch {
      return path.startsWith(rule);
    }
  });
}

async function robotsAllow(address: URL): Promise<boolean> {
  const origin = address.origin;
  let entry = robotsCache.get(origin);
  if (!entry || Date.now() - entry.at > ROBOTS_TTL_MS) {
    let rules: string[] = [];
    try {
      countRequest("landing_pages");
      const response = await fetch(origin + "/robots.txt", {
        headers: { "User-Agent": `PeerLens/1.0 (mailto:${CONTACT_EMAIL})` },
        signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
      });
      if (response.ok) rules = disallowRules((await response.text()).slice(0, 500_000));
      // A site that forbids reading robots.txt itself forbids everything.
      else if (response.status === 401 || response.status === 403) rules = ["/"];
    } catch {
      // No robots.txt reachable: the usual reading is "allowed".
    }
    entry = { rules, at: Date.now() };
    robotsCache.set(origin, entry);
  }
  return pathAllowed(entry.rules, address.pathname + address.search);
}

export interface Page {
  // Where the page really was, after redirects (doi.org sends you on).
  url: string;
  html: string;
}

// Null when the page cannot or may not be read. Never throws.
export async function fetchPage(url: string): Promise<Page | null> {
  const start = publicAddress(url);
  if (!start) return null;
  let address: URL = start;
  try {
    // Follow redirects by hand, so every hop is checked against robots.txt.
    for (let hop = 0; hop < 6; hop++) {
      const current: URL = address;
      if (!(await robotsAllow(current))) return null;
      const site: string = current.hostname.toLowerCase().split(".").slice(-2).join(".");
      const response: Response = await inTurn("page:" + site, 1000, () => {
        countRequest("landing_pages");
        return fetch(current, {
          redirect: "manual",
          headers: { "User-Agent": `PeerLens/1.0 (mailto:${CONTACT_EMAIL})`, Accept: "text/html,application/xhtml+xml" },
          signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
        });
      });
      if (response.status >= 300 && response.status < 400) {
        const next: string | null = response.headers.get("location");
        const resolved: URL | null = next ? publicAddress(new URL(next, current).toString()) : null;
        if (!resolved) return null;
        address = resolved;
        continue;
      }
      if (!response.ok || !response.body) return null;
      if (!/html/i.test(response.headers.get("content-type") ?? "")) return null;
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > MAX_PAGE_BYTES) break;
        chunks.push(chunk);
      }
      return { url: current.toString(), html: Buffer.concat(chunks).toString("utf8") };
    }
  } catch {
    // Timeout or network problem: treated as "no page".
  }
  return null;
}

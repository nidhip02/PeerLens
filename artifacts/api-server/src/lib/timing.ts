import { AsyncLocalStorage } from "node:async_hooks";

// Timing and request counts of one draft check. Numbers only: nothing about a
// request (address, title, DOI) or about the draft is ever recorded here.

export interface CheckTimings {
  stepsMs: Record<string, number>;
  counts: Record<string, number>;
  requests: Record<string, number>;
}

const storage = new AsyncLocalStorage<CheckTimings>();

export const newTimings = (): CheckTimings => ({ stepsMs: {}, counts: {}, requests: {} });

// Everything started inside `task` is counted on `timings`.
export const withTimings = <T>(timings: CheckTimings, task: () => Promise<T>): Promise<T> => storage.run(timings, task);

// One outside request was made (any attempt, including retries).
export function countRequest(name: string) {
  const current = storage.getStore();
  if (current) current.requests[name] = (current.requests[name] ?? 0) + 1;
}

// Adds `amount` to a counter (for example tokens used).
export function addRequests(name: string, amount: number) {
  const current = storage.getStore();
  if (current && amount > 0) current.requests[name] = (current.requests[name] ?? 0) + amount;
}

// Keeps the largest value seen (for example the longest answer).
export function maxRequests(name: string, value: number) {
  const current = storage.getStore();
  if (current && value > (current.requests[name] ?? 0)) current.requests[name] = value;
}

// Runs one step and records how long it took.
export async function timed<T>(timings: CheckTimings, step: string, task: () => Promise<T>): Promise<T> {
  const start = Date.now();
  try {
    return await task();
  } finally {
    timings.stepsMs[step] = (timings.stepsMs[step] ?? 0) + (Date.now() - start);
  }
}

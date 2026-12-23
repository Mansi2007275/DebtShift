import { DebtShiftError } from "../errors.js";
import type { RequestJson } from "../integrations/http.js";
import { parsePulls, type GitHubPull } from "./lib/prs.js";

const CACHE_MS = 60_000;
const TIMEOUT_MS = 15_000;

export interface PullList {
  /** null when GitHub could not be asked or did not answer. */
  readonly pulls: GitHubPull[] | null;
  readonly reason: string | null;
}

export interface PullSource {
  list(): Promise<PullList>;
  /** Whether the last call to GitHub succeeded. False before the first one. */
  reachable(): boolean;
}

export interface PullSourceOptions {
  readonly owner: string;
  readonly repo: string;
  /** Stays on the server. Undefined sends an anonymous request, which works for a public fork. */
  readonly token: string | undefined;
  /** createRequestJson from src/integrations/http.ts: timeout, 3 retries with backoff and jitter, a log line each. */
  readonly request: RequestJson;
  readonly now?: () => number;
  readonly cacheMs?: number;
}

/**
 * Reads the fork's pull requests (one page of 100, newest first). Only reads: there is no method that writes.
 * Answers are cached for a minute, and concurrent callers share one request.
 */
export function createPullSource(options: PullSourceOptions): PullSource {
  const now = options.now ?? Date.now;
  const cacheMs = options.cacheMs ?? CACHE_MS;
  const url =
    `https://api.github.com/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}` +
    "/pulls?state=all&per_page=100&sort=created&direction=desc";
  let cached: { at: number; value: PullList } | undefined;
  let pending: Promise<PullList> | undefined;
  let ok = false;

  const fetchPulls = async (): Promise<PullList> => {
    try {
      const response = await options.request({
        service: "github",
        operation: "list_pull_requests",
        url,
        timeoutMs: TIMEOUT_MS,
        ...(options.token === undefined ? {} : { token: options.token }),
      });
      if (response.status !== 200) {
        ok = false;
        return { pulls: null, reason: `GitHub answered HTTP ${response.status}` };
      }
      ok = true;
      return { pulls: parsePulls(response.body), reason: null };
    } catch (error) {
      ok = false;
      return { pulls: null, reason: error instanceof DebtShiftError ? error.reason : "GitHub could not be reached" };
    }
  };

  return {
    list: () => {
      if (cached !== undefined && now() - cached.at < cacheMs) return Promise.resolve(cached.value);
      pending ??= fetchPulls().then((value) => {
        cached = { at: now(), value };
        pending = undefined;
        return value;
      });
      return pending;
    },
    reachable: () => ok,
  };
}

/** Used when the config has no target: nothing is asked. */
export function noPullSource(reason: string): PullSource {
  return { list: () => Promise.resolve({ pulls: null, reason }), reachable: () => false };
}

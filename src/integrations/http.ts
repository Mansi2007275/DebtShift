import { ExternalServiceError, type ServiceName } from "../errors.js";
import { withRetry, type RetryDeps } from "./retry.js";

export interface JsonRequest {
  readonly service: ServiceName;
  /** Short name for the log. It must not hold a secret. */
  readonly operation?: string;
  /** Set this on a POST that is harmless to send twice, so a lost answer may be retried. */
  readonly repeatable?: boolean;
  readonly url: string;
  readonly token?: string;
  /** Sends a POST with this JSON body. Without it the request is a GET. */
  readonly body?: unknown;
  readonly timeoutMs?: number;
}

export interface JsonResponse {
  readonly status: number;
  /** undefined when the answer was empty or not JSON. */
  readonly body: unknown;
  readonly headers: Headers;
}

export type RequestJson = (request: JsonRequest) => Promise<JsonResponse>;

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Reads Retry-After, in seconds or as a date, and GitHub's rate limit reset. */
export function serverWaitMs(headers: Headers, now = Date.now()): number | undefined {
  const after = headers.get("retry-after");
  if (after !== null) {
    const ms = /^\d+$/.test(after.trim()) ? Number(after) * 1000 : Date.parse(after) - now;
    if (Number.isFinite(ms)) return Math.max(0, ms);
  }
  const reset = Number(headers.get("x-ratelimit-reset") ?? Number.NaN);
  if (headers.get("x-ratelimit-remaining") === "0" && Number.isFinite(reset)) return Math.max(0, reset * 1000 - now);
  return undefined;
}

/** GitHub reports rate limits as 403 too, but then it also says how long to wait. */
function isRetryableStatus(status: number, waitMs: number | undefined): boolean {
  return status === 429 || status >= 500 || (status === 403 && waitMs !== undefined);
}

export function statusError(service: ServiceName, status: number, headers: Headers, detail = ""): ExternalServiceError {
  const retryAfterMs = serverWaitMs(headers);
  return new ExternalServiceError(service, `HTTP ${status}${detail === "" ? "" : ` ${detail}`}`, {
    status,
    retryable: isRetryableStatus(status, retryAfterMs),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  });
}

/** One request with a timeout and no retry. Errors never name the URL, which can hold a secret. */
export const requestJson: RequestJson = async (request) => {
  const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "debtshift" };
  if (request.token !== undefined) headers["Authorization"] = `Bearer ${request.token}`;
  if (request.body !== undefined) headers["Content-Type"] = "application/json";
  try {
    const response = await fetch(request.url, {
      method: request.body === undefined ? "GET" : "POST",
      headers,
      redirect: "error", // A redirect could carry the token or the request somewhere else.
      signal: AbortSignal.timeout(request.timeoutMs ?? 30_000),
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    });
    return { status: response.status, body: parse(await response.text()), headers: response.headers };
  } catch (cause) {
    const timedOut = cause instanceof Error && cause.name === "TimeoutError";
    throw new ExternalServiceError(request.service, timedOut ? "request timed out" : "could not be reached", {
      cause,
      // The service may have acted on a POST whose answer was lost.
      retryable: request.body === undefined || request.repeatable === true,
    });
  }
};

/** The same request with retries on 429, 5xx, rate limits and lost connections. Other statuses are returned. */
export function createRequestJson(deps: RetryDeps): RequestJson {
  return (request) =>
    withRetry(request.service, request.operation ?? "request", deps, async () => {
      const response = await requestJson(request);
      const error = statusError(request.service, response.status, response.headers);
      if (error.retryable) throw error;
      return response;
    });
}

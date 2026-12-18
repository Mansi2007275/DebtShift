import { ExternalServiceError, type ServiceName } from "../errors.js";

export interface JsonRequest {
  readonly service: ServiceName;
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

/** One request with a timeout. The retrying clients are built in Prompt 03. Errors never name the URL. */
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
    throw new ExternalServiceError(request.service, timedOut ? "request timed out" : "could not be reached", { cause });
  }
};

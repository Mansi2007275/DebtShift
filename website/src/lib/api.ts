/**
 * The only way pages get data. Live mode talks to the local API on 127.0.0.1; snapshot mode reads the JSON files that
 * scripts/snapshot.ts wrote into public/data/. Both return the same shapes, so a page never knows which it got,
 * except that live-only things (status, the log stream, start and stop) are unavailable in a snapshot.
 */
import { reconnectDelay } from "./backoff.js";
import { modeFromHealth, type Mode } from "./mode.js";
import type {
  ActionResponse,
  HealthResponse,
  LiveLine,
  PrsResponse,
  RunDetail,
  RunsResponse,
  SessionResponse,
  StatusResponse,
} from "./types.js";

const BASE = import.meta.env.BASE_URL;
const HEALTH_TIMEOUT_MS = 2_500;
const REQUEST_TIMEOUT_MS = 20_000;
const LINE_FLUSH_MS = 60;
const TOKEN_HEADER = "x-debtshift-token";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ModeInfo {
  mode: Mode;
  health: HealthResponse | null;
}

let modePromise: Promise<ModeInfo> | undefined;

async function detectMode(): Promise<ModeInfo> {
  const snapshot: ModeInfo = { mode: "snapshot", health: null };
  try {
    const response = await fetch("/api/health", {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    if (!response.ok) return snapshot;
    const body: unknown = await response.json();
    return modeFromHealth(body) === "live" ? { mode: "live", health: body as HealthResponse } : snapshot;
  } catch {
    return snapshot;
  }
}

/** Asked once per page load: GET /api/health answers means live, anything else means snapshot. */
export function getMode(): Promise<ModeInfo> {
  modePromise ??= detectMode();
  return modePromise;
}

async function reasonOf(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (body !== null && typeof body === "object" && typeof (body as { reason?: unknown }).reason === "string") {
      return (body as { reason: string }).reason;
    }
  } catch {
    // Not JSON.
  }
  return `the server answered ${response.status}`;
}

async function getJson<T>(url: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new ApiError("The data could not be reached.", null);
  }
  if (response.status === 404) throw new ApiError("Not found.", 404);
  if (!response.ok) throw new ApiError(await reasonOf(response), response.status);
  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError("The answer was not valid JSON.", response.status);
  }
}

async function pick<T>(live: string, snapshot: string): Promise<T> {
  const { mode } = await getMode();
  return getJson<T>(mode === "live" ? live : `${BASE}data/${snapshot}`);
}

export async function getHealth(): Promise<HealthResponse | null> {
  return (await getMode()).health;
}

export function getRuns(): Promise<RunsResponse> {
  return pick<RunsResponse>("/api/runs", "runs.json");
}

export function getRun(id: string): Promise<RunDetail> {
  const safe = encodeURIComponent(id);
  return pick<RunDetail>(`/api/runs/${safe}`, `runs/${safe}.json`);
}

export function getPrs(): Promise<PrsResponse> {
  return pick<PrsResponse>("/api/prs", "prs.json");
}

/** null in snapshot mode: there is no process to ask. */
export async function getStatus(): Promise<StatusResponse | null> {
  const { mode } = await getMode();
  return mode === "live" ? getJson<StatusResponse>("/api/status") : null;
}

export type LiveConnection = "connecting" | "open" | "reconnecting" | "unavailable";

export interface LiveHandlers {
  onLines(lines: LiveLine[]): void;
  onConnection(state: LiveConnection): void;
  /** A (re)connection replays the recent backlog, so the page should clear what it has first. */
  onReset(logFile: string | null): void;
}

function parseData<T>(event: MessageEvent<string>): T | undefined {
  try {
    return JSON.parse(event.data) as T;
  } catch {
    return undefined;
  }
}

/**
 * EventSource on /api/live with its own reconnect: 1s, 2s, 4s, 8s, then every 10s. Returns the function that
 * closes it. In snapshot mode it reports "unavailable" and does nothing else.
 */
export function subscribeLive(handlers: LiveHandlers): () => void {
  let closed = false;
  let source: EventSource | null = null;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let pending: LiveLine[] = [];

  const flush = () => {
    flushTimer = undefined;
    if (pending.length === 0) return;
    const lines = pending;
    pending = [];
    handlers.onLines(lines);
  };

  const connect = () => {
    if (closed) return;
    handlers.onConnection(attempt === 0 ? "connecting" : "reconnecting");
    const current = new EventSource("/api/live");
    source = current;
    current.addEventListener("open", () => {
      attempt = 0;
      handlers.onConnection("open");
    });
    current.addEventListener("hello", (event: MessageEvent<string>) => {
      pending = [];
      handlers.onReset(parseData<{ logFile: string | null }>(event)?.logFile ?? null);
    });
    current.addEventListener("file", (event: MessageEvent<string>) => {
      handlers.onReset(parseData<{ logFile: string | null }>(event)?.logFile ?? null);
    });
    current.addEventListener("log", (event: MessageEvent<string>) => {
      const line = parseData<LiveLine>(event);
      if (line === undefined) return;
      pending.push(line);
      flushTimer ??= setTimeout(flush, LINE_FLUSH_MS);
    });
    current.addEventListener("error", () => {
      current.close();
      if (closed) return;
      handlers.onConnection("reconnecting");
      retryTimer = setTimeout(connect, reconnectDelay(attempt));
      attempt += 1;
    });
  };

  void getMode().then(({ mode }) => {
    if (closed) return;
    if (mode === "live") connect();
    else handlers.onConnection("unavailable");
  });

  return () => {
    closed = true;
    source?.close();
    clearTimeout(retryTimer);
    clearTimeout(flushTimer);
  };
}

let sessionToken: Promise<string> | undefined;

/** The per-page-load confirm token. A new page load gets a new one. */
function pageToken(): Promise<string> {
  sessionToken ??= getJson<SessionResponse>("/api/session").then((session) => session.token);
  return sessionToken;
}

async function runAction(path: string): Promise<ActionResponse> {
  const { mode } = await getMode();
  if (mode !== "live") throw new ApiError("Start and stop only work on the local DebtShift server.", null);
  const token = await pageToken();
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", [TOKEN_HEADER]: token },
      body: "{}",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new ApiError("The local server could not be reached.", null);
  }
  try {
    return (await response.json()) as ActionResponse;
  } catch {
    throw new ApiError(`the server answered ${response.status}`, response.status);
  }
}

export function startRun(): Promise<ActionResponse> {
  return runAction("/api/run/start");
}

export function stopRun(): Promise<ActionResponse> {
  return runAction("/api/run/stop");
}

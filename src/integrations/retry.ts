import { setTimeout as wait } from "node:timers/promises";
import { DebtShiftError, ExternalServiceError, type ServiceName } from "../errors.js";

export const MAX_RETRIES = 3;
const BASE_DELAY_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
/** A service that asks for a longer wait than this gets no retry; the caller decides what to do. */
export const MAX_SERVER_WAIT_MS = 5 * 60_000;

/** One attempt of one external call. */
export interface CallRecord {
  readonly service: ServiceName;
  readonly operation: string;
  readonly attempt: number;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly status?: number;
  readonly reason?: string;
  readonly retryInMs?: number;
}

export type CallLog = (record: CallRecord) => void;

export interface RetryDeps {
  readonly log: CallLog;
  readonly sleep?: (ms: number) => Promise<unknown>;
  /** Returns a number from 0 up to 1. */
  readonly random?: () => number;
}

/** Exponential backoff with jitter: between half and all of 1, 2, 4 ... seconds. */
export function backoffMs(attempt: number, random: () => number): number {
  const full = Math.min(BASE_DELAY_MS * 2 ** (attempt - 1), MAX_BACKOFF_MS);
  return Math.round(full / 2 + (full / 2) * random());
}

function delayFor(error: unknown, attempt: number, random: () => number): number | undefined {
  // Everything else, UsageLimitError included, goes straight to the caller.
  if (!(error instanceof ExternalServiceError) || !error.retryable || attempt > MAX_RETRIES) return undefined;
  const asked = error.retryAfterMs ?? 0;
  return asked > MAX_SERVER_WAIT_MS ? undefined : Math.max(asked, backoffMs(attempt, random));
}

/** Runs a call, repeats it up to 3 times when its error says that is safe, and logs every attempt. */
export async function withRetry<T>(
  service: ServiceName,
  operation: string,
  deps: RetryDeps,
  call: () => Promise<T>,
): Promise<T> {
  const random = deps.random ?? Math.random;
  const sleep = deps.sleep ?? wait;
  for (let attempt = 1; ; attempt++) {
    const started = Date.now();
    const base = { service, operation, attempt };
    try {
      const result = await call();
      deps.log({ ...base, ok: true, durationMs: Date.now() - started });
      return result;
    } catch (error) {
      const retryInMs = delayFor(error, attempt, random);
      const status = error instanceof ExternalServiceError ? error.status : undefined;
      deps.log({
        ...base,
        ok: false,
        durationMs: Date.now() - started,
        reason: error instanceof DebtShiftError ? error.reason : "unexpected error",
        ...(status === undefined ? {} : { status }),
        ...(retryInMs === undefined ? {} : { retryInMs }),
      });
      if (retryInMs === undefined) throw error;
      await sleep(retryInMs);
    }
  }
}

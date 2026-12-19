import { USAGE_LIMIT_RETRY_MINUTES, UsageLimitError, type StopRequestedError } from "../errors.js";
import type { LogInput } from "../logging/logger.js";
import { realSleep, sleepUnlessStopped, type Sleep } from "./wait.js";

export interface PauseDeps {
  readonly log: (event: LogInput) => void;
  readonly stop: () => StopRequestedError | undefined;
  readonly addPausedMs: (ms: number) => void;
  readonly now?: () => number;
  readonly sleep?: Sleep;
}

/**
 * Runs work that may hit the usage limit of the shared Claude plan. On a UsageLimitError it logs PAUSE, waits 15
 * minutes and runs the work again. It never skips, never counts an attempt and never pretends that anything
 * happened. The work is a job's handler, whose steps are skipped when already done, so it continues at the same step.
 * A stop request ends the wait with that request as the error.
 */
export async function withUsageLimitPause<T>(deps: PauseDeps, work: () => Promise<T>): Promise<T> {
  const now = deps.now ?? Date.now;
  for (;;) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof UsageLimitError)) throw error;
      const started = now();
      deps.log({
        level: "WARN",
        agent: "orch",
        event: "PAUSE",
        reason: "usage_limit",
        data: { source: error.source, detail: error.detail, retryInMinutes: USAGE_LIMIT_RETRY_MINUTES },
      });
      const stop = await sleepUnlessStopped(USAGE_LIMIT_RETRY_MINUTES * 60_000, deps.stop, deps.sleep ?? realSleep);
      const pausedMs = now() - started;
      deps.addPausedMs(pausedMs);
      if (stop !== undefined) throw stop;
      deps.log({ level: "INFO", agent: "orch", event: "UNPAUSE", reason: "usage_limit", data: { pausedMs } });
    }
  }
}

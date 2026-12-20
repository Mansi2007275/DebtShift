import type { ScoutAgent, WorkContext, WorkerAgent } from "../agents/types.js";
import type { ConfigFile } from "../config/schema.js";
import {
  DebtShiftError,
  ExternalServiceError,
  GuardBlockedError,
  StopRequestedError,
  UsageLimitError,
} from "../errors.js";
import type { LogInput } from "../logging/logger.js";
import { stepPosition, type DurableRun } from "../omega/durable.js";
import { isDependencyIssue } from "../guards/dependency-scan.js";
import { FINAL_STATES, resumeStep, skipJob, type Job } from "../pipeline/job.js";
import type { JobStore } from "../pipeline/store.js";
import type { Budget } from "./budget.js";
import type { CircuitBreakers } from "./breaker.js";
import { claimNext } from "./claims.js";
import { startHeartbeat, type HeartbeatTimers } from "./heartbeat.js";
import { withUsageLimitPause } from "./pause.js";
import { makeNightPlan, unfinished } from "./plan.js";
import type { StopWatcher } from "./stop.js";
import { endsAt, gapRemainingMs, mayTakeNewJob, refillDue } from "./timebox.js";
import { realSleep, sleepUnlessStopped, type Sleep } from "./wait.js";

export interface NightDeps {
  readonly config: Pick<ConfigFile, "night" | "heartbeatMinutes">;
  readonly store: JobStore;
  readonly durable: DurableRun;
  readonly scout: ScoutAgent;
  readonly worker: WorkerAgent;
  readonly budget: Budget;
  readonly breaker: CircuitBreakers;
  readonly stop: StopWatcher;
  readonly log: (event: LogInput) => void;
  readonly now?: () => Date;
  readonly sleep?: Sleep;
  readonly timers?: HeartbeatTimers;
  /** Ends the night when the queue is empty instead of waiting for the next refill. For development runs. */
  readonly exitWhenIdle?: boolean;
}

/** Short code of why a job was skipped, for the log and the report. */
export function skipReasonOf(error: unknown): string {
  if (error instanceof GuardBlockedError) return `guard:${error.rule}`;
  if (error instanceof ExternalServiceError) return `service_error:${error.service}`;
  if (error instanceof DebtShiftError) return `error:${error.code.toLowerCase()}`;
  return "unexpected_error";
}

/**
 * The night's loop. Everything it decides is plain code and every decision is logged as an ORCH event with a reason.
 * It does one job at a time, in this order: a job that a dead process left half done, then the next planned one.
 */
export async function runNight(deps: NightDeps): Promise<string> {
  const { store, config, budget, breaker, stop, log } = deps;
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? realSleep;
  const startedAt = Date.parse(store.meta.startedAt);
  const orch = (decision: string, reason: string, data: Record<string, string | number> = {}) =>
    log({ level: "INFO", agent: "orch", event: "ORCH", reason, data: { decision, ...data } });
  let lastJobEnded: number | undefined;
  let lastRefill: number | undefined;
  let current = "idle";

  const context: WorkContext = {
    // The stop request is looked at before every step, so a stop always lands between two steps.
    runStep: (job, step, fn) => {
      const request = stop.check();
      if (request !== undefined) return Promise.reject(request);
      return deps.durable.runStep(job, step, fn);
    },
    now,
    log,
    breaker,
    budget,
    store,
  };

  const refill = async (): Promise<number> => {
    lastRefill = now().getTime();
    const found = await deps.scout.discover();
    const added = store.add(found);
    store.meta.plan = makeNightPlan(store.all()).order;
    store.save();
    orch("refill", "scout", { found: found.length, added: added.length, queued: store.meta.plan.length });
    return added.length;
  };

  const heartbeat = () =>
    log({
      level: "INFO",
      agent: "orch",
      event: "HEARTBEAT",
      data: {
        state: current,
        queue: store.all().filter((job) => job.state === "QUEUED").length,
        modelUsd: Number(budget.usage.modelUsd.toFixed(2)),
        tirionMinutes: Math.round(budget.usage.tirionMinutes),
      },
    });
  const stopHeartbeat = startHeartbeat(config.heartbeatMinutes, heartbeat, deps.timers);

  const finish = (because: string): string => {
    store.meta.endedAt = now().toISOString();
    store.meta.stoppedBecause = because;
    store.save();
    log({ level: "INFO", agent: "run", event: "END", reason: because, data: { finished: store.finishedCount() } });
    return because;
  };

  const workOn = async (job: Job, resumed: boolean): Promise<string | undefined> => {
    if (resumed) {
      const step = resumeStep(job);
      store.meta.resumes += 1;
      store.save();
      log({
        level: "INFO",
        agent: "run",
        event: "RESUME",
        jobKey: job.key,
        ...(step === undefined ? {} : { step, ...stepPosition(step) }),
        data: { run: store.meta.runId, skippedDone: store.finishedCount() },
      });
    }
    current = `job ${job.key}`;
    try {
      const pause = {
        now: () => now().getTime(),
        log,
        stop: () => stop.check(),
        addPausedMs: (ms: number) => {
          store.meta.budget.pausedMs += ms;
          store.save();
        },
        sleep,
      };
      await withUsageLimitPause(pause, () => deps.worker.handle(job, context));
      if (!FINAL_STATES.has(job.state)) skipJob(job, "worker_left_job_unfinished", now().toISOString());
    } catch (error) {
      // A stop request or a usage limit never makes a job fail. The job stays as it is and is resumed later.
      if (error instanceof StopRequestedError) return error.source;
      if (error instanceof UsageLimitError) throw error;
      if (error instanceof ExternalServiceError && breaker.failure(error.service)) {
        orch("breaker_open", `service_${error.service}`, { failures: 3 });
      }
      skipJob(job, skipReasonOf(error), now().toISOString());
      log({ level: "WARN", agent: "orch", event: "SKIP", jobKey: job.key, reason: job.skipReason ?? "unknown" });
    } finally {
      store.save();
      lastJobEnded = now().getTime();
      current = "idle";
    }
    return undefined;
  };

  try {
    for (;;) {
      const request = stop.check();
      if (request !== undefined) {
        orch("stop", request.source);
        return finish(request.source);
      }

      if (unfinished(store.all()).length === 0) {
        const over = budget.exceeded();
        if (over !== undefined) {
          orch("skip_new_jobs", `budget_${over.budget}`, { used: over.used, limit: over.limit });
          return finish(`budget_${over.budget}`);
        }
        const box = {
          now: now().getTime(),
          startedAt,
          timeBoxHours: config.night.timeBoxHours,
          stopNewJobsBeforeEndMinutes: config.night.stopNewJobsBeforeEndMinutes,
        };
        const verdict = mayTakeNewJob(box);
        if (!verdict.ok) {
          orch("skip_new_jobs", verdict.reason);
          return finish(verdict.reason);
        }
        const closed = breaker.open();
        if (closed.length > 0) {
          const waitMs = Math.min(...closed.map((c) => c.waitMs));
          orch("wait", `breaker_open_${closed.map((c) => c.service).join("_")}`, { waitMs });
          await sleepUnlessStopped(waitMs, () => stop.check(), sleep);
          continue;
        }
        const gap = gapRemainingMs(lastJobEnded, config.night.gapMinutes, now().getTime());
        const hasNext = store.meta.plan.some((key) => store.get(key)?.state === "QUEUED");
        if (gap > 0 && hasNext) {
          orch("wait", "gap_between_jobs", { waitMs: gap });
          await sleepUnlessStopped(gap, () => stop.check(), sleep);
          continue;
        }
      }

      const claim = claimNext(store, now);
      if (claim === undefined) {
        if (refillDue(lastRefill, config.night.refillEveryMinutes, now().getTime())) {
          await refill();
          continue;
        }
        if (deps.exitWhenIdle === true) {
          orch("end", "queue_empty");
          return finish("queue_empty");
        }
        const untilRefill = config.night.refillEveryMinutes * 60_000 - (now().getTime() - (lastRefill ?? 0));
        const untilEnd = endsAt({ startedAt, timeBoxHours: config.night.timeBoxHours }) - now().getTime();
        orch("idle", "queue_empty", { waitMs: Math.max(0, Math.min(untilRefill, untilEnd)) });
        await sleepUnlessStopped(Math.max(1_000, Math.min(untilRefill, untilEnd)), () => stop.check(), sleep);
        continue;
      }

      // Dependency-update jobs are untested end to end; skip them rather than let Tirion touch them.
      if (isDependencyIssue(claim.job.issue)) {
        skipJob(claim.job, "dep_jobs_disabled", now().toISOString());
        store.save();
        log({ level: "WARN", agent: "orch", event: "SKIP", jobKey: claim.job.key, reason: "dep_jobs_disabled" });
        continue;
      }

      const stopped = await workOn(claim.job, claim.resumed);
      if (stopped !== undefined) {
        orch("stop", stopped);
        return finish(stopped);
      }
    }
  } finally {
    stopHeartbeat();
  }
}

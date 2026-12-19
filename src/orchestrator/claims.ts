import { DebtShiftError } from "../errors.js";
import { transition, type Job } from "../pipeline/job.js";
import type { JobStore } from "../pipeline/store.js";
import { unfinished } from "./plan.js";

export interface Claim {
  readonly job: Job;
  /** True when the job was already started before the restart. It is continued, never claimed again. */
  readonly resumed: boolean;
}

/**
 * Gives out one job. A job that a dead process left half done comes first and is resumed. Otherwise the next
 * planned QUEUED job moves to CLAIMED and is saved before anyone works on it. A claimed job can never be
 * claimed again, because CLAIMED to CLAIMED is not a legal transition.
 */
export function claimNext(store: JobStore, now: () => Date): Claim | undefined {
  const [pending] = unfinished(store.all());
  if (pending !== undefined) return { job: pending, resumed: true };
  for (const key of store.meta.plan) {
    const job = store.get(key);
    if (job?.state !== "QUEUED") continue;
    transition(job, "CLAIMED", now().toISOString());
    store.save();
    return { job, resumed: false };
  }
  return undefined;
}

export function claimOrThrow(store: JobStore, key: string, now: () => Date): Job {
  const job = store.get(key);
  if (job === undefined) throw new DebtShiftError("UNKNOWN_JOB", `no job ${key}`);
  transition(job, "CLAIMED", now().toISOString());
  store.save();
  return job;
}

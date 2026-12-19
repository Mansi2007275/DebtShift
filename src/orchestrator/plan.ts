import { FINAL_STATES, type Job } from "../pipeline/job.js";

export interface NightPlan {
  /** Keys to work on, in order. */
  readonly order: string[];
  /** Jobs that wait for another night, with the plain reason. */
  readonly deferred: { key: string; reason: string }[];
}

/**
 * Turns Scout's queue into the order of the night. Deterministic code, no model. Two jobs on the same file never
 * run in one night, because the second would start from a base that the first one is about to change: the first
 * in Scout's order wins and the others wait.
 */
export function makeNightPlan(jobs: readonly Job[]): NightPlan {
  const files = new Set<string>();
  const order: string[] = [];
  const deferred: NightPlan["deferred"] = [];
  for (const job of jobs) {
    if (job.state !== "QUEUED") continue;
    const file = job.issue.filePath;
    if (file !== undefined && files.has(file)) {
      deferred.push({ key: job.key, reason: `another job already works on ${file} tonight` });
      continue;
    }
    if (file !== undefined) files.add(file);
    order.push(job.key);
  }
  return { order, deferred };
}

/** Jobs that were started and not finished, in the order they were created. They come before any new job. */
export const unfinished = (jobs: readonly Job[]): Job[] =>
  jobs.filter((job) => job.state !== "QUEUED" && !FINAL_STATES.has(job.state));

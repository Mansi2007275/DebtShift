import type { JsonValue } from "@future-agi/omega-core";
import { DebtShiftError } from "../errors.js";
import type { SonarIssue } from "../integrations/sonar.js";

export const JOB_STATES = [
  "QUEUED",
  "NEEDS_HUMAN",
  "CLAIMED",
  "FIXING",
  "TESTING",
  "PR_DRAFT",
  "GATE_WAIT",
  "RETRYING",
  "READY_FOR_HUMAN",
  "SKIPPED",
] as const;
export type JobState = (typeof JOB_STATES)[number];

export const STEP_NAMES = [
  "claim",
  "worktree",
  "tirion_fix",
  "guard",
  "test",
  "verify_issue",
  "commit",
  "push",
  "open_draft_pr",
  "gate_wait",
  "retry_fix",
  "finalize",
] as const;
export type StepName = (typeof STEP_NAMES)[number];

export interface StepRecord {
  readonly name: StepName;
  /** The retry round (Job.attempts) the step belongs to. */
  readonly round: number;
  readonly startedAt: string;
  endedAt?: string;
  /** `ok`, or `failed` when the step threw. A failed record is never skipped on a restart. */
  outcome?: "ok" | "failed";
  result?: JsonValue;
  /** Short reason of a failure. Never a secret: it comes from a typed error. */
  error?: string;
}

export interface Job {
  readonly key: string;
  readonly targetId: string;
  readonly issue: SonarIssue;
  readonly risk: { score: number; reasons: string[] };
  state: JobState;
  attempts: number;
  branch?: string;
  worktree?: string;
  /** The PID of Tirion's own child process while tirion_fix/retry_fix is running. On Windows a SIGKILL of us
   *  does not reach it, so it is saved here and killed on the next attempt or at startup before it is reused. */
  tirionPid?: number;
  prNumber?: number;
  headSha?: string;
  testedSha?: string;
  gate?: { status: string; sha: string; checkedAt: string };
  issueVerified?: "fixed" | "still_present" | "unknown";
  lastStep?: StepName;
  skipReason?: string;
  steps: StepRecord[];
  readonly createdAt: string;
  updatedAt: string;
}

/** Final states: nothing may leave them. */
export const FINAL_STATES: ReadonlySet<JobState> = new Set(["NEEDS_HUMAN", "READY_FOR_HUMAN", "SKIPPED"]);

const TRANSITIONS: Readonly<Record<JobState, readonly JobState[]>> = {
  QUEUED: ["CLAIMED", "SKIPPED"],
  NEEDS_HUMAN: [],
  CLAIMED: ["FIXING", "SKIPPED"],
  FIXING: ["TESTING", "SKIPPED"],
  // Tests that fail once send Tirion back to fix with the output.
  TESTING: ["FIXING", "PR_DRAFT", "SKIPPED"],
  PR_DRAFT: ["GATE_WAIT", "SKIPPED"],
  GATE_WAIT: ["RETRYING", "READY_FOR_HUMAN", "SKIPPED"],
  RETRYING: ["TESTING", "GATE_WAIT", "SKIPPED"],
  READY_FOR_HUMAN: [],
  SKIPPED: [],
};

export const canTransition = (from: JobState, to: JobState): boolean => TRANSITIONS[from].includes(to);

export class IllegalTransitionError extends DebtShiftError {
  constructor(key: string, from: JobState, to: JobState) {
    super("ILLEGAL_TRANSITION", `job ${key}: ${from} cannot go to ${to}`);
  }
}

export function transition(job: Job, to: JobState, now: string): void {
  if (!canTransition(job.state, to)) throw new IllegalTransitionError(job.key, job.state, to);
  job.state = to;
  job.updatedAt = now;
}

/** Where the job is on the way to a pull request. A job that has been past a state is never taken back to it. */
const FORWARD: readonly JobState[] = ["QUEUED", "CLAIMED", "FIXING", "TESTING", "PR_DRAFT", "GATE_WAIT"];

/**
 * Moves the job to `to` unless it is already there or further along. A step that runs again after a restart can
 * therefore call this without failing. Returns whether the state changed. Illegal jumps still throw.
 */
export function advanceTo(job: Job, to: JobState, now: string): boolean {
  if (job.state === to) return false;
  const have = FORWARD.indexOf(job.state);
  const want = FORWARD.indexOf(to);
  if (have !== -1 && want !== -1 && want <= have && job.state !== "RETRYING") return false;
  transition(job, to, now);
  return true;
}

export function skipJob(job: Job, reason: string, now: string): void {
  if (job.state === "SKIPPED") return;
  transition(job, "SKIPPED", now);
  job.skipReason = reason;
}

export function newJob(input: {
  targetId: string;
  issue: SonarIssue;
  risk: Job["risk"];
  state: "QUEUED" | "NEEDS_HUMAN";
  now: string;
}): Job {
  return {
    key: input.issue.key,
    targetId: input.targetId,
    issue: input.issue,
    risk: input.risk,
    state: input.state,
    attempts: 0,
    steps: [],
    createdAt: input.now,
    updatedAt: input.now,
  };
}

/** The step a restart continues at: the one that was started and not finished, else the one after the last finished. */
export function resumeStep(job: Job): StepName | undefined {
  const open = job.steps.findLast((s) => s.round === job.attempts && s.endedAt === undefined);
  if (open !== undefined) return open.name;
  const last = job.steps.findLast((s) => s.round === job.attempts && s.outcome === "ok");
  if (last === undefined) return undefined;
  return STEP_NAMES[STEP_NAMES.indexOf(last.name) + 1];
}

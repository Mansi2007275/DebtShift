import { FileOmegaDurableTaskJournalStore, runOmegaDurableTaskEpoch, type JsonValue } from "@future-agi/omega-core";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DebtShiftError, ExternalServiceError } from "../errors.js";
import { STEP_NAMES, type Job, type StepName, type StepRecord } from "../pipeline/job.js";
import type { JobStore } from "../pipeline/store.js";

export interface StepEvent {
  readonly job: Job;
  readonly step: StepName;
  readonly kind: "start" | "done" | "skipped" | "failed";
}

export interface DurableRun {
  /**
   * Runs one step of a job so that it survives a kill.
   *
   * - A step that finished in this round is not run again; its stored result is returned.
   * - Otherwise `fn` runs inside an Omega journaled epoch (`runOmegaDurableTaskEpoch`), one epoch for each
   *   try of each step. A step that was running when the process died is taken over and runs again, so `fn`
   *   must first check whether its effect already happened (docs/VERIFIED.md, Omega c and d).
   * - If `fn` throws, the error is rethrown unchanged (a UsageLimitError stays one) and the step is
   *   marked failed. The next call starts a new epoch, because a failed step is final in its epoch.
   */
  runStep<T extends JsonValue>(job: Job, step: StepName, fn: () => Promise<T>): Promise<T>;
}

export interface DurableRunOptions {
  readonly store: JobStore;
  /** Omega journal file. */
  readonly journalPath: string;
  readonly now?: () => Date;
  readonly onEvent?: (event: StepEvent) => void;
}

const iso = (now: () => Date) => now().toISOString();

export function createDurableRun(options: DurableRunOptions): DurableRun {
  const { store, onEvent } = options;
  const now = options.now ?? (() => new Date());
  mkdirSync(dirname(options.journalPath), { recursive: true });
  const journal = new FileOmegaDurableTaskJournalStore(options.journalPath);

  const finishedRecord = (job: Job, step: StepName): StepRecord | undefined =>
    job.steps.find((s) => s.name === step && s.round === job.attempts && s.outcome === "ok");

  return {
    async runStep<T extends JsonValue>(job: Job, step: StepName, fn: () => Promise<T>): Promise<T> {
      const done = finishedRecord(job, step);
      if (done !== undefined) {
        onEvent?.({ job, step, kind: "skipped" });
        return done.result as T;
      }

      // Reuse a record that was started before a kill, so a restart does not add a second one.
      const open = job.steps.find((s) => s.name === step && s.round === job.attempts && s.endedAt === undefined);
      const record: StepRecord = open ?? { name: step, round: job.attempts, startedAt: iso(now) };
      if (open === undefined) job.steps.push(record);
      job.lastStep = step;
      job.updatedAt = iso(now);
      store.save();
      onEvent?.({ job, step, kind: "start" });

      const failures = job.steps.filter((s) => s.name === step && s.round === job.attempts && s.outcome === "failed");
      const epochId = `r${job.attempts}.${step}.f${failures.length}`;
      let thrown: { error: unknown } | undefined;
      const receipt = await runOmegaDurableTaskEpoch({
        taskId: job.key,
        epochId,
        journal,
        steps: [
          {
            stepId: step,
            stepKind: "activity",
            input: { step, round: job.attempts },
            handler: async () => {
              try {
                return { result: await fn() };
              } catch (error) {
                thrown = { error };
                throw error;
              }
            },
          },
        ],
        // Only one process works on a night (see lock.ts), so a started step in the journal belongs to a dead one.
        takeOverStepIds: [step],
      });

      const outcome = receipt.steps.find((s) => s.stepId === step);
      if (receipt.status !== "succeeded" || outcome?.status !== "succeeded") {
        record.endedAt = iso(now);
        record.outcome = "failed";
        record.error = thrown === undefined ? (outcome?.error ?? "step failed").slice(0, 200) : reasonOf(thrown.error);
        job.updatedAt = record.endedAt;
        store.save();
        onEvent?.({ job, step, kind: "failed" });
        if (thrown !== undefined) throw thrown.error;
        throw new ExternalServiceError("process", `step ${step} failed in the journal: ${record.error}`);
      }

      record.endedAt = iso(now);
      record.outcome = "ok";
      if (outcome.result !== undefined) record.result = outcome.result;
      job.updatedAt = record.endedAt;
      store.save();
      onEvent?.({ job, step, kind: "done" });
      return outcome.result as T;
    },
  };
}

function reasonOf(error: unknown): string {
  return error instanceof DebtShiftError ? error.reason.slice(0, 200) : "unexpected error";
}

/** 1-based position of a step, and how many there are, for the log. */
export const stepPosition = (step: StepName): { stepIndex: number; stepTotal: number } => ({
  stepIndex: STEP_NAMES.indexOf(step) + 1,
  stepTotal: STEP_NAMES.length,
});

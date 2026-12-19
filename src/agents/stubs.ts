import { setTimeout as delay } from "node:timers/promises";
import type { SonarClient } from "../integrations/sonar.js";
import { advanceTo, newJob, skipJob, STEP_NAMES, type Job, type StepName } from "../pipeline/job.js";
import type { ScoutAgent, WorkContext, WorkerAgent } from "./types.js";

/**
 * STUB, replaced in Prompt 05. Takes REAL issues from SonarQube, but does not score them: every job says so.
 * Vulnerabilities are left out, because they are never fixed by the crew.
 */
export function stubScout(sonar: SonarClient, targetId: string, limit: number, now: () => Date): ScoutAgent {
  return {
    async discover() {
      const issues = await sonar.searchIssues({ types: ["BUG", "CODE_SMELL"] });
      return issues
        .filter((issue) => issue.filePath !== undefined)
        .slice(0, limit)
        .map((issue) =>
          newJob({
            targetId,
            issue,
            risk: { score: 0, reasons: ["stub scout: this issue was not scored"] },
            state: "QUEUED",
            now: now().toISOString(),
          }),
        );
    },
  };
}

const STATE_AFTER: Partial<Record<StepName, Parameters<typeof advanceTo>[1]>> = {
  tirion_fix: "FIXING",
  test: "TESTING",
  open_draft_pr: "PR_DRAFT",
  gate_wait: "GATE_WAIT",
};

/**
 * STUB, replaced in Prompts 06 and 07. Walks a job through every step with a pause in each one, so that the
 * checkpoints and the restart can be tried. It changes nothing anywhere, and it ends every job as SKIPPED with the
 * reason `stub_agents_no_real_work`. It never reports a job as ready.
 */
export function stubWorker(stepSeconds: number): WorkerAgent {
  return {
    async handle(job: Job, context: WorkContext) {
      for (const step of STEP_NAMES) {
        if (step === "retry_fix") continue; // Only used after a failed gate.
        const next = STATE_AFTER[step];
        if (next !== undefined) advanceTo(job, next, context.now().toISOString());
        await context.runStep(job, step, async () => {
          await delay(stepSeconds * 1000);
          return { stub: true };
        });
      }
      skipJob(job, "stub_agents_no_real_work", context.now().toISOString());
    },
  };
}

import { setTimeout as delay } from "node:timers/promises";
import type { Config } from "../config/load.js";
import type { Target } from "../config/schema.js";
import { DebtShiftError } from "../errors.js";
import type { Integrations } from "../integrations/index.js";
import { runProcess } from "../integrations/process.js";
import { createFailureSummarizer } from "../omega/failure-summarizer.js";
import { FINAL_STATES } from "../pipeline/job.js";
import { createBabysitterAgent } from "./babysitter.js";
import { createRealFixerAgent } from "./real-fixer.js";
import type { WorkerAgent } from "./types.js";

export interface RealWorkerOptions {
  readonly config: Config;
  readonly target: Target;
  readonly clients: Pick<Integrations, "sonar" | "github" | "git" | "tirion">;
}

/**
 * Wires the real Fixer (docs/PROMPTS.md, Prompt 06) and the real Babysitter (Prompt 07) into one `WorkerAgent`
 * for `night`: the Fixer opens the draft pull request, then the Babysitter watches the gate, retries through
 * Tirion on a failed gate, and finalizes. A job that already has a pull request (resumed after a kill) skips
 * straight to the Babysitter.
 */
export function createRealWorkerAgent(options: RealWorkerOptions): WorkerAgent {
  const { config, target, clients } = options;
  if (target.sonarProjectKey === null || target.testCommand === null) {
    throw new DebtShiftError("UNKNOWN_TARGET", `target ${target.id} is not fully configured for the Fixer`);
  }
  const fixer = createRealFixerAgent({ config, target, clients });
  const summarizeFailure = createFailureSummarizer({
    model: config.file.models.agentModel,
    timeoutMs: config.file.models.agentTimeoutSeconds * 1000,
  });
  const babysitter = createBabysitterAgent({
    sonar: clients.sonar,
    github: clients.github,
    git: clients.git,
    tirion: clients.tirion,
    run: runProcess,
    install: target.install,
    testCommand: target.testCommand,
    limits: config.file.limits,
    summarizeFailure,
    pollIntervalMs: 60_000,
    sleep: (ms) => delay(ms),
    clock: () => Date.now(),
  });

  return {
    async handle(job, context) {
      if (job.prNumber === undefined) await fixer.handle(job, context);
      if (FINAL_STATES.has(job.state)) return;
      await babysitter.handle(job, context);
    },
  };
}

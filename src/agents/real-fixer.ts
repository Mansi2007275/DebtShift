import type { Config } from "../config/load.js";
import type { Target } from "../config/schema.js";
import { DebtShiftError } from "../errors.js";
import type { Integrations } from "../integrations/index.js";
import { runProcess } from "../integrations/process.js";
import { createFixerAgent } from "./fixer.js";
import type { WorkerAgent } from "./types.js";

export interface RealFixerOptions {
  readonly config: Config;
  readonly target: Target;
  readonly clients: Pick<Integrations, "sonar" | "github" | "git" | "tirion">;
}

/** Wires the real Fixer (docs/PROMPTS.md, Prompt 06) from the running config, a target and its clients. */
export function createRealFixerAgent(options: RealFixerOptions): WorkerAgent {
  const { config, target, clients } = options;
  if (target.sonarProjectKey === null || target.testCommand === null) {
    throw new DebtShiftError("UNKNOWN_TARGET", `target ${target.id} is not fully configured for the Fixer`);
  }
  return createFixerAgent({
    sonar: clients.sonar,
    git: clients.git,
    github: clients.github,
    tirion: clients.tirion,
    run: runProcess,
    install: target.install,
    testCommand: target.testCommand,
    limits: config.file.limits,
    sonarBaseUrl: config.file.sonar.baseUrl,
    sonarProjectKey: target.sonarProjectKey,
  });
}

import type { StepEvent } from "../omega/durable.js";
import { stepPosition } from "../omega/durable.js";
import type { LogInput } from "./logger.js";

const BABYSITTER_STEPS = new Set(["gate_wait", "retry_fix", "finalize"]);

/**
 * Turns one durable step event into the log line `night.ts` has always written, so every caller (a real night, a
 * single `once` run, `plug-test`) logs a step the same way and a step can be watched for by the same text.
 */
export function stepLogEvent(event: StepEvent): LogInput {
  const { job, step, kind } = event;
  return {
    level: kind === "failed" ? "WARN" : "INFO",
    agent: BABYSITTER_STEPS.has(step) ? "baby" : "fixer",
    event: kind === "start" ? "STEP" : `STEP_${kind.toUpperCase()}`,
    jobKey: job.key,
    step,
    ...stepPosition(step),
    data: { rule: job.issue.rule },
  };
}

import type { Budget } from "../orchestrator/budget.js";
import type { CircuitBreakers } from "../orchestrator/breaker.js";
import type { DurableRun } from "../omega/durable.js";
import type { LogInput } from "../logging/logger.js";
import type { Job } from "../pipeline/job.js";
import type { JobStore } from "../pipeline/store.js";

export interface WorkContext {
  readonly runStep: DurableRun["runStep"];
  readonly now: () => Date;
  readonly log: (event: LogInput) => void;
  readonly breaker: CircuitBreakers;
  readonly budget: Budget;
  readonly store: JobStore;
}

/** Finds work. Returns the jobs it found; the Orchestrator decides which of them run. */
export interface ScoutAgent {
  discover(): Promise<Job[]>;
}

/** Takes one job as far as it can go and leaves it in a state. It never returns with the job half done. */
export interface WorkerAgent {
  handle(job: Job, context: WorkContext): Promise<void>;
}

import { join } from "node:path";
import type { WorkContext } from "../src/agents/types.js";
import { createDurableRun } from "../src/omega/durable.js";
import { Budget } from "../src/orchestrator/budget.js";
import { CircuitBreakers } from "../src/orchestrator/breaker.js";
import type { StopWatcher } from "../src/orchestrator/stop.js";
import type { LogInput } from "../src/logging/logger.js";
import type { SonarIssue } from "../src/integrations/sonar.js";
import { newJob, type Job } from "../src/pipeline/job.js";
import { JobStore } from "../src/pipeline/store.js";
import type { StopRequestedError } from "../src/errors.js";
import { tempDir } from "./helpers.js";

export const T0 = new Date("2026-12-20T17:30:00Z");

export const issue = (key: string, file = `src/${key}.js`): SonarIssue => ({
  key,
  rule: "javascript:S7773",
  severity: "MINOR",
  type: "CODE_SMELL",
  component: `p:${file}`,
  filePath: file,
  line: 1,
  textRange: undefined,
  message: "m",
  effortMinutes: 2,
  tags: [],
});

export const job = (key: string, file?: string): Job =>
  newJob({
    targetId: "t",
    issue: issue(key, file),
    risk: { score: 0, reasons: [] },
    state: "QUEUED",
    now: T0.toISOString(),
  });

export function openRun(dir = tempDir(), runId = "r-20261220") {
  const opened = JobStore.open({ dir, runId, targetId: "t", now: T0.toISOString() });
  return { ...opened, dir, journalPath: join(dir, "journal.json") };
}

export function fixture(dir = tempDir()) {
  const { store, journalPath } = openRun(dir);
  const events: LogInput[] = [];
  const durable = createDurableRun({ store, journalPath });
  const budget = new Budget(store.meta, { maxModelUsd: 5, maxTirionMinutesTotal: 120 }, () => store.save());
  return { dir, store, durable, budget, events, log: (event: LogInput) => void events.push(event) };
}

export function fakeStop(
  initial?: StopRequestedError,
): StopWatcher & { set(error: StopRequestedError | undefined): void } {
  let current = initial;
  return { check: () => current, dispose: () => undefined, set: (error) => void (current = error) };
}

export function context(f: ReturnType<typeof fixture>): WorkContext {
  return {
    runStep: (j, s, fn) => f.durable.runStep(j, s, fn),
    now: () => T0,
    log: f.log,
    breaker: new CircuitBreakers(),
    budget: f.budget,
    store: f.store,
  };
}

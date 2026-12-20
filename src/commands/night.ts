import { homedir } from "node:os";
import { join } from "node:path";
import { stubScout, stubWorker } from "../agents/stubs.js";
import { loadConfig, secretValues } from "../config/load.js";
import { selectTargets } from "../doctor/target-checks.js";
import { DebtShiftError } from "../errors.js";
import { createIntegrations } from "../integrations/index.js";
import { killPidTree } from "../integrations/process.js";
import { callLogTo } from "../logging/call-log.js";
import { createRunLogger } from "../logging/logger.js";
import { createRedactor } from "../logging/redact.js";
import { stepLogEvent } from "../logging/step-events.js";
import { createDurableRun } from "../omega/durable.js";
import { Budget } from "../orchestrator/budget.js";
import { CircuitBreakers } from "../orchestrator/breaker.js";
import { acquireRunLock } from "../orchestrator/lock.js";
import { runNight } from "../orchestrator/orchestrator.js";
import { watchForStop } from "../orchestrator/stop.js";
import { JobStore } from "../pipeline/store.js";

export interface NightOptions {
  readonly target?: string;
  /** The stub Scout takes at most this many real issues. */
  readonly stubLimit?: number;
  /** Seconds that each stub step takes. */
  readonly stubStepSeconds?: number;
  readonly exitWhenIdle?: boolean;
}

export interface NightDeps {
  readonly rootDir: string;
  readonly out: (text: string) => void;
}

const two = (n: number) => String(n).padStart(2, "0");

/** The local calendar date, which names the run: r-YYYYMMDD. */
export function runDateOf(date: Date): { runDate: string; runId: string } {
  const runDate = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  return { runDate, runId: `r-${runDate.replaceAll("-", "")}` };
}

/** `npm run night`. Agents are stubs until Prompts 05 to 07. Restarting it after a kill resumes the night. */
export async function runNightCommand(options: NightOptions, deps: NightDeps): Promise<number> {
  const config = loadConfig(deps.rootDir);
  const [target] = selectTargets(config.file.targets, options.target).filter((t) => t.enabled);
  if (target === undefined) throw new DebtShiftError("UNKNOWN_TARGET", "there is no enabled target to run");

  const started = new Date();
  const { runDate, runId } = runDateOf(started);
  const logger = createRunLogger({
    runsDir: join(deps.rootDir, "runs"),
    runDate,
    runId,
    redactor: createRedactor(secretValues(config.env), homedir()),
  });
  const lock = acquireRunLock(join(deps.rootDir, "state", "night.lock"));
  const stop = watchForStop(deps.rootDir);
  try {
    const { store, resumed } = JobStore.open({
      dir: join(deps.rootDir, "state", runId),
      runId,
      targetId: target.id,
      now: started.toISOString(),
    });
    delete store.meta.endedAt;
    delete store.meta.stoppedBecause;
    // A killed night can leave a Tirion child process alive on Windows (SIGKILL never reaches it), still holding
    // the worktree it was fixing. Clear every saved one before any job resumes.
    for (const existing of store.all()) {
      if (existing.tirionPid === undefined) continue;
      await killPidTree(existing.tirionPid);
      delete existing.tirionPid;
    }
    store.save();
    logger.log({
      level: "INFO",
      agent: "run",
      event: "START",
      targetId: target.id,
      data: { run: runId, resumed, afterCrash: lock.tookOverFromCrash, timeBoxHours: config.file.night.timeBoxHours },
    });

    const clients = createIntegrations(config, target, deps.rootDir, { log: callLogTo(logger, "orch", target.id) });
    if (store.meta.sonarBefore === undefined) {
      store.meta.sonarBefore = await clients.sonar.measures({ branch: target.baseBranch });
      store.save();
    }
    const durable = createDurableRun({
      store,
      journalPath: join(deps.rootDir, "state", runId, "journal.json"),
      onEvent: (event) => logger.log({ ...stepLogEvent(event), targetId: target.id }),
    });

    const reason = await runNight({
      config: config.file,
      store,
      durable,
      scout: stubScout(clients.sonar, target.id, options.stubLimit ?? 3, () => new Date()),
      worker: stubWorker(options.stubStepSeconds ?? 1),
      budget: new Budget(store.meta, config.file.budget, () => store.save()),
      breaker: new CircuitBreakers(),
      stop,
      log: (event) => logger.log({ ...event, targetId: target.id }),
      ...(options.exitWhenIdle === undefined ? {} : { exitWhenIdle: options.exitWhenIdle }),
    });
    deps.out(`night ${runId} ended: ${reason}; ${store.finishedCount()} of ${store.all().length} jobs finished`);
    return 0;
  } finally {
    stop.dispose();
    lock.release();
  }
}

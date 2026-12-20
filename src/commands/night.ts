import { homedir } from "node:os";
import { join } from "node:path";
import { buildDiscordSummary, createReporter } from "../agents/reporter.js";
import { createRealScoutAgent } from "../agents/real-scout.js";
import { createRealWorkerAgent } from "../agents/real-worker.js";
import { stubScout, stubWorker } from "../agents/stubs.js";
import type { ScoutAgent, WorkerAgent } from "../agents/types.js";
import type { Config } from "../config/load.js";
import { loadConfig, secretValues } from "../config/load.js";
import type { Target } from "../config/schema.js";
import { selectTargets } from "../doctor/target-checks.js";
import { DebtShiftError } from "../errors.js";
import type { Integrations } from "../integrations/index.js";
import { createIntegrations } from "../integrations/index.js";
import { killPidTree } from "../integrations/process.js";
import { callLogTo } from "../logging/call-log.js";
import { createRunLogger } from "../logging/logger.js";
import { createRedactor } from "../logging/redact.js";
import { stepLogEvent } from "../logging/step-events.js";
import { createNightSummarizer } from "../omega/night-summarizer.js";
import { createDurableRun } from "../omega/durable.js";
import { Budget } from "../orchestrator/budget.js";
import { CircuitBreakers } from "../orchestrator/breaker.js";
import { acquireRunLock } from "../orchestrator/lock.js";
import { runNight } from "../orchestrator/orchestrator.js";
import { watchForStop } from "../orchestrator/stop.js";
import { JobStore } from "../pipeline/store.js";
import { readEvents } from "./report.js";

export interface NightOptions {
  readonly target?: string;
  /** Runs the stub Scout and worker instead of the real crew. For tests only. */
  readonly stub?: boolean;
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

/**
 * `npm run night`. Runs the real Scout, Fixer, Babysitter and Reporter. `--stub` runs the old stub Scout and
 * worker instead, for tests. Restarting it after a kill resumes the night.
 */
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

    const useStub = options.stub === true;
    const scout: ScoutAgent = useStub
      ? stubScout(clients.sonar, target.id, options.stubLimit ?? 3, () => new Date())
      : createRealScoutAgent({
          config,
          target,
          clients,
          rootDir: deps.rootDir,
          now: () => new Date(),
          log: (event) => logger.log({ ...event, targetId: target.id }),
        });
    const worker: WorkerAgent = useStub
      ? stubWorker(options.stubStepSeconds ?? 1)
      : createRealWorkerAgent({ config, target, clients });

    const reason = await runNight({
      config: config.file,
      store,
      durable,
      scout,
      worker,
      budget: new Budget(store.meta, config.file.budget, () => store.save()),
      breaker: new CircuitBreakers(),
      stop,
      log: (event) => logger.log({ ...event, targetId: target.id }),
      ...(options.exitWhenIdle === undefined ? {} : { exitWhenIdle: options.exitWhenIdle }),
    });

    if (!useStub) await writeMorningReport({ config, target, clients, store, runsDir: join(deps.rootDir, "runs"), runDate });

    deps.out(`night ${runId} ended: ${reason}; ${store.finishedCount()} of ${store.all().length} jobs finished`);
    return 0;
  } finally {
    stop.dispose();
    lock.release();
  }
}

/**
 * The real Reporter (docs/PLAN.md: morning report), run once at the end of a real night. Writes
 * `runs/<date>/summary.json` and `morning-report.md`, and posts the short Discord version when a webhook is
 * configured. Never run in `--stub` mode: that path is for tests, which do not mock these extra calls.
 */
async function writeMorningReport(input: {
  readonly config: Config;
  readonly target: Target;
  readonly clients: Integrations;
  readonly store: JobStore;
  readonly runsDir: string;
  readonly runDate: string;
}): Promise<void> {
  const { config, target, clients, store, runsDir, runDate } = input;
  const jobs = store.all();
  const sonarAfter = await clients.sonar.measures({ branch: target.baseBranch });
  const prUrls: Record<string, string> = {};
  const mergedJobKeys = new Set<string>();
  for (const job of jobs) {
    if (job.prNumber === undefined) continue;
    const pr = await clients.github.getPullRequest(job.prNumber);
    prUrls[job.key] = pr.url;
    if (pr.merged) mergedJobKeys.add(job.key);
  }

  const summarizeNight = createNightSummarizer({
    model: config.file.models.agentModel,
    timeoutMs: config.file.models.agentTimeoutSeconds * 1000,
  });
  const reporter = createReporter(summarizeNight);
  const { summary, markdown, night } = await reporter.build({
    meta: store.meta,
    jobs,
    target: `${target.owner}/${target.repo}`,
    events: readEvents(runsDir, runDate),
    sonarBefore: store.meta.sonarBefore ?? {},
    sonarAfter,
    limits: config.file.budget,
    prUrls,
    mergedJobKeys,
  });
  reporter.write(runsDir, runDate, summary, markdown);

  if (clients.discord !== undefined) {
    await clients.discord(buildDiscordSummary(summary, night, `https://github.com/${target.owner}/${target.repo}`));
  }
}

import { homedir } from "node:os";
import { join } from "node:path";
import type { WorkContext } from "../agents/types.js";
import { createRealFixerAgent } from "../agents/real-fixer.js";
import { createRealScoutAgent } from "../agents/real-scout.js";
import { loadConfig, secretValues } from "../config/load.js";
import { selectTargets } from "../doctor/target-checks.js";
import { DebtShiftError } from "../errors.js";
import { createGitHubRepoProbe } from "../guards/repo-probe.js";
import { scoreIssue } from "../guards/risk.js";
import { createIntegrations } from "../integrations/index.js";
import { createRunLogger } from "../logging/logger.js";
import { createRedactor } from "../logging/redact.js";
import { stepLogEvent } from "../logging/step-events.js";
import { LearningStore } from "../memory/learning.js";
import { createDurableRun } from "../omega/durable.js";
import { Budget } from "../orchestrator/budget.js";
import { CircuitBreakers } from "../orchestrator/breaker.js";
import { FINAL_STATES, newJob, skipJob, transition, type Job, type JobState } from "../pipeline/job.js";
import { JobStore } from "../pipeline/store.js";
import { skipReasonOf } from "../orchestrator/orchestrator.js";

export interface OnceOptions {
  readonly target?: string;
  readonly issue?: string;
  readonly scoutOnly?: boolean;
}

export interface OnceDeps {
  readonly rootDir: string;
  readonly out: (text: string) => void;
}

/**
 * `once-<issueKey>`, or the next free `once-<issueKey>-r<n>` when an earlier attempt on the same issue already
 * ended in a final state (SKIPPED or READY_FOR_HUMAN). A final job never resumes; a fresh run id starts clean,
 * without deleting anything the earlier attempt left behind.
 */
function pickRunId(rootDir: string, issueKey: string): string {
  let runId = `once-${issueKey}`;
  for (let attempt = 1; ; attempt++) {
    const existingJob = JobStore.read(join(rootDir, "state", runId))?.jobs.find((j) => j.key === issueKey);
    if (existingJob === undefined || !FINAL_STATES.has(existingJob.state)) return runId;
    runId = `once-${issueKey}-r${attempt}`;
  }
}

function padded(rows: readonly (readonly string[])[]): string[] {
  const widths = (rows[0] ?? []).map((_, i) => Math.max(...rows.map((row) => (row[i] ?? "").length)));
  return rows.map((row) => row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0))).join("  "));
}

function printQueue(jobs: readonly Job[], out: (text: string) => void): void {
  const rows = jobs.map((job) => [
    job.key,
    job.issue.rule,
    job.issue.filePath ?? job.issue.component,
    String(job.risk.score),
    job.state,
    job.risk.reasons[0] ?? "",
  ]);
  for (const line of padded([["KEY", "RULE", "FILE", "SCORE", "VERDICT", "TOP REASON"], ...rows])) out(line);
  out(`${jobs.length} job(s): ${jobs.filter((j) => j.state === "QUEUED").length} queued, ${jobs.filter((j) => j.state === "NEEDS_HUMAN").length} need a human`);
}

/** Runs exactly one real issue through the real Fixer: claim, worktree, tirion_fix, guard, test, verify_issue, commit, push, open a draft PR. */
async function runSingleIssue(options: OnceOptions & { readonly issue: string }, deps: OnceDeps): Promise<number> {
  const config = loadConfig(deps.rootDir);
  const [target] = selectTargets(config.file.targets, options.target).filter((t) => t.enabled);
  if (target === undefined) throw new DebtShiftError("UNKNOWN_TARGET", "there is no enabled target to run");

  const started = new Date();
  const runId = pickRunId(deps.rootDir, options.issue);
  const logger = createRunLogger({
    runsDir: join(deps.rootDir, "runs"),
    runDate: started.toISOString().slice(0, 10),
    runId,
    redactor: createRedactor(secretValues(config.env), homedir()),
  });
  const log = (event: Parameters<typeof logger.log>[0]) => logger.log({ ...event, targetId: target.id });

  const clients = createIntegrations(config, target, deps.rootDir, { log: () => undefined });
  const issue = await clients.sonar.findIssueByKey(options.issue);
  if (issue === undefined) throw new DebtShiftError("UNKNOWN_ISSUE", `no open issue ${options.issue} on the base branch`);

  const repoProbe = createGitHubRepoProbe(clients.github, target.baseBranch);
  const learning = new LearningStore({
    filePath: join(deps.rootDir, "state", "memory", `${target.id}.json`),
    workspaceId: target.id,
  });
  const risk = scoreIssue(issue, {
    hasTestFile: await repoProbe.hasTestFile(issue.filePath ?? ""),
    changesExportedSymbol: await repoProbe.touchesExportedSymbol(issue.filePath ?? "", issue),
    ruleFailedTwiceBefore: await learning.failedTwice(issue.rule),
    riskThreshold: config.file.limits.riskThreshold,
  });
  if (risk.verdict !== "queue") {
    deps.out(`${issue.key} needs a human (score ${risk.score}): ${risk.reasons.join("; ")}`);
    return 1;
  }

  const { store } = JobStore.open({ dir: join(deps.rootDir, "state", runId), runId, targetId: target.id, now: started.toISOString() });
  const existing = store.get(options.issue);
  let job: Job;
  if (existing === undefined) {
    job = newJob({
      targetId: target.id,
      issue,
      risk: { score: risk.score, reasons: [...risk.reasons] },
      state: "QUEUED",
      now: started.toISOString(),
    });
    transition(job, "CLAIMED", started.toISOString());
    store.add([job]);
  } else {
    job = existing; // Resumes a job a previous `once --issue` run left unfinished (for example after a transient Tirion error).
  }
  const durable = createDurableRun({
    store,
    journalPath: join(deps.rootDir, "state", runId, "journal.json"),
    onEvent: (event) => log(stepLogEvent(event)),
  });
  const budget = new Budget(store.meta, config.file.budget, () => store.save());
  const context: WorkContext = {
    runStep: (j, s, fn) => durable.runStep(j, s, fn),
    now: () => new Date(),
    log,
    breaker: new CircuitBreakers(),
    budget,
    store,
  };
  const fixer = createRealFixerAgent({ config, target, clients });

  try {
    await fixer.handle(job, context);
  } catch (error) {
    skipJob(job, skipReasonOf(error), new Date().toISOString());
    log({ level: "WARN", agent: "fixer", event: "SKIP", jobKey: job.key, reason: job.skipReason ?? "unknown" });
  } finally {
    store.save();
  }

  const finalState: JobState = job.state;
  if (job.prNumber !== undefined) {
    const pr = await clients.github.getPullRequest(job.prNumber);
    deps.out(`draft PR #${pr.number}: ${pr.url}`);
    return 0;
  }
  deps.out(`${job.key} ${finalState}${job.skipReason === undefined ? "" : `: ${job.skipReason}`}`);
  return finalState === "SKIPPED" ? 1 : 0;
}

/** `npm run once`: `--scout-only` prints the real queue; `--issue <key>` runs that one real issue through the Fixer. */
export async function runOnceCommand(options: OnceOptions, deps: OnceDeps): Promise<number> {
  if (options.scoutOnly === true) {
    const config = loadConfig(deps.rootDir);
    const [target] = selectTargets(config.file.targets, options.target).filter((t) => t.enabled);
    if (target === undefined) throw new DebtShiftError("UNKNOWN_TARGET", "there is no enabled target to run");
    const clients = createIntegrations(config, target, deps.rootDir, { log: () => undefined });
    const scout = createRealScoutAgent({
      config,
      target,
      clients,
      rootDir: deps.rootDir,
      now: () => new Date(),
      log: () => undefined,
    });
    printQueue(await scout.discover(), deps.out);
    return 0;
  }
  if (options.issue !== undefined) return runSingleIssue({ ...options, issue: options.issue }, deps);
  deps.out("once: pass --scout-only or --issue <key>");
  return 1;
}

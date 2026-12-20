import type { Command, TestCommand } from "../config/schema.js";
import { DebtShiftError } from "../errors.js";
import { killLeftoverTirionPid, requireTirionProgress, runGuard, runInstall, runTestCommand, runTirionTracked } from "./fixer.js";
import type { DiffGuardLimits } from "../guards/diff-guard.js";
import { testFileCandidates } from "../guards/repo-probe.js";
import type { GitClient } from "../integrations/git.js";
import type { CheckRun, GitHubClient } from "../integrations/github.js";
import type { RunProcess } from "../integrations/process.js";
import type { RunTirion } from "../integrations/tirion.js";
import type { GateResult, SonarClient, SonarIssue } from "../integrations/sonar.js";
import type { SummarizeFailure } from "../omega/failure-summarizer.js";
import { advanceTo, FINAL_STATES, skipJob, transition, type Job } from "../pipeline/job.js";
import type { WorkContext, WorkerAgent } from "./types.js";

export interface BabysitterLimits extends DiffGuardLimits {
  readonly maxRetries: number;
  readonly gateWaitMinutes: number;
  readonly tirionTimeoutMinutes: number;
}

export interface BabysitterDeps {
  readonly sonar: SonarClient;
  readonly github: GitHubClient;
  readonly git: GitClient;
  readonly tirion: RunTirion;
  readonly run: RunProcess;
  readonly install: readonly Command[];
  readonly testCommand: TestCommand;
  readonly limits: BabysitterLimits;
  readonly summarizeFailure: SummarizeFailure;
  /** How often gate_wait polls. Real callers use 60_000; tests use 0 so the real clock never slows them down. */
  readonly pollIntervalMs: number;
  readonly sleep: (ms: number) => Promise<void>;
  /** Epoch milliseconds. Separate from WorkContext.now, which stays fixed for a single job's log timestamps. */
  readonly clock: () => number;
}

export type GateOutcome = {
  kind: "passed" | "failed" | "timeout";
  sha: string;
  status: GateResult["status"];
  failingMetrics: string[];
};

const SETTLED_OK = new Set(["success", "neutral", "skipped"]);
const isCheckOk = (check: CheckRun): boolean => check.status === "completed" && SETTLED_OK.has(check.conclusion ?? "");
const isCheckFailed = (check: CheckRun): boolean => check.status === "completed" && !SETTLED_OK.has(check.conclusion ?? "");

class GateTestsFailedError extends DebtShiftError {
  constructor(detail: string) {
    super("TESTS_FAILED", `tests failed on a gate retry: ${detail}`.slice(0, 300));
  }
}

/**
 * Polls the pull request's head SHA, the SonarQube gate and the GitHub checks every `pollIntervalMs`, up to
 * `gateWaitMinutes`. A gate or check result for a SHA other than the current head is a stale result: it is
 * ignored and logged, never read as a pass or a fail.
 */
async function waitForGate(deps: BabysitterDeps, job: Job, log: WorkContext["log"]): Promise<GateOutcome> {
  const prNumber = job.prNumber;
  if (prNumber === undefined) throw new DebtShiftError("NO_PULL_REQUEST", "the job has no pull request to watch");
  const deadline = deps.clock() + deps.limits.gateWaitMinutes * 60_000;
  for (;;) {
    const pr = await deps.github.getPullRequest(prNumber);
    const sha = pr.headSha;
    const [gate, checks] = await Promise.all([
      deps.sonar.qualityGateForPullRequest(prNumber),
      deps.github.listCheckRunsForSha(sha),
    ]);
    if (gate.analysedSha === sha) {
      const stillRunning = checks.some((check) => check.status !== "completed");
      if (!stillRunning) {
        const failingMetrics = gate.conditions.filter((c) => c.status !== "OK").map((c) => c.metric);
        const passed = gate.status === "OK" && checks.every(isCheckOk) && failingMetrics.length === 0;
        return { kind: passed ? "passed" : "failed", sha, status: gate.status, failingMetrics };
      }
    } else if (gate.analysedSha !== undefined) {
      log({
        level: "WARN",
        agent: "baby",
        event: "GATE",
        jobKey: job.key,
        reason: "stale_result",
        data: { analysedSha: gate.analysedSha, headSha: sha },
      });
    }
    if (deps.clock() >= deadline) return { kind: "timeout", sha, status: gate.status, failingMetrics: [] };
    await deps.sleep(deps.pollIntervalMs);
  }
}

async function finalizeReady(deps: BabysitterDeps, prNumber: number): Promise<{ readonly labelled: true }> {
  await deps.github.markReadyForReview(prNumber);
  await deps.github.addLabels(prNumber, ["debtshift:ready"]);
  return { labelled: true };
}

async function finalizeFailed(deps: BabysitterDeps, prNumber: number): Promise<{ readonly labelled: true }> {
  await deps.github.addLabels(prNumber, ["debtshift:failed"]);
  return { labelled: true };
}

function retryPrompt(issue: SonarIssue, summary: string, newIssues: readonly SonarIssue[], testCommand: TestCommand): string {
  const testCmd = [testCommand.command, ...testCommand.args].join(" ");
  const rawList =
    newIssues.length === 0 ? "(none listed)" : newIssues.map((i) => `- ${i.rule} ${i.component}: ${i.message}`).join("\n");
  return [
    `The pull request for ${issue.rule} in ${issue.filePath ?? issue.component} failed SonarQube's gate or a GitHub check.`,
    "What failed:",
    summary,
    "New SonarQube issues on this pull request:",
    rawList,
    `Fix these without breaking the original change. Do not run ${testCmd} or any other test command. DebtShift runs the tests itself and compares against a known baseline. Keep SonarQube checks passing.`,
    "Do not add NOSONAR or eslint-disable comments. Do not delete or skip tests.",
  ].join("\n");
}

/** Re-fetches the PR's fresh state, asks for a 3 line summary, gives Tirion that plus the raw issue list, then guard/test/commit/push. */
async function retryFix(deps: BabysitterDeps, job: Job, context: WorkContext): Promise<{ readonly sha: string }> {
  const now = () => context.now().toISOString();
  const prNumber = job.prNumber;
  const worktree = job.worktree;
  if (prNumber === undefined) throw new DebtShiftError("NO_PULL_REQUEST", "the job has no pull request to retry");
  if (worktree === undefined) throw new DebtShiftError("NO_WORKTREE", "the job has no worktree to retry in");

  const pr = await deps.github.getPullRequest(prNumber);
  const [gate, prIssues, checks] = await Promise.all([
    deps.sonar.qualityGateForPullRequest(prNumber),
    deps.sonar.issuesForPullRequest(prNumber),
    deps.github.listCheckRunsForSha(pr.headSha),
  ]);
  const newIssues = prIssues?.issues ?? [];
  const failedChecks = checks.filter(isCheckFailed);
  const summary = await deps.summarizeFailure({ gate, newIssues, failedChecks });

  const filePath = job.issue.filePath ?? job.issue.component;
  const allowedPaths = [filePath, ...testFileCandidates(filePath)];

  // Same reason as the Fixer's tirion_fix: a kill mid-retry can leave a half-made edit behind, and on Windows
  // Tirion's own child process can outlive us too (SIGKILL never reaches it).
  await killLeftoverTirionPid(job, context);
  await deps.git.resetWorktree(job.key);
  advanceTo(job, "TESTING", now());
  const retry = await runTirionTracked(
    deps,
    job,
    context,
    {
      worktree,
      prompt: retryPrompt(job.issue, summary, newIssues, deps.testCommand),
      timeoutMinutes: deps.limits.tirionTimeoutMinutes,
    },
    "baby",
  );
  await requireTirionProgress(deps, worktree, job, context, retry, "baby", "tirion's gate retry did not report success");

  await runGuard(deps, worktree, job.key, allowedPaths);
  await runInstall(deps.run, worktree, deps.install);
  const attempt = await runTestCommand(deps.run, worktree, deps.testCommand);
  if (!attempt.ok) throw new GateTestsFailedError(attempt.summary);

  const touched = (await deps.git.changedFiles(worktree)).some((f) => f.path === filePath);
  if (touched) job.issueVerified = "fixed";

  const message = `fix(sonar): retry ${job.issue.rule} in ${filePath} [debtshift ${job.issue.key}]`;
  const sha = (await deps.git.commit(worktree, message)) ?? (await deps.git.headSha(worktree));
  advanceTo(job, "PR_DRAFT", now());
  await deps.git.push(worktree);
  return { sha };
}

/**
 * Prompt 07's Babysitter: gate_wait -> retry_fix -> finalize. Never merges, never pushes to the base branch, never
 * touches quality gate settings. A gate result only counts when it belongs to the pull request's current head SHA.
 */
export function createBabysitterAgent(deps: BabysitterDeps): WorkerAgent {
  return {
    async handle(job: Job, context: WorkContext): Promise<void> {
      if (FINAL_STATES.has(job.state)) return; // Already finished: nothing left to watch or finalize.
      const now = () => context.now().toISOString();
      if (job.prNumber === undefined) throw new DebtShiftError("NO_PULL_REQUEST", "the job has no pull request to watch");
      const prNumber = job.prNumber;

      for (;;) {
        if (job.state === "RETRYING") {
          const retried = await context.runStep(job, "retry_fix", () => retryFix(deps, job, context));
          job.attempts += 1;
          job.headSha = retried.sha;
          job.testedSha = retried.sha;
        }

        advanceTo(job, "GATE_WAIT", now());
        const outcome = await context.runStep(job, "gate_wait", () => waitForGate(deps, job, context.log));

        if (outcome.kind === "timeout") {
          skipJob(job, "gate_timeout", now());
          return;
        }

        if (outcome.kind === "passed") {
          if (job.issueVerified === "still_present") {
            skipJob(job, "issue_still_present_after_gate_pass", now());
            return;
          }
          await context.runStep(job, "finalize", () => finalizeReady(deps, prNumber));
          job.gate = { status: outcome.status, sha: outcome.sha, checkedAt: now() };
          transition(job, "READY_FOR_HUMAN", now());
          return;
        }

        job.gate = { status: outcome.status, sha: outcome.sha, checkedAt: now() };
        if (job.attempts >= deps.limits.maxRetries) {
          await context.runStep(job, "finalize", () => finalizeFailed(deps, prNumber));
          skipJob(job, `gate_failed:${outcome.failingMetrics.join(",") || "checks"}`, now());
          return;
        }

        transition(job, "RETRYING", now());
      }
    },
  };
}

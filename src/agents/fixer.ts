import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Command, TestCommand } from "../config/schema.js";
import { DebtShiftError, ExternalServiceError, GuardBlockedError } from "../errors.js";
import { checkDiff, type DiffGuardLimits } from "../guards/diff-guard.js";
import { testFileCandidates } from "../guards/repo-probe.js";
import { judgeJestReport } from "../guards/test-baseline.js";
import { targetEnv } from "../integrations/child-env.js";
import type { GitClient } from "../integrations/git.js";
import type { GitHubClient, PullRequest } from "../integrations/github.js";
import type { ProcessResult, RunProcess } from "../integrations/process.js";
import { killPidTree, resolveTool } from "../integrations/process.js";
import type { RunTirion, TirionRequest, TirionRun } from "../integrations/tirion.js";
import type { RuleDetail, SonarClient, SonarIssue } from "../integrations/sonar.js";
import { advanceTo, type Job } from "../pipeline/job.js";
import type { WorkContext, WorkerAgent } from "./types.js";

export interface FixerLimits extends DiffGuardLimits {
  readonly tirionTimeoutMinutes: number;
}

export interface FixerDeps {
  readonly sonar: SonarClient;
  readonly git: GitClient;
  readonly github: GitHubClient;
  readonly tirion: RunTirion;
  readonly run: RunProcess;
  /** Run once in the worktree before the first test attempt: a fresh git worktree never has node_modules. */
  readonly install: readonly Command[];
  readonly testCommand: TestCommand;
  readonly limits: FixerLimits;
  readonly sonarBaseUrl: string;
  readonly sonarProjectKey: string;
}

/**
 * Replaces each `<...>` tag (matching the old `/<[^>]+>/g` regex exactly, including its empty-tag exclusion) with a
 * single space, scanning left to right instead of backtracking a regex: linear in the input length.
 */
function stripTags(html: string): string {
  let out = "";
  let i = 0;
  while (i < html.length) {
    if (html[i] === "<") {
      const close = html.indexOf(">", i + 1);
      // No ">" anywhere after i means none exists after any later position either: append the remainder once
      // instead of letting every following "<" repeat an indexOf scan over a shrinking tail (that was quadratic).
      if (close === -1) {
        out += html.slice(i);
        break;
      }
      if (close > i + 1) {
        out += " ";
        i = close + 1;
        continue;
      }
    }
    out += html[i];
    i++;
  }
  return out;
}

const stripHtml = (html: string): string => stripTags(html).replace(/\s+/g, " ").trim();

const sonarIssueLink = (deps: Pick<FixerDeps, "sonarBaseUrl" | "sonarProjectKey">, issue: SonarIssue): string =>
  `${deps.sonarBaseUrl}/project/issues?id=${encodeURIComponent(deps.sonarProjectKey)}&issues=${encodeURIComponent(issue.key)}&open=${encodeURIComponent(issue.key)}`;

/** The template in docs/PLAN.md (Integrations), with `extra` appending a retry's own instruction. */
export function fixPrompt(
  issue: SonarIssue,
  rule: Pick<RuleDetail, "name" | "descriptionHtml">,
  limits: FixerLimits,
  testCommand: TestCommand,
  extra?: string,
): string {
  const testCmd = [testCommand.command, ...testCommand.args].join(" ");
  const line = issue.line ?? issue.textRange?.startLine ?? "?";
  const lines = [
    "Fix exactly one SonarQube issue in this repo.",
    `Rule: ${issue.rule} ${rule.name}`,
    `File: ${issue.filePath ?? issue.component} line ${line}`,
    `Message: ${issue.message}`,
    `Rule guidance: ${stripHtml(rule.descriptionHtml).slice(0, 400)}`,
    `Limits: change only ${issue.filePath ?? issue.component} unless a test file needs an update. Max ${limits.maxChangedLines} changed lines.`,
    "Do not add NOSONAR or eslint-disable comments. Do not delete or skip tests.",
    `Do not run ${testCmd} or any other test command. DebtShift runs the tests itself and compares against a known baseline. Keep SonarQube checks passing.`,
    "End with a 2 line summary of what you changed and why.",
  ];
  return extra === undefined ? lines.join("\n") : `${lines.join("\n")}\n\n${extra}`;
}

interface TestOutcome {
  readonly ok: boolean;
  readonly summary: string;
  readonly raw: ProcessResult;
}

async function runTestCommand(run: RunProcess, worktree: string, command: TestCommand): Promise<TestOutcome> {
  const tool = resolveTool(command.command);
  const cwd = join(worktree, command.cwd);
  const raw = await run({
    command: tool.command,
    args: [...tool.prefix, ...command.args],
    cwd,
    env: targetEnv(command.env),
    timeoutMs: command.timeoutSeconds * 1000,
  });
  if (command.reportFile === undefined) {
    const summary = raw.timedOut ? "the test command timed out" : `test command exited ${String(raw.exitCode)}`;
    return { ok: !raw.timedOut && raw.exitCode === 0, summary, raw };
  }
  let text: string;
  try {
    text = readFileSync(join(worktree, command.reportFile), "utf8");
  } catch {
    return { ok: false, summary: `test command exited ${String(raw.exitCode)} and wrote no report`, raw };
  }
  const verdict = judgeJestReport(text, command.knownFailures);
  const ok = verdict.newFailures.length === 0 && verdict.passed + verdict.knownFailures.length > 0;
  const summary = ok
    ? `${verdict.passed} passed, ${verdict.knownFailures.length} known failure(s)`
    : `new failures: ${verdict.newFailures.join("; ") || "no test ran"}`;
  return { ok, summary, raw };
}

const tailOf = (text: string, lines = 150): string => text.split("\n").slice(-lines).join("\n");

/** A fresh git worktree shares no installed dependencies with the base clone (node_modules is gitignored). */
async function runInstall(run: RunProcess, worktree: string, commands: readonly Command[]): Promise<void> {
  for (const command of commands) {
    const tool = resolveTool(command.command);
    const result = await run({
      command: tool.command,
      args: [...tool.prefix, ...command.args],
      cwd: join(worktree, command.cwd),
      env: targetEnv(command.env),
      timeoutMs: command.timeoutSeconds * 1000,
    });
    if (result.timedOut || result.exitCode !== 0) {
      throw new ExternalServiceError("process", `install ${command.command} ${command.args[0] ?? ""} in ${command.cwd} failed in the worktree`);
    }
  }
}

class TestsFailedError extends DebtShiftError {
  constructor(detail: string) {
    super("TESTS_FAILED", `tests failed after a retry: ${detail}`.slice(0, 300));
  }
}

class IssueStillPresentError extends DebtShiftError {
  constructor() {
    super("ISSUE_STILL_PRESENT", "the issue's file was not touched, even after a retry");
  }
}

class NoChangesError extends DebtShiftError {
  constructor() {
    super("NO_CHANGES", "Tirion made no change to the worktree");
  }
}

/**
 * A non-zero exit from Tirion is not itself a failure if the worktree already has real changes: the target's test
 * command can exit non-zero on a known-red baseline (docs/VERIFIED.md), and Tirion no longer runs it, but an older
 * or misbehaving Tirion build still might. The guard and test steps that follow decide, using DebtShift's own
 * baseline-aware test run. Only a non-ok run with nothing changed is an actual Tirion failure.
 */
async function requireTirionProgress(
  deps: Pick<FixerDeps, "git">,
  worktreePath: string,
  job: Job,
  context: Pick<WorkContext, "log">,
  tirionRun: TirionRun,
  agent: "fixer" | "baby",
  failureSummary: string,
): Promise<void> {
  if (tirionRun.ok) return;
  const changedFiles = await deps.git.changedFiles(worktreePath);
  if (changedFiles.length > 0) {
    context.log({
      level: "WARN",
      agent,
      event: "TIRION_FAILED_BUT_CHANGED",
      jobKey: job.key,
      reason: "tirion_exit_nonzero_with_changes",
      data: { exitCode: tirionRun.exitCode ?? -1 },
    });
    return;
  }
  throw new ExternalServiceError("tirion", tirionRun.failure || failureSummary);
}

/**
 * Kills a Tirion child process left over from a previous attempt that the parent could not reach (SIGKILL on
 * Windows never reaches a grandchild). Called before every new attempt, and once at startup for every job.
 */
export async function killLeftoverTirionPid(job: Job, context: Pick<WorkContext, "store">): Promise<void> {
  if (job.tirionPid === undefined) return;
  await killPidTree(job.tirionPid);
  delete job.tirionPid;
  context.store.save();
}

/** Runs one Tirion call, saving its pid on the job for crash recovery and logging exit code and stderr on failure. */
export async function runTirionTracked(
  deps: Pick<FixerDeps, "tirion">,
  job: Job,
  context: Pick<WorkContext, "store" | "log">,
  request: TirionRequest,
  agent: "fixer" | "baby",
): Promise<TirionRun> {
  try {
    const run = await deps.tirion({
      ...request,
      onPid: (pid) => {
        if (pid === undefined) delete job.tirionPid;
        else job.tirionPid = pid;
        context.store.save();
      },
    });
    if (!run.ok) {
      context.log({
        level: "WARN",
        agent,
        event: "TIRION_FAILED",
        jobKey: job.key,
        reason: "tirion_failed",
        data: { exitCode: run.exitCode ?? -1, stderrTail: run.stderrTail },
      });
    }
    return run;
  } finally {
    delete job.tirionPid;
    context.store.save();
  }
}

async function runGuard(
  deps: Pick<FixerDeps, "git" | "limits">,
  worktreePath: string,
  issueKey: string,
  allowedPaths: readonly string[],
): Promise<{ changedFileCount: number }> {
  const changedFiles = await deps.git.changedFiles(worktreePath);
  if (changedFiles.length === 0) throw new NoChangesError();
  const diff = await deps.git.diffText(worktreePath);
  const result = checkDiff({ diff, changedFiles, limits: deps.limits, allowedPaths });
  if (!result.ok) {
    await deps.git.resetWorktree(issueKey);
    const rule = result.violations[0]?.split(":")[0] ?? "diff_guard";
    throw new GuardBlockedError(rule, result.violations.join("; ").slice(0, 300));
  }
  return { changedFileCount: changedFiles.length };
}

function prBody(input: {
  readonly issue: SonarIssue;
  readonly issueLink: string;
  readonly reasons: readonly string[];
  readonly tirionSummary: string;
  readonly testCommand: TestCommand;
  readonly testSummary: string;
  readonly verified: "fixed" | "still_present" | "unknown";
}): string {
  const { issue, issueLink, reasons, tirionSummary, testCommand, testSummary, verified } = input;
  const verifiedLine =
    verified === "fixed"
      ? "fixed (Tirion's diff touches the issue's own file; the SonarQube PR analysis below has the final word)"
      : "unknown so far (SonarQube has not analysed this PR yet)";
  return [
    "## SonarQube issue",
    `[${issue.key}](${issueLink}) — ${issue.rule}: ${issue.message}`,
    "",
    "## Why it is safe",
    ...reasons.map((r) => `- ${r}`),
    "",
    "## What Tirion changed",
    tirionSummary || "(Tirion reported no summary text.)",
    "",
    "## Tests",
    `Command: \`${[testCommand.command, ...testCommand.args].join(" ")}\``,
    `Result: ${testSummary}`,
    "",
    "## Issue verification",
    verifiedLine,
    "",
    "This PR was written by the DebtShift agent crew using Tirion. A human must review it before merge.",
  ].join("\n");
}

/** Prompt 06's Fixer: claim -> worktree -> tirion_fix -> guard -> test -> verify_issue -> commit -> push -> open_draft_pr. */
export function createFixerAgent(deps: FixerDeps): WorkerAgent {
  return {
    async handle(job: Job, context: WorkContext): Promise<void> {
      const now = () => context.now().toISOString();
      const issue = job.issue;
      const filePath = issue.filePath ?? issue.component;
      const allowedPaths = [filePath, ...testFileCandidates(filePath)];

      const rule = await context.runStep(job, "claim", async () => {
        const detail = await deps.sonar.ruleDetail(issue.rule);
        return { name: detail.name, descriptionHtml: detail.descriptionHtml };
      });

      const worktree = await context.runStep(job, "worktree", async () => {
        const wt = await deps.git.createWorktree(job.key);
        job.branch = wt.branch;
        job.worktree = wt.path;
        return { path: wt.path, branch: wt.branch };
      });
      job.branch ??= worktree.branch;
      job.worktree ??= worktree.path;

      let tirionSummary = "";
      advanceTo(job, "FIXING", now());
      const fixOutcome = await context.runStep(job, "tirion_fix", async () => {
        // A kill mid-fix can leave an uncommitted, half-made edit in the worktree, and on Windows Tirion's own
        // child process can outlive us too (SIGKILL never reaches it): clear any leftover one before every attempt.
        await killLeftoverTirionPid(job, context);
        await deps.git.resetWorktree(job.key);
        const run = await runTirionTracked(
          deps,
          job,
          context,
          {
            worktree: worktree.path,
            prompt: fixPrompt(issue, rule, deps.limits, deps.testCommand),
            timeoutMinutes: deps.limits.tirionTimeoutMinutes,
          },
          "fixer",
        );
        await requireTirionProgress(deps, worktree.path, job, context, run, "fixer", "tirion did not report success");
        return { summary: run.summary };
      });
      tirionSummary = fixOutcome.summary;

      await context.runStep(job, "guard", () => runGuard(deps, worktree.path, job.key, allowedPaths));

      advanceTo(job, "TESTING", now());
      const testOutcome = await context.runStep(job, "test", async () => {
        await runInstall(deps.run, worktree.path, deps.install);
        let attempt = await runTestCommand(deps.run, worktree.path, deps.testCommand);
        if (!attempt.ok) {
          const tail = tailOf(attempt.raw.stdout) || tailOf(attempt.raw.stderr);
          await killLeftoverTirionPid(job, context);
          const retry = await runTirionTracked(
            deps,
            job,
            context,
            {
              worktree: worktree.path,
              prompt: fixPrompt(issue, rule, deps.limits, deps.testCommand, `The tests failed. Last output:\n${tail}\nFix the tests too.`),
              timeoutMinutes: deps.limits.tirionTimeoutMinutes,
            },
            "fixer",
          );
          await requireTirionProgress(deps, worktree.path, job, context, retry, "fixer", "tirion's test-fix retry did not report success");
          tirionSummary = retry.summary;
          await runGuard(deps, worktree.path, job.key, allowedPaths);
          attempt = await runTestCommand(deps.run, worktree.path, deps.testCommand);
          if (!attempt.ok) throw new TestsFailedError(attempt.summary);
        }
        return { summary: attempt.summary };
      });

      const verified = await context.runStep(job, "verify_issue", async () => {
        // Local heuristic only: nothing is pushed yet, so SonarQube cannot have analysed this fix. "fixed" here
        // means Tirion's diff touched the issue's own file; the real check is the PR's SonarQube gate (Prompt 07).
        // docs/VERIFIED.md / docs/PLAN.md: when the verification method itself errors or is unavailable, the job
        // still proceeds (issueVerified=unknown) to commit/push/open_draft_pr. Only a confirmed still_present
        // (the retry also failed to touch the file) is a reason to retry or skip.
        let failingCommand = "git changedFiles";
        let failingStderr = "";
        try {
          const touched = (await deps.git.changedFiles(worktree.path)).some((f) => f.path === filePath);
          if (touched) return { verdict: "fixed" as const };

          failingCommand = "tirion verify retry";
          await killLeftoverTirionPid(job, context);
          const retry = await runTirionTracked(
            deps,
            job,
            context,
            {
              worktree: worktree.path,
              prompt: fixPrompt(issue, rule, deps.limits, deps.testCommand, `Your previous change did not touch ${filePath}. Fix the issue there.`),
              timeoutMinutes: deps.limits.tirionTimeoutMinutes,
            },
            "fixer",
          );
          if (!retry.ok) failingStderr = retry.failure;
          await requireTirionProgress(deps, worktree.path, job, context, retry, "fixer", "tirion's verify retry did not report success");
          tirionSummary = retry.summary;

          failingCommand = "guard";
          await runGuard(deps, worktree.path, job.key, allowedPaths);

          failingCommand = [deps.testCommand.command, ...deps.testCommand.args].join(" ");
          const retestAttempt = await runTestCommand(deps.run, worktree.path, deps.testCommand);
          failingStderr = retestAttempt.raw.stderr;
          if (!retestAttempt.ok) throw new TestsFailedError(retestAttempt.summary);

          failingCommand = "git changedFiles";
          const touchedNow = (await deps.git.changedFiles(worktree.path)).some((f) => f.path === filePath);
          if (!touchedNow) throw new IssueStillPresentError();
          return { verdict: "fixed" as const };
        } catch (error) {
          // A confirmed still_present is the only verification outcome that should block this job.
          if (error instanceof IssueStillPresentError) throw error;
          const reason = error instanceof DebtShiftError ? error.reason : String(error);
          context.log({
            level: "WARN",
            agent: "fixer",
            event: "VERIFY_UNKNOWN",
            jobKey: job.key,
            step: "verify_issue",
            reason: reason.slice(0, 300),
            data: { command: failingCommand, stderr: failingStderr.trim().slice(-300) },
          });
          return { verdict: "unknown" as const };
        }
      });
      job.issueVerified = verified.verdict;

      const commit = await context.runStep(job, "commit", async () => {
        const message = `fix(sonar): ${issue.rule} in ${filePath} [debtshift ${issue.key}]`;
        const sha = await deps.git.commit(worktree.path, message);
        return { sha: sha ?? (await deps.git.headSha(worktree.path)) };
      });
      job.headSha = commit.sha;
      job.testedSha = commit.sha;

      await context.runStep(job, "push", () => deps.git.push(worktree.path));

      advanceTo(job, "PR_DRAFT", now());
      const pr = await context.runStep(job, "open_draft_pr", async () => {
        const body = prBody({
          issue,
          issueLink: sonarIssueLink(deps, issue),
          reasons: job.risk.reasons,
          tirionSummary,
          testCommand: deps.testCommand,
          testSummary: testOutcome.summary,
          verified: verified.verdict,
        });
        const title = `Fix ${issue.rule}: ${issue.message.slice(0, 80)}`;
        const opened: PullRequest = await deps.github.createDraftPullRequest({
          branch: job.branch ?? worktree.branch,
          title,
          body,
        });
        await deps.github.addLabels(opened.number, ["debtshift"]);
        return { number: opened.number, url: opened.url };
      });
      job.prNumber = pr.number;
    },
  };
}

export { runGuard, runInstall, runTestCommand, requireTirionProgress, tailOf };
export type { TestOutcome };

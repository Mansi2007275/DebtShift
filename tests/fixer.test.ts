import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createFixerAgent,
  fixPrompt,
  killLeftoverTirionPid,
  requireTirionProgress,
  runTestCommand,
  runTirionTracked,
  type FixerDeps,
} from "../src/agents/fixer.js";
import { ExternalServiceError } from "../src/errors.js";
import type { LogInput } from "../src/logging/logger.js";
import type { ChangedFile, GitClient, Worktree } from "../src/integrations/git.js";
import type { GitHubClient, PullRequest } from "../src/integrations/github.js";
import type { ProcessResult, RunProcess } from "../src/integrations/process.js";
import type { RuleDetail, SonarClient } from "../src/integrations/sonar.js";
import type { TirionRequest, TirionRun } from "../src/integrations/tirion.js";
import { newJob, transition } from "../src/pipeline/job.js";
import { context, fixture, issue, job, T0 } from "./pipeline-helpers.js";
import { tempDir } from "./helpers.js";

const claimed = (key: string) => {
  const j = job(key);
  transition(j, "CLAIMED", T0.toISOString());
  return j;
};

const testCommand = { cwd: ".", command: "node" as const, args: ["test.js"], env: {}, timeoutSeconds: 10, result: "exit-code" as const, knownFailures: [] };
const limits = { maxFilesChanged: 3, maxChangedLines: 60, tirionTimeoutMinutes: 1 };
const ok = (over: Partial<ProcessResult> = {}): ProcessResult => ({
  exitCode: 0,
  stdout: "",
  stderr: "",
  timedOut: false,
  durationMs: 1,
  ...over,
});
const ruleDetail: RuleDetail = { key: "r:S1", name: "Rule name", severity: "MINOR", type: "CODE_SMELL", descriptionHtml: "<p>guidance</p>" };

interface World {
  readonly deps: FixerDeps;
  readonly git: { changed: ChangedFile[]; diff: string; resetCalls: number; pushCalls: number };
  readonly tirion: ReturnType<typeof makeTirionMock>;
  readonly run: ReturnType<typeof vi.fn>;
  readonly createDraftPullRequest: ReturnType<typeof makeCreateDraftPrMock>;
  readonly prs: PullRequest[];
}

function makeTirionMock(impl: (request: TirionRequest) => Promise<TirionRun>) {
  return vi.fn(impl);
}

function makeCreateDraftPrMock(impl: (input: { readonly branch: string; readonly title: string; readonly body: string }) => Promise<PullRequest>) {
  return vi.fn(impl);
}

function world(options: { testOk?: boolean; tirionTouches?: boolean; verifyRetestError?: boolean } = {}): World {
  const state = { changed: [] as ChangedFile[], diff: "", resetCalls: 0, pushCalls: 0 };
  const prs: PullRequest[] = [];
  const touches = options.tirionTouches ?? true;

  const tirion = makeTirionMock(() => {
    if (touches) {
      state.changed = [{ path: "src/K1.js", status: "modified" }];
      state.diff = "+fixed\n";
    }
    const run: TirionRun = {
      ok: true,
      exitCode: 0,
      summary: "Fixed the issue.\nUpdated src/a.js.",
      durationMs: 1,
      timedOut: false,
      model: "claude-sonnet-5-5",
      sessionId: "s1",
      failure: "",
      stderrTail: "",
    };
    return Promise.resolve(run);
  });

  const testOk = options.testOk ?? true;
  let testCalls = 0;
  const run: RunProcess = vi.fn(() => {
    testCalls += 1;
    if (options.verifyRetestError === true && testCalls > 1) {
      return Promise.reject(new ExternalServiceError("process", "the program could not be started"));
    }
    return Promise.resolve(testOk || testCalls > 1 ? ok() : ok({ exitCode: 1, stderr: "assertion failed" }));
  });

  const git = {
    createWorktree: vi.fn((key: string): Promise<Worktree> => Promise.resolve({ path: `/wt/${key}`, branch: `debtshift/${key}`, reused: false })),
    changedFiles: vi.fn(() => Promise.resolve(state.changed)),
    diffText: vi.fn(() => Promise.resolve(state.diff)),
    resetWorktree: vi.fn(() => {
      state.resetCalls += 1;
      state.changed = [];
      state.diff = "";
      return Promise.resolve();
    }),
    commit: vi.fn(() => Promise.resolve("sha1234567")),
    headSha: vi.fn(() => Promise.resolve("sha1234567")),
    push: vi.fn(() => {
      state.pushCalls += 1;
      return Promise.resolve("pushed" as const);
    }),
  } as unknown as GitClient;

  const createDraftPullRequest = makeCreateDraftPrMock((input) => {
    const pr: PullRequest = {
      number: prs.length + 1,
      url: `https://github.com/me/tool/pull/${prs.length + 1}`,
      nodeId: `PR_${prs.length + 1}`,
      headRef: input.branch,
      headSha: "sha1234567",
      state: "open",
      merged: false,
      draft: true,
    };
    prs.push(pr);
    return Promise.resolve(pr);
  });
  const github = {
    createDraftPullRequest,
    addLabels: vi.fn(() => Promise.resolve()),
    getPullRequest: vi.fn((n: number) => Promise.resolve(prs.find((p) => p.number === n))),
  } as unknown as GitHubClient;

  const sonar = { ruleDetail: vi.fn(() => Promise.resolve(ruleDetail)) } as unknown as SonarClient;

  const deps: FixerDeps = {
    sonar,
    git,
    github,
    tirion,
    run,
    install: [],
    testCommand,
    limits,
    sonarBaseUrl: "https://sonarcloud.io",
    sonarProjectKey: "proj",
  };
  return { deps, git: state, tirion, run: run as unknown as World["run"], createDraftPullRequest, prs };
}

describe("fixPrompt", () => {
  it("matches the template from docs/PLAN.md and appends an extra instruction", () => {
    const prompt = fixPrompt(issue("K1"), { name: "No var", descriptionHtml: "<p>use let</p>" }, limits, testCommand);
    expect(prompt).toContain("Fix exactly one SonarQube issue in this repo.");
    expect(prompt).toContain("Rule: javascript:S7773 No var");
    expect(prompt).toContain("Do not add NOSONAR or eslint-disable comments.");
    expect(fixPrompt(issue("K1"), { name: "n", descriptionHtml: "" }, limits, testCommand, "extra line")).toContain("extra line");
  });

  it("strips HTML tags from the rule guidance for normal markup", () => {
    const descriptionHtml = "<p>Use <code>const</code> instead of <code>var</code>.</p>";
    const prompt = fixPrompt(issue("K1"), { name: "n", descriptionHtml }, limits, testCommand);
    expect(prompt).toContain("Rule guidance: Use const instead of var .");
  });

  it("strips HTML tags for an edge case with an unterminated tag and an empty tag", () => {
    // A `<` with no following `>` is left as a literal character, and `<>` (empty content) does not count as a
    // tag either -- matching the old /<[^>]+>/g regex exactly, including its quirk of spanning embedded `<`
    // characters up to the next `>`.
    const descriptionHtml = "<br not closed and <>empty tag";
    const prompt = fixPrompt(issue("K1"), { name: "n", descriptionHtml }, limits, testCommand);
    expect(prompt).toContain("Rule guidance: empty tag");
  });

  it("strips tags from a very long input without hanging", () => {
    const descriptionHtml = `${"<b>".repeat(20_000)}payload text`;
    const started = Date.now();
    const prompt = fixPrompt(issue("K1"), { name: "n", descriptionHtml }, limits, testCommand);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(prompt).toContain("Rule guidance: payload text");
  });

  it("strips a very long run of unterminated '<' characters without hanging", () => {
    const descriptionHtml = "<".repeat(50_000);
    const started = Date.now();
    const prompt = fixPrompt(issue("K1"), { name: "n", descriptionHtml }, limits, testCommand);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(prompt).toContain("Rule guidance:");
  });

  it("keeps a literal '<>' with nothing between it as ordinary text, not a tag", () => {
    const prompt = fixPrompt(issue("K1"), { name: "n", descriptionHtml: "a<>b" }, limits, testCommand);
    expect(prompt).toContain("Rule guidance: a<>b");
  });

  it("uses the issue's textRange.startLine when line itself is undefined", () => {
    const withRange = { ...issue("K1"), line: undefined, textRange: { startLine: 42, endLine: 42, startOffset: 0, endOffset: 1 } };
    const prompt = fixPrompt(withRange, { name: "n", descriptionHtml: "" }, limits, testCommand);
    expect(prompt).toContain("line 42");
  });

  it("falls back to '?' when both line and textRange are undefined", () => {
    const noLine = { ...issue("K1"), line: undefined, textRange: undefined };
    const prompt = fixPrompt(noLine, { name: "n", descriptionHtml: "" }, limits, testCommand);
    expect(prompt).toContain("line ?");
  });

  it("falls back to the issue's component when filePath is undefined", () => {
    const noFilePath = { ...issue("K1"), filePath: undefined };
    const prompt = fixPrompt(noFilePath, { name: "n", descriptionHtml: "" }, limits, testCommand);
    expect(prompt).toContain(`File: ${noFilePath.component}`);
    expect(prompt).toContain(`Limits: change only ${noFilePath.component}`);
  });
});

describe("runTestCommand with a jest-json report", () => {
  const jestCommand = {
    cwd: ".",
    command: "node" as const,
    args: ["test.js"],
    env: {},
    timeoutSeconds: 10,
    result: "jest-json" as const,
    reportFile: "report.json",
    knownFailures: ["old"],
  };
  const rawOk = (): ProcessResult => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1 });

  it("reports passed and known-failure counts when the report reads clean", async () => {
    const worktree = tempDir();
    writeFileSync(
      join(worktree, "report.json"),
      JSON.stringify({ testResults: [{ name: "a.test.js", status: "failed", assertionResults: [{ fullName: "a", status: "passed" }, { fullName: "old", status: "failed" }] }] }),
    );
    const run: RunProcess = vi.fn(() => Promise.resolve(rawOk()));
    const outcome = await runTestCommand(run, worktree, jestCommand);
    expect(outcome).toMatchObject({ ok: true, summary: "1 passed, 1 known failure(s)" });
  });

  it("fails when the report names a new failure", async () => {
    const worktree = tempDir();
    writeFileSync(
      join(worktree, "report.json"),
      JSON.stringify({ testResults: [{ name: "a.test.js", status: "failed", assertionResults: [{ fullName: "brandNew", status: "failed" }] }] }),
    );
    const run: RunProcess = vi.fn(() => Promise.resolve(rawOk()));
    const outcome = await runTestCommand(run, worktree, jestCommand);
    expect(outcome).toMatchObject({ ok: false, summary: "new failures: brandNew" });
  });

  it("fails with 'no test ran' when nothing passed or failed, and there were no new failures", async () => {
    const worktree = tempDir();
    writeFileSync(join(worktree, "report.json"), JSON.stringify({ testResults: [] }));
    const run: RunProcess = vi.fn(() => Promise.resolve(rawOk()));
    const outcome = await runTestCommand(run, worktree, jestCommand);
    expect(outcome).toMatchObject({ ok: false, summary: "new failures: no test ran" });
  });

  it("fails without reading a report when the test command wrote none", async () => {
    const worktree = tempDir();
    const run: RunProcess = vi.fn(() => Promise.resolve({ ...rawOk(), exitCode: 1 }));
    const outcome = await runTestCommand(run, worktree, jestCommand);
    expect(outcome).toMatchObject({ ok: false, summary: "test command exited 1 and wrote no report" });
  });
});

describe("requireTirionProgress", () => {
  it("falls back to the -1 placeholder exit code when Tirion's own exitCode is null", async () => {
    const f = fixture();
    const j = job("K1");
    const git = { changedFiles: vi.fn(() => Promise.resolve([{ path: "a.js", status: "modified" }])) } as unknown as GitClient;
    const run: TirionRun = { ok: false, exitCode: null, summary: "", durationMs: 1, timedOut: true, model: undefined, sessionId: undefined, failure: "", stderrTail: "" };
    await requireTirionProgress({ git }, "/wt/K1", j, { log: f.log }, run, "fixer", "fallback");
    const warnEvent = f.events.find((e) => e.event === "TIRION_FAILED_BUT_CHANGED");
    expect(warnEvent?.data).toMatchObject({ exitCode: -1 });
  });

  it("falls back to the caller's failureSummary when Tirion reported an empty failure", async () => {
    const f = fixture();
    const j = job("K1");
    const git = { changedFiles: vi.fn(() => Promise.resolve([])) } as unknown as GitClient;
    const run: TirionRun = { ok: false, exitCode: 1, summary: "", durationMs: 1, timedOut: false, model: undefined, sessionId: undefined, failure: "", stderrTail: "" };
    await expect(requireTirionProgress({ git }, "/wt/K1", j, { log: f.log }, run, "fixer", "the caller's own fallback reason")).rejects.toThrow(
      "the caller's own fallback reason",
    );
  });

  it("does nothing when Tirion itself reports ok", async () => {
    const f = fixture();
    const j = job("K1");
    const changedFiles = vi.fn();
    const git = { changedFiles } as unknown as GitClient;
    const run: TirionRun = { ok: true, exitCode: 0, summary: "done", durationMs: 1, timedOut: false, model: undefined, sessionId: undefined, failure: "", stderrTail: "" };
    await requireTirionProgress({ git }, "/wt/K1", j, { log: f.log }, run, "fixer", "unused");
    expect(changedFiles).not.toHaveBeenCalled();
  });
});

describe("killLeftoverTirionPid", () => {
  it("does nothing when the job has no saved pid", async () => {
    const f = fixture();
    const j = job("K1");
    await killLeftoverTirionPid(j, { store: f.store });
    expect(j.tirionPid).toBeUndefined();
  });

  it("clears a saved pid for a process that is no longer alive", async () => {
    const f = fixture();
    const j = job("K1");
    j.tirionPid = 999_999_999; // very unlikely to be a real, alive pid
    await killLeftoverTirionPid(j, { store: f.store });
    expect(j.tirionPid).toBeUndefined();
  });
});

describe("runTirionTracked", () => {
  it("saves the pid Tirion reports, then clears it once Tirion finishes", async () => {
    const f = fixture();
    const j = job("K1");
    const tirion = vi.fn((request: TirionRequest) => {
      request.onPid?.(4242);
      request.onPid?.(undefined);
      const run: TirionRun = { ok: true, exitCode: 0, summary: "ok", durationMs: 1, timedOut: false, model: undefined, sessionId: undefined, failure: "", stderrTail: "" };
      return Promise.resolve(run);
    });
    await runTirionTracked({ tirion }, j, { store: f.store, log: f.log }, { worktree: "/wt/K1", prompt: "p", timeoutMinutes: 1 }, "fixer");
    expect(j.tirionPid).toBeUndefined();
  });

  it("logs a null exit code as -1 when Tirion fails", async () => {
    const f = fixture();
    const j = job("K1");
    const tirion = vi.fn(() => {
      const run: TirionRun = { ok: false, exitCode: null, summary: "", durationMs: 1, timedOut: true, model: undefined, sessionId: undefined, failure: "timed out", stderrTail: "" };
      return Promise.resolve(run);
    });
    await runTirionTracked({ tirion }, j, { store: f.store, log: f.log }, { worktree: "/wt/K1", prompt: "p", timeoutMinutes: 1 }, "fixer");
    const failedEvent = f.events.find((e) => e.event === "TIRION_FAILED");
    expect(failedEvent?.data).toMatchObject({ exitCode: -1 });
  });
});

describe("createFixerAgent", () => {
  it("takes a clean job all the way to a draft PR with every body section", async () => {
    const w = world();
    const f = fixture();
    const j = claimed("K1");
    await createFixerAgent(w.deps).handle(j, context(f));

    expect(j.state).toBe("PR_DRAFT");
    expect(j.prNumber).toBe(1);
    expect(j.issueVerified).toBe("fixed");
    expect(w.git.pushCalls).toBe(1);
    const [firstCall] = w.createDraftPullRequest.mock.calls;
    const body = firstCall?.[0].body;
    expect(body).toContain("## SonarQube issue");
    expect(body).toContain("## Why it is safe");
    expect(body).toContain("## What Tirion changed");
    expect(body).toContain("## Tests");
    expect(body).toContain("## Issue verification");
    expect(body).toContain("A human must review it before merge.");
  });

  it("resets the worktree and never pushes when the diff guard blocks a protected path", async () => {
    const w = world();
    w.tirion.mockImplementationOnce(() => {
      w.git.changed = [{ path: ".env", status: "modified" }];
      w.git.diff = "+SECRET=1\n";
      return Promise.resolve({ ok: true, exitCode: 0, summary: "s", durationMs: 1, timedOut: false, model: undefined, sessionId: undefined, failure: "", stderrTail: "" });
    });
    const f = fixture();
    const j = claimed("K1");
    await expect(createFixerAgent(w.deps).handle(j, context(f))).rejects.toMatchObject({ code: "GUARD_BLOCKED" });
    // Once before tirion_fix (always, a no-op here) and once when the guard blocks the protected path.
    expect(w.git.resetCalls).toBe(2);
    expect(w.git.pushCalls).toBe(0);
  });

  it("skips with no_changes when Tirion touches nothing", async () => {
    const w = world({ tirionTouches: false });
    const f = fixture();
    const j = claimed("K1");
    await expect(createFixerAgent(w.deps).handle(j, context(f))).rejects.toMatchObject({ code: "NO_CHANGES" });
  });

  it("continues past the guard and test steps when Tirion exits non-zero but the worktree has changes", async () => {
    const w = world();
    w.tirion.mockImplementationOnce(() => {
      w.git.changed = [{ path: "src/K1.js", status: "modified" }];
      w.git.diff = "+fixed\n";
      return Promise.resolve({
        ok: false,
        exitCode: 1,
        summary: "Fixed the issue.",
        durationMs: 1,
        timedOut: false,
        model: undefined,
        sessionId: undefined,
        failure: "exit 1: target's own baseline test failed",
        stderrTail: "",
      });
    });
    const f = fixture();
    const j = claimed("K1");
    await createFixerAgent(w.deps).handle(j, context(f));

    expect(j.state).toBe("PR_DRAFT");
    const warnEvent = f.events.find((e: LogInput) => e.event === "TIRION_FAILED_BUT_CHANGED");
    expect(warnEvent?.reason).toBe("tirion_exit_nonzero_with_changes");
  });

  it("fails the job when Tirion exits non-zero and touches nothing", async () => {
    const w = world({ tirionTouches: false });
    w.tirion.mockImplementationOnce(() =>
      Promise.resolve({
        ok: false,
        exitCode: 1,
        summary: "",
        durationMs: 1,
        timedOut: false,
        model: undefined,
        sessionId: undefined,
        failure: "tirion did not report success",
        stderrTail: "",
      }),
    );
    const f = fixture();
    const j = claimed("K1");
    await expect(createFixerAgent(w.deps).handle(j, context(f))).rejects.toMatchObject({ code: "EXTERNAL_SERVICE" });
  });

  it("retries once on a failing test, then succeeds", async () => {
    const w = world({ testOk: false });
    const f = fixture();
    const j = claimed("K1");
    await createFixerAgent(w.deps).handle(j, context(f));
    expect(j.state).toBe("PR_DRAFT");
    expect(w.tirion).toHaveBeenCalledTimes(2); // first fix, then the test-failure retry
  });

  it("records issueVerified=unknown and still opens the PR when the verify retry's test run errors", async () => {
    const w = world({ verifyRetestError: true });
    // Tirion's first fix touches only a test file, so verify_issue's "touched" check is false and it retries.
    w.tirion.mockImplementationOnce(() => {
      w.git.changed = [{ path: "src/K1.test.js", status: "modified" }];
      w.git.diff = "+test\n";
      return Promise.resolve({ ok: true, exitCode: 0, summary: "s", durationMs: 1, timedOut: false, model: undefined, sessionId: undefined, failure: "", stderrTail: "" });
    });
    const f = fixture();
    const j = claimed("K1");
    await createFixerAgent(w.deps).handle(j, context(f));

    expect(j.state).toBe("PR_DRAFT");
    expect(j.issueVerified).toBe("unknown");
    expect(w.git.pushCalls).toBe(1);
    const unknownEvent = f.events.find((e: LogInput) => e.event === "VERIFY_UNKNOWN");
    expect(unknownEvent?.step).toBe("verify_issue");
    expect(unknownEvent?.reason).toContain("process:");
  });

  it("is idempotent: a second call after the PR exists does not push or open another PR", async () => {
    const w = world();
    const f = fixture();
    const j = claimed("K1");
    const fixer = createFixerAgent(w.deps);
    await fixer.handle(j, context(f));
    await fixer.handle(j, context(f));
    expect(w.createDraftPullRequest).toHaveBeenCalledTimes(1);
    expect(w.git.pushCalls).toBe(1);
    expect(j.prNumber).toBe(1);
  });

  it("throws TestsFailedError when the test still fails after the retry", async () => {
    const w = world();
    const deps = { ...w.deps, run: vi.fn(() => Promise.resolve(ok({ exitCode: 1, stderr: "still failing" }))) };
    const f = fixture();
    const j = claimed("K1");
    await expect(createFixerAgent(deps).handle(j, context(f))).rejects.toMatchObject({ code: "TESTS_FAILED" });
  });

  it("uses the test command's own non-empty stdout for the retry prompt, not the stderr fallback", async () => {
    const w = world();
    const deps = { ...w.deps, run: vi.fn(() => Promise.resolve(ok({ exitCode: 1, stdout: "FAIL src/K1.test.js" }))) };
    const f = fixture();
    const j = claimed("K1");
    await expect(createFixerAgent(deps).handle(j, context(f))).rejects.toMatchObject({ code: "TESTS_FAILED" });
    const retryCall = w.tirion.mock.calls[1]?.[0] as { prompt: string } | undefined;
    expect(retryCall?.prompt).toContain("FAIL src/K1.test.js");
  });

  it("propagates IssueStillPresentError when even the verify retry never touches the issue's own file", async () => {
    const w = world();
    w.tirion.mockImplementation(() => {
      w.git.changed = [{ path: "src/K1.test.js", status: "modified" }];
      w.git.diff = "+test\n";
      return Promise.resolve({ ok: true, exitCode: 0, summary: "s", durationMs: 1, timedOut: false, model: undefined, sessionId: undefined, failure: "", stderrTail: "" });
    });
    const f = fixture();
    const j = claimed("K1");
    await expect(createFixerAgent(w.deps).handle(j, context(f))).rejects.toMatchObject({ code: "ISSUE_STILL_PRESENT" });
  });

  it("continues past a non-ok verify retry that still touched the file, recording the stderr it reported", async () => {
    const w = world();
    w.tirion.mockImplementationOnce(() => {
      w.git.changed = [{ path: "src/K1.test.js", status: "modified" }];
      w.git.diff = "+test\n";
      return Promise.resolve({ ok: true, exitCode: 0, summary: "s", durationMs: 1, timedOut: false, model: undefined, sessionId: undefined, failure: "", stderrTail: "" });
    });
    w.tirion.mockImplementationOnce(() => {
      w.git.changed = [{ path: "src/K1.js", status: "modified" }];
      w.git.diff = "+fixed\n";
      return Promise.resolve({ ok: false, exitCode: 1, summary: "", durationMs: 1, timedOut: false, model: undefined, sessionId: undefined, failure: "exit 1: baseline test failed", stderrTail: "" });
    });
    const f = fixture();
    const j = claimed("K1");
    await createFixerAgent(w.deps).handle(j, context(f));
    expect(j.state).toBe("PR_DRAFT");
    expect(j.issueVerified).toBe("fixed");
  });

  it("falls back to reading the head SHA when commit reports none", async () => {
    const w = world();
    const git = w.deps.git as unknown as { commit: ReturnType<typeof vi.fn>; headSha: ReturnType<typeof vi.fn> };
    git.commit.mockResolvedValueOnce(undefined);
    const f = fixture();
    const j = claimed("K1");
    await createFixerAgent(w.deps).handle(j, context(f));
    expect(j.headSha).toBe("sha1234567");
  });

  it("falls back to the issue's component as the allowed path when filePath is undefined", async () => {
    const w = world();
    const customIssue = { ...issue("K1"), filePath: undefined };
    w.tirion.mockImplementationOnce(() => {
      w.git.changed = [{ path: customIssue.component, status: "modified" }];
      w.git.diff = "+fixed\n";
      return Promise.resolve({ ok: true, exitCode: 0, summary: "s", durationMs: 1, timedOut: false, model: undefined, sessionId: undefined, failure: "", stderrTail: "" });
    });
    const j = newJob({ targetId: "t", issue: customIssue, risk: { score: 0, reasons: [] }, state: "QUEUED", now: T0.toISOString() });
    transition(j, "CLAIMED", T0.toISOString());
    const f = fixture();
    await createFixerAgent(w.deps).handle(j, context(f));
    expect(j.state).toBe("PR_DRAFT");
    // The prompt's "File:" and "Limits:" lines fall back to issue.component when filePath is undefined.
    const firstPrompt = (w.tirion.mock.calls[0]?.[0] as { prompt: string }).prompt;
    expect(firstPrompt).toContain(`File: ${customIssue.component}`);
    expect(firstPrompt).toContain(`change only ${customIssue.component}`);
  });
});

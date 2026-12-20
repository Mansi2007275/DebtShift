import { describe, expect, it, vi } from "vitest";
import { createBabysitterAgent, type BabysitterDeps } from "../src/agents/babysitter.js";
import type { ChangedFile, GitClient } from "../src/integrations/git.js";
import type { CheckRun, GitHubClient, PullRequest } from "../src/integrations/github.js";
import type { ProcessResult, RunProcess } from "../src/integrations/process.js";
import type { GateResult, SonarClient } from "../src/integrations/sonar.js";
import type { TirionRun } from "../src/integrations/tirion.js";
import { transition } from "../src/pipeline/job.js";
import { context, fixture, job, T0 } from "./pipeline-helpers.js";

const testCommand = {
  cwd: ".",
  command: "node" as const,
  args: ["test.js"],
  env: {},
  timeoutSeconds: 10,
  result: "exit-code" as const,
  knownFailures: [],
};
const limits = { maxFilesChanged: 3, maxChangedLines: 60, tirionTimeoutMinutes: 1, maxRetries: 2, gateWaitMinutes: 1 };

const ok = (over: Partial<ProcessResult> = {}): ProcessResult => ({
  exitCode: 0,
  stdout: "",
  stderr: "",
  timedOut: false,
  durationMs: 1,
  ...over,
});

const pr = (headSha: string, draft = true): PullRequest => ({
  number: 1,
  url: "https://github.com/me/tool/pull/1",
  nodeId: "PR_1",
  headRef: "debtshift/K1",
  headSha,
  state: "open",
  merged: false,
  draft,
});

const checkRun = (conclusion: string | null, status = "completed"): CheckRun => ({
  name: "ci",
  app: "github-actions",
  status,
  conclusion,
  url: null,
});

const gate = (over: Partial<GateResult> = {}): GateResult => ({ status: "OK", conditions: [], ...over });

function prDraftJob(key: string) {
  const j = job(key);
  transition(j, "CLAIMED", T0.toISOString());
  transition(j, "FIXING", T0.toISOString());
  transition(j, "TESTING", T0.toISOString());
  transition(j, "PR_DRAFT", T0.toISOString());
  j.prNumber = 1;
  j.worktree = "/wt/K1";
  j.headSha = "sha0";
  return j;
}

function baseDeps(overrides: Partial<BabysitterDeps> = {}) {
  const tirion = vi.fn((): Promise<TirionRun> =>
    Promise.resolve({
      ok: true,
      exitCode: 0,
      summary: "Fixed the gate failure.",
      durationMs: 1,
      timedOut: false,
      model: "claude-sonnet-5-5",
      sessionId: "s1",
      failure: "",
      stderrTail: "",
    }),
  );
  const run: RunProcess = vi.fn(() => Promise.resolve(ok()));
  const changedFiles = vi.fn((): Promise<ChangedFile[]> => Promise.resolve([{ path: "src/K1.js", status: "modified" }]));
  const commit = vi.fn(() => Promise.resolve("sha1"));
  const push = vi.fn(() => Promise.resolve("pushed" as const));
  const git = {
    changedFiles,
    diffText: vi.fn(() => Promise.resolve("+fixed\n")),
    resetWorktree: vi.fn(() => Promise.resolve()),
    commit,
    headSha: vi.fn(() => Promise.resolve("sha1")),
    push,
  } as unknown as GitClient;
  const getPullRequest = vi.fn(() => Promise.resolve(pr("sha0")));
  const listCheckRunsForSha = vi.fn(() => Promise.resolve([checkRun("success")]));
  const markReadyForReview = vi.fn(() => Promise.resolve());
  const addLabels = vi.fn(() => Promise.resolve());
  const github = { getPullRequest, listCheckRunsForSha, markReadyForReview, addLabels } as unknown as GitHubClient;
  const qualityGateForPullRequest = vi.fn(() => Promise.resolve(gate({ analysedSha: "sha0" })));
  const issuesForPullRequest = vi.fn(() => Promise.resolve({ analysedSha: "sha0", issues: [] }));
  const sonar = { qualityGateForPullRequest, issuesForPullRequest } as unknown as SonarClient;
  const deps: BabysitterDeps = {
    sonar,
    github,
    git,
    tirion,
    run,
    install: [],
    testCommand,
    limits,
    summarizeFailure: vi.fn(() => Promise.resolve("Gate failed. New issue found. Retrying.")),
    pollIntervalMs: 60_000,
    sleep: vi.fn(() => Promise.resolve()),
    clock: () => 0,
    ...overrides,
  };
  return { deps, tirion, run, changedFiles, commit, push, getPullRequest, listCheckRunsForSha, markReadyForReview, addLabels, qualityGateForPullRequest, issuesForPullRequest };
}

describe("createBabysitterAgent", () => {
  it("marks ready for review when the gate passes on the current SHA", async () => {
    const w = baseDeps();
    const f = fixture();
    const j = prDraftJob("K1");
    await createBabysitterAgent(w.deps).handle(j, context(f));

    expect(j.state).toBe("READY_FOR_HUMAN");
    expect(j.gate).toMatchObject({ status: "OK", sha: "sha0" });
    expect(w.markReadyForReview).toHaveBeenCalledWith(1);
    expect(w.addLabels).toHaveBeenCalledWith(1, ["debtshift:ready"]);
  });

  it("ignores a gate result for an older SHA and keeps polling", async () => {
    let clockNow = 0;
    const sonarGate = vi
      .fn()
      .mockResolvedValueOnce(gate({ status: "OK", analysedSha: "sha-old" }))
      .mockResolvedValueOnce(gate({ status: "OK", analysedSha: "sha0" }));
    const w = baseDeps({
      sonar: { qualityGateForPullRequest: sonarGate, issuesForPullRequest: vi.fn() } as unknown as SonarClient,
      clock: () => clockNow,
      sleep: vi.fn(() => {
        clockNow += 1_000;
        return Promise.resolve();
      }),
    });
    const f = fixture();
    const j = prDraftJob("K1");
    await createBabysitterAgent(w.deps).handle(j, context(f));

    expect(sonarGate).toHaveBeenCalledTimes(2);
    expect(j.state).toBe("READY_FOR_HUMAN");
    expect(f.events.some((e) => e.event === "GATE" && e.reason === "stale_result")).toBe(true);
  });

  it("retries through Tirion on a failed gate, then passes", async () => {
    let headSha = "sha0";
    const getPullRequest = vi.fn(() => Promise.resolve(pr(headSha)));
    const github = {
      getPullRequest,
      listCheckRunsForSha: vi.fn(() => Promise.resolve([checkRun("success")])),
      markReadyForReview: vi.fn(() => Promise.resolve()),
      addLabels: vi.fn(() => Promise.resolve()),
    } as unknown as GitHubClient;
    const qualityGateForPullRequest = vi.fn(() =>
      Promise.resolve(
        headSha === "sha0"
          ? gate({ status: "ERROR", analysedSha: "sha0", conditions: [{ metric: "new_bugs", status: "ERROR" }] })
          : gate({ status: "OK", analysedSha: "sha1" }),
      ),
    );
    const sonar = {
      qualityGateForPullRequest,
      issuesForPullRequest: vi.fn(() => Promise.resolve({ analysedSha: "sha0", issues: [] })),
    } as unknown as SonarClient;
    const tirion = vi.fn((): Promise<TirionRun> =>
      Promise.resolve({
        ok: true,
        exitCode: 0,
        summary: "Fixed the gate failure.",
        durationMs: 1,
        timedOut: false,
        model: "claude-sonnet-5-5",
        sessionId: "s1",
        failure: "",
        stderrTail: "",
      }),
    );
    const git = {
      changedFiles: vi.fn((): Promise<ChangedFile[]> => Promise.resolve([{ path: "src/K1.js", status: "modified" }])),
      diffText: vi.fn(() => Promise.resolve("+fixed\n")),
      resetWorktree: vi.fn(() => Promise.resolve()),
      commit: vi.fn(() => {
        headSha = "sha1";
        return Promise.resolve("sha1");
      }),
      headSha: vi.fn(() => Promise.resolve("sha1")),
      push: vi.fn(() => Promise.resolve("pushed" as const)),
    } as unknown as GitClient;
    const w = baseDeps({ github, sonar, git, tirion });
    const f = fixture();
    const j = prDraftJob("K1");
    await createBabysitterAgent(w.deps).handle(j, context(f));

    expect(tirion).toHaveBeenCalledTimes(1);
    expect(j.attempts).toBe(1);
    expect(j.state).toBe("READY_FOR_HUMAN");
  });

  it("continues the gate retry when Tirion exits non-zero but the worktree has changes", async () => {
    let headSha = "sha0";
    const getPullRequest = vi.fn(() => Promise.resolve(pr(headSha)));
    const github = {
      getPullRequest,
      listCheckRunsForSha: vi.fn(() => Promise.resolve([checkRun("success")])),
      markReadyForReview: vi.fn(() => Promise.resolve()),
      addLabels: vi.fn(() => Promise.resolve()),
    } as unknown as GitHubClient;
    const qualityGateForPullRequest = vi.fn(() =>
      Promise.resolve(
        headSha === "sha0"
          ? gate({ status: "ERROR", analysedSha: "sha0", conditions: [{ metric: "new_bugs", status: "ERROR" }] })
          : gate({ status: "OK", analysedSha: "sha1" }),
      ),
    );
    const sonar = {
      qualityGateForPullRequest,
      issuesForPullRequest: vi.fn(() => Promise.resolve({ analysedSha: "sha0", issues: [] })),
    } as unknown as SonarClient;
    const tirion = vi.fn((): Promise<TirionRun> =>
      Promise.resolve({
        ok: false,
        exitCode: 1,
        summary: "",
        durationMs: 1,
        timedOut: false,
        model: undefined,
        sessionId: undefined,
        failure: "exit 1: target's own baseline test failed",
        stderrTail: "",
      }),
    );
    const git = {
      changedFiles: vi.fn((): Promise<ChangedFile[]> => Promise.resolve([{ path: "src/K1.js", status: "modified" }])),
      diffText: vi.fn(() => Promise.resolve("+fixed\n")),
      resetWorktree: vi.fn(() => Promise.resolve()),
      commit: vi.fn(() => {
        headSha = "sha1";
        return Promise.resolve("sha1");
      }),
      headSha: vi.fn(() => Promise.resolve("sha1")),
      push: vi.fn(() => Promise.resolve("pushed" as const)),
    } as unknown as GitClient;
    const w = baseDeps({ github, sonar, git, tirion });
    const f = fixture();
    const j = prDraftJob("K1");
    await createBabysitterAgent(w.deps).handle(j, context(f));

    expect(j.state).toBe("READY_FOR_HUMAN");
    const warnEvent = f.events.find((e) => e.event === "TIRION_FAILED_BUT_CHANGED");
    expect(warnEvent?.reason).toBe("tirion_exit_nonzero_with_changes");
  });

  it("gives up after maxRetries and skips with the failing gate conditions", async () => {
    const qualityGateForPullRequest = vi.fn(() =>
      Promise.resolve(gate({ status: "ERROR", analysedSha: "sha0", conditions: [{ metric: "new_bugs", status: "ERROR" }] })),
    );
    const tirion = vi.fn();
    const w = baseDeps({
      limits: { ...limits, maxRetries: 0 },
      sonar: { qualityGateForPullRequest, issuesForPullRequest: vi.fn() } as unknown as SonarClient,
      tirion,
    });
    const f = fixture();
    const j = prDraftJob("K1");
    await createBabysitterAgent(w.deps).handle(j, context(f));

    expect(j.state).toBe("SKIPPED");
    expect(j.skipReason).toBe("gate_failed:new_bugs");
    expect(w.addLabels).toHaveBeenCalledWith(1, ["debtshift:failed"]);
    expect(tirion).not.toHaveBeenCalled();
  });

  it("skips with gate_timeout when the analysis never arrives, and never labels the PR", async () => {
    let clockNow = 0;
    const w = baseDeps({
      sonar: {
        qualityGateForPullRequest: vi.fn(() => Promise.resolve(gate({ status: "NONE" }))),
        issuesForPullRequest: vi.fn(),
      } as unknown as SonarClient,
      clock: () => clockNow,
      sleep: vi.fn(() => {
        clockNow += 60_000;
        return Promise.resolve();
      }),
    });
    const f = fixture();
    const j = prDraftJob("K1");
    await createBabysitterAgent(w.deps).handle(j, context(f));

    expect(j.state).toBe("SKIPPED");
    expect(j.skipReason).toBe("gate_timeout");
    expect(w.addLabels).not.toHaveBeenCalled();
    expect(w.markReadyForReview).not.toHaveBeenCalled();
  });

  it("is idempotent: a second call after READY_FOR_HUMAN never re-labels or re-marks ready", async () => {
    const w = baseDeps();
    const f = fixture();
    const j = prDraftJob("K1");
    const baby = createBabysitterAgent(w.deps);
    await baby.handle(j, context(f));
    await baby.handle(j, context(f));

    expect(w.markReadyForReview).toHaveBeenCalledTimes(1);
    expect(w.addLabels).toHaveBeenCalledTimes(1);
  });
});

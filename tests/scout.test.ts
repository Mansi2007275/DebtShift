import { describe, expect, it, vi } from "vitest";
import { createScoutAgent, type ScoutDeps } from "../src/agents/scout.js";
import type { RepoProbe } from "../src/guards/repo-probe.js";
import type { DependencyFinding } from "../src/guards/dependency-scan.js";
import type { SonarClient, SonarIssue } from "../src/integrations/sonar.js";
import type { LogInput } from "../src/logging/logger.js";
import { issue } from "./pipeline-helpers.js";

const NOW = new Date("2026-12-20T17:30:00Z");

function baseDeps(overrides: Partial<ScoutDeps> & { issues: SonarIssue[] }): ScoutDeps {
  const sonar = { searchIssues: () => Promise.resolve(overrides.issues) } as unknown as SonarClient;
  const repoProbe: RepoProbe = { hasTestFile: () => Promise.resolve(true), touchesExportedSymbol: () => Promise.resolve(false) };
  const learning: ScoutDeps["learning"] = {
    failedTwice: () => Promise.resolve(false),
    skipList: () => Promise.resolve([]),
  };
  return {
    sonar,
    targetId: "t1",
    riskThreshold: 40,
    repoProbe,
    learning,
    askRuntimeBehaviourQuestion: () => Promise.resolve(undefined),
    now: () => NOW,
    log: () => undefined,
    ...overrides,
  };
}

describe("createScoutAgent", () => {
  it("queues a safe issue and logs one SCOUT event for it", async () => {
    const events: LogInput[] = [];
    const deps = baseDeps({ issues: [issue("A")], log: (e) => events.push(e) });
    const jobs = await createScoutAgent(deps).discover();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ key: "A", state: "QUEUED" });
    expect(events.filter((e) => e.event === "SCOUT")).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({ verdict: "queue" });
  });

  it("drops an issue whose rule is on the skip-list, without scoring it", async () => {
    const asked = vi.fn(() => Promise.resolve(undefined));
    const deps = baseDeps({
      issues: [issue("A")],
      learning: { failedTwice: () => Promise.resolve(false), skipList: () => Promise.resolve(["javascript:S7773"]) },
      askRuntimeBehaviourQuestion: asked,
    });
    const jobs = await createScoutAgent(deps).discover();
    expect(jobs).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
  });

  it("sends a VULNERABILITY straight to NEEDS_HUMAN and orders it after every QUEUED job", async () => {
    const safe = issue("SAFE");
    const risky = { ...issue("RISKY"), type: "VULNERABILITY" };
    const deps = baseDeps({ issues: [risky, safe] });
    const jobs = await createScoutAgent(deps).discover();
    expect(jobs.map((j) => j.state)).toEqual(["QUEUED", "NEEDS_HUMAN"]);
    expect(jobs.map((j) => j.key)).toEqual(["SAFE", "RISKY"]);
  });

  it("orders QUEUED jobs by lowest score first, then higher severity, then lower effort", async () => {
    const low = { ...issue("LOW"), severity: "MINOR", effortMinutes: 2 }; // CODE_SMELL, <=10min: score -10
    const mid = { ...issue("MID"), severity: "MAJOR", effortMinutes: 20, type: "BUG" }; // no bonus/malus: score 0
    const tie = { ...issue("TIE"), severity: "MINOR", effortMinutes: 20, type: "BUG" }; // score 0, lower severity than mid
    const deps = baseDeps({ issues: [tie, mid, low] });
    const jobs = await createScoutAgent(deps).discover();
    expect(jobs.map((j) => j.key)).toEqual(["LOW", "MID", "TIE"]);
  });

  it("asks the LLM only for a borderline score, and a yes can only add points, read from its own sentence", async () => {
    // effort over 30 (+20) plus an exported symbol (+15) = 35: borderline for threshold 40 (30 < score <= 40).
    const borderline = { ...issue("B"), severity: "MINOR", effortMinutes: 31, type: "BUG" };
    const repoProbe = { hasTestFile: () => Promise.resolve(true), touchesExportedSymbol: () => Promise.resolve(true) };
    const asked = vi.fn(() => Promise.resolve({ yes: true, reason: "touches shared state" }));
    const deps = baseDeps({ issues: [borderline], repoProbe, askRuntimeBehaviourQuestion: asked });
    const jobs = await createScoutAgent(deps).discover();
    expect(asked).toHaveBeenCalledTimes(1);
    expect(jobs[0]?.risk).toMatchObject({ score: 50 });
    expect(jobs[0]?.risk.reasons.at(-1)).toContain("touches shared state");
    expect(jobs[0]?.state).toBe("NEEDS_HUMAN"); // 50 > 40
  });

  it("never asks the LLM for a score that is not borderline", async () => {
    const asked = vi.fn(() => Promise.resolve({ yes: true, reason: "x" }));
    const deps = baseDeps({ issues: [issue("A")], askRuntimeBehaviourQuestion: asked }); // score -10, far below the band
    await createScoutAgent(deps).discover();
    expect(asked).not.toHaveBeenCalled();
  });

  it("a no answer leaves the score exactly as the code-only signals left it", async () => {
    const borderline = { ...issue("B"), severity: "MINOR", effortMinutes: 31, type: "BUG" };
    const repoProbe = { hasTestFile: () => Promise.resolve(true), touchesExportedSymbol: () => Promise.resolve(true) };
    const deps = baseDeps({
      issues: [borderline],
      repoProbe,
      askRuntimeBehaviourQuestion: () => Promise.resolve({ yes: false, reason: "cosmetic" }),
    });
    const jobs = await createScoutAgent(deps).discover();
    expect(jobs[0]?.risk.score).toBe(35);
  });

  it("turns a dependency finding into a job through the same pipeline, and a major bump always needs a human", async () => {
    const findings: DependencyFinding[] = [
      { root: "backend", packageName: "left-pad", current: "1.0.0", wanted: "1.0.0", latest: "1.0.1", bump: "patch" },
      { root: "backend", packageName: "big-lib", current: "1.0.0", wanted: "1.0.0", latest: "2.0.0", bump: "major" },
    ];
    const deps = baseDeps({ issues: [], scanDependencies: () => Promise.resolve(findings) });
    const jobs = await createScoutAgent(deps).discover();
    expect(jobs).toHaveLength(2);
    const major = jobs.find((j) => j.key.includes("big-lib"));
    expect(major?.state).toBe("NEEDS_HUMAN");
    const patch = jobs.find((j) => j.key.includes("left-pad"));
    expect(patch?.state).toBe("QUEUED");
  });

  it("a failed dependency scan is logged and never stops the SonarQube issues from being scored", async () => {
    const events: LogInput[] = [];
    const deps = baseDeps({
      issues: [issue("A")],
      log: (e) => events.push(e),
      scanDependencies: () => Promise.reject(new Error("npm ci failed")),
    });
    const jobs = await createScoutAgent(deps).discover();
    expect(jobs.map((j) => j.key)).toEqual(["A"]);
    expect(events.some((e) => e.event === "SCOUT_DEPENDENCY_SCAN_FAILED")).toBe(true);
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildDiscordSummary, buildSummary, createReporter, renderMorningReport, skipGroups } from "../src/agents/reporter.js";
import type { LogEvent } from "../src/logging/event.js";
import { newJob, skipJob, transition, type Job } from "../src/pipeline/job.js";
import type { RunMeta } from "../src/pipeline/store.js";
import { SummaryV1Schema } from "../src/report/schema.js";
import { issue } from "./pipeline-helpers.js";
import { tempDir } from "./helpers.js";

const T0 = "2026-12-20T17:30:00.000Z";
const T1 = "2026-12-20T23:00:00.000Z";

function meta(over: Partial<RunMeta> = {}): RunMeta {
  return {
    runId: "r-20261220",
    targetId: "software-discovery-tool",
    startedAt: T0,
    endedAt: T1,
    resumes: 0,
    plan: [],
    budget: { modelUsd: 1.5, tirionMinutes: 40, pausedMs: 0 },
    ...over,
  };
}

function readyJob(key: string, attempts = 0): Job {
  const j = newJob({ targetId: "t", issue: issue(key), risk: { score: 10, reasons: ["ok"] }, state: "QUEUED", now: T0 });
  transition(j, "CLAIMED", T0);
  transition(j, "FIXING", T0);
  transition(j, "TESTING", T0);
  transition(j, "PR_DRAFT", T0);
  transition(j, "GATE_WAIT", T0);
  j.attempts = attempts;
  j.prNumber = 1;
  transition(j, "READY_FOR_HUMAN", T1);
  return j;
}

function skippedJob(key: string, reason: string): Job {
  const j = newJob({ targetId: "t", issue: issue(key), risk: { score: 50, reasons: ["risky"] }, state: "QUEUED", now: T0 });
  skipJob(j, reason, T1);
  return j;
}

describe("buildSummary", () => {
  it("counts KPIs from job states and never mixes proposed and merged debt", () => {
    const ready = readyJob("K1");
    const retried = readyJob("K2", 1);
    const guardBlocked = skippedJob("K3", "guard:eslint_disable");
    const testsFailed = skippedJob("K4", "error:tests_failed");

    const summary = buildSummary({
      meta: meta(),
      jobs: [ready, retried, guardBlocked, testsFailed],
      target: "me/tool",
      events: [],
      sonarBefore: { code_smells: 10, bugs: 2 },
      sonarAfter: { code_smells: 7, bugs: 1 },
      limits: { maxModelUsd: 5, maxTirionMinutesTotal: 240 },
      prUrls: { K1: "https://github.com/me/tool/pull/1", K2: "https://github.com/me/tool/pull/2" },
      mergedJobKeys: new Set(["K1"]),
    });

    expect(summary.kpis).toMatchObject({ readyPrs: 2, fixedOnRetry: 1, skipped: 2, needsHuman: 0, guardBlocked: 1 });
    expect(summary.debt.proposedMinutes).toBe(ready.issue.effortMinutes + retried.issue.effortMinutes);
    expect(summary.debt.actualMergedMinutes).toBe(ready.issue.effortMinutes);
    expect(summary.debt.mergedPrs).toBe(1);
    expect(summary.sonar).toEqual({ before: { code_smells: 10, bugs: 2 }, after: { code_smells: 7, bugs: 1 } });
    expect(() => SummaryV1Schema.parse(summary)).not.toThrow();
  });

  it("reads resumes and orchestrator decisions only from the night's own events", () => {
    const events: LogEvent[] = [
      { ts: T0, level: "INFO", agent: "run", event: "RESUME", runId: "r-20261220", jobKey: "K1", step: "guard", data: { skippedDone: 3 } },
      { ts: T0, level: "WARN", agent: "orch", event: "ORCH", runId: "r-20261220", reason: "breaker_open", data: { decision: "breaker_open" } },
    ];
    const summary = buildSummary({
      meta: meta(),
      jobs: [],
      target: "me/tool",
      events,
      sonarBefore: {},
      sonarAfter: {},
      limits: { maxModelUsd: 5, maxTirionMinutesTotal: 240 },
      prUrls: {},
      mergedJobKeys: new Set(),
    });
    expect(summary.run.resumes).toEqual([{ at: T0, jobKey: "K1", step: "guard", skippedDone: 3 }]);
    expect(summary.orchestrator).toEqual([{ at: T0, decision: "breaker_open", reason: "breaker_open" }]);
  });
});

describe("skipGroups", () => {
  it("groups skipped jobs by their reason code", () => {
    const summary = buildSummary({
      meta: meta(),
      jobs: [skippedJob("K1", "error:tests_failed"), skippedJob("K2", "error:tests_failed"), skippedJob("K3", "guard:eslint_disable")],
      target: "me/tool",
      events: [],
      sonarBefore: {},
      sonarAfter: {},
      limits: { maxModelUsd: 5, maxTirionMinutesTotal: 240 },
      prUrls: {},
      mergedJobKeys: new Set(),
    });
    expect(skipGroups(summary)).toEqual({ "error:tests_failed": 2, "guard:eslint_disable": 1 });
  });
});

describe("renderMorningReport", () => {
  it("renders every required section in order and never claims a PR is merged it is not", () => {
    const summary = buildSummary({
      meta: meta(),
      jobs: [readyJob("K1"), skippedJob("K2", "error:tests_failed")],
      target: "me/tool",
      events: [],
      sonarBefore: { code_smells: 10 },
      sonarAfter: { code_smells: 9 },
      limits: { maxModelUsd: 5, maxTirionMinutesTotal: 240 },
      prUrls: { K1: "https://github.com/me/tool/pull/1" },
      mergedJobKeys: new Set(),
    });
    const markdown = renderMorningReport(summary, { headline: "One PR is ready.", skipSentences: { "error:tests_failed": "One job's tests kept failing." } });

    expect(markdown).toContain("Ready for you: 1 PR(s)");
    expect(markdown).toContain("Fixed on retry:");
    expect(markdown).toContain("One job's tests kept failing.");
    expect(markdown).toContain("Needs a human:");
    expect(markdown).toContain("Crash and recovery:");
    expect(markdown).toContain("SonarQube: code smells 10 to 9");
    expect(markdown).toContain("never added together");
    expect(markdown).toContain("Budget used:");
    expect(markdown).toContain("What went wrong:");
    expect(markdown).toContain("What I will do differently tomorrow:");
    expect(markdown).toContain("https://github.com/me/tool/pull/1");
  });
});

describe("buildDiscordSummary", () => {
  it("fits inside Discord's own message limit and keeps the report link", () => {
    const summary = buildSummary({
      meta: meta(),
      jobs: [],
      target: "me/tool",
      events: [],
      sonarBefore: {},
      sonarAfter: {},
      limits: { maxModelUsd: 5, maxTirionMinutesTotal: 240 },
      prUrls: {},
      mergedJobKeys: new Set(),
    });
    const text = buildDiscordSummary(summary, { headline: "x".repeat(3_000), skipSentences: {} }, "https://github.com/me/tool");
    expect(text.length).toBeLessThanOrEqual(2_000);
    expect(text).toContain("https://github.com/me/tool");
  });
});

describe("createReporter", () => {
  it("writes a schema-valid summary.json and morning-report.md from a fixture input", async () => {
    const dir = tempDir();
    const reporter = createReporter(() => Promise.resolve({ headline: "Good night.", skipSentences: {} }));
    const { summary, markdown } = await reporter.build({
      meta: meta(),
      jobs: [readyJob("K1")],
      target: "me/tool",
      events: [],
      sonarBefore: { code_smells: 5 },
      sonarAfter: { code_smells: 4 },
      limits: { maxModelUsd: 5, maxTirionMinutesTotal: 240 },
      prUrls: { K1: "https://github.com/me/tool/pull/1" },
      mergedJobKeys: new Set(),
    });
    reporter.write(dir, "2026-12-20", summary, markdown);

    const written: unknown = JSON.parse(readFileSync(join(dir, "2026-12-20", "summary.json"), "utf8"));
    expect(() => SummaryV1Schema.parse(written)).not.toThrow();
    expect(readFileSync(join(dir, "2026-12-20", "morning-report.md"), "utf8")).toContain("Good night.");
  });
});

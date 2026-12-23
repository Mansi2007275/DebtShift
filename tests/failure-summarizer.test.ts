import { describe, expect, it } from "vitest";
import { createFailureSummarizer, type FailureSummaryInput } from "../src/omega/failure-summarizer.js";
import type { ClaudeAnswer } from "../src/integrations/claude-cli.js";
import type { CheckRun } from "../src/integrations/github.js";
import type { GateResult, SonarIssue } from "../src/integrations/sonar.js";
import { issue } from "./pipeline-helpers.js";

const textAnswer = (value: unknown): ClaudeAnswer => ({
  text: JSON.stringify(value),
  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  estimatedUsd: 0,
});

const gate = (overrides: Partial<GateResult> = {}): GateResult => ({
  status: "ERROR",
  conditions: [{ metric: "new_coverage", status: "ERROR", threshold: "80", actual: "70" }],
  analysedSha: "a".repeat(40),
  ...overrides,
});

const check = (overrides: Partial<CheckRun> = {}): CheckRun => ({
  name: "ci",
  app: "gh",
  status: "completed",
  conclusion: "failure",
  url: null,
  ...overrides,
});

const input = (overrides: Partial<FailureSummaryInput> = {}): FailureSummaryInput => ({
  gate: gate(),
  newIssues: [issue("K1")],
  failedChecks: [check()],
  ...overrides,
});

describe("createFailureSummarizer", () => {
  it("returns the model's own summary, truncated to 600 characters, when it answers well", async () => {
    const summarize = createFailureSummarizer({
      model: "claude-haiku-5-5",
      timeoutMs: 1000,
      runClaude: () => Promise.resolve(textAnswer({ summary: "x".repeat(700) })),
    });
    const result = await summarize(input());
    expect(result).toHaveLength(600);
    expect(result).toBe("x".repeat(600));
  });

  it("includes every passed-in condition, issue and check in what it sends the model", async () => {
    const calls: unknown[] = [];
    const summarize = createFailureSummarizer({
      model: "m",
      timeoutMs: 1000,
      runClaude: (request) => {
        calls.push(request.prompt);
        return Promise.resolve(textAnswer({ summary: "ok" }));
      },
    });
    await summarize(
      input({
        gate: gate({ conditions: [{ metric: "ok_one", status: "OK" }, { metric: "new_bugs", status: "ERROR", actual: "3", threshold: "0" }] }),
      }),
    );
    const prompt = String(calls[0]);
    expect(prompt).toContain("new_bugs 3 vs 0");
    expect(prompt).not.toContain("ok_one"); // conditions already OK are filtered out of the prompt.
    expect(prompt).toContain(issue("K1").rule);
    expect(prompt).toContain("ci: failure");
  });

  it("falls back to a built summary, mentioning the counted issues and checks, when the model throws", async () => {
    const summarize = createFailureSummarizer({
      model: "m",
      timeoutMs: 1000,
      runClaude: () => Promise.reject(new Error("boom")),
    });
    const result = await summarize(input());
    expect(result).toContain("Gate ERROR.");
    expect(result).toContain("1 new SonarQube issue(s).");
    expect(result).toContain("1 failing check(s): ci.");
  });

  it("falls back to the 'none' wording when there are no new issues and no failing checks", async () => {
    const summarize = createFailureSummarizer({
      model: "m",
      timeoutMs: 1000,
      runClaude: () => Promise.reject(new Error("boom")),
    });
    const result = await summarize(input({ newIssues: [], failedChecks: [] }));
    expect(result).toContain("No new SonarQube issues.");
    expect(result).toContain("No failing checks.");
  });

  it("falls back when the model answers with something that does not match the schema", async () => {
    const summarize = createFailureSummarizer({
      model: "m",
      timeoutMs: 1000,
      runClaude: () => Promise.resolve(textAnswer({ notTheRightField: "x" })),
    });
    const result = await summarize(input());
    expect(result).toContain("Gate ERROR.");
  });

  it("reflects a passing-looking gate status and an empty new-issues/checks list in the prompt", async () => {
    const calls: unknown[] = [];
    const multiIssue: SonarIssue[] = [issue("K1"), issue("K2")];
    const summarize = createFailureSummarizer({
      model: "m",
      timeoutMs: 1000,
      runClaude: (request) => {
        calls.push(request.prompt);
        return Promise.resolve(textAnswer({ summary: "ok" }));
      },
    });
    await summarize(input({ gate: gate({ status: "NONE", conditions: [] }), newIssues: multiIssue, failedChecks: [] }));
    const prompt = String(calls[0]);
    expect(prompt).toContain("Gate status: NONE");
    expect(prompt).toContain("Failed gate conditions: none");
    expect(prompt).toContain("Failed checks: none");
  });
});

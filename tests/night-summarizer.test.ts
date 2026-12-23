import { describe, expect, it } from "vitest";
import { createNightSummarizer, type NightSummaryInput } from "../src/omega/night-summarizer.js";
import type { ClaudeAnswer } from "../src/integrations/claude-cli.js";

const textAnswer = (value: unknown): ClaudeAnswer => ({
  text: JSON.stringify(value),
  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  estimatedUsd: 0,
});

const input = (overrides: Partial<NightSummaryInput> = {}): NightSummaryInput => ({
  readyPrs: 2,
  fixedOnRetry: 1,
  needsHuman: 1,
  skipGroups: { tests_failed: 2, "guard:eslint_disable": 1 },
  ...overrides,
});

describe("createNightSummarizer", () => {
  it("returns the model's own headline and skip sentences, truncated, when it answers well", async () => {
    const summarize = createNightSummarizer({
      model: "claude-haiku-5-5",
      timeoutMs: 1000,
      runClaude: () =>
        Promise.resolve(
          textAnswer({ headline: "x".repeat(500), skipSentences: { tests_failed: "y".repeat(300) } }),
        ),
    });
    const result = await summarize(input());
    expect(result.headline).toHaveLength(400);
    expect(result.skipSentences["tests_failed"]).toHaveLength(200);
  });

  it("includes every number and skip reason in what it sends the model", async () => {
    const calls: unknown[] = [];
    const summarize = createNightSummarizer({
      model: "m",
      timeoutMs: 1000,
      runClaude: (request) => {
        calls.push(request.prompt);
        return Promise.resolve(textAnswer({ headline: "ok", skipSentences: {} }));
      },
    });
    await summarize(input());
    const prompt = String(calls[0]);
    expect(prompt).toContain("Ready for review: 2. Fixed on a gate retry: 1. Needs a human: 1.");
    expect(prompt).toContain("tests_failed (2)");
    expect(prompt).toContain("guard:eslint_disable (1)");
  });

  it("falls back to a built headline and one sentence per skip reason when the model throws", async () => {
    const summarize = createNightSummarizer({
      model: "m",
      timeoutMs: 1000,
      runClaude: () => Promise.reject(new Error("boom")),
    });
    const result = await summarize(input());
    expect(result.headline).toBe("Ready for you: 2 PR(s). 1 of them needed a gate retry first. 1 issue(s) were left for a human to judge.");
    expect(result.skipSentences).toEqual({
      tests_failed: "2 job(s) were skipped: tests_failed.",
      "guard:eslint_disable": "1 job(s) were skipped: guard:eslint_disable.",
    });
  });

  it("omits the retry sentence and reports no skip reasons when there were none", async () => {
    const summarize = createNightSummarizer({
      model: "m",
      timeoutMs: 1000,
      runClaude: () => Promise.reject(new Error("boom")),
    });
    const result = await summarize(input({ fixedOnRetry: 0, skipGroups: {} }));
    expect(result.headline).toBe("Ready for you: 2 PR(s). 1 issue(s) were left for a human to judge.");
    expect(result.skipSentences).toEqual({});
  });

  it("shows 'none' for skip reasons in the prompt when there are none", async () => {
    const calls: unknown[] = [];
    const summarize = createNightSummarizer({
      model: "m",
      timeoutMs: 1000,
      runClaude: (request) => {
        calls.push(request.prompt);
        return Promise.resolve(textAnswer({ headline: "ok", skipSentences: {} }));
      },
    });
    await summarize(input({ skipGroups: {} }));
    expect(String(calls[0])).toContain("Skip reasons: none");
  });

  it("falls back when the model answers with something that does not match the schema", async () => {
    const summarize = createNightSummarizer({
      model: "m",
      timeoutMs: 1000,
      runClaude: () => Promise.resolve(textAnswer({ somethingElse: true })),
    });
    const result = await summarize(input());
    expect(result.headline).toContain("Ready for you: 2 PR(s).");
  });
});

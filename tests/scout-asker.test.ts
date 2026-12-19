import { describe, expect, it } from "vitest";
import { createRuntimeBehaviourAsker } from "../src/omega/scout-asker.js";
import type { ClaudeAnswer } from "../src/integrations/claude-cli.js";
import { issue } from "./pipeline-helpers.js";

const textAnswer = (value: unknown): ClaudeAnswer => ({
  text: JSON.stringify(value),
  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  estimatedUsd: 0,
});

describe("createRuntimeBehaviourAsker", { timeout: 20_000 }, () => {
  it("reads a yes answer and keeps the model's own sentence as the reason", async () => {
    const ask = createRuntimeBehaviourAsker({
      model: "claude-haiku-5-5",
      timeoutMs: 1000,
      runClaude: () => Promise.resolve(textAnswer({ answer: "yes", reason: "it changes a return value" })),
    });
    await expect(ask(issue("K"))).resolves.toEqual({ yes: true, reason: "it changes a return value" });
  });

  it("reads a no answer as no", async () => {
    const ask = createRuntimeBehaviourAsker({
      model: "claude-haiku-5-5",
      timeoutMs: 1000,
      runClaude: () => Promise.resolve(textAnswer({ answer: "no", reason: "cosmetic only" })),
    });
    await expect(ask(issue("K"))).resolves.toEqual({ yes: false, reason: "cosmetic only" });
  });

  it("is undefined, never a crash, when the model fails or answers badly", async () => {
    const ask = createRuntimeBehaviourAsker({
      model: "claude-haiku-5-5",
      timeoutMs: 1000,
      runClaude: () => Promise.reject(new Error("boom")),
    });
    await expect(ask(issue("K"))).resolves.toBeUndefined();
  });
});

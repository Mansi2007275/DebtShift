import type { Message, ModelRequest } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { createClaudeModelProvider, renderRequest } from "../src/omega/claude-provider.js";
import type { ClaudeAnswer, ClaudeRequest } from "../src/integrations/claude-cli.js";

describe("renderRequest", () => {
  it("splits system/developer messages from the rest, and keeps the role on every other line", () => {
    const messages: Message[] = [
      { role: "system", content: "be terse" },
      { role: "user", content: "hello" },
      { role: "assistant", content: "hi" },
    ];
    expect(renderRequest(messages)).toEqual({ system: "be terse", prompt: "user: hello\n\nassistant: hi" });
  });

  it("joins text parts of a multimodal message", () => {
    const messages: Message[] = [{ role: "user", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }];
    expect(renderRequest(messages).prompt).toBe("user: a\nb");
  });
});

function fakeRequest(messages: Message[], tools: unknown[] = []): ModelRequest {
  return { agent: {}, messages, tools, modalities: ["text"] } as unknown as ModelRequest;
}

describe("createClaudeModelProvider", () => {
  const answer: ClaudeAnswer = { text: "yes", usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 }, estimatedUsd: 0 };

  it("calls the Claude CLI with the rendered system and prompt, and returns the usage", async () => {
    const calls: ClaudeRequest[] = [];
    const provider = createClaudeModelProvider({
      model: "claude-haiku-5-5",
      timeoutMs: 1000,
      runClaude: (request) => {
        calls.push(request);
        return Promise.resolve(answer);
      },
    });
    const response = await provider.generate(fakeRequest([{ role: "system", content: "sys" }, { role: "user", content: "hi" }]));
    expect(response).toEqual({ content: "yes", usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } });
    expect(calls[0]).toMatchObject({ system: "sys", prompt: "user: hi", model: "claude-haiku-5-5", timeoutMs: 1000 });
  });

  it("refuses a request that carries tools: this provider cannot call them", async () => {
    const provider = createClaudeModelProvider({ model: "m", timeoutMs: 1000, runClaude: () => Promise.resolve(answer) });
    await expect(provider.generate(fakeRequest([], [{ name: "x" }]))).rejects.toMatchObject({
      code: "CLAUDE_PROVIDER_NO_TOOLS",
    });
  });

  it("supports only text", () => {
    const provider = createClaudeModelProvider({ model: "m", timeoutMs: 1000 });
    expect(provider.supports).toEqual(["text"]);
    expect(provider.id).toBe("claude-cli");
  });
});

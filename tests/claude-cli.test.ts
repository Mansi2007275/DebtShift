import type { SubagentRunInput, SubagentRunResult } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { claudeArgs, runClaude } from "../src/integrations/claude-cli.js";

const SUCCESS = {
  type: "result",
  subtype: "success",
  is_error: false,
  api_error_status: null,
  result: "READY",
  total_cost_usd: 0.0001,
  usage: { input_tokens: 2, output_tokens: 4, cache_creation_input_tokens: 651, cache_read_input_tokens: 10 },
};
const request = { system: "sys", prompt: "private prompt", model: "claude-haiku-5-5", timeoutMs: 1000 };

function fakeRunner(result: Partial<SubagentRunResult>) {
  const inputs: SubagentRunInput[] = [];
  const run = (input: SubagentRunInput) => {
    inputs.push(input);
    return Promise.resolve({ exitCode: 0, stdout: "", stderr: "", timedOut: false, ...result } as SubagentRunResult);
  };
  return { run, inputs };
}

describe("runClaude", () => {
  it("returns the text and adds cached tokens to the input", async () => {
    const runner = fakeRunner({ stdout: JSON.stringify(SUCCESS) });
    await expect(runClaude({ ...request, signal: new AbortController().signal }, runner)).resolves.toEqual({
      text: "READY",
      usage: { inputTokens: 663, outputTokens: 4, totalTokens: 667 },
      estimatedUsd: 0.0001,
    });
    expect(runner.inputs[0]?.task).toBe("private prompt");
    expect(runner.inputs[0]?.signal).toBeDefined();
    expect(JSON.stringify(runner.inputs[0]?.profile)).not.toContain("private prompt");
  });

  it("accepts a result without usage", async () => {
    const runner = fakeRunner({ stdout: JSON.stringify({ type: "result", is_error: false }) });
    await expect(runClaude(request, runner)).resolves.toMatchObject({ text: "", usage: { totalTokens: 0 } });
  });

  it("turns off tools and never uses --bare, which ignores the plan sign-in", () => {
    const args = claudeArgs("m", "s");
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args).not.toContain("--bare");
  });

  it("reports the observed failure shape, where subtype still says success", async () => {
    const body = {
      ...SUCCESS,
      is_error: true,
      api_error_status: 404,
      api_error_type: "not_found_error",
      result: "No model",
    };
    const runner = fakeRunner({ exitCode: 1, stdout: JSON.stringify(body) });
    await expect(runClaude(request, runner)).rejects.toMatchObject({ code: "EXTERNAL_SERVICE", status: 404 });
  });

  it("throws UsageLimitError for a limit", async () => {
    const body = { ...SUCCESS, is_error: true, api_error_status: 429, result: "You've hit your limit" };
    const runner = fakeRunner({ exitCode: 1, stdout: JSON.stringify(body) });
    await expect(runClaude(request, runner)).rejects.toMatchObject({ code: "USAGE_LIMIT" });
  });

  it.each([
    [{ timedOut: true, exitCode: 1 }, /timed out after 1000 ms/],
    [{ stdout: "not json" }, /without a readable result/],
    [{ exitCode: 1, stderr: "not signed in" }, /not signed in/],
  ])("rejects %o", async (result, message) => {
    await expect(runClaude(request, fakeRunner(result))).rejects.toThrow(message);
  });
});

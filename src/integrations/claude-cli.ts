import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandSubagentRunner, LocalSandbox, createShellSubagentProfile } from "@future-agi/omega-core";
import { z } from "zod";
import { ExternalServiceError } from "../errors.js";
import { cliEnv } from "./child-env.js";
import { claudeUsageLimit } from "./usage-limit.js";

/** Loose on purpose: a new CLI version that adds fields must not break a night. */
export const ClaudeCliResultSchema = z.looseObject({
  type: z.literal("result"),
  is_error: z.boolean(),
  result: z.string().optional(),
  api_error_status: z.number().nullish(),
  api_error_type: z.string().nullish(),
  total_cost_usd: z.number().optional(),
  usage: z
    .looseObject({
      input_tokens: z.number(),
      output_tokens: z.number(),
      cache_creation_input_tokens: z.number().default(0),
      cache_read_input_tokens: z.number().default(0),
    })
    .optional(),
});

export interface ClaudeRequest {
  readonly system: string;
  readonly prompt: string;
  readonly model: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface ClaudeAnswer {
  readonly text: string;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number; readonly totalTokens: number };
  /** List-price estimate. The plan itself is a subscription. */
  readonly estimatedUsd: number;
}

export type RunClaude = (request: ClaudeRequest) => Promise<ClaudeAnswer>;
type Runner = Pick<CommandSubagentRunner, "run">;

/** The prompt is not here: it goes to stdin, because other processes can read command lines. */
export function claudeArgs(model: string, system: string): string[] {
  return [
    "-p",
    "--model",
    model,
    "--output-format",
    "json",
    "--tools",
    "",
    "--safe-mode",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--permission-prompts",
    "none",
    "--system-prompt",
    system,
  ];
}

function parseResult(stdout: string): z.infer<typeof ClaudeCliResultSchema> | undefined {
  try {
    return ClaudeCliResultSchema.safeParse(JSON.parse(stdout)).data;
  } catch {
    return undefined;
  }
}

export async function runClaude(
  request: ClaudeRequest,
  runner: Runner = new CommandSubagentRunner(),
): Promise<ClaudeAnswer> {
  const root = mkdtempSync(join(tmpdir(), "debtshift-claude-"));
  try {
    const run = await runner.run({
      task: request.prompt,
      profile: createShellSubagentProfile({
        id: "claude",
        command: "claude",
        args: claudeArgs(request.model, request.system),
        env: cliEnv(),
        timeoutMs: request.timeoutMs,
      }),
      sandbox: new LocalSandbox({ mode: "local", root, inheritEnv: false }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
    if (run.timedOut) throw new ExternalServiceError("claude", `timed out after ${request.timeoutMs} ms`);

    const body = parseResult(run.stdout);
    if (run.exitCode !== 0 || body === undefined || body.is_error) {
      const status = body?.api_error_status;
      const message = body?.result ?? run.stderr;
      const limit = claudeUsageLimit({ status, type: body?.api_error_type, message });
      if (limit !== undefined) throw limit;
      throw new ExternalServiceError(
        "claude",
        message.trim().slice(0, 300) || `exit code ${run.exitCode} without a readable result`,
        typeof status === "number" ? { status } : undefined,
      );
    }

    const inputTokens =
      (body.usage?.input_tokens ?? 0) +
      (body.usage?.cache_read_input_tokens ?? 0) +
      (body.usage?.cache_creation_input_tokens ?? 0);
    const outputTokens = body.usage?.output_tokens ?? 0;
    return {
      text: body.result ?? "",
      usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
      estimatedUsd: body.total_cost_usd ?? 0,
    };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

import { CommandSubagentRunner, createShellSubagentProfile, type Sandbox } from "@future-agi/omega-core";
import { z } from "zod";
import { ExternalServiceError, GuardBlockedError } from "../errors.js";
import { isInside } from "../guards/paths.js";
import { cliEnv } from "./child-env.js";
import type { ProcessResult, RunProcess } from "./process.js";
import { withRetry, type RetryDeps } from "./retry.js";
import { tirionUsageLimit } from "./usage-limit.js";

/** Tirion gets the shorter limit, so it can stop by itself and still write its result. */
const KILL_AFTER_EXTRA_MS = 30_000;
const EXIT_CONNECTION_LOST = 75;
const EXIT_TERMINATED = 143;

/** Loose on purpose: a new Tirion version that adds fields must not break a night. */
export const TirionResultSchema = z.looseObject({
  schema_version: z.literal(1),
  session_id: z.string().optional(),
  outcome: z.looseObject({ status: z.string(), reason: z.string().optional() }),
  exit_code: z.number().int(),
  exit_classification: z.string(),
  final_text: z.string().nullish(),
  error: z.unknown().optional(),
  effective_model: z.string().optional(),
  tools: z.looseObject({ calls: z.number() }).optional(),
});

export interface TirionRequest {
  readonly worktree: string;
  readonly prompt: string;
  readonly timeoutMinutes: number;
  /** Called once Tirion's own child process has a pid, so a caller can persist it for crash recovery. */
  readonly onPid?: (pid: number | undefined) => void;
}

export interface TirionRun {
  /** True only when Tirion itself says that it completed. */
  readonly ok: boolean;
  /** null when we had to kill it. */
  readonly exitCode: number | null;
  readonly summary: string;
  readonly durationMs: number;
  readonly timedOut: boolean;
  /** Tirion can route a run to another model than the configured one. */
  readonly model: string | undefined;
  readonly sessionId: string | undefined;
  /** Why it failed, for the log. Empty on success. */
  readonly failure: string;
  /** The last 300 characters of the raw stderr, for a failure log line. Present whether or not it succeeded. */
  readonly stderrTail: string;
}

export type RunTirion = (request: TirionRequest) => Promise<TirionRun>;

export interface TirionOptions {
  readonly run: RunProcess;
  readonly profile: string;
  readonly model: string;
  /** Tirion is only ever started in a folder below this one. */
  readonly allowedRoot: string;
  readonly retry: RetryDeps;
}

export function tirionArgs(worktree: string, profile: string, model: string, timeoutSeconds: number): string[] {
  // prettier-ignore
  return [
    "--cd", worktree, "--prompt", "-", "--mode", "build", "--access", "workspace",
    "--prompt-permission-mode", "auto-approve-ask", "--build-provider-profile", profile, "--build-base-model", model,
    "--timeout", String(timeoutSeconds), "--format", "result-json",
  ];
}

function parseResult(stdout: string): z.infer<typeof TirionResultSchema> | undefined {
  try {
    return TirionResultSchema.safeParse(JSON.parse(stdout)).data;
  } catch {
    return undefined;
  }
}

const notOffered = () => Promise.reject(new GuardBlockedError("sandbox", "only commands can run here"));

/**
 * Lets Omega supervise the run while our own code starts and stops the process. Omega's LocalSandbox ends only the
 * direct process on Windows, and Tirion's children would live on.
 */
function processSandbox(
  run: RunProcess,
  cwd: string,
  onResult: (result: ProcessResult) => void,
  onSpawn?: (pid: number | undefined) => void,
): Sandbox {
  return {
    mode: "local",
    run: async (command) => {
      const result = await run({
        command: command.command,
        args: command.args ?? [],
        cwd,
        env: command.env ?? {},
        timeoutMs: command.timeoutMs ?? KILL_AFTER_EXTRA_MS,
        stdin: command.stdin ?? "",
        ...(onSpawn === undefined ? {} : { onSpawn }),
      });
      onResult(result);
      const { stdout, stderr, timedOut } = result;
      return { exitCode: result.exitCode ?? 1, stdout, stderr, timedOut };
    },
    readFile: notOffered,
    writeFile: notOffered,
    listFiles: notOffered,
  };
}

export function createTirion(options: TirionOptions): RunTirion {
  const { profile, model } = options;

  const start = async ({ worktree, prompt, timeoutMinutes, onPid }: TirionRequest): Promise<ProcessResult> => {
    const seconds = Math.round(timeoutMinutes * 60);
    let result: ProcessResult | undefined;
    const supervised = await new CommandSubagentRunner().run({
      task: prompt,
      profile: createShellSubagentProfile({
        id: "tirion",
        command: "tirion",
        args: tirionArgs(worktree, profile, model, seconds),
        env: cliEnv(),
        timeoutMs: seconds * 1000 + KILL_AFTER_EXTRA_MS,
      }),
      sandbox: processSandbox(options.run, worktree, (r) => (result = r), onPid),
    });
    if (result === undefined) throw new ExternalServiceError("tirion", `did not start: ${supervised.stderr}`);
    return result;
  };

  return (request) => {
    if (!isInside(options.allowedRoot, request.worktree)) {
      return Promise.reject(new GuardBlockedError("tirion_worktree_only", "Tirion may only run inside a worktree"));
    }
    return withRetry("tirion", "run", options.retry, async () => {
      const run = await start(request);
      const result = parseResult(run.stdout);
      const timedOut = run.timedOut || run.exitCode === EXIT_TERMINATED;
      const ok = !timedOut && run.exitCode === 0 && result?.exit_classification === "success";
      const error = result?.error === undefined ? "" : JSON.stringify(result.error);
      if (!ok) {
        const limit = tirionUsageLimit(`${error}\n${run.stderr}`);
        if (limit !== undefined) throw limit;
      }
      if (run.exitCode === EXIT_CONNECTION_LOST) {
        // Once a tool ran, the worktree may be half changed. The caller has to reset it before another try.
        throw new ExternalServiceError("tirion", "lost the connection to its model", {
          retryable: result?.tools?.calls === 0,
        });
      }
      const why = `${result?.exit_classification ?? "no result"} ${error} ${run.stderr.trim().slice(-400)}`;
      return {
        ok,
        exitCode: run.exitCode,
        summary: result?.final_text?.trim() ?? "",
        durationMs: run.durationMs,
        timedOut,
        model: result?.effective_model,
        sessionId: result?.session_id,
        failure: ok ? "" : why,
        stderrTail: run.stderr.trim().slice(-300),
      };
    });
  };
}

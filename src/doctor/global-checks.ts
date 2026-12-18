import { mkdtempSync, rmSync, statfsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { ExternalServiceError } from "../errors.js";
import { cliEnv, gitEnv } from "../integrations/child-env.js";
import { tirionUsageLimit } from "../integrations/usage-limit.js";
import { runCheck } from "./run-check.js";
import { fail, pass, skip, warn, type CheckContext, type CheckOutcome, type CheckResult } from "./types.js";

const MIN_FREE_GB = 2;
const TIRION_TIMEOUT_SECONDS = 120;
const READY_PROMPT = "Reply with the single word READY. Do not use any tools.";

/** Loose on purpose. Moves to src/integrations/tirion.ts in Prompt 03. */
export const TirionResultSchema = z.looseObject({
  schema_version: z.literal(1),
  session_id: z.string().optional(),
  outcome: z.looseObject({ status: z.string(), reason: z.string().optional() }),
  exit_code: z.number().int(),
  exit_classification: z.string(),
  final_text: z.string().nullish(),
  error: z.unknown().optional(),
  effective_model: z.string().optional(),
});

export function checkNodeVersion(version: string): CheckOutcome {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  const ok = major > 22 || (major === 22 && minor >= 18);
  return ok ? pass(`v${version}`) : fail(`v${version} is older than 22.18`);
}

export function checkFreeDisk(freeBytes: number): CheckOutcome {
  const gb = freeBytes / 1024 ** 3;
  return gb >= MIN_FREE_GB
    ? pass(`${gb.toFixed(1)} GB free`)
    : fail(`only ${gb.toFixed(1)} GB free, needs ${MIN_FREE_GB}`);
}

export function checkSyncedFolder(rootDir: string): CheckOutcome {
  const synced = rootDir.split(/[\\/]/).some((part) => /^onedrive\b/i.test(part));
  return synced ? warn("the repo is inside OneDrive; sync can lock worktree files") : pass("not inside OneDrive");
}

function withTempDir<T>(body: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "debtshift-doctor-"));
  const remove = () => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Tirion can leave a background process that still holds the folder. It is only an empty temp folder.
    }
  };
  let result: T;
  try {
    result = body(dir);
  } catch (error) {
    remove();
    throw error;
  }
  if (result instanceof Promise) return result.finally(remove) as T;
  remove();
  return result;
}

function checkSymlink(): CheckOutcome {
  return withTempDir((dir) => {
    try {
      symlinkSync("target", join(dir, "link"));
      return pass("symlinks can be created");
    } catch {
      return fail("symlinks are refused; turn on Windows Developer Mode, Omega memory needs it");
    }
  });
}

async function checkClaude(context: CheckContext): Promise<CheckOutcome> {
  const { agentModel, agentTimeoutSeconds } = context.config.file.models;
  const answer = await context.claude({
    system: "Reply with exactly what is asked.",
    prompt: READY_PROMPT,
    model: agentModel,
    timeoutMs: agentTimeoutSeconds * 1000,
  });
  if (answer.text.trim() !== "READY") return fail("answered, but not with READY");
  return pass(`${agentModel} answered; used ${answer.usage.totalTokens} tokens of the plan`);
}

function parseTirion(stdout: string): z.infer<typeof TirionResultSchema> | undefined {
  try {
    return TirionResultSchema.safeParse(JSON.parse(stdout)).data;
  } catch {
    return undefined;
  }
}

async function runTirion(context: CheckContext, dir: string): Promise<CheckOutcome> {
  const { tirionModel: model, tirionProfile: profile } = context.config.file.models;
  const init = await context.run({ command: "git", args: ["init", "-q"], cwd: dir, env: gitEnv(), timeoutMs: 30_000 });
  if (init.exitCode !== 0) throw new ExternalServiceError("git", "git init failed");
  // prettier-ignore
  const args = [
    "--cd", dir, "--prompt", "-", "--mode", "build", "--access", "workspace",
    "--prompt-permission-mode", "fail-on-ask", "--build-provider-profile", profile, "--build-base-model", model,
    "--timeout", String(TIRION_TIMEOUT_SECONDS), "--format", "result-json",
  ];
  const timeoutMs = (TIRION_TIMEOUT_SECONDS + 30) * 1000;
  const run = await context.run({ command: "tirion", args, cwd: dir, env: cliEnv(), timeoutMs, stdin: READY_PROMPT });
  if (run.timedOut) throw new ExternalServiceError("tirion", `timed out after ${timeoutMs} ms`);

  const result = parseTirion(run.stdout);
  if (run.exitCode !== 0 || result?.exit_classification !== "success") {
    const error = result?.error === undefined ? "" : JSON.stringify(result.error);
    const limit = tirionUsageLimit(`${error}\n${run.stderr}`);
    if (limit !== undefined) throw limit;
    const why = `${result?.exit_classification ?? "no result"} ${error} ${run.stderr.trim().slice(-400)}`;
    throw new ExternalServiceError("tirion", `exit code ${run.exitCode}: ${why}`);
  }
  if (result.final_text?.trim() !== "READY") return fail("answered, but not with READY");
  if (result.effective_model !== model) {
    return warn(`ran on ${result.effective_model ?? "an unknown model"}, not on ${model}`);
  }
  return pass(`${model} answered; this used a little of the plan`);
}

async function checkDiscord(context: CheckContext): Promise<CheckOutcome> {
  if (!context.notify) return skip("run with --notify to send a test message");
  const url = context.config.env.DISCORD_WEBHOOK_URL;
  if (url === undefined) return fail("DISCORD_WEBHOOK_URL is empty");
  const body = { content: "DebtShift doctor: this is a test message." };
  const { status } = await context.request({ service: "discord", url, body });
  return status >= 200 && status < 300 ? pass("test message sent") : fail(`HTTP ${status}`);
}

/** G2 to G8. G1, the configuration itself, is checked by the command before a context exists. */
export async function runGlobalChecks(context: CheckContext): Promise<CheckResult[]> {
  const checks: [string, () => CheckOutcome | Promise<CheckOutcome>][] = [
    ["node version", () => checkNodeVersion(process.versions.node)],
    [
      "free disk",
      () => {
        const disk = statfsSync(context.rootDir);
        return checkFreeDisk(disk.bavail * disk.bsize);
      },
    ],
    ["developer mode", checkSymlink],
    ["synced folder", () => checkSyncedFolder(context.rootDir)],
    ["claude headless", () => checkClaude(context)],
    ["tirion headless", () => withTempDir((dir) => runTirion(context, dir))],
    ["discord", () => checkDiscord(context)],
  ];
  const results: CheckResult[] = [];
  for (const [name, body] of checks) results.push(await runCheck(context, "-", name, body));
  return results;
}

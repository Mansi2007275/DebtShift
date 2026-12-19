import { createRealScoutAgent } from "../agents/real-scout.js";
import { loadConfig } from "../config/load.js";
import { selectTargets } from "../doctor/target-checks.js";
import { DebtShiftError } from "../errors.js";
import { createIntegrations } from "../integrations/index.js";
import type { Job } from "../pipeline/job.js";

export interface OnceOptions {
  readonly target?: string;
  readonly issue?: string;
  readonly scoutOnly?: boolean;
}

export interface OnceDeps {
  readonly rootDir: string;
  readonly out: (text: string) => void;
}

function padded(rows: readonly (readonly string[])[]): string[] {
  const widths = (rows[0] ?? []).map((_, i) => Math.max(...rows.map((row) => (row[i] ?? "").length)));
  return rows.map((row) => row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0))).join("  "));
}

function printQueue(jobs: readonly Job[], out: (text: string) => void): void {
  const rows = jobs.map((job) => [
    job.key,
    job.issue.rule,
    job.issue.filePath ?? job.issue.component,
    String(job.risk.score),
    job.state,
    job.risk.reasons[0] ?? "",
  ]);
  for (const line of padded([["KEY", "RULE", "FILE", "SCORE", "VERDICT", "TOP REASON"], ...rows])) out(line);
  out(`${jobs.length} job(s): ${jobs.filter((j) => j.state === "QUEUED").length} queued, ${jobs.filter((j) => j.state === "NEEDS_HUMAN").length} need a human`);
}

/** `npm run once`. Only `--scout-only` is built so far (docs/PROMPTS.md, Prompt 05); a real single-issue run is later. */
export async function runOnceCommand(options: OnceOptions, deps: OnceDeps): Promise<number> {
  if (options.scoutOnly !== true) {
    deps.out("once: only --scout-only is built so far");
    return 1;
  }
  const config = loadConfig(deps.rootDir);
  const [target] = selectTargets(config.file.targets, options.target).filter((t) => t.enabled);
  if (target === undefined) throw new DebtShiftError("UNKNOWN_TARGET", "there is no enabled target to run");

  const clients = createIntegrations(config, target, deps.rootDir, { log: () => undefined });
  const scout = createRealScoutAgent({
    config,
    target,
    clients,
    rootDir: deps.rootDir,
    now: () => new Date(),
    log: () => undefined,
  });
  printQueue(await scout.discover(), deps.out);
  return 0;
}

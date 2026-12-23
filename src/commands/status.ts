import { readdirSync } from "node:fs";
import { join } from "node:path";
import { JobStore } from "../pipeline/store.js";

/** `npm run status`: which job is at which step in the newest run. Read only. */
export function runStatus(deps: { rootDir: string; out: (text: string) => void }): number {
  const stateDir = join(deps.rootDir, "state");
  let runs: string[] = [];
  try {
    runs = readdirSync(stateDir)
      .filter((name) => /^r-\d{8}$/.test(name))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  } catch {
    // No state folder yet.
  }
  const newest = runs.at(-1);
  const run = newest === undefined ? undefined : JobStore.read(join(stateDir, newest));
  if (run === undefined) {
    deps.out("no run yet. Start one with: npm run night");
    return 0;
  }
  const { meta, jobs } = run;
  const ended = meta.stoppedBecause === undefined ? "still running or killed" : `ended: ${meta.stoppedBecause}`;
  deps.out(`run ${meta.runId} on ${meta.targetId}, started ${meta.startedAt}, ${meta.resumes} resume(s), ${ended}`);
  deps.out(
    `budget used (estimate): model $${meta.budget.modelUsd.toFixed(2)}, Tirion ${Math.round(meta.budget.tirionMinutes)} min; paused for the usage limit ${Math.round(meta.budget.pausedMs / 60_000)} min`,
  );
  const rows = jobs.map((job) => [job.key, job.state, job.lastStep ?? "-", String(job.attempts), job.skipReason ?? ""]);
  const all = [["JOB", "STATE", "LAST STEP", "ATTEMPTS", "SKIP REASON"], ...rows];
  const widths = all[0]?.map((_, i) => Math.max(...all.map((row) => row[i]?.length ?? 0))) ?? [];
  for (const row of all)
    deps.out(row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0))).join("  "));
  return 0;
}

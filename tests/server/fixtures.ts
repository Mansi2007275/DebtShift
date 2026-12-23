import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RawEvent } from "../../src/server/lib/events.js";
import type { Summary, SummaryJob } from "../../src/server/lib/api-types.js";
import { tempDir } from "../helpers.js";

/** Test-only fixtures. Shapes follow src/report/schema.ts and src/logging/event.ts. */
export function event(partial: Partial<RawEvent> & Pick<RawEvent, "event">): RawEvent {
  return { ts: "2026-12-20T10:00:00.000Z", level: "INFO", agent: "orch", runId: "r-20261220", ...partial };
}

export const line = (partial: Partial<RawEvent> & Pick<RawEvent, "event">): string => JSON.stringify(event(partial));

export function job(partial: Partial<SummaryJob> = {}): SummaryJob {
  return {
    key: "K1",
    rule: "javascript:S7773",
    file: "backend/index.js",
    state: "READY_FOR_HUMAN",
    attempts: 0,
    riskScore: 10,
    riskReasons: ["fixture"],
    effortMinutes: 2,
    prNumber: 7,
    prUrl: "https://github.com/owner/repo/pull/7",
    merged: false,
    steps: [
      {
        name: "open_draft_pr",
        round: 0,
        startedAt: "2026-12-20T11:00:00.000Z",
        endedAt: "2026-12-20T11:00:03.000Z",
        outcome: "ok",
      },
    ],
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T11:05:00.000Z",
    ...partial,
  };
}

export function summary(partial: Partial<Summary> = {}): Summary {
  return {
    schemaVersion: 1,
    run: {
      id: "r-20261220",
      target: "owner/repo",
      startedAt: "2026-12-20T10:00:00.000Z",
      endedAt: "2026-12-20T17:00:00.000Z",
      unattendedMs: 25_200_000,
      resumes: [{ at: "2026-12-20T12:00:00.000Z", jobKey: "K1", step: "guard", skippedDone: 3 }],
      heartbeats: 4,
      stoppedBecause: "timebox_closing",
    },
    kpis: { readyPrs: 1, fixedOnRetry: 0, skipped: 2, needsHuman: 3, guardBlocked: 1 },
    sonar: { before: { code_smells: 8, bugs: 5 }, after: { code_smells: 7, bugs: 5 } },
    debt: { proposedMinutes: 2, actualMergedMinutes: 0, mergedPrs: 0 },
    budget: {
      modelUsd: 0,
      modelUsdIsEstimate: true,
      tirionMinutes: 1,
      limits: { maxModelUsd: 5, maxTirionMinutesTotal: 240 },
    },
    agents: { scout: { jobs: 1, activeMs: 0, llmCalls: 0, modelUsd: 0 } },
    orchestrator: [{ at: "2026-12-20T10:00:00.000Z", decision: "refill", reason: "scout" }],
    jobs: [
      job(),
      job({ key: "K2", state: "SKIPPED", prNumber: undefined, prUrl: undefined, skipReason: "guard:out_of_scope", steps: [] }),
      job({ key: "K3", state: "SKIPPED", prNumber: undefined, prUrl: undefined, skipReason: "dep_jobs_disabled", steps: [] }),
    ],
    ...partial,
  };
}

/** A job as stored in a state run file, run.json (src/pipeline/job.ts). */
export function stateJob(partial: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: "K1",
    targetId: "repo",
    issue: { key: "K1", rule: "javascript:S7773" },
    risk: { score: 10, reasons: [] },
    state: "READY_FOR_HUMAN",
    attempts: 0,
    branch: "debtshift/K1",
    prNumber: 7,
    gate: { status: "OK", sha: "abc", checkedAt: "2026-12-20T11:10:00.000Z" },
    steps: [],
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T11:10:00.000Z",
    ...partial,
  };
}

export interface RootOptions {
  summary?: Summary | string | null;
  events?: string[] | null;
  report?: string | null;
  stateJobs?: Record<string, unknown>[] | null;
  lock?: string | null;
}

/** A temporary repo root with one run folder, runs/2026-12-20, and its state/r-20261220. */
export function makeRoot(options: RootOptions = {}): string {
  const root = tempDir();
  const runDir = join(root, "runs", "2026-12-20");
  mkdirSync(runDir, { recursive: true });
  const s = options.summary === undefined ? summary() : options.summary;
  if (s !== null) writeFileSync(join(runDir, "summary.json"), typeof s === "string" ? s : JSON.stringify(s));
  const events =
    options.events === undefined
      ? [
          line({ agent: "run", event: "START", ts: "2026-12-20T10:00:00.000Z", data: { afterCrash: false } }),
          line({ event: "HEARTBEAT", ts: "2026-12-20T10:05:00.000Z", data: { state: "idle", queue: 2 } }),
          line({ event: "HEARTBEAT", ts: "2026-12-20T10:10:00.000Z", data: { state: "idle", queue: 2 } }),
          line({ agent: "run", event: "RESUME", ts: "2026-12-20T12:00:00.000Z", jobKey: "K1", step: "guard", data: { skippedDone: 3 } }),
          line({ event: "SKIP", ts: "2026-12-20T12:01:00.000Z", jobKey: "K2", reason: "guard:out_of_scope" }),
          line({ agent: "run", event: "END", ts: "2026-12-20T17:00:00.000Z", reason: "timebox_closing" }),
          line({ event: "STEP", runId: "once-x", jobKey: "OTHER" }),
        ]
      : options.events;
  if (events !== null) writeFileSync(join(runDir, "events.jsonl"), `${events.join("\n")}\n`);
  const report = options.report === undefined ? "Good morning.\n" : options.report;
  if (report !== null) writeFileSync(join(runDir, "morning-report.md"), report);
  const stateJobs = options.stateJobs === undefined ? [stateJob()] : options.stateJobs;
  if (stateJobs !== null) {
    const dir = join(root, "state", "r-20261220");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "run.json"),
      JSON.stringify({ runId: "r-20261220", targetId: "repo", startedAt: "2026-12-20T10:00:00.000Z", jobs: stateJobs }),
    );
  }
  if (options.lock !== undefined && options.lock !== null) {
    mkdirSync(join(root, "state"), { recursive: true });
    writeFileSync(join(root, "state", "night.lock"), options.lock);
  }
  return root;
}

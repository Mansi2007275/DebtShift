import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { STEP_NAMES } from "../../pipeline/job.js";
import { JobStore, type RunMeta } from "../../pipeline/store.js";
import type { Job } from "../../pipeline/job.js";
import { SummaryV1Schema } from "../../report/schema.js";
import type { ResumeEvidence, RunDetail, RunListItem, RunsResponse, Summary } from "./api-types.js";
import { parseEvents, resumeEvidence, runBounds, type RawEvent } from "./events.js";
import type { LocalJob } from "./prs.js";
import { emptySafety, safetyFromEvents, safetyFromSummary } from "./safety.js";
import type { TailFs } from "./tail.js";
import { timelineFromEvents } from "./timeline.js";

/** runs/ folders are named by the local date of the night. */
export const RUN_DIR_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const STATE_RUN_PATTERN = /^r-\d{8}$/;
const OPEN_PR_STEP: (typeof STEP_NAMES)[number] = "open_draft_pr";

export const isRunDirId = (id: string): boolean => RUN_DIR_PATTERN.test(id);

/** 2026-12-20 -> r-20261220, the id `npm run night` gives the run of that date. */
export const runIdForDir = (id: string): string => `r-${id.replaceAll("-", "")}`;

function listDir(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

export function listRunIds(rootDir: string): string[] {
  return listDir(join(rootDir, "runs"))
    .filter(isRunDirId)
    .sort((a, b) => a.localeCompare(b));
}

export interface SummaryRead {
  summary: Summary | null;
  /** null when the file is missing or fine. */
  problem: string | null;
}

export function readSummary(rootDir: string, id: string): SummaryRead {
  const text = readText(join(rootDir, "runs", id, "summary.json"));
  if (text === undefined) return { summary: null, problem: null };
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return { summary: null, problem: "summary.json is not valid JSON" };
  }
  const parsed = SummaryV1Schema.safeParse(json);
  if (!parsed.success) return { summary: null, problem: "summary.json does not match schema version 1" };
  const summary: Summary = parsed.data;
  return { summary, problem: null };
}

export function readReport(rootDir: string, id: string): string | null {
  return readText(join(rootDir, "runs", id, "morning-report.md")) ?? null;
}

interface CachedEvents {
  mtimeMs: number;
  size: number;
  events: RawEvent[];
}

const eventCache = new Map<string, CachedEvents>();

/** All events of a file, parsed once per change of its size or time. */
export function readEventsFile(path: string): RawEvent[] {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return [];
  }
  const cached = eventCache.get(path);
  if (cached?.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.events;
  const events = parseEvents(readText(path) ?? "");
  eventCache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, events });
  return events;
}

/** The events of the night named by the folder. A folder can also hold `once` runs of the same day. */
export function runEvents(rootDir: string, id: string): RawEvent[] {
  const runId = runIdForDir(id);
  return readEventsFile(join(rootDir, "runs", id, "events.jsonl")).filter((event) => event.runId === runId);
}

function resumesOf(events: readonly RawEvent[], summary: Summary | null, hasEvents: boolean): ResumeEvidence[] {
  if (hasEvents) return resumeEvidence(events);
  if (summary === null) return [];
  return summary.run.resumes.map((resume) => ({
    at: resume.at,
    runId: summary.run.id,
    jobKey: resume.jobKey ?? null,
    step: resume.step ?? null,
    skippedDone: resume.skippedDone,
    afterCrash: false,
    source: "summary" as const,
  }));
}

export function readRunListItem(rootDir: string, id: string): RunListItem {
  const dir = join(rootDir, "runs", id);
  const { summary } = readSummary(rootDir, id);
  const hasEvents = existsSync(join(dir, "events.jsonl"));
  const events = hasEvents ? runEvents(rootDir, id) : [];
  const bounds = runBounds(events);
  const eventHeartbeats = events.filter((event) => event.event === "HEARTBEAT").length;
  return {
    id,
    runId: summary?.run.id ?? events[0]?.runId ?? null,
    target: summary?.run.target ?? null,
    startedAt: summary?.run.startedAt ?? bounds.startedAt,
    endedAt: summary?.run.endedAt ?? bounds.endedAt,
    stoppedBecause: summary?.run.stoppedBecause ?? bounds.stoppedBecause,
    hasSummary: summary !== null,
    hasReport: existsSync(join(dir, "morning-report.md")),
    hasEvents,
    kpis: summary?.kpis ?? null,
    heartbeats: summary?.run.heartbeats ?? (hasEvents ? eventHeartbeats : null),
    resumes: resumesOf(events, summary, hasEvents),
  };
}

export function listRuns(rootDir: string): RunsResponse {
  const runs = listRunIds(rootDir)
    .map((id) => readRunListItem(rootDir, id))
    .reverse();
  return { runs, latestWithSummary: runs.find((run) => run.hasSummary)?.id ?? null };
}

/** undefined when there is no such run folder. */
export function readRunDetail(rootDir: string, id: string): RunDetail | undefined {
  if (!isRunDirId(id) || !existsSync(join(rootDir, "runs", id))) return undefined;
  const { summary, problem } = readSummary(rootDir, id);
  const hasEvents = existsSync(join(rootDir, "runs", id, "events.jsonl"));
  const events = hasEvents ? runEvents(rootDir, id) : [];
  let safety = emptySafety();
  if (summary !== null) safety = safetyFromSummary(summary);
  else if (events.length > 0) safety = safetyFromEvents(events);
  return {
    id,
    runId: summary?.run.id ?? events[0]?.runId ?? null,
    summary,
    summaryProblem: problem,
    reportMarkdown: readReport(rootDir, id),
    timeline: events.length > 0 ? timelineFromEvents(events) : null,
    safety,
    resumes: resumesOf(events, summary, hasEvents),
  };
}

function findEventFiles(dir: string, depth: number): string[] {
  if (depth < 0) return [];
  const out: string[] = [];
  for (const name of listDir(dir)) {
    const path = join(dir, name);
    if (name === "events.jsonl") out.push(path);
    else if (!name.includes(".")) out.push(...findEventFiles(path, depth - 1));
  }
  return out;
}

/** The events.jsonl written to last, under runs/ or state/. */
export function newestEventsFile(rootDir: string): string | undefined {
  const files = [...findEventFiles(join(rootDir, "runs"), 1), ...findEventFiles(join(rootDir, "state"), 3)];
  let newest: string | undefined;
  let newestMs = -1;
  for (const file of files) {
    try {
      const { mtimeMs } = statSync(file);
      if (mtimeMs > newestMs) {
        newest = file;
        newestMs = mtimeMs;
      }
    } catch {
      // Removed between listing and stat.
    }
  }
  return newest;
}

/** A repo-relative path with forward slashes, so no home folder reaches the browser. */
export function displayPath(rootDir: string, path: string): string {
  return relative(rootDir, path).split("\\").join("/");
}

export const nodeTailFs: TailFs = {
  size: (path) => {
    try {
      return statSync(path).size;
    } catch {
      return undefined;
    }
  },
  read: (path, start, end) => {
    const length = Math.max(0, end - start);
    const buffer = Buffer.alloc(length);
    const fd = openSync(path, "r");
    try {
      const read = readSync(fd, buffer, 0, length, start);
      return buffer.subarray(0, read);
    } finally {
      closeSync(fd);
    }
  },
};

/** The events in the last `bytes` of a file. A first, cut line is dropped by the parser. */
export function readRecentEvents(path: string, bytes = 256 * 1024, fs: TailFs = nodeTailFs): RawEvent[] {
  const size = fs.size(path);
  if (size === undefined || size === 0) return [];
  return parseEvents(fs.read(path, Math.max(0, size - bytes), size).toString("utf8"));
}

export function readLockPid(rootDir: string): number | null {
  const text = readText(join(rootDir, "state", "night.lock"));
  if (text === undefined) return null;
  const pid = Number.parseInt(text.trim(), 10);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

export function stateRunIds(rootDir: string): string[] {
  return listDir(join(rootDir, "state"))
    .filter((name) => STATE_RUN_PATTERN.test(name))
    .sort((a, b) => a.localeCompare(b));
}

export function newestStateRun(rootDir: string): { meta: RunMeta; jobs: Job[] } | undefined {
  const newest = stateRunIds(rootDir).at(-1);
  return newest === undefined ? undefined : JobStore.read(join(rootDir, "state", newest));
}

function openedAt(steps: readonly { name: string; endedAt?: string | undefined; outcome?: string | undefined }[]) {
  return steps.find((step) => step.name === OPEN_PR_STEP && step.outcome === "ok")?.endedAt ?? null;
}

/** Every job of every run that has a pull request, a gate or a ready state, from state/ and from summaries. */
export function collectLocalJobs(rootDir: string): LocalJob[] {
  const out: LocalJob[] = [];
  for (const id of stateRunIds(rootDir)) {
    for (const job of JobStore.read(join(rootDir, "state", id))?.jobs ?? []) {
      if (job.prNumber === undefined && job.gate === undefined) continue;
      out.push({
        key: job.key,
        rule: job.issue.rule,
        branch: job.branch ?? null,
        prNumber: job.prNumber ?? null,
        prUrl: null,
        gate: job.gate === undefined ? null : { status: job.gate.status, sha: job.gate.sha },
        state: job.state,
        openedAt: openedAt(job.steps),
        updatedAt: job.updatedAt,
      });
    }
  }
  for (const id of listRunIds(rootDir)) {
    for (const job of readSummary(rootDir, id).summary?.jobs ?? []) {
      if (job.prNumber === undefined && job.state !== "READY_FOR_HUMAN") continue;
      out.push({
        key: job.key,
        rule: job.rule,
        branch: null,
        prNumber: job.prNumber ?? null,
        prUrl: job.prUrl ?? null,
        gate: null,
        state: job.state,
        openedAt: openedAt(job.steps),
        updatedAt: job.updatedAt,
      });
    }
  }
  return out;
}

/** https://github.com/<owner>/<repo> of the newest summary's target, or null. */
export function repoUrlFromRuns(rootDir: string): string | null {
  for (const id of listRunIds(rootDir).reverse()) {
    const target = readSummary(rootDir, id).summary?.run.target;
    if (target !== undefined && /^[\w.-]+\/[\w.-]+$/.test(target)) return `https://github.com/${target}`;
  }
  return null;
}

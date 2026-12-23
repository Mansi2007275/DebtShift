import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  collectLocalJobs,
  displayPath,
  isRunDirId,
  listRunIds,
  listRuns,
  newestEventsFile,
  newestStateRun,
  nodeTailFs,
  readEventsFile,
  readLockPid,
  readRecentEvents,
  readRunDetail,
  readSummary,
  repoUrlFromRuns,
  runIdForDir,
} from "../../src/server/lib/run-files.js";
import { tempDir } from "../helpers.js";
import { line, makeRoot, stateJob, summary } from "./fixtures.js";

describe("run ids", () => {
  it("accepts only date folders", () => {
    expect(isRunDirId("2026-12-20")).toBe(true);
    expect(isRunDirId("../.env")).toBe(false);
    expect(runIdForDir("2026-12-20")).toBe("r-20261220");
  });

  it("lists nothing without a runs folder", () => {
    const root = tempDir();
    expect(listRunIds(root)).toEqual([]);
    expect(listRuns(root)).toEqual({ runs: [], latestWithSummary: null });
    expect(readRunDetail(root, "2026-12-20")).toBeUndefined();
    expect(readRunDetail(root, "nope")).toBeUndefined();
    expect(newestEventsFile(root)).toBeUndefined();
    expect(readLockPid(root)).toBeNull();
    expect(newestStateRun(root)).toBeUndefined();
    expect(repoUrlFromRuns(root)).toBeNull();
    expect(readEventsFile(join(root, "missing.jsonl"))).toEqual([]);
  });
});

describe("a run with a summary", () => {
  it("lists it with its numbers, resumes from events", () => {
    const root = makeRoot();
    mkdirSync(join(root, "runs", "not-a-run"));
    const { runs, latestWithSummary } = listRuns(root);
    expect(latestWithSummary).toBe("2026-12-20");
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      id: "2026-12-20",
      runId: "r-20261220",
      target: "owner/repo",
      hasSummary: true,
      hasReport: true,
      hasEvents: true,
      heartbeats: 4,
      kpis: { readyPrs: 1 },
      stoppedBecause: "timebox_closing",
    });
    expect(runs[0]?.resumes).toEqual([
      {
        at: "2026-12-20T12:00:00.000Z",
        runId: "r-20261220",
        jobKey: "K1",
        step: "guard",
        skippedDone: 3,
        afterCrash: false,
        source: "event",
      },
    ]);
  });

  it("reads the detail: summary, report, timeline, safety", () => {
    const detail = readRunDetail(makeRoot(), "2026-12-20");
    expect(detail?.summary?.kpis.guardBlocked).toBe(1);
    expect(detail?.summaryProblem).toBeNull();
    expect(detail?.reportMarkdown).toBe("Good morning.\n");
    expect(detail?.timeline?.heartbeats).toBe(2);
    expect(detail?.safety.source).toBe("summary");
  });

  it("takes resumes from the summary when there are no events", () => {
    const root = makeRoot({ events: null, report: null });
    const detail = readRunDetail(root, "2026-12-20");
    expect(detail?.timeline).toBeNull();
    expect(detail?.reportMarkdown).toBeNull();
    expect(detail?.resumes[0]).toMatchObject({ source: "summary", jobKey: "K1", skippedDone: 3 });
    const noKeys = summary();
    noKeys.run.resumes = [{ at: "2026-12-20T12:00:00.000Z", skippedDone: 0 }];
    const other = makeRoot({ events: null, summary: noKeys });
    expect(listRuns(other).runs[0]?.resumes[0]).toMatchObject({ jobKey: null, step: null });
  });
});

describe("a run without a usable summary", () => {
  it("falls back to events", () => {
    const root = makeRoot({ summary: null });
    const item = listRuns(root).runs[0];
    expect(item).toMatchObject({
      hasSummary: false,
      kpis: null,
      runId: "r-20261220",
      heartbeats: 2,
      startedAt: "2026-12-20T10:00:00.000Z",
      endedAt: "2026-12-20T17:00:00.000Z",
    });
    expect(listRuns(root).latestWithSummary).toBeNull();
    const detail = readRunDetail(root, "2026-12-20");
    expect(detail?.safety.source).toBe("events");
    expect(detail?.runId).toBe("r-20261220");
  });

  it("says why a summary was not used", () => {
    expect(readSummary(makeRoot({ summary: "{oops" }), "2026-12-20").problem).toBe("summary.json is not valid JSON");
    expect(readSummary(makeRoot({ summary: '{"schemaVersion":2}' }), "2026-12-20").problem).toMatch(/schema version 1/);
  });

  it("has no numbers at all without summary and events", () => {
    const root = makeRoot({ summary: null, events: null });
    expect(listRuns(root).runs[0]).toMatchObject({ runId: null, heartbeats: null, resumes: [] });
    const detail = readRunDetail(root, "2026-12-20");
    expect(detail?.safety.source).toBe("none");
    expect(detail?.runId).toBeNull();
  });
});

describe("files the status reads", () => {
  it("finds the newest events file under runs or state", () => {
    const root = makeRoot();
    const older = join(root, "runs", "2026-12-20", "events.jsonl");
    utimesSync(older, new Date(2020, 0, 1), new Date(2020, 0, 1));
    const deep = join(root, "state", "r-20261221", "x");
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, "events.jsonl"), `${line({ event: "HEARTBEAT" })}\n`);
    expect(displayPath(root, newestEventsFile(root) ?? "")).toBe("state/r-20261221/x/events.jsonl");
  });

  it("parses only the end of a big file, and caches whole reads", () => {
    const root = tempDir();
    const path = join(root, "events.jsonl");
    writeFileSync(path, `${"z".repeat(50)}\n${line({ event: "A" })}\n${line({ event: "B" })}\n`);
    expect(readRecentEvents(path, 200).map((e) => e.event)).toEqual(["A", "B"]);
    expect(readRecentEvents(join(root, "none"))).toEqual([]);
    expect(readEventsFile(path)).toBe(readEventsFile(path));
    expect(nodeTailFs.read(path, 0, 3).toString()).toBe("zzz");
  });

  it("reads the lock pid", () => {
    expect(readLockPid(makeRoot({ lock: "1234\n" }))).toBe(1234);
    expect(readLockPid(makeRoot({ lock: "garbage" }))).toBeNull();
    expect(readLockPid(makeRoot({ lock: "-3" }))).toBeNull();
  });

  it("reads the newest state run", () => {
    expect(newestStateRun(makeRoot())?.meta.runId).toBe("r-20261220");
  });
});

describe("local pull request records", () => {
  it("collects jobs with a pull request, a gate or a ready state", () => {
    const root = makeRoot({
      stateJobs: [
        stateJob(),
        stateJob({ key: "K4", prNumber: undefined, gate: undefined }),
        stateJob({
          key: "K5",
          branch: undefined,
          gate: undefined,
          steps: [{ name: "open_draft_pr", round: 0, startedAt: "a", endedAt: "b", outcome: "ok" }],
        }),
      ],
    });
    const jobs = collectLocalJobs(root);
    expect(jobs.map((j) => j.key)).toEqual(["K1", "K5", "K1"]);
    expect(jobs[0]).toMatchObject({ branch: "debtshift/K1", gate: { status: "OK", sha: "abc" }, prUrl: null });
    expect(jobs[1]).toMatchObject({ branch: null, gate: null, openedAt: "b" });
    expect(jobs[2]).toMatchObject({ prUrl: "https://github.com/owner/repo/pull/7", openedAt: "2026-12-20T11:00:03.000Z" });
    expect(repoUrlFromRuns(root)).toBe("https://github.com/owner/repo");
  });

  it("does not trust a target that is not owner/repo", () => {
    const odd = summary();
    odd.run.target = "not a repo";
    expect(repoUrlFromRuns(makeRoot({ summary: odd }))).toBeNull();
  });
});

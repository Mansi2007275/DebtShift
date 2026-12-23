import { describe, expect, it } from "vitest";
import { reconnectDelay } from "../../website/src/lib/backoff.js";
import {
  formatAgo,
  formatClock,
  formatDateTime,
  formatDuration,
  formatInt,
  formatUsd,
  humanReason,
  NOT_RECORDED,
} from "../../website/src/lib/format.js";
import { appendCapped, lineText, matchesFilter } from "../../website/src/lib/live-log.js";
import { isHealthResponse, modeFromHealth, pickRunId } from "../../website/src/lib/mode.js";
import { stageIndex, STAGES } from "../../website/src/lib/pipeline.js";
import { headlineStats, measureRows } from "../../website/src/lib/stats.js";
import { layoutTimeline } from "../../website/src/lib/timeline-geometry.js";
import type { LiveLine } from "../../src/server/lib/api-types.js";
import { buildTimeline } from "../../src/server/lib/timeline.js";
import { summary } from "../server/fixtures.js";

describe("format", () => {
  it("shows not recorded for missing values", () => {
    for (const fn of [formatInt, formatDuration, formatUsd]) {
      expect(fn(null)).toBe(NOT_RECORDED);
      expect(fn(undefined)).toBe(NOT_RECORDED);
      expect(fn(Number.NaN)).toBe(NOT_RECORDED);
    }
    for (const fn of [formatDateTime, formatClock]) {
      expect(fn(null)).toBe(NOT_RECORDED);
      expect(fn("not a date")).toBe(NOT_RECORDED);
    }
    expect(formatAgo(undefined, 0)).toBe(NOT_RECORDED);
    expect(formatAgo("bad", 0)).toBe(NOT_RECORDED);
    expect(formatDuration(-1)).toBe(NOT_RECORDED);
  });

  it("formats numbers, money and durations", () => {
    expect(formatInt(1234.4)).toBe("1,234");
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatDuration(45_000)).toBe("45s");
    expect(formatDuration(5 * 60_000)).toBe("5m");
    expect(formatDuration(2 * 3_600_000)).toBe("2h");
    expect(formatDuration(24_941_775)).toBe("6h 55m");
  });

  it("formats times", () => {
    expect(formatDateTime("2026-12-20T10:00:00Z")).toMatch(/2026/);
    expect(formatClock("2026-12-20T10:00:00Z")).toMatch(/\d\d:\d\d:\d\d/);
    const now = Date.parse("2026-12-21T00:00:00Z");
    expect(formatAgo("2026-12-20T23:59:30Z", now)).toBe("30s ago");
    expect(formatAgo("2026-12-20T23:50:00Z", now)).toBe("10 min ago");
    expect(formatAgo("2026-12-20T20:00:00Z", now)).toBe("4 h ago");
    expect(formatAgo("2026-12-10T00:00:00Z", now)).toBe("11 days ago");
    expect(formatAgo("2026-12-22T00:00:00Z", now)).toBe("0s ago");
  });

  it("makes reasons readable", () => {
    expect(humanReason("guard:out_of_scope")).toBe("guard: out of scope");
    expect(humanReason("dep_jobs_disabled")).toBe("dep jobs disabled");
  });
});

describe("headline stats, shared by Home and Report", () => {
  it("are read only from the summary", () => {
    const stats = headlineStats(summary());
    const byId = Object.fromEntries(stats.map((s) => [s.id, s]));
    expect(byId["ready"]).toMatchObject({ value: 1, display: "1" });
    expect(byId["guard"]).toMatchObject({ value: 1 });
    expect(byId["needsHuman"]).toMatchObject({ value: 3 });
    expect(byId["unattended"]).toMatchObject({ value: null, display: "7h", note: "4 heartbeats" });
    expect(byId["debt"]).toMatchObject({ value: 2, display: "2 min" });
    expect(byId["budget"]).toMatchObject({ display: "$0.00", note: "estimate, limit $5.00" });
    const real = summary();
    real.budget.modelUsdIsEstimate = false;
    expect(headlineStats(real).find((s) => s.id === "budget")?.note).toBe("limit $5.00");
  });

  it("compare SonarQube measures, not inventing missing ones", () => {
    const rows = measureRows(summary());
    expect(rows[0]).toEqual({ label: "Code smells", before: "8", after: "7", change: -1 });
    expect(rows[2]).toEqual({ label: "Vulnerabilities", before: NOT_RECORDED, after: NOT_RECORDED, change: null });
  });
});

const liveLine = (partial: Partial<LiveLine>): LiveLine => ({
  id: 1,
  ts: "2026-12-20T10:00:00Z",
  level: "INFO",
  agent: "fixer",
  event: "STEP",
  runId: "r",
  jobKey: null,
  step: null,
  stepIndex: null,
  stepTotal: null,
  reason: null,
  detail: null,
  kind: "step",
  ...partial,
});

describe("live log", () => {
  it("filters by kind", () => {
    expect(matchesFilter({ kind: "skip" }, "all")).toBe(true);
    expect(matchesFilter({ kind: "step" }, "steps")).toBe(true);
    expect(matchesFilter({ kind: "skip" }, "skips")).toBe(true);
    expect(matchesFilter({ kind: "error" }, "errors")).toBe(true);
    expect(matchesFilter({ kind: "other" }, "errors")).toBe(false);
  });

  it("keeps the newest lines", () => {
    expect(appendCapped([1, 2], [3, 4], 3)).toEqual([2, 3, 4]);
    expect(appendCapped([1], [2], 3)).toEqual([1, 2]);
  });

  it("prints a line like night.log", () => {
    expect(lineText(liveLine({}))).toBe("STEP");
    expect(
      lineText(liveLine({ jobKey: "K", step: "claim", stepIndex: 1, stepTotal: 12, detail: "rule=x", reason: "r" })),
    ).toBe("STEP job=K step=claim (1/12) rule=x reason=r");
    expect(lineText(liveLine({ step: "claim" }))).toBe("STEP step=claim");
  });
});

describe("mode, backoff and pipeline", () => {
  it("is live only for a real health answer", () => {
    const health = { ok: true, mode: "live", runsFound: 1, latestRun: null, githubReachable: false, logFile: null };
    expect(isHealthResponse(health)).toBe(true);
    expect(modeFromHealth(health)).toBe("live");
    expect(modeFromHealth("<html>")).toBe("snapshot");
    expect(modeFromHealth(null)).toBe("snapshot");
    expect(modeFromHealth({ ...health, ok: false })).toBe("snapshot");
  });

  it("picks a known run id or falls back", () => {
    expect(pickRunId("b", ["a", "b"], "a")).toBe("b");
    expect(pickRunId("x", ["a", "b"], "b")).toBe("b");
    expect(pickRunId(null, ["a"], null)).toBe("a");
    expect(pickRunId(null, [], null)).toBeNull();
  });

  it("backs off from 1s to 10s", () => {
    expect([0, 1, 2, 3, 4, 20, -1].map(reconnectDelay)).toEqual([1000, 2000, 4000, 8000, 10000, 10000, 1000]);
  });

  it("orders the crew", () => {
    expect(STAGES.map((s) => s.id)).toEqual(["scout", "fixer", "babysitter", "reporter"]);
    expect(stageIndex("babysitter")).toBe(2);
    expect(stageIndex(null)).toBe(-1);
  });
});

describe("timeline geometry", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 10, minute)).toISOString();

  it("places spans, gaps and markers between 0 and 100 percent", () => {
    const timeline = buildTimeline([0, 5, 10, 60, 65, 70, 75, 80, 85, 90, 95, 100].map(at), [
      { at: at(0), kind: "start", label: "started" },
    ]);
    const { segments, markers } = layoutTimeline(timeline);
    expect(segments.map((s) => s.kind)).toEqual(["span", "gap", "span"]);
    expect(segments[0]).toMatchObject({ left: 0, width: 10, longest: false, heartbeats: 3 });
    expect(segments[1]).toMatchObject({ left: 10, width: 50 });
    expect(segments[2]).toMatchObject({ left: 60, width: 40, longest: true });
    expect(markers).toEqual([{ left: 0, at: at(0), kind: "start", label: "started" }]);
  });

  it("is empty without times and never draws a zero-width span", () => {
    expect(layoutTimeline(buildTimeline([], []))).toEqual({ segments: [], markers: [] });
    expect(layoutTimeline(buildTimeline([at(0)], [])).segments[0]?.width).toBeGreaterThan(0);
  });
});

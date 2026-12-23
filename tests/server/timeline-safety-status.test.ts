import { describe, expect, it } from "vitest";
import { countReasons, emptySafety, safetyFromEvents, safetyFromSummary } from "../../src/server/lib/safety.js";
import { deriveStatus, type StatusInput } from "../../src/server/lib/status.js";
import { buildTimeline, median, timelineFromEvents } from "../../src/server/lib/timeline.js";
import { event, summary } from "./fixtures.js";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 10, minute)).toISOString();

describe("timeline", () => {
  it("takes the median", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it("is empty without heartbeats", () => {
    expect(buildTimeline([], [])).toMatchObject({ heartbeats: 0, first: null, last: null, spans: [], gaps: [], longestSpanIndex: null });
  });

  it("makes one span of a single heartbeat", () => {
    const timeline = buildTimeline([at(0), "not a time"], []);
    expect(timeline.expectedIntervalMs).toBeNull();
    expect(timeline.spans).toEqual([{ start: at(0), end: at(0), heartbeats: 1 }]);
    expect(timeline.longestSpanIndex).toBe(0);
  });

  it("splits at gaps longer than twice the usual interval and marks the longest span", () => {
    const times = [0, 5, 10, 40, 45, 50, 55, 60].map(at);
    const timeline = buildTimeline(times, [
      { at: at(30), kind: "start", label: "started" },
      { at: at(0), kind: "start", label: "started" },
    ]);
    expect(timeline.expectedIntervalMs).toBe(5 * 60_000);
    expect(timeline.spans).toEqual([
      { start: at(0), end: at(10), heartbeats: 3 },
      { start: at(40), end: at(60), heartbeats: 5 },
    ]);
    expect(timeline.gaps).toEqual([{ start: at(10), end: at(40), ms: 30 * 60_000 }]);
    expect(timeline.longestSpanIndex).toBe(1);
    expect(timeline.markers.map((m) => m.at)).toEqual([at(0), at(30)]);
  });

  it("reads heartbeats and process markers from events", () => {
    const timeline = timelineFromEvents([
      event({ agent: "run", event: "START", ts: at(0), data: { afterCrash: true } }),
      event({ agent: "run", event: "START", ts: at(1) }),
      event({ event: "HEARTBEAT", ts: at(5) }),
      event({ agent: "run", event: "RESUME", ts: at(6), step: "guard" }),
      event({ agent: "run", event: "RESUME", ts: at(7) }),
      event({ agent: "run", event: "END", ts: at(8), reason: "signal" }),
      event({ agent: "run", event: "END", ts: at(9) }),
      event({ agent: "run", event: "OTHER", ts: at(9) }),
    ]);
    expect(timeline.heartbeats).toBe(1);
    expect(timeline.markers.map((m) => m.label)).toEqual([
      "started after a crash",
      "started",
      "resumed at guard",
      "resumed at an unrecorded step",
      "ended: signal",
      "ended: no reason recorded",
    ]);
  });
});

describe("safety", () => {
  it("counts reasons, most first, then by name", () => {
    expect(countReasons(["b", "a", "b", "c"])).toEqual([
      { reason: "b", count: 2 },
      { reason: "a", count: 1 },
      { reason: "c", count: 1 },
    ]);
  });

  it("reads a summary", () => {
    expect(safetyFromSummary(summary())).toEqual({
      source: "summary",
      skipReasons: [
        { reason: "dep_jobs_disabled", count: 1 },
        { reason: "guard:out_of_scope", count: 1 },
      ],
      guardRejections: [{ reason: "guard:out_of_scope", count: 1 }],
      totals: { skipped: 2, guardBlocked: 1, needsHuman: 3 },
    });
  });

  it("reads events when there is no summary, last reason per job", () => {
    const result = safetyFromEvents([
      event({ event: "SKIP", jobKey: "A", reason: "service_error:process" }),
      event({ event: "SKIP", jobKey: "A", reason: "guard:too_many_lines" }),
      event({ event: "SKIP", jobKey: "B", reason: "dep_jobs_disabled" }),
      event({ event: "SKIP", jobKey: "C" }),
      event({ event: "SCOUT", jobKey: "D", data: { verdict: "needs_human" } }),
      event({ event: "SCOUT", jobKey: "E", data: { verdict: "queue" } }),
      event({ event: "SKIP", reason: "no job" }),
    ]);
    expect(result.source).toBe("events");
    expect(result.guardRejections).toEqual([{ reason: "guard:too_many_lines", count: 1 }]);
    expect(result.totals).toEqual({ skipped: 2, guardBlocked: 1, needsHuman: 1 });
  });

  it("reports nothing recorded when events hold no skip", () => {
    expect(safetyFromEvents([event({ event: "HEARTBEAT" })])).toEqual(emptySafety());
  });
});

describe("deriveStatus", () => {
  const base: StatusInput = {
    lockPid: null,
    lockAlive: false,
    serverPid: null,
    serverPidAlive: false,
    events: [],
    runId: null,
    stateQueued: null,
    now: new Date("2026-12-21T10:00:00.000Z"),
  };

  it("is stopped without a live process", () => {
    const status = deriveStatus({
      ...base,
      lockPid: 5,
      events: [event({ agent: "fixer", event: "STEP", jobKey: "A", step: "claim" })],
      stateQueued: 4,
    });
    expect(status).toMatchObject({
      state: "stopped",
      pid: null,
      currentJob: null,
      stage: null,
      queueSize: 4,
      runId: "r-20261220",
      checkedAt: "2026-12-21T10:00:00.000Z",
    });
  });

  it("is running while a step is open, with its stage", () => {
    const status = deriveStatus({
      ...base,
      lockPid: 5,
      lockAlive: true,
      runId: "r-20261221",
      events: [
        event({ event: "HEARTBEAT", data: { state: "idle", queue: 3 }, ts: "2026-12-21T09:55:00.000Z" }),
        event({ agent: "baby", event: "STEP", jobKey: "A", step: "gate_wait" }),
      ],
    });
    expect(status).toMatchObject({
      state: "running",
      pid: 5,
      stage: "babysitter",
      queueSize: 3,
      runId: "r-20261221",
      lastHeartbeatAt: "2026-12-21T09:55:00.000Z",
    });
  });

  it("is idle when alive and the last heartbeat says idle", () => {
    const status = deriveStatus({
      ...base,
      serverPid: 9,
      serverPidAlive: true,
      events: [event({ event: "HEARTBEAT", data: { state: "idle" } })],
    });
    expect(status).toMatchObject({ state: "idle", pid: 9, startedByServer: true, stage: null, queueSize: null });
  });

  it("is running between steps, and shows the scout stage while it scouts", () => {
    const status = deriveStatus({ ...base, lockPid: 5, lockAlive: true, events: [event({ agent: "scout", event: "SCOUT" })] });
    expect(status).toMatchObject({ state: "running", stage: "scout" });
    expect(deriveStatus({ ...base, lockAlive: true })).toMatchObject({ state: "running", lastEventAt: null, runId: null });
  });
});

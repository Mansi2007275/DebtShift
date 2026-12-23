import { describe, expect, it } from "vitest";
import {
  classifyEvent,
  currentStep,
  flattenData,
  lastHeartbeat,
  parseEventLine,
  parseEvents,
  resumeEvidence,
  runBounds,
  stageOfAgent,
  toLiveLine,
} from "../../src/server/lib/events.js";
import { event, line } from "./fixtures.js";

describe("parseEventLine", () => {
  it("reads every known field", () => {
    const parsed = parseEventLine(
      line({ event: "STEP", jobKey: "K", step: "claim", stepIndex: 1, stepTotal: 12, reason: "r", data: { rule: "x" } }),
    );
    expect(parsed).toMatchObject({ event: "STEP", jobKey: "K", step: "claim", stepIndex: 1, stepTotal: 12, reason: "r" });
    expect(parsed?.data).toEqual({ rule: "x" });
  });

  it("drops blank, broken and incomplete lines", () => {
    expect(parseEventLine("   ")).toBeUndefined();
    expect(parseEventLine("{not json")).toBeUndefined();
    expect(parseEventLine("[1,2]")).toBeUndefined();
    expect(parseEventLine(JSON.stringify({ ts: "x", level: "INFO", agent: "orch", event: "E" }))).toBeUndefined();
  });

  it("ignores fields of the wrong type", () => {
    const parsed = parseEventLine(JSON.stringify({ ...event({ event: "E" }), stepIndex: "1", data: [1] }));
    expect(parsed?.stepIndex).toBeUndefined();
    expect(parsed?.data).toBeUndefined();
  });

  it("parses a whole file", () => {
    expect(parseEvents(`${line({ event: "A" })}\n\nbad\n${line({ event: "B" })}`).map((e) => e.event)).toEqual(["A", "B"]);
  });
});

describe("classifyEvent", () => {
  it.each([
    [event({ event: "X", level: "ERROR" }), "error"],
    [event({ event: "STEP_FAILED" }), "error"],
    [event({ event: "TIRION_FAILED_BUT_CHANGED" }), "error"],
    [event({ event: "CALL", data: { ok: false } }), "error"],
    [event({ event: "CALL", data: { ok: true } }), "other"],
    [event({ event: "SKIP" }), "skip"],
    [event({ event: "STEP" }), "step"],
    [event({ event: "STEP_DONE" }), "step"],
    [event({ event: "STEP_SKIPPED" }), "step"],
    [event({ event: "HEARTBEAT" }), "other"],
  ] as const)("%o is %s", (input, kind) => expect(classifyEvent(input)).toBe(kind));
});

describe("flattenData and toLiveLine", () => {
  it("prints key=value pairs and cuts long text", () => {
    expect(flattenData(undefined)).toBeNull();
    expect(flattenData({})).toBeNull();
    expect(flattenData({ a: "x", b: 2, c: true, d: { e: 1 } })).toBe('a=x b=2 c=true d={"e":1}');
    expect(flattenData({ long: "y".repeat(400) })?.endsWith("…")).toBe(true);
  });

  it("fills absent fields with null", () => {
    expect(toLiveLine(event({ event: "HEARTBEAT" }), 3)).toEqual({
      id: 3,
      ts: "2026-12-20T10:00:00.000Z",
      level: "INFO",
      agent: "orch",
      event: "HEARTBEAT",
      runId: "r-20261220",
      jobKey: null,
      step: null,
      stepIndex: null,
      stepTotal: null,
      reason: null,
      detail: null,
      kind: "other",
    });
  });
});

describe("currentStep", () => {
  it("returns the newest step that has not finished", () => {
    const step = currentStep([
      event({ agent: "fixer", event: "STEP", jobKey: "A", step: "claim", stepIndex: 1, stepTotal: 12, data: { rule: "r1" } }),
      event({ agent: "fixer", event: "STEP_DONE", jobKey: "A", step: "claim" }),
      event({ agent: "fixer", event: "STEP", jobKey: "A", step: "worktree", ts: "2026-12-20T10:01:00.000Z" }),
    ]);
    expect(step).toEqual({
      key: "A",
      rule: null,
      step: "worktree",
      stepIndex: null,
      stepTotal: null,
      agent: "fixer",
      since: "2026-12-20T10:01:00.000Z",
    });
  });

  it("forgets steps when a job is skipped or a process starts or ends", () => {
    const open = event({ agent: "fixer", event: "STEP", jobKey: "A", step: "test" });
    expect(currentStep([open, event({ event: "SKIP", jobKey: "A" })])).toBeNull();
    expect(currentStep([open, event({ agent: "run", event: "START" })])).toBeNull();
    expect(currentStep([open, event({ agent: "run", event: "END" })])).toBeNull();
    expect(currentStep([open, event({ event: "STEP_FAILED", jobKey: "A", step: "test" })])).toBeNull();
    expect(currentStep([event({ event: "HEARTBEAT" }), event({ event: "STEP", jobKey: "A" })])).toBeNull();
  });
});

describe("small readers", () => {
  it("finds the last heartbeat", () => {
    expect(lastHeartbeat([event({ event: "HEARTBEAT", ts: "a" }), event({ event: "HEARTBEAT", ts: "b" })])?.ts).toBe("b");
    expect(lastHeartbeat([])).toBeUndefined();
  });

  it("maps agents to pipeline stages", () => {
    expect(stageOfAgent("scout")).toBe("scout");
    expect(stageOfAgent("fixer")).toBe("fixer");
    expect(stageOfAgent("baby")).toBe("babysitter");
    expect(stageOfAgent("reporter")).toBe("reporter");
    expect(stageOfAgent("orch")).toBeNull();
  });

  it("collects resumes and starts after a crash", () => {
    const found = resumeEvidence([
      event({ agent: "run", event: "RESUME", jobKey: "A", step: "guard", data: { skippedDone: 2 } }),
      event({ agent: "run", event: "RESUME" }),
      event({ agent: "run", event: "START", data: { afterCrash: true } }),
      event({ agent: "run", event: "START", data: { afterCrash: false } }),
      event({ event: "RESUME" }),
    ]);
    expect(found).toHaveLength(3);
    expect(found[0]).toMatchObject({ jobKey: "A", step: "guard", skippedDone: 2, afterCrash: false });
    expect(found[1]).toMatchObject({ jobKey: null, step: null, skippedDone: null });
    expect(found[2]).toMatchObject({ afterCrash: true });
  });

  it("reads run bounds", () => {
    const start = event({ agent: "run", event: "START", ts: "2026-12-20T10:00:00.000Z" });
    const end = event({ agent: "run", event: "END", ts: "2026-12-20T11:00:00.000Z", reason: "signal" });
    const restart = event({ agent: "run", event: "START", ts: "2026-12-20T12:00:00.000Z" });
    expect(runBounds([start, end])).toEqual({
      startedAt: start.ts,
      endedAt: end.ts,
      stoppedBecause: "signal",
    });
    expect(runBounds([start, end, restart])).toEqual({ startedAt: start.ts, endedAt: null, stoppedBecause: null });
    const bareEnd = event({ agent: "run", event: "END", ts: "2026-12-20T11:00:00.000Z" });
    expect(runBounds([bareEnd])).toMatchObject({ startedAt: null, endedAt: bareEnd.ts, stoppedBecause: null });
    expect(runBounds([])).toEqual({ startedAt: null, endedAt: null, stoppedBecause: null });
  });
});

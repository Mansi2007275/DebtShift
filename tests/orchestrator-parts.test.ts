import { describe, expect, it } from "vitest";
import { StopRequestedError, UsageLimitError } from "../src/errors.js";
import { claimNext, claimOrThrow } from "../src/orchestrator/claims.js";
import { Budget } from "../src/orchestrator/budget.js";
import { BREAKER_OPEN_MS, CircuitBreakers } from "../src/orchestrator/breaker.js";
import { startHeartbeat, type HeartbeatTimers } from "../src/orchestrator/heartbeat.js";
import { withUsageLimitPause } from "../src/orchestrator/pause.js";
import { makeNightPlan } from "../src/orchestrator/plan.js";
import { watchForStop } from "../src/orchestrator/stop.js";
import { gapRemainingMs, mayTakeNewJob, refillDue } from "../src/orchestrator/timebox.js";
import { sleepUnlessStopped } from "../src/orchestrator/wait.js";
import type { LogInput } from "../src/logging/logger.js";
import { fakeStop, job, openRun, T0 } from "./pipeline-helpers.js";
import { tempDir } from "./helpers.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventEmitter } from "node:events";

const now = () => T0;

describe("claims", () => {
  it("gives each planned job once, in order, and cannot claim it twice", () => {
    const { store } = openRun();
    store.add([job("A"), job("B")]);
    store.meta.plan = ["A", "B"];
    const first = claimNext(store, now);
    expect(first).toMatchObject({ resumed: false, job: { key: "A", state: "CLAIMED" } });
    expect(() => claimOrThrow(store, "A", now)).toThrow(/CLAIMED cannot go to CLAIMED/);
    // A is still unfinished, so a restart gets A back, not B.
    expect(claimNext(store, now)).toMatchObject({ resumed: true, job: { key: "A" } });
    if (first !== undefined) first.job.state = "SKIPPED";
    expect(claimNext(store, now)).toMatchObject({ resumed: false, job: { key: "B" } });
    expect(() => claimOrThrow(store, "nope", now)).toThrow(/no job nope/);
  });

  it("saves the claim before anything else happens", () => {
    const { store, dir } = openRun();
    store.add([job("A")]);
    store.meta.plan = ["A"];
    claimNext(store, now);
    expect(openRun(dir).store.get("A")?.state).toBe("CLAIMED");
  });

  it("returns nothing when the plan is used up", () => {
    const { store } = openRun();
    expect(claimNext(store, now)).toBeUndefined();
  });
});

describe("makeNightPlan", () => {
  it("keeps Scout's order and holds back a second job on the same file", () => {
    const done = job("D");
    done.state = "SKIPPED";
    const plan = makeNightPlan([job("A", "x.js"), job("B", "x.js"), job("C", "y.js"), done]);
    expect(plan.order).toEqual(["A", "C"]);
    expect(plan.deferred).toEqual([{ key: "B", reason: "another job already works on x.js tonight" }]);
  });
});

describe("Budget", () => {
  const budget = () => {
    const { store } = openRun();
    return {
      store,
      budget: new Budget(store.meta, { maxModelUsd: 5, maxTirionMinutesTotal: 120 }, () => store.save()),
    };
  };

  it("stops at the limit, saves the count, and says it is an estimate", () => {
    const { store, budget: b } = budget();
    expect(b.exceeded()).toBeUndefined();
    b.addTirionMinutes(118);
    expect(b.exceeded()).toBeUndefined();
    b.addTirionMinutes(2);
    expect(b.exceeded()).toMatchObject({ budget: "tirion_minutes", used: 120, limit: 120 });
    b.addModelUsd(-3);
    b.addModelUsd(5.004);
    expect(b.exceeded()?.budget).toBe("tirion_minutes");
    expect(b.modelUsdIsEstimate).toBe(true);
    expect(store.meta.budget.modelUsd).toBeCloseTo(5.004);
  });

  it("reports the dollar limit when minutes are fine", () => {
    const { budget: b } = budget();
    b.addModelUsd(5.001);
    expect(b.exceeded()).toMatchObject({ budget: "model_usd", used: 5, limit: 5 });
  });
});

describe("CircuitBreakers", () => {
  it("opens after 3 failures in a row for 10 minutes, and closes again", () => {
    let clock = 1_000;
    const breakers = new CircuitBreakers(() => clock);
    expect(breakers.failure("github")).toBe(false);
    expect(breakers.failure("github")).toBe(false);
    breakers.success("github");
    expect(breakers.failure("github")).toBe(false);
    expect(breakers.failure("github")).toBe(false);
    expect(breakers.failure("github")).toBe(true);
    expect(breakers.isOpen("github")).toBe(true);
    expect(breakers.isOpen("sonarqube")).toBe(false);
    expect(breakers.open()).toEqual([{ service: "github", waitMs: BREAKER_OPEN_MS }]);
    clock += BREAKER_OPEN_MS - 1;
    expect(breakers.isOpen("github")).toBe(true);
    clock += 1;
    expect(breakers.isOpen("github")).toBe(false);
    expect(breakers.open()).toEqual([]);
  });
});

describe("timebox", () => {
  const base = { startedAt: 0, timeBoxHours: 7, stopNewJobsBeforeEndMinutes: 15 };
  const hour = 3_600_000;
  it("stops new jobs 15 minutes before the end, and at the end", () => {
    expect(mayTakeNewJob({ ...base, now: 6 * hour })).toEqual({ ok: true });
    expect(mayTakeNewJob({ ...base, now: 7 * hour - 15 * 60_000 })).toEqual({ ok: false, reason: "timebox_closing" });
    expect(mayTakeNewJob({ ...base, now: 7 * hour })).toEqual({ ok: false, reason: "timebox_over" });
  });
  it("keeps the gap between jobs and the refill rhythm", () => {
    expect(gapRemainingMs(undefined, 10, 5)).toBe(0);
    expect(gapRemainingMs(1_000, 10, 1_000 + 60_000)).toBe(540_000);
    expect(gapRemainingMs(1_000, 10, 1_000 + 700_000)).toBe(0);
    expect(refillDue(undefined, 20, 0)).toBe(true);
    expect(refillDue(0, 20, 19 * 60_000)).toBe(false);
    expect(refillDue(0, 20, 20 * 60_000)).toBe(true);
  });
});

describe("stop", () => {
  it("reacts to the STOP file and to signals", () => {
    const dir = tempDir();
    const proc = new EventEmitter() as unknown as NodeJS.Process;
    const watcher = watchForStop(dir, proc);
    expect(watcher.check()).toBeUndefined();
    writeFileSync(join(dir, "STOP"), "");
    expect(watcher.check()).toMatchObject({ source: "stop_file" });
    (proc as unknown as EventEmitter).emit("SIGTERM");
    expect(watcher.check()).toMatchObject({ source: "signal" });
    watcher.dispose();
    expect((proc as unknown as EventEmitter).listenerCount("SIGINT")).toBe(0);
  });

  it("ends a wait early", async () => {
    const stop = fakeStop();
    const waits: number[] = [];
    const sleep = (ms: number) => {
      waits.push(ms);
      if (waits.length === 2) stop.set(new StopRequestedError("signal"));
      return Promise.resolve();
    };
    expect(await sleepUnlessStopped(10_000, () => stop.check(), sleep, 1_000)).toMatchObject({ source: "signal" });
    expect(waits).toEqual([1_000, 1_000]);
    expect(await sleepUnlessStopped(0, () => undefined)).toBeUndefined();
  });
});

describe("heartbeat", () => {
  it("fires every N minutes until stopped", () => {
    const handlers: { run: () => void; ms: number }[] = [];
    let cleared = false;
    const timers: HeartbeatTimers = {
      setInterval: (run, ms) => handlers.push({ run, ms }) && handlers.length,
      clearInterval: () => void (cleared = true),
    };
    let beats = 0;
    const stop = startHeartbeat(5, () => void beats++, timers);
    expect(handlers[0]?.ms).toBe(300_000);
    handlers[0]?.run();
    handlers[0]?.run();
    stop();
    expect([beats, cleared]).toEqual([2, true]);
  });

  it("works with real timers", () => {
    const stop = startHeartbeat(60, () => undefined);
    expect(typeof stop).toBe("function");
    expect(() => stop()).not.toThrow();
  });
});

describe("withUsageLimitPause", () => {
  function setup() {
    const events: LogInput[] = [];
    const slept: number[] = [];
    let clock = 0;
    const stop = fakeStop();
    const paused = { ms: 0 };
    const deps = {
      log: (e: LogInput) => void events.push(e),
      stop: () => stop.check(),
      addPausedMs: (ms: number) => void (paused.ms += ms),
      now: () => clock,
      sleep: (ms: number) => {
        slept.push(ms);
        clock += ms;
        return Promise.resolve();
      },
    };
    return { deps, events, slept, stop, paused };
  }

  it("logs PAUSE, waits 15 minutes in slices, logs UNPAUSE and runs the same work again", async () => {
    const { deps, events, slept, paused } = setup();
    let calls = 0;
    const result = await withUsageLimitPause(deps, () => {
      if (++calls < 3) return Promise.reject(new UsageLimitError("tirion", "resets in 2h"));
      return Promise.resolve("done");
    });
    expect(result).toBe("done");
    expect(calls).toBe(3);
    expect(events.map((e) => e.event)).toEqual(["PAUSE", "UNPAUSE", "PAUSE", "UNPAUSE"]);
    expect(events[0]).toMatchObject({ reason: "usage_limit", data: { source: "tirion", retryInMinutes: 15 } });
    expect(slept.reduce((a, b) => a + b, 0)).toBe(2 * 15 * 60_000);
    expect(paused.ms).toBe(2 * 15 * 60_000);
  });

  it("passes other errors on at once, without a pause", async () => {
    const { deps, events } = setup();
    await expect(withUsageLimitPause(deps, () => Promise.reject(new Error("bug")))).rejects.toThrow("bug");
    expect(events).toEqual([]);
  });

  it("gives the stop request instead of waiting on", async () => {
    const { deps, events, stop, paused } = setup();
    stop.set(new StopRequestedError("stop_file"));
    const limited = () => Promise.reject(new UsageLimitError("claude", "x"));
    await expect(withUsageLimitPause(deps, limited)).rejects.toMatchObject({ code: "STOP_REQUESTED" });
    expect(events.map((e) => e.event)).toEqual(["PAUSE"]);
    expect(paused.ms).toBe(0);
  });
});

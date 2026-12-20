import { describe, expect, it } from "vitest";
import type { ScoutAgent, WorkerAgent } from "../src/agents/types.js";
import { stubScout, stubWorker } from "../src/agents/stubs.js";
import { ExternalServiceError, GuardBlockedError, StopRequestedError, UsageLimitError } from "../src/errors.js";
import type { SonarClient } from "../src/integrations/sonar.js";
import { CircuitBreakers } from "../src/orchestrator/breaker.js";
import { runNight, skipReasonOf, type NightDeps } from "../src/orchestrator/orchestrator.js";
import { advanceTo, skipJob, type Job } from "../src/pipeline/job.js";
import type { LogInput } from "../src/logging/logger.js";
import { fakeStop, fixture, issue, job, openRun, T0 } from "./pipeline-helpers.js";

const config = {
  night: { timeBoxHours: 7, gapMinutes: 10, stopNewJobsBeforeEndMinutes: 15, refillEveryMinutes: 20 },
  heartbeatMinutes: 5,
};

/** A clock that only moves when the code sleeps. */
function clock() {
  let ms = T0.getTime();
  const waits: number[] = [];
  return {
    now: () => new Date(ms),
    sleep: (wait: number) => {
      waits.push(wait);
      ms += wait;
      return Promise.resolve();
    },
    waits,
    advance: (wait: number) => void (ms += wait),
  };
}

const scoutOf = (...jobs: Job[]): ScoutAgent => ({ discover: () => Promise.resolve(jobs) });

/** Finishes each job as SKIPPED after running the given steps. */
const worker = (
  steps: Parameters<WorkerAgent["handle"]>[1]["runStep"] extends never ? never : string[] = ["claim", "worktree"],
): WorkerAgent => ({
  handle: async (j, context) => {
    advanceTo(j, "FIXING", context.now().toISOString());
    for (const step of steps) await context.runStep(j, step as "claim", () => Promise.resolve({ ok: true }));
    skipJob(j, "test_done", context.now().toISOString());
  },
});

function night(overrides: Partial<NightDeps> = {}, jobs: Job[] = [job("A"), job("B", "other.js")]) {
  const f = fixture();
  const time = clock();
  const deps: NightDeps = {
    config,
    store: f.store,
    durable: f.durable,
    scout: scoutOf(...jobs),
    worker: worker(),
    budget: f.budget,
    breaker: new CircuitBreakers(time.now().getTime.bind(time.now())),
    stop: fakeStop(),
    log: f.log,
    now: time.now,
    sleep: time.sleep,
    exitWhenIdle: true,
    ...overrides,
  };
  return { f, time, deps, run: () => runNight(deps) };
}

const decisions = (events: LogInput[]) =>
  events
    .filter((e) => e.event === "ORCH")
    .map((e) => `${typeof e.data?.["decision"] === "string" ? e.data["decision"] : ""}:${e.reason}`);

describe("runNight", () => {
  it("works through the queue one job at a time, with the gap in between", async () => {
    const n = night();
    expect(await n.run()).toBe("queue_empty");
    expect(n.f.store.all().map((j) => [j.key, j.state, j.skipReason])).toEqual([
      ["A", "SKIPPED", "test_done"],
      ["B", "SKIPPED", "test_done"],
    ]);
    expect(n.time.waits.reduce((a, b) => a + b, 0)).toBe(10 * 60_000);
    expect(n.f.store.meta).toMatchObject({ stoppedBecause: "queue_empty" });
    expect(decisions(n.f.events)).toEqual(["refill:scout", "wait:gap_between_jobs", "end:queue_empty"]);
  });

  it("holds back a second job on the same file", async () => {
    const n = night({}, [job("A", "x.js"), job("B", "x.js")]);
    await n.run();
    expect(n.f.store.get("B")?.state).toBe("QUEUED");
  });

  it("takes no new job when a budget is used up, and says which", async () => {
    const n = night();
    n.f.budget.addTirionMinutes(118);
    n.f.budget.addTirionMinutes(5);
    expect(await n.run()).toBe("budget_tirion_minutes");
    expect(n.f.events.find((e) => e.event === "ORCH" && e.reason === "budget_tirion_minutes")).toMatchObject({
      data: { decision: "skip_new_jobs", used: 123, limit: 120 },
    });
    expect(n.f.store.all()).toEqual([]);
  });

  it("stops taking jobs in the last 15 minutes", async () => {
    const n = night();
    n.time.advance(7 * 3_600_000 - 14 * 60_000);
    expect(await n.run()).toBe("timebox_closing");
  });

  it("stops on a STOP request before the next step, and leaves the job to be resumed", async () => {
    const stop = fakeStop();
    const n = night({
      stop,
      worker: {
        handle: async (j, c) => {
          advanceTo(j, "FIXING", c.now().toISOString());
          await c.runStep(j, "claim", () => Promise.resolve(1));
          stop.set(new StopRequestedError("stop_file"));
          await c.runStep(j, "worktree", () => Promise.resolve(2));
        },
      },
    });
    expect(await n.run()).toBe("stop_file");
    const a = n.f.store.get("A");
    expect(a?.state).toBe("FIXING");
    expect(a?.steps.map((s) => s.name)).toEqual(["claim"]);
    expect(n.f.store.get("B")?.state).toBe("QUEUED");
  });

  it("stops at once when asked before it starts", async () => {
    const n = night({ stop: fakeStop(new StopRequestedError("signal")) });
    expect(await n.run()).toBe("signal");
  });

  it("resumes an unfinished job first, logs RESUME with the step, and runs only what is left", async () => {
    const first = night();
    const crashed = first.f.store.add([job("A")])[0];
    if (crashed === undefined) throw new Error("no job");
    first.f.store.meta.plan = ["A"];
    crashed.state = "FIXING";
    await first.f.durable.runStep(crashed, "claim", () => Promise.resolve({ ok: true }));
    crashed.steps.push({ name: "worktree", round: 0, startedAt: T0.toISOString() });
    first.f.store.save();

    const ran: string[] = [];
    const second = night({
      store: first.f.store,
      durable: first.f.durable,
      worker: {
        handle: async (j, c) => {
          for (const step of ["claim", "worktree"] as const)
            await c.runStep(j, step, () => Promise.resolve(ran.push(`${j.key}:${step}`)));
          skipJob(j, "test_done", c.now().toISOString());
        },
      },
    });
    await second.run();
    expect(ran.filter((r) => r.startsWith("A:"))).toEqual(["A:worktree"]);
    const resume = second.f.events.find((e) => e.event === "RESUME");
    expect(resume).toMatchObject({
      jobKey: "A",
      step: "worktree",
      stepIndex: 2,
      stepTotal: 12,
      data: { skippedDone: 0 },
    });
    expect(first.f.store.meta.resumes).toBe(1);
    expect(first.f.store.get("A")?.state).toBe("SKIPPED");
  });

  it("pauses on a usage limit, waits 15 minutes, and continues the same job without skipping it", async () => {
    let fail = 2;
    const n = night(
      {
        worker: {
          handle: async (j, c) => {
            advanceTo(j, "FIXING", c.now().toISOString());
            await c.runStep(j, "tirion_fix", () =>
              fail-- > 0 ? Promise.reject(new UsageLimitError("tirion", "x")) : Promise.resolve(1),
            );
            skipJob(j, "test_done", c.now().toISOString());
          },
        },
      },
      [job("A")],
    );
    await n.run();
    const events = n.f.events.map((e) => e.event);
    expect(events.filter((e) => e === "PAUSE")).toHaveLength(2);
    expect(events.filter((e) => e === "UNPAUSE")).toHaveLength(2);
    expect(n.f.events.find((e) => e.event === "PAUSE")).toMatchObject({ reason: "usage_limit" });
    expect(n.f.store.get("A")).toMatchObject({ skipReason: "test_done", attempts: 0 });
    expect(n.f.store.meta.budget.pausedMs).toBe(2 * 15 * 60_000);
    expect(n.f.events.some((e) => e.event === "SKIP")).toBe(false);
  });

  it("skips only the job that failed, and keeps going", async () => {
    const n = night({
      worker: {
        handle: async (j, c) => {
          if (j.key === "A") throw new GuardBlockedError("max_files", "too many");
          skipJob(j, "test_done", c.now().toISOString());
          await Promise.resolve();
        },
      },
    });
    await n.run();
    expect(n.f.store.get("A")).toMatchObject({ state: "SKIPPED", skipReason: "guard:max_files" });
    expect(n.f.store.get("B")?.skipReason).toBe("test_done");
    expect(n.f.events.find((e) => e.event === "SKIP")).toMatchObject({ jobKey: "A", reason: "guard:max_files" });
  });

  it("skips a job that a worker left unfinished", async () => {
    const n = night({ worker: { handle: () => Promise.resolve() } }, [job("A")]);
    await n.run();
    expect(n.f.store.get("A")?.skipReason).toBe("worker_left_job_unfinished");
  });

  it("opens a breaker after 3 service failures in a row and waits before the next job", async () => {
    const time = clock();
    const breaker = new CircuitBreakers(() => time.now().getTime());
    const n = night(
      {
        breaker,
        now: time.now,
        sleep: time.sleep,
        worker: { handle: () => Promise.reject(new ExternalServiceError("github", "HTTP 500")) },
      },
      [job("A", "a.js"), job("B", "b.js"), job("C", "c.js"), job("D", "d.js")],
    );
    await n.run();
    const all = decisions(n.f.events);
    expect(all).toContain("breaker_open:service_github");
    expect(all).toContain("wait:breaker_open_github");
    expect(n.f.store.all().every((j) => j.skipReason === "service_error:github")).toBe(true);
    expect(time.waits.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(10 * 60_000);
  });

  it("waits for the next refill when the queue is empty and the night goes on", async () => {
    const stop = fakeStop();
    let discovered = 0;
    const n = night({
      stop,
      exitWhenIdle: false,
      scout: {
        discover: () => {
          if (++discovered === 3) stop.set(new StopRequestedError("signal"));
          return Promise.resolve([]);
        },
      },
    });
    expect(await n.run()).toBe("signal");
    expect(discovered).toBe(3);
    expect(decisions(n.f.events)).toContain("idle:queue_empty");
  });

  it("skips dep: jobs instead of running them", async () => {
    const depJob = job("dep:x:package.json:left-pad");
    const n = night({}, [depJob]);
    await n.run();
    expect(n.f.store.get(depJob.key)).toMatchObject({ state: "SKIPPED", skipReason: "dep_jobs_disabled" });
    expect(n.f.events.find((e) => e.event === "SKIP")).toMatchObject({
      jobKey: depJob.key,
      reason: "dep_jobs_disabled",
    });
  });

  it("writes a heartbeat with what is running", async () => {
    const handlers: (() => void)[] = [];
    const n = night({ timers: { setInterval: (run) => handlers.push(run), clearInterval: () => undefined } }, [
      job("A"),
    ]);
    const done = n.run();
    handlers[0]?.();
    await done;
    expect(n.f.events.find((e) => e.event === "HEARTBEAT")?.data).toMatchObject({ state: "idle", modelUsd: 0 });
  });
});

describe("skipReasonOf", () => {
  it.each([
    [new GuardBlockedError("x", "y"), "guard:x"],
    [new ExternalServiceError("git", "y"), "service_error:git"],
    [new StopRequestedError("signal"), "error:stop_requested"],
    [new Error("z"), "unexpected_error"],
  ])("%s", (error, reason) => expect(skipReasonOf(error)).toBe(reason));
});

describe("stub agents", () => {
  it("take real issues without scoring them, and never report a job as ready", async () => {
    const issues = [issue("A"), { ...issue("B"), filePath: undefined }, issue("C"), issue("D")];
    const sonar = {
      searchIssues: (options: { types?: string[] }) => Promise.resolve(options.types ? issues : []),
    } as unknown as SonarClient;
    const found = await stubScout(sonar, "t", 2, () => T0).discover();
    expect(found.map((j) => j.key)).toEqual(["A", "C"]);
    expect(found[0]?.risk.reasons[0]).toMatch(/not scored/);

    const f = fixture();
    const [j] = f.store.add(found);
    if (j === undefined) throw new Error("no job");
    j.state = "CLAIMED";
    await stubWorker(0).handle(j, {
      runStep: (j, s, fn) => f.durable.runStep(j, s, fn),
      now: () => T0,
      log: f.log,
      breaker: new CircuitBreakers(),
      budget: f.budget,
      store: f.store,
    });
    expect(j).toMatchObject({ state: "SKIPPED", skipReason: "stub_agents_no_real_work", lastStep: "finalize" });
    expect(j.steps.map((s) => s.name)).toHaveLength(11);
    expect(openRun().resumed).toBe(false);
  });
});

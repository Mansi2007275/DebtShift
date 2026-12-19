import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { createDurableRun, stepPosition, type StepEvent } from "../src/omega/durable.js";
import { ExternalServiceError, UsageLimitError } from "../src/errors.js";
import { JobStore } from "../src/pipeline/store.js";
import { fixture, job, openRun, T0 } from "./pipeline-helpers.js";

describe("runStep", { timeout: 60_000 }, () => {
  it("runs a step once and returns the stored result when asked again", async () => {
    const f = fixture();
    const [j] = f.store.add([job("A")]);
    if (j === undefined) throw new Error("no job");
    let calls = 0;
    const work = () => Promise.resolve({ n: ++calls });
    expect(await f.durable.runStep(j, "claim", work)).toEqual({ n: 1 });
    expect(await f.durable.runStep(j, "claim", work)).toEqual({ n: 1 });
    expect(calls).toBe(1);
    expect(j.steps[0]).toMatchObject({ name: "claim", outcome: "ok", result: { n: 1 } });
    expect(j.lastStep).toBe("claim");
  });

  it("saves each step to disk before the next one", async () => {
    const f = fixture();
    const [j] = f.store.add([job("A")]);
    if (j === undefined) throw new Error("no job");
    await f.durable.runStep(j, "claim", () => Promise.resolve(1));
    const onDisk = JobStore.read(f.dir)?.jobs[0];
    expect(onDisk?.steps).toHaveLength(1);
    expect(onDisk?.steps[0]?.outcome).toBe("ok");
  });

  it("rethrows the very same error, marks the step failed, and runs it again on the next call", async () => {
    const f = fixture();
    const [j] = f.store.add([job("A")]);
    if (j === undefined) throw new Error("no job");
    const limit = new UsageLimitError("claude", "resets in 2h");
    await expect(f.durable.runStep(j, "tirion_fix", () => Promise.reject(limit))).rejects.toBe(limit);
    expect(j.steps[0]).toMatchObject({ outcome: "failed", error: "usage_limit from claude: resets in 2h" });
    await expect(f.durable.runStep(j, "tirion_fix", () => Promise.resolve("fixed"))).resolves.toBe("fixed");
    expect(j.steps.map((s) => s.outcome)).toEqual(["failed", "ok"]);
    const other = new ExternalServiceError("git", "no");
    await expect(f.durable.runStep(j, "guard", () => Promise.reject(other))).rejects.toBe(other);
    await expect(f.durable.runStep(j, "guard", () => Promise.reject(new Error("bug")))).rejects.toThrow("bug");
    expect(j.steps.at(-1)?.error).toBe("unexpected error");
  });

  it("starts every step again in a new retry round", async () => {
    const f = fixture();
    const [j] = f.store.add([job("A")]);
    if (j === undefined) throw new Error("no job");
    let calls = 0;
    await f.durable.runStep(j, "test", () => Promise.resolve(++calls));
    j.attempts = 1;
    await expect(f.durable.runStep(j, "test", () => Promise.resolve(++calls))).resolves.toBe(2);
  });

  it("reports start, skip, done and failure", async () => {
    const events: StepEvent[] = [];
    const { store, journalPath } = openRun();
    const durable = createDurableRun({ store, journalPath, now: () => T0, onEvent: (e) => events.push(e) });
    const [j] = store.add([job("A")]);
    if (j === undefined) throw new Error("no job");
    await durable.runStep(j, "claim", () => Promise.resolve(1));
    await durable.runStep(j, "claim", () => Promise.resolve(1));
    await durable.runStep(j, "guard", () => Promise.reject(new Error("x"))).catch(() => undefined);
    expect(events.map((e) => `${e.step}:${e.kind}`)).toEqual([
      "claim:start",
      "claim:done",
      "claim:skipped",
      "guard:start",
      "guard:failed",
    ]);
    expect(stepPosition("tirion_fix")).toEqual({ stepIndex: 3, stepTotal: 12 });
  });

  it("after a SIGKILL inside a step: finished steps stay finished, and the killed one runs again", async () => {
    const f = fixture();
    const script = fileURLToPath(new URL("./fixtures/crash-child.ts", import.meta.url));
    const child = spawn(process.execPath, ["--import", "tsx", script, f.dir], { stdio: "inherit" });
    for (let i = 0; i < 300 && child.exitCode === null && !existsSync(join(f.dir, "hanging")); i++) await sleep(100);
    expect(existsSync(join(f.dir, "hanging")), "the child reached the step").toBe(true);
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));

    // A new process: it reads the files that the dead one left.
    const { store, resumed } = openRun(f.dir);
    expect(resumed).toBe(true);
    const [recovered] = store.all();
    if (recovered === undefined) throw new Error("job lost");
    expect(recovered.steps.map((s) => [s.name, s.endedAt === undefined ? "open" : s.outcome])).toEqual([
      ["claim", "ok"],
      ["worktree", "open"],
    ]);
    const durable = createDurableRun({ store, journalPath: join(f.dir, "journal.json") });
    let claimRuns = 0;
    let worktreeRuns = 0;
    await durable.runStep(recovered, "claim", () => Promise.resolve({ done: ++claimRuns }));
    await durable.runStep(recovered, "worktree", () => Promise.resolve({ run: ++worktreeRuns }));
    expect(claimRuns).toBe(0);
    expect(worktreeRuns).toBe(1);
    expect(recovered.steps).toHaveLength(2);
    expect(recovered.steps[1]).toMatchObject({ outcome: "ok", result: { run: 1 } });
  });
});

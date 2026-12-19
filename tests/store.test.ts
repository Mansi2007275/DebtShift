import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { JobStore } from "../src/pipeline/store.js";
import { acquireRunLock } from "../src/orchestrator/lock.js";
import { job, openRun, T0 } from "./pipeline-helpers.js";
import { tempDir } from "./helpers.js";

const reopen = (dir: string, runId = "r-20261220", targetId = "t") =>
  JobStore.open({ dir, runId, targetId, now: T0.toISOString() });

describe("JobStore", () => {
  it("starts a run, saves it and reads it back", () => {
    const { store, dir, resumed } = openRun();
    expect(resumed).toBe(false);
    expect(store.add([job("A"), job("B")])).toHaveLength(2);
    store.meta.plan = ["A"];
    store.save();
    const again = reopen(dir);
    expect(again.resumed).toBe(true);
    expect(again.store.all().map((j) => j.key)).toEqual(["A", "B"]);
    expect(again.store.meta.plan).toEqual(["A"]);
    expect(JobStore.read(dir)?.jobs).toHaveLength(2);
  });

  it("never adds a key twice, whatever state it is in", () => {
    const { store } = openRun();
    const a = job("A");
    store.add([a]);
    a.state = "SKIPPED";
    expect(store.add([job("A")])).toHaveLength(0);
    expect(store.finishedCount()).toBe(1);
  });

  it("leaves no temporary file behind", () => {
    const { store, dir } = openRun();
    store.add([job("A")]);
    expect(() => readFileSync(join(dir, "run.json.tmp"))).toThrow();
  });

  it.each([["{broken"], ['{"runId":"r-20261220"}']])("refuses a damaged run file without touching it: %s", (text) => {
    const dir = tempDir();
    writeFileSync(join(dir, "run.json"), text);
    expect(() => reopen(dir)).toThrow(/run file/);
    expect(readFileSync(join(dir, "run.json"), "utf8")).toBe(text);
    expect(JobStore.read(dir)).toBeUndefined();
  });

  it("refuses another run's file, and reads nothing from an empty folder", () => {
    const { dir } = openRun();
    expect(() => reopen(dir, "r-20261221")).toThrow(/another run/);
    expect(() => reopen(dir, "r-20261220", "other")).toThrow(/another run/);
    expect(JobStore.read(tempDir())).toBeUndefined();
  });
});

describe("acquireRunLock", () => {
  it("allows one live process, and takes over from a dead one", () => {
    const path = join(tempDir(), "state", "night.lock");
    const first = acquireRunLock(path, process.pid);
    expect(first.tookOverFromCrash).toBe(false);
    expect(() => acquireRunLock(path, process.pid + 1)).toThrow(/already working/);
    first.release();
    writeFileSync(path, "2147483000");
    const second = acquireRunLock(path);
    expect(second.tookOverFromCrash).toBe(true);
    second.release();
    expect(() => readFileSync(path)).toThrow();
  });
});

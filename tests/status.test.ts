import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runStatus } from "../src/commands/status.js";
import { JobStore } from "../src/pipeline/store.js";
import { job, openRun, T0 } from "./pipeline-helpers.js";
import { tempDir } from "./helpers.js";

describe("runStatus", () => {
  it("picks the lexicographically newest run directory, not the last one created", () => {
    const dir = tempDir();
    const stateDir = join(dir, "state");
    mkdirSync(stateDir, { recursive: true });
    // Created in this order so a naive "last created" pick would be wrong: r-20261201 is created after
    // r-20261231, but r-20261231 is still the lexicographically (and chronologically) newest run.
    openRun(join(stateDir, "r-20261231"), "r-20261231");
    openRun(join(stateDir, "r-20261201"), "r-20261201");

    const lines: string[] = [];
    expect(runStatus({ rootDir: dir, out: (t) => lines.push(t) })).toBe(0);
    expect(lines[0]).toContain("run r-20261231");
  });

  it("shows 'still running or killed' when the run never set stoppedBecause, and an empty skip reason as blank", () => {
    const dir = tempDir();
    const stateDir = join(dir, "state");
    mkdirSync(stateDir, { recursive: true });
    const { store } = JobStore.open({ dir: join(stateDir, "r-20261220"), runId: "r-20261220", targetId: "t", now: T0.toISOString() });
    store.add([job("K1")]);

    const lines: string[] = [];
    expect(runStatus({ rootDir: dir, out: (t) => lines.push(t) })).toBe(0);
    expect(lines[0]).toContain("still running or killed");
    const jobLine = lines.find((l) => l.startsWith("K1"));
    expect(jobLine).toMatch(/^K1\s+QUEUED\s+-\s+0\s*$/);
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { runNightCommand, runDateOf } from "../src/commands/night.js";
import { runStatus } from "../src/commands/status.js";
import { projectConfig, writeProject } from "./helpers.js";

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const KEY = "Mansi2007275_software-discovery-tool";
const issue = {
  key: "I1",
  rule: "javascript:S7773",
  severity: "MINOR",
  type: "CODE_SMELL",
  component: `${KEY}:backend/index.js`,
  line: 239,
  message: "Prefer Number.parseInt",
  effort: "2min",
  status: "OPEN",
};

function project() {
  const config = projectConfig();
  config["night"] = { gapMinutes: 0 };
  server.use(
    http.get("https://sonarcloud.io/api/issues/search", () => HttpResponse.json({ total: 1, issues: [issue] })),
    http.get("https://sonarcloud.io/api/measures/component", () =>
      HttpResponse.json({ component: { measures: [] } }),
    ),
  );
  return writeProject(config);
}

describe("night and status", { timeout: 30_000 }, () => {
  it("names the run after the local date", () => {
    expect(runDateOf(new Date(2026, 11, 5))).toEqual({ runDate: "2026-12-05", runId: "r-20261205" });
  });

  it("runs the stub crew over a real issue, writes the logs, and a second start finds nothing left to do", async () => {
    const rootDir = project();
    const out: string[] = [];
    const options = { stub: true, stubLimit: 1, stubStepSeconds: 0, exitWhenIdle: true };
    expect(await runNightCommand(options, { rootDir, out: (t) => out.push(t) })).toBe(0);
    expect(out[0]).toMatch(/^night r-\d{8} ended: queue_empty; 1 of 1 jobs finished$/);

    const { runId } = runDateOf(new Date());
    const events = readFileSync(join(rootDir, "runs", runDateOf(new Date()).runDate, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { event: string; step?: string; jobKey?: string });
    const steps = events.filter((e) => e.event === "STEP").map((e) => e.step);
    expect(steps).toEqual([
      "claim",
      "worktree",
      "tirion_fix",
      "guard",
      "test",
      "verify_issue",
      "commit",
      "push",
      "open_draft_pr",
      "gate_wait",
      "finalize",
    ]);
    expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(["START", "ORCH", "END"]));

    await runNightCommand(options, { rootDir, out: (t) => out.push(t) });
    expect(out[1]).toContain("1 of 1 jobs finished");
    expect(readFileSync(join(rootDir, "runs", runDateOf(new Date()).runDate, "events.jsonl"), "utf8")).toContain(
      '"resumed":true',
    );

    const lines: string[] = [];
    expect(runStatus({ rootDir, out: (t) => lines.push(t) })).toBe(0);
    expect(lines[0]).toContain(`run ${runId} on software-discovery-tool`);
    expect(lines[0]).toContain("ended: queue_empty");
    expect(lines.at(-1)).toMatch(/I1\s+SKIPPED\s+finalize\s+0\s+stub_agents_no_real_work/);
  });

  it("refuses a second process while one is working", async () => {
    const rootDir = project();
    const { acquireRunLock } = await import("../src/orchestrator/lock.js");
    const lock = acquireRunLock(join(rootDir, "state", "night.lock"), process.ppid);
    await expect(runNightCommand({ stub: true, exitWhenIdle: true }, { rootDir, out: () => undefined })).rejects.toThrow(
      /already working/,
    );
    lock.release();
  });

  it("refuses a target that is unknown", async () => {
    await expect(runNightCommand({ stub: true, target: "nope" }, { rootDir: project(), out: () => undefined })).rejects.toThrow(
      /no target with id nope/,
    );
  });

  it("says so when there is no run yet", () => {
    const lines: string[] = [];
    expect(runStatus({ rootDir: writeProject(projectConfig()), out: (t) => lines.push(t) })).toBe(0);
    expect(lines).toEqual(["no run yet. Start one with: npm run night"]);
  });
});

// Prompt 09: crash-safety proof. One real issue through the real Fixer and Babysitter (tests/fixtures/
// crash-pipeline-child.ts), killed with SIGKILL at a known point, then resumed in a fresh process.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { JobStore } from "../../src/pipeline/store.js";
import { commitMessages, setupWorld, type World } from "./world.js";

const SCRIPT = fileURLToPath(new URL("../fixtures/crash-pipeline-child.ts", import.meta.url));
const BRANCH = "debtshift/K1";

function spawnChild(world: World, env: Record<string, string>): ChildProcess {
  return spawn(process.execPath, ["--import", "tsx", SCRIPT], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      CRASH_ROOT: world.root,
      CRASH_REMOTE: world.remote,
      CRASH_STATE_DIR: world.stateDir,
      CRASH_GITHUB_STATE: world.githubState,
      ...env,
    },
  });
}

function collectStdout(child: ChildProcess): { lines: string[] } {
  const box = { lines: [] as string[] };
  let buffer = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    const parts = buffer.split("\n");
    buffer = parts.pop() ?? "";
    box.lines.push(...parts);
  });
  return box;
}

/** Collects a child's stderr as it is produced, so it can be printed if the child exits non-zero. */
function collectStderr(child: ChildProcess): { text: string } {
  const box = { text: "" };
  child.stderr?.on("data", (chunk: Buffer) => {
    box.text += chunk.toString();
  });
  return box;
}

/** Asserts a clean exit, printing the child's collected stderr first when it did not exit 0. */
function expectCleanExit(child: ChildProcess, stderr: { text: string }): void {
  if (child.exitCode !== 0) {
    console.error(`child exited ${String(child.exitCode)} (signal ${String(child.signalCode)}); stderr:\n${stderr.text}`);
  }
  expect(child.exitCode).toBe(0);
}

async function waitForHangingMarker(world: World, child: ChildProcess): Promise<void> {
  const markerPath = join(world.root, "hanging");
  for (let i = 0; i < 300 && child.exitCode === null && !existsSync(markerPath); i++) await sleep(100);
  expect(existsSync(markerPath), "the child reached the signalled step").toBe(true);
}

function killAndWait(child: ChildProcess): Promise<void> {
  child.kill("SIGKILL");
  return new Promise<void>((resolve) => child.once("exit", () => resolve()));
}

async function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
}

const job = (world: World) => {
  const run = JobStore.read(world.stateDir);
  const found = run?.jobs.find((j) => j.key === "K1");
  if (found === undefined) throw new Error("job lost");
  return found;
};

describe("crash-safety: the real Fixer and Babysitter", { timeout: 60_000 }, () => {
  it("kill during tirion_fix: job resumes at tirion_fix with a clean worktree", async () => {
    const world = setupWorld();
    const first = spawnChild(world, { CRASH_HANG_DURING_TIRION: "1" });
    await waitForHangingMarker(world, first);
    await killAndWait(first);
    rmSync(join(world.root, "hanging"), { force: true });

    const second = spawnChild(world, { CRASH_GATE_READY: "1" });
    const out = collectStdout(second);
    const secondErr = collectStderr(second);
    await waitForExit(second);
    expectCleanExit(second, secondErr);
    expect(out.lines.some((l) => l.startsWith("RESUME job=K1 from step tirion_fix"))).toBe(true);

    const recovered = job(world);
    expect(recovered.steps.filter((s) => s.name === "tirion_fix")).toHaveLength(1);
    expect(recovered.steps.find((s) => s.name === "tirion_fix")?.outcome).toBe("ok");
    expect(recovered.state).toBe("READY_FOR_HUMAN");
    // The worktree was reset before the retry: the dirty, uncommitted line from the killed attempt never landed.
    const finalContent = readFileSync(join(world.root, "workspace", "targets", "tool", "wt", "K1", "a.js"), "utf8");
    expect(finalContent).not.toContain("DIRTY-UNCOMMITTED");
  });

  it("kill right after push: no second commit, no second push", async () => {
    const world = setupWorld();
    const first = spawnChild(world, { CRASH_SIGNAL_STEP: "open_draft_pr", CRASH_HANG_AFTER_SIGNAL: "1" });
    await waitForHangingMarker(world, first);
    await killAndWait(first);
    rmSync(join(world.root, "hanging"), { force: true });

    const second = spawnChild(world, { CRASH_GATE_READY: "1" });
    const secondErr = collectStderr(second);
    await waitForExit(second);
    expectCleanExit(second, secondErr);

    const messages = commitMessages(world.remote, BRANCH).filter((m) => m.includes("[debtshift"));
    expect(messages).toHaveLength(1);
    const recovered = job(world);
    expect(recovered.steps.filter((s) => s.name === "push")).toHaveLength(1);
    expect(recovered.steps.filter((s) => s.name === "commit")).toHaveLength(1);
  });

  it("kill right after open_draft_pr: no second PR, the existing PR number is reused", async () => {
    const world = setupWorld();
    const first = spawnChild(world, { CRASH_SIGNAL_STEP: "gate_wait", CRASH_HANG_AFTER_SIGNAL: "1" });
    await waitForHangingMarker(world, first);
    await killAndWait(first);
    const pullsAfterCrash = (JSON.parse(readFileSync(world.githubState, "utf8")) as { pulls: unknown[] }).pulls;
    expect(pullsAfterCrash).toHaveLength(1);
    rmSync(join(world.root, "hanging"), { force: true });

    const second = spawnChild(world, { CRASH_GATE_READY: "1" });
    const secondErr = collectStderr(second);
    await waitForExit(second);
    expectCleanExit(second, secondErr);

    const pullsAfterResume = (JSON.parse(readFileSync(world.githubState, "utf8")) as { pulls: unknown[] }).pulls;
    expect(pullsAfterResume).toHaveLength(1);
    const recovered = job(world);
    expect(recovered.prNumber).toBe(1);
    expect(recovered.steps.filter((s) => s.name === "open_draft_pr")).toHaveLength(1);
  });

  it("kill during gate_wait: waiting resumes, attempts unchanged", async () => {
    const world = setupWorld();
    const first = spawnChild(world, { CRASH_SIGNAL_STEP: "gate_wait", CRASH_GATE_READY: "0" });
    await waitForHangingMarker(world, first);
    await sleep(300); // a few poll cycles, so the kill really lands mid-wait
    await killAndWait(first);

    const midCrash = job(world);
    expect(midCrash.state).toBe("GATE_WAIT");
    expect(midCrash.attempts).toBe(0);
    rmSync(join(world.root, "hanging"), { force: true });

    const second = spawnChild(world, { CRASH_GATE_READY: "1" });
    const out = collectStdout(second);
    const secondErr = collectStderr(second);
    await waitForExit(second);
    expectCleanExit(second, secondErr);
    expect(out.lines.some((l) => l.startsWith("RESUME job=K1 from step gate_wait"))).toBe(true);

    const recovered = job(world);
    expect(recovered.attempts).toBe(0);
    expect(recovered.state).toBe("READY_FOR_HUMAN");
    expect(recovered.steps.filter((s) => s.name === "gate_wait")).toHaveLength(1);

    // Finished jobs are never repeated: a third, uninterrupted run does no new work on this job.
    const third = spawnChild(world, { CRASH_GATE_READY: "1" });
    const thirdOut = collectStdout(third);
    const thirdErr = collectStderr(third);
    await waitForExit(third);
    expectCleanExit(third, thirdErr);
    expect(thirdOut.lines).toContain("DONE state=READY_FOR_HUMAN");
    const unchanged = job(world);
    expect(unchanged.steps).toHaveLength(recovered.steps.length);
  });
});

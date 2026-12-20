import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isInside } from "../src/guards/paths.js";
import type { ProcessRequest, ProcessResult } from "../src/integrations/process.js";
import { createTirion } from "../src/integrations/tirion.js";
import { fastRetry, tempDir } from "./helpers.js";

const json = (extra: object = {}) =>
  JSON.stringify({
    schema_version: 1,
    session_id: "sess_1",
    outcome: { status: "completed" },
    exit_code: 0,
    exit_classification: "success",
    final_text: " Changed one call. \n",
    effective_model: "claude-sonnet-5-5",
    tools: { calls: 2 },
    ...extra,
  });

function setup(...results: Partial<ProcessResult>[]) {
  const root = tempDir();
  const worktree = join(root, "K1");
  mkdirSync(worktree);
  const started: ProcessRequest[] = [];
  const tirion = createTirion({
    profile: "claude-plan",
    model: "claude-sonnet-5-5",
    allowedRoot: root,
    retry: fastRetry().deps,
    run: (request) => {
      const result = results[Math.min(started.length, results.length - 1)];
      started.push(request);
      return Promise.resolve({ exitCode: 0, stdout: "", stderr: "", timedOut: false, durationMs: 9, ...result });
    },
  });
  const run = (folder = worktree) => tirion({ worktree: folder, prompt: "fix it", timeoutMinutes: 12 });
  return { run, started, worktree, root };
}

describe("createTirion", () => {
  it("uses the configured profile and model, and our timeout is the longer one", async () => {
    const { run, started, worktree } = setup({ stdout: json() });
    await expect(run()).resolves.toEqual({
      ok: true,
      exitCode: 0,
      summary: "Changed one call.",
      durationMs: 9,
      timedOut: false,
      model: "claude-sonnet-5-5",
      sessionId: "sess_1",
      failure: "",
      stderrTail: "",
    });
    const [request] = started;
    const value = (flag: string) => request?.args[request.args.indexOf(flag) + 1];
    expect(value("--build-provider-profile")).toBe("claude-plan");
    expect(value("--build-base-model")).toBe("claude-sonnet-5-5");
    expect(value("--cd")).toBe(worktree);
    expect(value("--timeout")).toBe("720");
    expect(request).toMatchObject({ command: "tirion", cwd: worktree, stdin: "fix it", timeoutMs: 750_000 });
  });

  it("never passes the crew's secrets on", async () => {
    const names = ["GITHUB_TOKEN", "SONAR_TOKEN", "DISCORD_WEBHOOK_URL"];
    const before = names.map((name) => process.env[name]);
    for (const name of names) process.env[name] = "parent-secret";
    try {
      const { run, started } = setup({ stdout: json() });
      await run();
      expect(JSON.stringify(started)).not.toContain("parent-secret");
      for (const name of names) expect(Object.keys(started[0]?.env ?? {})).not.toContain(name);
    } finally {
      names.forEach((name, i) => {
        const value = before[i];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      });
    }
  });

  it("refuses every folder that is not inside the worktrees folder", async () => {
    const { run, started, root } = setup({ stdout: json() });
    const outside = tempDir();
    symlinkSync(outside, join(root, "link"), "junction");
    for (const folder of [root, outside, join(root, "link"), join(root, "missing")]) {
      await expect(run(folder)).rejects.toMatchObject({ rule: "tirion_worktree_only" });
    }
    expect(started).toHaveLength(0);
  });

  it.each([
    ["we killed it", { exitCode: null, timedOut: true }, true],
    ["it stopped itself", { exitCode: 143, stdout: json({ exit_classification: "terminated" }) }, true],
    ["it failed", { exitCode: 1, stdout: json({ exit_classification: "permission_fail", error: "no" }) }, false],
    ["it wrote no result", { exitCode: 0, stdout: "" }, false],
  ])("is not ok when %s", async (_, result, timedOut) => {
    const run = await setup(result).run();
    expect(run).toMatchObject({ ok: false, timedOut });
    expect(run.failure).not.toBe("");
  });

  it("reports a usage limit at once, but not a short wait that Tirion handled", async () => {
    const limited = setup({ exitCode: 1, stderr: "error: quota exhausted; resets in 2h" });
    await expect(limited.run()).rejects.toMatchObject({ code: "USAGE_LIMIT", source: "tirion" });
    expect(limited.started).toHaveLength(1);
    const waited = setup({ exitCode: 1, stderr: "provider retry 1 · rate limited · retrying in 2s\nerror: other" });
    await expect(waited.run()).resolves.toMatchObject({ ok: false });
  });

  it("repeats a lost connection only when no tool ran", async () => {
    const lost = (calls: number) => ({
      exitCode: 75,
      stdout: json({ exit_classification: "connection_lost", tools: { calls } }),
    });
    const clean = setup(lost(0), { stdout: json() });
    await expect(clean.run()).resolves.toMatchObject({ ok: true });
    expect(clean.started).toHaveLength(2);
    const dirty = setup(lost(1));
    await expect(dirty.run()).rejects.toThrow(/lost the connection/);
    expect(dirty.started).toHaveLength(1);
  });
});

describe("isInside", () => {
  it("does not confuse a folder with a longer name", () => {
    const root = tempDir();
    mkdirSync(join(root, "wt"));
    mkdirSync(join(root, "wt-other"));
    mkdirSync(join(root, "wt", "a"));
    expect(isInside(join(root, "wt"), join(root, "wt", "a"))).toBe(true);
    expect(isInside(join(root, "wt"), join(root, "wt-other"))).toBe(false);
  });
});

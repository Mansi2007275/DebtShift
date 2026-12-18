import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { cliEnv, gitEnv, targetEnv } from "../src/integrations/child-env.js";
import { resolveTool, runProcess, type ProcessRequest } from "../src/integrations/process.js";
import { tempDir } from "./helpers.js";

const node = (code: string, extra: Partial<ProcessRequest> = {}) =>
  runProcess({
    command: process.execPath,
    args: ["-e", code],
    cwd: tempDir(),
    env: cliEnv(),
    timeoutMs: 15_000,
    ...extra,
  });

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("runProcess", () => {
  it("returns the exit code and both streams, and passes stdin", async () => {
    const code =
      "process.stdin.on('data',d=>process.stdout.write(d)).on('end',()=>{console.error('e');process.exitCode=3})";
    const result = await node(code, { stdin: "hello" });
    expect(result).toMatchObject({ exitCode: 3, stdout: "hello", timedOut: false });
    expect(result.stderr.trim()).toBe("e");
  });

  it("kills the whole process tree on timeout", async () => {
    const dir = tempDir();
    const code = `const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'ignore'});
      require('fs').writeFileSync('pid',String(c.pid));setInterval(()=>{},1000)`;
    const result = await node(code, { cwd: dir, timeoutMs: 3_000 });
    expect(result.timedOut).toBe(true);
    expect(existsSync(join(dir, "pid"))).toBe(true);
    const grandchild = Number(readFileSync(join(dir, "pid"), "utf8"));
    for (let i = 0; i < 30 && isAlive(grandchild); i++) await sleep(100);
    expect(isAlive(grandchild)).toBe(false);
  });

  it("fails instead of returning cut output", async () => {
    await expect(node("process.stdout.write('x'.repeat(5000))", { maxOutputBytes: 1000 })).rejects.toThrow(
      /larger than 1000 bytes/,
    );
  });

  it("reports a program that does not exist", async () => {
    await expect(node("", { command: "no-such-program-debtshift" })).rejects.toMatchObject({
      code: "EXTERNAL_SERVICE",
    });
  });

  it("does not pass the parent's secrets on", async () => {
    process.env["GITHUB_TOKEN"] = "parent-secret";
    try {
      const result = await node("console.log(JSON.stringify(process.env))");
      expect(result.stdout).not.toContain("parent-secret");
    } finally {
      delete process.env["GITHUB_TOKEN"];
    }
  });
});

describe("child environments", () => {
  const source = {
    Path: "p",
    APPDATA: "a",
    LOCALAPPDATA: "l",
    SONAR_TOKEN: "s",
    GITHUB_TOKEN: "g",
    DISCORD_WEBHOOK_URL: "d",
    ANTHROPIC_API_KEY: "k",
    OTHER: "o",
  };

  it("allow only known names", () => {
    expect(cliEnv(source)).toEqual({ PATH: "p", APPDATA: "a", LOCALAPPDATA: "l" });
    expect(gitEnv(source)).toEqual({ PATH: "p", GIT_TERMINAL_PROMPT: "0" });
  });

  it("drop secrets even when a target asks for them", () => {
    const env = targetEnv({ github_token: "g", NODE_OPTIONS: "x" }, source);
    expect(Object.keys(env).sort()).toEqual(["NODE_OPTIONS", "PATH", "npm_config_cache"]);
  });
});

describe("resolveTool", () => {
  it("finds node and npm without a shell", () => {
    expect(resolveTool("node")).toEqual({ command: process.execPath, prefix: [] });
    expect(resolveTool("npm").prefix[0]).toMatch(/npm-cli\.js$/);
    expect(() => resolveTool("pnpm")).toThrow(/not supported yet/);
  });
});

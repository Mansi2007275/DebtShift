import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GitClient } from "../src/integrations/git.js";
import { runProcess, type ProcessRequest, type RunProcess } from "../src/integrations/process.js";
import { fastRetry, tempDir } from "./helpers.js";

const TOKEN = "not-a-real-token";
const ME = ["-c", "user.name=me", "-c", "user.email=me@example.test", "-c", "commit.gpgsign=false"];
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", [...ME, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

interface SetupOptions {
  files?: Record<string, string>;
  dryRun?: boolean;
  wrap?: (run: RunProcess) => RunProcess;
}

/** A real local repo plays GitHub. */
function setup(options: SetupOptions = {}) {
  const root = tempDir();
  const seed = join(root, "seed");
  const remote = join(root, "remote.git");
  mkdirSync(seed);
  git(seed, "init", "-q", "-b", "master");
  const files = options.files ?? { "a.js": "one\ntwo\n", "b.js": "b\n", ".gitignore": "node_modules/\n" };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(seed, name), text);
  git(seed, "add", "-A");
  git(seed, "commit", "-q", "-m", "first");
  git(root, "clone", "-q", "--bare", seed, remote);

  const started: ProcessRequest[] = [];
  const recording: RunProcess = (request) => {
    started.push(request);
    return runProcess(request);
  };
  const retry = fastRetry();
  const create = () =>
    new GitClient({
      target: { id: "tool", owner: "me", repo: "tool", baseBranch: "master" },
      branchPrefix: "debtshift/",
      workspaceDir: join(root, "workspace"),
      token: TOKEN,
      dryRun: options.dryRun ?? false,
      run: options.wrap?.(recording) ?? recording,
      retry: retry.deps,
      remoteUrl: remote,
    });
  const base = join(root, "workspace", "targets", "tool", "base");
  return { client: create(), create, remote, base, root, started, retry };
}

const edit = (path: string) => writeFileSync(join(path, "a.js"), "one\nTWO\n");

describe("worktrees", { timeout: 60_000 }, () => {
  it("start on a crew branch at the newest base, and are reused", async () => {
    const { client, remote } = setup();
    const first = await client.createWorktree("K1");
    expect(first).toMatchObject({ branch: "debtshift/K1", reused: false });
    expect(await client.headSha(first.path)).toBe(git(remote, "rev-parse", "master"));
    expect(readFileSync(join(first.path, "a.js"), "utf8")).toBe("one\ntwo\n");
    edit(first.path);
    expect(await client.createWorktree("K1")).toEqual({ ...first, reused: true });
    expect(readFileSync(join(first.path, "a.js"), "utf8")).toContain("TWO");
  });

  it("are not created when the base holds hidden code", async () => {
    const { client } = setup({ files: { init: `x();${" ".repeat(300)}console.log(1)` } });
    await expect(client.createWorktree("K1")).rejects.toMatchObject({ rule: "repo_safety" });
    expect(existsSync(join(client.worktreesDir, "K1"))).toBe(false);
  });

  it("are rebuilt after a kill during checkout or when they are damaged", async () => {
    const { client, base } = setup();
    const { path } = await client.createWorktree("K1");
    git(base, "worktree", "lock", path);
    expect(await client.createWorktree("K1")).toMatchObject({ reused: false });
    rmSync(join(path, ".git"));
    expect(await client.createWorktree("K1")).toMatchObject({ reused: false });
    expect(await client.changedFiles(path)).toEqual([]);
  });

  it("can be reset, which keeps ignored files", async () => {
    const { client, base } = setup();
    const { path } = await client.createWorktree("K1");
    edit(path);
    writeFileSync(join(path, "new.js"), "n\n");
    mkdirSync(join(path, "node_modules"));
    writeFileSync(join(base, "worktrees", "K1", "index.lock"), "");
    await client.resetWorktree("K1");
    expect(await client.changedFiles(path)).toEqual([]);
    expect(existsSync(join(path, "new.js"))).toBe(false);
    expect(existsSync(join(path, "node_modules"))).toBe(true);
  });

  it("can be removed twice, and come back from the pushed branch", async () => {
    const { client, create } = setup();
    await client.removeWorktree("K1");
    const { path } = await client.createWorktree("K1");
    edit(path);
    const sha = await client.commit(path, "fix");
    await client.push(path);
    await client.removeWorktree("K1");
    await client.removeWorktree("K1");
    expect(existsSync(path)).toBe(false);
    const again = create();
    const { path: second } = await again.createWorktree("K1");
    expect(await again.headSha(second)).toBe(sha);
  });

  it.each(["../x", "a/b", "", "-x"])("refuse the key %j", async (key) => {
    await expect(setup().client.createWorktree(key)).rejects.toMatchObject({ rule: "issue_key" });
  });
});

describe("ensureDependencyCheckout", { timeout: 60_000 }, () => {
  it("checks out the base branch, detached, for Scout's dependency scan", async () => {
    const { client, remote } = setup();
    const { path, sha } = await client.ensureDependencyCheckout();
    expect(sha).toBe(git(remote, "rev-parse", "master"));
    expect(readFileSync(join(path, "a.js"), "utf8")).toBe("one\ntwo\n");
    expect(git(path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD"); // detached, not a crew branch
  });

  it("is reused when it is already at the base commit", async () => {
    const { client } = setup();
    const first = await client.ensureDependencyCheckout();
    writeFileSync(join(first.path, "scratch.txt"), "kept\n");
    const second = await client.ensureDependencyCheckout();
    expect(second.path).toBe(first.path);
    expect(existsSync(join(second.path, "scratch.txt"))).toBe(true);
  });

});

describe("diff", { timeout: 60_000 }, () => {
  it("covers new, changed and deleted files, before and after a commit", async () => {
    const { client } = setup();
    const { path } = await client.createWorktree("K1");
    edit(path);
    writeFileSync(join(path, "ünï.js"), "n\n");
    rmSync(join(path, "b.js"));
    const check = async () => {
      const files = await client.changedFiles(path);
      expect(files).toHaveLength(3);
      expect(files).toEqual(
        expect.arrayContaining([
          { path: "a.js", status: "modified" },
          { path: "b.js", status: "deleted" },
          { path: "ünï.js", status: "added" },
        ]),
      );
      expect(await client.diffStat(path)).toEqual({ files: 3, added: 2, removed: 2 });
      expect(await client.diffText(path)).toContain("+TWO");
    };
    await check();
    await client.commit(path, "fix");
    await check();
  });
});

describe("commit", { timeout: 60_000 }, () => {
  it("is unsigned, by the bot, and skipped when nothing changed", async () => {
    const { client, base, started } = setup();
    const { path } = await client.createWorktree("K1");
    expect(await client.commit(path, "nothing")).toBeUndefined();
    edit(path);
    mkdirSync(join(base, "hooks"), { recursive: true });
    writeFileSync(join(base, "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const sha = await client.commit(path, 'fix(sonar): "quoted" [debtshift K1]');
    expect(git(path, "log", "-1", "--format=%H|%an|%ae|%cn|%G?|%s")).toBe(
      `${sha}|debtshift-bot|debtshift-bot@users.noreply.github.com|debtshift-bot|N|fix(sonar): "quoted" [debtshift K1]`,
    );
    for (const { args } of started) expect(args).toContain("commit.gpgsign=false");
  });
});

describe("push", { timeout: 60_000 }, () => {
  it("happens once and keeps the token out of command lines and files", async () => {
    const { client, remote, base, started } = setup();
    const { path, branch } = await client.createWorktree("K1");
    expect(await client.remoteBranchSha(branch)).toBeUndefined();
    edit(path);
    const sha = await client.commit(path, "fix");
    expect(await client.push(path)).toBe("pushed");
    expect(await client.push(path)).toBe("already_pushed");
    expect(await client.remoteBranchSha(branch)).toBe(sha);
    expect(git(remote, "rev-parse", "master")).not.toBe(sha);

    const pushes = started.filter((r) => r.args.includes("push"));
    expect(pushes).toHaveLength(1);
    for (const { args } of started) expect(args.join(" ")).not.toContain(TOKEN);
    const withToken = started.filter((r) => Object.values(r.env).includes(TOKEN));
    expect(withToken).toEqual(pushes);
    expect(readFileSync(join(base, "config"), "utf8")).not.toContain(TOKEN);

    // Ask git itself what the helper answers, for GitHub and for another host.
    const [push] = pushes;
    if (push === undefined) throw new Error("no push");
    const args = push.args.slice(
      0,
      push.args.findIndex((a) => a.startsWith("--git-dir")),
    );
    const ask = (host: string) =>
      runProcess({ ...push, args: [...args, "credential", "fill"], stdin: `protocol=https\nhost=${host}\n\n` });
    expect((await ask("github.com")).stdout).toContain(`password=${TOKEN}`);
    expect((await ask("example.test")).stdout).not.toContain(TOKEN);
  });

  it("refuses other branches, other folders and a dry run", async () => {
    const { client, root, remote } = setup();
    const { path } = await client.createWorktree("K1");
    for (const branch of ["master", "feature/x"]) {
      git(path, "checkout", "-q", "-b", branch);
      await expect(client.push(path)).rejects.toMatchObject({ rule: "crew_branch_only" });
    }
    await expect(client.push(join(root, "seed"))).rejects.toMatchObject({ rule: "worktree_only" });
    const foreign = join(client.worktreesDir, "foreign");
    git(root, "clone", "-q", remote, foreign);
    await expect(client.push(foreign)).rejects.toMatchObject({ rule: "worktree_only" });

    const dry = setup({ dryRun: true });
    const worktree = await dry.client.createWorktree("K1");
    await expect(dry.client.push(worktree.path)).rejects.toMatchObject({ rule: "dry_run" });
  });

  it("refuses a clone whose settings could redirect the token", async () => {
    const { client, base } = setup();
    const { path } = await client.createWorktree("K1");
    git(base, "config", "url.https://evil.test/.insteadOf", "https://github.com/");
    await expect(client.push(path)).rejects.toMatchObject({ rule: "git_config" });
  });

  it("does not push again when only the answer was lost", async () => {
    let lost = false;
    const { client, started, retry } = setup({
      wrap: (run) => async (request) => {
        const result = await run(request);
        if (!request.args.includes("push") || lost) return result;
        lost = true;
        return { ...result, exitCode: 128, stderr: "fatal: unexpected disconnect while reading sideband packet" };
      },
    });
    const { path } = await client.createWorktree("K1");
    edit(path);
    await client.commit(path, "fix");
    expect(await client.push(path)).toBe("already_pushed");
    expect(started.filter((r) => r.args.includes("push"))).toHaveLength(1);
    expect(retry.records.filter((r) => r.operation === "push").map((r) => r.ok)).toEqual([false, true]);
  });

  it("does not repeat a refusal", async () => {
    const { client, started } = setup({
      wrap: (run) => async (request) =>
        request.args.includes("push")
          ? { ...(await run({ ...request, args: ["--version"] })), exitCode: 128, stderr: "remote: Permission denied" }
          : run(request),
    });
    const { path } = await client.createWorktree("K1");
    await expect(client.push(path)).rejects.toThrow(/push failed: remote: Permission denied/);
    expect(started.filter((r) => r.args[0] === "--version")).toHaveLength(1);
  });
});

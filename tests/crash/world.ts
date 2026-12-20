// Shared, non-test helpers for tests/crash/*.test.ts. Not a *.test.ts file, so vitest never collects it.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../helpers.js";

const ME = ["-c", "user.name=me", "-c", "user.email=me@example.test", "-c", "commit.gpgsign=false"];

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", [...ME, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export interface World {
  readonly root: string;
  readonly remote: string;
  readonly stateDir: string;
  readonly githubState: string;
}

/** A real local bare repo plays GitHub's remote, exactly like tests/git.test.ts. */
export function setupWorld(): World {
  const root = tempDir();
  const seed = join(root, "seed");
  const remote = join(root, "remote.git");
  mkdirSync(seed, { recursive: true });
  git(seed, "init", "-q", "-b", "master");
  writeFileSync(join(seed, "a.js"), "one\ntwo\n");
  git(seed, "add", "-A");
  git(seed, "commit", "-q", "-m", "first");
  git(root, "clone", "-q", "--bare", seed, remote);
  const stateDir = join(root, "state");
  mkdirSync(stateDir, { recursive: true });
  const githubState = join(root, "github-state.json");
  writeFileSync(githubState, JSON.stringify({ pulls: [] }));
  return { root, remote, stateDir, githubState };
}

/** Every commit message the crew ever writes on a branch, newest last. */
export function commitMessages(remote: string, branch: string): string[] {
  try {
    return git(remote, "log", "--format=%s", `refs/heads/${branch}`)
      .split("\n")
      .filter((line) => line !== "");
  } catch {
    return [];
  }
}

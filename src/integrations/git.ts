import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { Target } from "../config/schema.js";
import { ExternalServiceError, GuardBlockedError } from "../errors.js";
import { isInside } from "../guards/paths.js";
import { assertCommitSafe } from "../guards/scan-commit.js";
import { gitEnv, type ChildEnv } from "./child-env.js";
import type { ProcessResult, RunProcess } from "./process.js";
import { withRetry, type RetryDeps } from "./retry.js";

const LOCAL_TIMEOUT_MS = 60_000;
const NETWORK_TIMEOUT_MS = 180_000;
const BOT_NAME = "debtshift-bot";
const BOT_EMAIL = "debtshift-bot@users.noreply.github.com";

/** Passed on every command, so neither the user's settings nor the worktree's can change what git does. */
const CONFIG = [
  "core.hooksPath=/dev/null", // Tirion can write files; a planted hook must never run.
  "core.fsmonitor=false",
  "core.longpaths=true",
  "core.autocrlf=input", // Files keep the line endings they have in the repo, so a fix is not a whole-file diff.
  "core.quotepath=false",
  "credential.helper=", // No sign-in window in the middle of the night.
  "commit.gpgsign=false",
  "gc.auto=0",
  "maintenance.auto=false",
].flatMap((setting) => ["-c", setting]);

/** Git runs this with its own shell. The token stays in the environment: not on a command line, not on disk. */
const TOKEN_NAME = "DEBTSHIFT_GIT_TOKEN";
const TOKEN_HELPER = `credential.https://github.com.helper=!f() { test "$1" = get && echo username=x-access-token && echo "password=$${TOKEN_NAME}"; }; f`;

/** Settings inside the clone that could send the token somewhere else. The crew never writes any of them. */
const RISKY_CONFIG =
  "^(url|credential|http|include|includeif)\\.|^core\\.(sshcommand|askpass|gitproxy)$|^remote\\.|^extensions\\.worktreeconfig$";

const NETWORK_TROUBLE =
  /could not resolve|connection|timed? ?out|early eof|unexpected disconnect|rpc failed|error: 5\d\d|error: 429|ssl_error|schannel/i;

const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", "--text"];

export interface Worktree {
  readonly path: string;
  readonly branch: string;
  /** True when the worktree was already there, so it may hold unfinished work. */
  readonly reused: boolean;
}

export interface ChangedFile {
  readonly path: string;
  readonly status: "added" | "modified" | "deleted";
}

export interface DiffStat {
  readonly files: number;
  readonly added: number;
  readonly removed: number;
}

export interface GitClientOptions {
  readonly target: Pick<Target, "id" | "owner" | "repo" | "baseBranch">;
  readonly branchPrefix: string;
  /** The gitignored workspace folder. */
  readonly workspaceDir: string;
  readonly token: string;
  /** When true, push refuses to run. */
  readonly dryRun: boolean;
  readonly run: RunProcess;
  readonly retry: RetryDeps;
  /** Only tests set this, to a local repo. */
  readonly remoteUrl?: string;
}

interface GitOptions {
  readonly cwd?: string;
  readonly env?: ChildEnv;
  readonly stdin?: string;
  readonly config?: readonly string[];
  readonly network?: boolean;
  /** Exit codes besides 0 that are an answer and not a failure. */
  readonly accept?: readonly number[];
}

/** The local clone and worktrees of one target. */
export class GitClient {
  readonly worktreesDir: string;
  private readonly options: GitClientOptions;
  private readonly baseDir: string;
  private readonly remoteUrl: string;
  private readonly baseRef: string;
  private readonly scanned = new Set<string>();

  constructor(options: GitClientOptions) {
    const { target, workspaceDir } = options;
    const root = join(resolve(workspaceDir), "targets", target.id);
    this.options = options;
    this.baseDir = join(root, "base");
    this.worktreesDir = join(root, "wt");
    this.remoteUrl = options.remoteUrl ?? `https://github.com/${target.owner}/${target.repo}.git`;
    this.baseRef = `refs/remotes/origin/${target.baseBranch}`;
  }

  /** Without `cwd` the command works on the base clone. */
  private async exec(args: readonly string[], options: GitOptions = {}): Promise<ProcessResult> {
    const where = options.cwd === undefined ? [`--git-dir=${this.baseDir}`] : [];
    const extra = (options.config ?? []).flatMap((setting) => ["-c", setting]);
    const result = await this.options.run({
      command: "git",
      args: [...CONFIG, ...extra, ...where, ...args],
      cwd: options.cwd ?? this.baseDir,
      // The ceiling matters: a worktree that lost its .git file must not make git fall back to the crew's own repo.
      env: { ...gitEnv(), LC_ALL: "C", GIT_CEILING_DIRECTORIES: this.worktreesDir, ...options.env },
      timeoutMs: options.network === true ? NETWORK_TIMEOUT_MS : LOCAL_TIMEOUT_MS,
      ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    });
    const { exitCode, timedOut, stderr } = result;
    if (!timedOut && exitCode !== null && (exitCode === 0 || options.accept?.includes(exitCode) === true)) {
      return result;
    }
    const why = timedOut ? "timed out" : stderr.trim().slice(-300);
    throw new ExternalServiceError("git", `${args[0] ?? ""} failed: ${why}`, {
      retryable: options.network === true && (timedOut || NETWORK_TROUBLE.test(stderr)),
    });
  }

  private async git(args: readonly string[], options?: GitOptions): Promise<string> {
    return (await this.exec(args, options)).stdout;
  }

  private fetch(refspec: string): Promise<string> {
    return withRetry("git", "fetch", this.options.retry, () =>
      this.git(["fetch", "--quiet", "--no-tags", this.remoteUrl, refspec], { network: true }),
    );
  }

  private async refSha(ref: string): Promise<string | undefined> {
    const result = await this.exec(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { accept: [1] });
    return result.exitCode === 0 ? result.stdout.trim() : undefined;
  }

  private async assertScanned(sha: string): Promise<void> {
    if (this.scanned.has(sha)) return;
    await assertCommitSafe((args) => this.git(args), sha);
    this.scanned.add(sha);
  }

  /**
   * Fetches the base branch, runs the safety scan on it and returns its commit. The clone is bare, so this never
   * writes a file of the target to disk. Every step can be repeated after a crash.
   */
  async ensureBaseClone(): Promise<string> {
    mkdirSync(this.baseDir, { recursive: true });
    mkdirSync(this.worktreesDir, { recursive: true });
    await this.git(["init", "--quiet", "--bare"]);
    await this.fetch(`+refs/heads/${this.options.target.baseBranch}:${this.baseRef}`);
    const sha = await this.refSha(this.baseRef);
    if (sha === undefined) throw new ExternalServiceError("git", "the base branch could not be read");
    await this.assertScanned(sha);
    return sha;
  }

  /**
   * A detached, read-only checkout of the base branch, for Scout's dependency scan (never a crew branch, never
   * pushed). Reuses the bare base clone's own safety scan, so nothing unscanned is ever checked out here either.
   */
  async ensureDependencyCheckout(): Promise<{ path: string; sha: string }> {
    const sha = await this.ensureBaseClone();
    const path = join(dirname(this.worktreesDir), "deps");
    const usable = existsSync(path) && (await this.sameCommit(path, sha));
    if (!usable) {
      // 128 is git's answer when the folder is not a worktree or not locked; either way it is safe to drop.
      await this.git(["worktree", "unlock", path], { accept: [128] });
      rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      await this.git(["worktree", "prune"]);
      await this.git(["worktree", "add", "--quiet", "--detach", path, sha]);
    }
    return { path, sha };
  }

  private async sameCommit(path: string, sha: string): Promise<boolean> {
    try {
      return (await this.git(["rev-parse", "HEAD"], { cwd: path })).trim() === sha;
    } catch {
      return false;
    }
  }

  private locate(issueKey: string): { path: string; branch: string } {
    if (!/^[A-Za-z0-9][\w-]{0,99}$/.test(issueKey)) {
      throw new GuardBlockedError("issue_key", "the key has characters that are not allowed in a path");
    }
    return { path: join(this.worktreesDir, issueKey), branch: `${this.options.branchPrefix}${issueKey}` };
  }

  /** Makes sure that a folder is one of our worktrees, on a crew branch, and returns that branch. */
  private async crewBranch(path: string): Promise<string> {
    const { branchPrefix, target } = this.options;
    if (!isInside(this.worktreesDir, path)) {
      throw new GuardBlockedError("worktree_only", "the folder is not inside the worktrees folder");
    }
    const common = (await this.git(["rev-parse", "--git-common-dir"], { cwd: path })).trim();
    const commonDir = isAbsolute(common) ? common : join(path, common);
    if (realpathSync.native(commonDir) !== realpathSync.native(this.baseDir)) {
      throw new GuardBlockedError("worktree_only", "the folder belongs to another repo");
    }
    const branch = (await this.git(["symbolic-ref", "--short", "HEAD"], { cwd: path })).trim();
    if (!branch.startsWith(branchPrefix) || branch === branchPrefix || branch === target.baseBranch) {
      throw new GuardBlockedError("crew_branch_only", `${branch} is not a ${branchPrefix} branch`);
    }
    return branch;
  }

  private async gitPath(path: string, name: string): Promise<string> {
    const found = (await this.git(["rev-parse", "--git-path", name], { cwd: path })).trim();
    return isAbsolute(found) ? found : join(path, found);
  }

  /** Git keeps a new worktree locked until its checkout is complete. A kill in between leaves the lock. */
  private async isUsable(path: string, branch: string): Promise<boolean> {
    try {
      return (await this.crewBranch(path)) === branch && !existsSync(await this.gitPath(path, "locked"));
    } catch {
      return false;
    }
  }

  private async dropWorktree(path: string): Promise<void> {
    // 128 is git's answer when the folder is not a worktree or not locked.
    await this.git(["worktree", "unlock", path], { accept: [128] });
    rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    await this.git(["worktree", "prune"]);
  }

  /** Reuses the worktree, the local branch or the pushed branch of this issue, in that order, or starts from the base. */
  async createWorktree(issueKey: string): Promise<Worktree> {
    const { path, branch } = this.locate(issueKey);
    const base = await this.ensureBaseClone();
    if (existsSync(path) && (await this.isUsable(path, branch))) return { path, branch, reused: true };
    await this.dropWorktree(path);

    const ref = `refs/heads/${branch}`;
    if ((await this.refSha(ref)) === undefined && (await this.remoteBranchSha(branch)) !== undefined) {
      await this.fetch(`+${ref}:${ref}`);
    }
    const existing = await this.refSha(ref);
    if (existing !== undefined) await this.assertScanned(existing);
    const source = existing === undefined ? ["-b", branch, path, base] : [path, branch];
    await this.git(["worktree", "add", "--quiet", ...source]);
    return { path, branch, reused: false };
  }

  /** Throws away everything that is not committed. Ignored files such as node_modules stay. */
  async resetWorktree(issueKey: string): Promise<void> {
    const { path } = this.locate(issueKey);
    await this.crewBranch(path);
    // A killed git leaves this lock behind, and every later command would fail on it.
    rmSync(await this.gitPath(path, "index.lock"), { force: true });
    await this.git(["reset", "--quiet", "--hard", "HEAD"], { cwd: path });
    await this.git(["clean", "-ffd", "--quiet"], { cwd: path });
  }

  /** Removes the worktree and the local branch. Work that was pushed stays on GitHub. */
  async removeWorktree(issueKey: string): Promise<void> {
    const { path, branch } = this.locate(issueKey);
    if (!existsSync(this.baseDir)) return;
    await this.dropWorktree(path);
    if ((await this.refSha(`refs/heads/${branch}`)) !== undefined) await this.git(["branch", "-D", branch]);
  }

  /** Compares the files on disk, new ones included, with the commit where the branch left the base. */
  private async diff(path: string, args: readonly string[]): Promise<string> {
    await this.crewBranch(path);
    await this.git(["add", "--intent-to-add", "--all"], { cwd: path });
    const start = (await this.git(["merge-base", this.baseRef, "HEAD"], { cwd: path })).trim();
    return this.git([...DIFF, ...args, start, "--"], { cwd: path });
  }

  diffText(path: string): Promise<string> {
    return this.diff(path, ["--src-prefix=a/", "--dst-prefix=b/"]);
  }

  async diffStat(path: string): Promise<DiffStat> {
    const rows = (await this.diff(path, ["--numstat", "-z"])).split("\0").filter((row) => row !== "");
    const sum = (column: number) => rows.reduce((total, row) => total + Number(row.split("\t")[column]), 0);
    return { files: rows.length, added: sum(0), removed: sum(1) };
  }

  async changedFiles(path: string): Promise<ChangedFile[]> {
    const parts = (await this.diff(path, ["--name-status", "-z"])).split("\0");
    const files: ChangedFile[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const letter = parts[i];
      const status = letter === "A" ? "added" : letter === "D" ? "deleted" : "modified";
      files.push({ path: parts[i + 1] ?? "", status });
    }
    return files;
  }

  async headSha(path: string): Promise<string> {
    await this.crewBranch(path);
    return (await this.git(["rev-parse", "HEAD"], { cwd: path })).trim();
  }

  /** Commits everything, unsigned, as the bot. Returns undefined when there is nothing to commit. */
  async commit(path: string, message: string): Promise<string | undefined> {
    await this.crewBranch(path);
    await this.git(["add", "--all"], { cwd: path });
    const staged = await this.exec(["diff", "--cached", "--quiet"], { cwd: path, accept: [1] });
    if (staged.exitCode === 0) return undefined;
    const env = {
      GIT_AUTHOR_NAME: BOT_NAME,
      GIT_AUTHOR_EMAIL: BOT_EMAIL,
      GIT_COMMITTER_NAME: BOT_NAME,
      GIT_COMMITTER_EMAIL: BOT_EMAIL,
    };
    await this.git(["commit", "--quiet", "--file=-"], { cwd: path, env, stdin: message });
    return this.headSha(path);
  }

  private async readRemoteSha(branch: string): Promise<string | undefined> {
    const out = await this.git(["ls-remote", "--heads", this.remoteUrl, `refs/heads/${branch}`], { network: true });
    return /^[0-9a-f]{40,64}(?=\t)/.exec(out)?.[0];
  }

  remoteBranchSha(branch: string): Promise<string | undefined> {
    return withRetry("git", "ls-remote", this.options.retry, () => this.readRemoteSha(branch));
  }

  /** Pushes the crew branch of a worktree, never with force. Every attempt first checks if the push already happened. */
  async push(path: string): Promise<"pushed" | "already_pushed"> {
    const branch = await this.crewBranch(path);
    const local = await this.headSha(path);
    const risky = await this.exec(["config", "--local", "--name-only", "--get-regexp", RISKY_CONFIG], { accept: [1] });
    if (risky.exitCode === 0) {
      throw new GuardBlockedError("git_config", `unexpected settings in the clone: ${risky.stdout.trim()}`);
    }
    return withRetry("git", "push", this.options.retry, async () => {
      if ((await this.readRemoteSha(branch)) === local) return "already_pushed";
      if (this.options.dryRun) throw new GuardBlockedError("dry_run", "the push was not sent");
      await this.git(["push", "--quiet", "--no-follow-tags", this.remoteUrl, `${local}:refs/heads/${branch}`], {
        network: true,
        config: [TOKEN_HELPER],
        env: { [TOKEN_NAME]: this.options.token },
      });
      return "pushed";
    });
  }
}

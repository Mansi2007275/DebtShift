import { readFileSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { Command, Target, TestCommand } from "../config/schema.js";
import { DebtShiftError, ExternalServiceError } from "../errors.js";
import { assertRepoSafe, type RepoFile } from "../guards/repo-safety.js";
import { judgeJestReport } from "../guards/test-baseline.js";
import { gitEnv, targetEnv } from "../integrations/child-env.js";
import type { JsonResponse } from "../integrations/http.js";
import { resolveTool, type ProcessResult } from "../integrations/process.js";
import { runCheck } from "./run-check.js";
import { fail, pass, skip, warn, type CheckContext, type CheckOutcome, type CheckResult } from "./types.js";

const GITHUB = "https://api.github.com";
const GIT_TIMEOUT_MS = 180_000;
const BLOCKED = "blocked by safety scan";

const RepoSchema = z.looseObject({
  full_name: z.string(),
  fork: z.boolean(),
  parent: z.looseObject({ full_name: z.string() }).optional(),
});
const BranchSchema = z.looseObject({ commit: z.looseObject({ sha: z.string() }) });
const SonarBranchesSchema = z.looseObject({
  branches: z.array(z.looseObject({ name: z.string(), commit: z.looseObject({ sha: z.string() }).optional() })),
});
const GateSchema = z.looseObject({ projectStatus: z.looseObject({ status: z.string() }) });

/** The checks of one target. It remembers what earlier checks learned, such as the branch head. */
class TargetDoctor {
  private readonly context: CheckContext;
  private readonly target: Target;
  private readonly slug: string;
  private readonly dir: string;
  private headSha: string | undefined;
  private tokenScopes: string | null = null;
  private parent: string | undefined;

  constructor(context: CheckContext, target: Target) {
    this.context = context;
    this.target = target;
    this.slug = `${target.owner}/${target.repo}`;
    this.dir = join(context.rootDir, "workspace", "doctor", target.id);
  }

  private github(path: string, body?: unknown): Promise<JsonResponse> {
    const token = this.context.config.env.GITHUB_TOKEN;
    const url = `${GITHUB}/repos/${this.slug}${path}`;
    return this.context.request({ service: "github", url, token, ...(body === undefined ? {} : { body }) });
  }

  private sonar(path: string): Promise<JsonResponse> {
    const { env, file } = this.context.config;
    return this.context.request({ service: "sonarqube", url: `${file.sonar.baseUrl}${path}`, token: env.SONAR_TOKEN });
  }

  private async git(args: string[], cwd = this.dir): Promise<string> {
    const run = await this.context.run({ command: "git", args, cwd, env: gitEnv(), timeoutMs: GIT_TIMEOUT_MS });
    if (run.exitCode !== 0) {
      const why = run.timedOut ? "timed out" : run.stderr.trim().slice(-200);
      throw new ExternalServiceError("git", `${args[0] ?? ""} failed: ${why}`);
    }
    return run.stdout;
  }

  async repoReadable(): Promise<CheckOutcome> {
    const response = await this.github("");
    if (response.status !== 200) return fail(`GitHub answered ${response.status}`);
    const repo = RepoSchema.parse(response.body);
    if (repo.full_name.toLowerCase() !== this.slug.toLowerCase()) return fail(`GitHub says it is ${repo.full_name}`);
    this.tokenScopes = response.headers.get("x-oauth-scopes");
    this.parent = repo.fork ? (repo.parent?.full_name ?? "another repo") : undefined;
    return pass(repo.full_name);
  }

  async baseBranch(): Promise<CheckOutcome> {
    const name = this.target.baseBranch;
    const response = await this.github(`/branches/${encodeURIComponent(name)}`);
    if (response.status !== 200) return fail(`branch ${name}: GitHub answered ${response.status}`);
    this.headSha = BranchSchema.parse(response.body).commit.sha;
    const fork = this.parent === undefined ? "" : `; fork of ${this.parent}; PRs stay in ${this.slug}`;
    return pass(`${name} at ${this.headSha.slice(0, 8)}${fork}`);
  }

  /**
   * Sends two requests that can never succeed: 403 means no permission, 422 means allowed but invalid.
   * `permissions.push` is not used, because it describes the user and not the token.
   */
  async tokenCanWrite(): Promise<CheckOutcome> {
    const base = this.target.baseBranch;
    const ref = { ref: "refs/heads/debtshift/doctor-probe", sha: "0".repeat(40) };
    const contents = await this.github("/git/refs", ref);
    const pulls = await this.github("/pulls", { title: "doctor probe", head: base, base });
    const problems = [
      ["Contents: write", contents.status] as const,
      ["Pull requests: write", pulls.status] as const,
    ].filter(([, status]) => status !== 422);
    if (problems.length === 0) return pass("Contents and Pull requests: write");
    const list = problems.map(([name, status]) =>
      status === 403 ? `missing ${name}` : `${name}: unexpected HTTP ${status}`,
    );
    return fail(`GITHUB_TOKEN ${list.join(", ")}`);
  }

  tokenScope(): CheckOutcome {
    if (this.context.config.env.GITHUB_TOKEN.startsWith("github_pat_")) {
      return warn(
        "fine-grained token: GitHub cannot list its permissions, check by hand that it has no Administration",
      );
    }
    if (this.tokenScopes === null) return warn("GitHub did not report the token's scopes");
    const risky = this.tokenScopes.split(/,\s*/).filter((s) => s.startsWith("admin:") || s === "delete_repo");
    return risky.length === 0 ? pass("no admin or delete scope") : fail(`token has ${risky.join(", ")}`);
  }

  async sonarProject(): Promise<CheckOutcome> {
    const key = this.target.sonarProjectKey;
    if (key === null) return fail("no SonarQube project key in the config");
    const { baseBranch } = this.target;
    const list = await this.sonar(`/api/project_branches/list?project=${encodeURIComponent(key)}`);
    if (list.status !== 200) return fail(`project ${key}: SonarQube answered ${list.status}`);
    const branch = SonarBranchesSchema.parse(list.body).branches.find((b) => b.name === baseBranch);
    if (branch === undefined) return fail(`branch ${baseBranch} was never analysed`);

    const query = `projectKey=${encodeURIComponent(key)}&branch=${encodeURIComponent(baseBranch)}`;
    const gate = await this.sonar(`/api/qualitygates/project_status?${query}`);
    if (gate.status !== 200) return fail(`quality gate: SonarQube answered ${gate.status}`);
    const { status } = GateSchema.parse(gate.body).projectStatus;
    const gateText = status === "NONE" ? "no gate result" : `gate ${status}`;
    if (branch.commit === undefined || branch.commit.sha !== this.headSha) {
      return warn(`the last analysis is not of the branch head; ${gateText}`);
    }
    return pass(`${baseBranch} analysed at its head; ${gateText}`);
  }

  /** Clones without a checkout and reads the files from git as text. */
  async safetyScan(): Promise<CheckOutcome> {
    this.removeClone();
    const parentDir = dirname(this.dir);
    mkdirSync(parentDir, { recursive: true });
    const url = `https://github.com/${this.slug}.git`;
    await this.git(
      ["clone", "--quiet", "--no-checkout", "--depth=1", `--branch=${this.target.baseBranch}`, url, this.dir],
      parentDir,
    );
    const shaByPath = new Map<string, string>();
    const files: RepoFile[] = [];
    for (const entry of (await this.git(["ls-tree", "-r", "-l", "-z", "HEAD"])).split("\0")) {
      const match = /^\d+ blob ([0-9a-f]+) +(\d+)\t([\s\S]+)$/.exec(entry);
      if (match === null) continue; // The end of the list, or a submodule, whose files are never downloaded.
      const [, sha = "", size = "", path = ""] = match;
      shaByPath.set(path, sha);
      files.push({ path, size: Number(size) });
    }
    if (files.length === 0) return fail("the repo has no files to scan");
    const report = await assertRepoSafe(files, (file) =>
      this.git(["cat-file", "blob", shaByPath.get(file.path) ?? ""]),
    );
    return pass(
      `no hidden code found in ${report.scanned} files; ${report.skipped} lockfiles, media or large files not read`,
    );
  }

  /** The clone's HEAD is the commit that was scanned, so nothing unscanned is checked out. */
  async checkout(): Promise<CheckOutcome> {
    await this.git(["checkout", "--quiet", "--detach", "HEAD"]);
    return pass((await this.git(["rev-parse", "--short=8", "HEAD"])).trim());
  }

  private runInTarget(command: Command): Promise<ProcessResult> {
    const tool = resolveTool(command.command);
    return this.context.run({
      command: tool.command,
      args: [...tool.prefix, ...command.args],
      cwd: join(this.dir, command.cwd),
      env: targetEnv(command.env),
      timeoutMs: command.timeoutSeconds * 1000,
    });
  }

  async install(): Promise<CheckOutcome> {
    for (const command of this.target.install) {
      const run = await this.runInTarget(command);
      const name = `${command.command} ${command.args[0] ?? ""} in ${command.cwd}`;
      if (run.timedOut) return fail(`${name} timed out`);
      if (run.exitCode !== 0) return fail(`${name} exited ${run.exitCode}: ${run.stderr.trim().slice(-200)}`);
    }
    return pass(`${this.target.install.length} install command(s) ran`);
  }

  private judge(command: TestCommand, run: ProcessResult): CheckOutcome {
    if (run.timedOut) return fail("the test command timed out");
    if (command.reportFile === undefined) {
      return run.exitCode === 0 ? pass("test command exited 0") : fail(`test command exited ${run.exitCode}`);
    }
    let report: string;
    try {
      report = readFileSync(join(this.dir, command.reportFile), "utf8");
    } catch {
      return fail(`test command exited ${run.exitCode} and wrote no report`);
    }
    const verdict = judgeJestReport(report, command.knownFailures);
    const counts = `${verdict.passed} passed, ${verdict.knownFailures.length} known failure(s)`;
    if (verdict.newFailures.length > 0) return fail(`new failures: ${verdict.newFailures.join("; ")}`);
    if (verdict.passed + verdict.knownFailures.length === 0) return fail("no test ran");
    if (run.exitCode !== 0 && verdict.knownFailures.length === 0) {
      return fail(`${counts}, but the test command exited ${run.exitCode}`);
    }
    if (verdict.recovered.length > 0) return warn(`${counts}; now passing or gone: ${verdict.recovered.join("; ")}`);
    return pass(counts);
  }

  async tests(): Promise<CheckOutcome> {
    const command = this.target.testCommand;
    if (command === null) return fail("no test command in the config");
    // A report committed to the repo must not be mistaken for this run's result.
    if (command.reportFile !== undefined) rmSync(join(this.dir, command.reportFile), { force: true });
    return this.judge(command, await this.runInTarget(command));
  }

  private removeClone(): void {
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  cleanup(): CheckOutcome {
    try {
      this.removeClone();
      return pass("temporary clone removed");
    } catch {
      return warn(`could not remove workspace/doctor/${this.target.id}`);
    }
  }
}

/** T1 to T10. Nothing from the target is checked out or run unless the safety scan passed. */
export async function runTargetChecks(context: CheckContext, target: Target): Promise<CheckResult[]> {
  const doctor = new TargetDoctor(context, target);
  const results: CheckResult[] = [];
  const check = async (name: string, body: () => CheckOutcome | Promise<CheckOutcome>): Promise<boolean> => {
    const result = await runCheck(context, target.id, name, body);
    const softened = !target.enabled && result.status === "FAIL";
    results.push(softened ? { ...result, status: "WARN" } : result);
    return result.status !== "FAIL";
  };
  const skipAll = (names: string[], why: string) => {
    for (const name of names) results.push({ target: target.id, check: name, ...skip(why) });
  };

  if (!target.enabled) skipAll(["target disabled"], target.disabledReason ?? "disabled");
  if (!(await check("repo readable", () => doctor.repoReadable()))) {
    skipAll(["all other checks"], "the repo cannot be read");
    return results;
  }
  await check("base branch", () => doctor.baseBranch());
  if (target.enabled) {
    await check("token can write", () => doctor.tokenCanWrite());
    await check("token scope", () => doctor.tokenScope());
  }
  await check("sonarqube", () => doctor.sonarProject());

  const safe = await check("safety scan", () => doctor.safetyScan());
  if (!target.enabled || !safe) {
    doctor.cleanup();
    skipAll(["checkout", "install", "tests", "cleanup"], safe ? "target is disabled" : BLOCKED);
    return results;
  }
  const ready = (await check("checkout", () => doctor.checkout())) && (await check("install", () => doctor.install()));
  if (ready) await check("tests", () => doctor.tests());
  else skipAll(["tests"], "an earlier step failed");
  await check("cleanup", () => doctor.cleanup());
  return results;
}

export function selectTargets(targets: readonly Target[], id: string | undefined): readonly Target[] {
  if (id === undefined) return targets;
  const found = targets.filter((target) => target.id === id);
  if (found.length === 0) throw new DebtShiftError("UNKNOWN_TARGET", `no target with id ${id} in the config`);
  return found;
}

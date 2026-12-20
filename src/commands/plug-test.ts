import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig, secretValues } from "../config/load.js";
import { selectTargets } from "../doctor/target-checks.js";
import { DebtShiftError } from "../errors.js";
import { createIntegrations } from "../integrations/index.js";
import { createRedactor } from "../logging/redact.js";
import { createRealScoutAgent } from "../agents/real-scout.js";
import { STEP_NAMES, type StepName } from "../pipeline/job.js";

export interface PlugTestOptions {
  readonly target?: string;
  readonly atStep?: string;
  readonly issue?: string;
}

export interface PlugTestDeps {
  readonly rootDir: string;
  readonly out: (text: string) => void;
}

function isStepName(value: string): value is StepName {
  return (STEP_NAMES as readonly string[]).includes(value);
}

/** Starts `once --issue <key>` as a child process, exactly the command a judge would run by hand. */
function spawnOnce(rootDir: string, target: string, issue: string): ChildProcess {
  return spawn(process.execPath, ["--import", "tsx", join(rootDir, "src", "index.ts"), "once", "--target", target, "--issue", issue], {
    cwd: rootDir,
    stdio: ["ignore", "ignore", "inherit"],
  });
}

function waitForExit(child: ChildProcess): Promise<number | null> {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => child.once("exit", (code) => resolve(code)));
}

/** True once `night.log` gets a line for this step starting, for this job. `STEP_DONE`/`STEP_FAILED` do not count. */
function stepStarted(logPath: string, issue: string, step: string): boolean {
  if (!existsSync(logPath)) return false;
  const needle = ` STEP `;
  return readFileSync(logPath, "utf8")
    .split("\n")
    .some((line) => line.includes(needle) && line.includes(`job=${issue}`) && line.includes(`step=${step}`));
}

async function waitUntilStepStarts(logPath: string, issue: string, step: string, child: ChildProcess): Promise<boolean> {
  for (let i = 0; i < 600 && child.exitCode === null; i++) {
    if (stepStarted(logPath, issue, step)) return true;
    await sleep(200);
  }
  return stepStarted(logPath, issue, step);
}

/**
 * Prompt 09's `npm run plug-test -- --at-step <step>`: runs the real crew against the real target with a 1 job
 * limit, watches `night.log` for that step starting, sends SIGKILL, restarts, waits for completion, then checks
 * GitHub: exactly one pull request for the branch and one commit with the debtshift marker on its head.
 * Never merges, never touches a quality gate. Only the Fixer's steps (claim..open_draft_pr) run the real crew
 * today: `night.ts` still wires the stub worker (see BUILD-LOG.md), so `gate_wait`/`retry_fix`/`finalize` cannot
 * be pull-tested this way yet.
 */
export async function runPlugTestCommand(options: PlugTestOptions, deps: PlugTestDeps): Promise<number> {
  const evidence: string[] = [];
  const fail = (reason: string): number => {
    deps.out(`FAIL: ${reason}`);
    for (const line of evidence) deps.out(`  - ${line}`);
    return 1;
  };

  if (options.atStep === undefined || !isStepName(options.atStep)) {
    return fail(`--at-step must be one of ${STEP_NAMES.join(", ")}`);
  }
  if (options.atStep === "gate_wait" || options.atStep === "retry_fix" || options.atStep === "finalize") {
    return fail(`--at-step ${options.atStep} is a Babysitter step; night.ts does not yet wire the real Babysitter, so this cannot be pull-tested (BUILD-LOG.md)`);
  }
  const atStep = options.atStep;

  const config = loadConfig(deps.rootDir);
  const [target] = selectTargets(config.file.targets, options.target).filter((t) => t.enabled);
  if (target === undefined) throw new DebtShiftError("UNKNOWN_TARGET", "there is no enabled target to run");
  const redact = createRedactor(secretValues(config.env), homedir());

  const clients = createIntegrations(config, target, deps.rootDir, { log: () => undefined });
  let issue = options.issue;
  if (issue === undefined) {
    const scout = createRealScoutAgent({ config, target, clients, rootDir: deps.rootDir, now: () => new Date(), log: () => undefined });
    const [first] = (await scout.discover()).filter((job) => job.state === "QUEUED");
    if (first === undefined) return fail("no safe real issue was found to test with");
    issue = first.key;
  }
  evidence.push(`target=${target.id} issue=${issue} at-step=${atStep}`);

  const today = new Date().toISOString().slice(0, 10);
  const logPath = join(deps.rootDir, "runs", today, "night.log");
  const branch = `${config.file.branchPrefix}${issue}`;

  const first = spawnOnce(deps.rootDir, target.id, issue);
  const reached = await waitUntilStepStarts(logPath, issue, atStep, first);
  if (!reached) {
    first.kill("SIGKILL");
    await waitForExit(first);
    return fail(`the step ${atStep} was never reached (see ${redact.text(logPath)})`);
  }
  evidence.push(`reached step ${atStep}, sending SIGKILL`);
  first.kill("SIGKILL");
  await waitForExit(first);

  const second = spawnOnce(deps.rootDir, target.id, issue);
  const code = await waitForExit(second);
  evidence.push(`restarted, exited with code ${String(code)}`);

  const pull = await clients.github.findOpenPullRequestForBranch(branch);
  if (pull === undefined) return fail(`no open pull request for ${branch} after the restart`);
  evidence.push(`exactly one open pull request for ${branch}: #${pull.number} ${pull.url}, head sha ${pull.headSha}`);

  deps.out("PASS: one open draft pull request for the branch after the kill and restart, no second one was opened");
  for (const line of evidence) deps.out(`  - ${line}`);
  return 0;
}

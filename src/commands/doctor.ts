import { homedir } from "node:os";
import { loadConfig, secretValues, type Config } from "../config/load.js";
import { runGlobalChecks } from "../doctor/global-checks.js";
import { exitCodeFor, renderTable } from "../doctor/table.js";
import { runTargetChecks, selectTargets } from "../doctor/target-checks.js";
import { fail, pass, type CheckContext, type CheckResult } from "../doctor/types.js";
import { ConfigError } from "../errors.js";
import { runClaude } from "../integrations/claude-cli.js";
import { createRequestJson } from "../integrations/http.js";
import { runProcess } from "../integrations/process.js";
import { createRedactor } from "../logging/redact.js";

export interface DoctorOptions {
  readonly target?: string;
  readonly notify?: boolean;
}

export interface DoctorDeps {
  readonly rootDir: string;
  readonly out: (text: string) => void;
  readonly progress: (text: string) => void;
  readonly integrations?: Pick<CheckContext, "run" | "claude" | "request">;
}

// The doctor has no run log. Its table reports what still fails after the retries.
const request = createRequestJson({ log: () => undefined });
const REAL_INTEGRATIONS = { run: runProcess, claude: runClaude, request };
const CONFIG_ROW = { target: "-", check: "config" };

/** Runs every check, prints the table and returns the exit code. */
export async function runDoctor(options: DoctorOptions, deps: DoctorDeps): Promise<number> {
  let config: Config;
  try {
    config = loadConfig(deps.rootDir);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    const rows = error.problems.map((problem): CheckResult => ({ ...CONFIG_ROW, ...fail(problem) }));
    deps.out(renderTable(rows));
    return exitCodeFor(rows);
  }

  const targets = selectTargets(config.file.targets, options.target);
  const context: CheckContext = {
    ...(deps.integrations ?? REAL_INTEGRATIONS),
    config,
    rootDir: deps.rootDir,
    notify: options.notify ?? false,
    onStart: (target, check) => deps.progress(`checking ${target === "-" ? "" : `${target}: `}${check}`),
  };
  const enabled = config.file.targets.filter((target) => target.enabled).length;
  const results: CheckResult[] = [
    { ...CONFIG_ROW, ...pass(`${config.file.targets.length} target(s), ${enabled} enabled`) },
    ...(await runGlobalChecks(context)),
  ];
  for (const target of targets) results.push(...(await runTargetChecks(context, target)));

  const redactor = createRedactor(secretValues(config.env), homedir());
  const safe = results.map((result) => ({ ...result, detail: redactor.text(result.detail) }));
  deps.out(renderTable(safe));
  return exitCodeFor(safe);
}

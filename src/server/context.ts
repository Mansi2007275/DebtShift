import { homedir } from "node:os";
import { loadConfig, secretValues } from "../config/load.js";
import { createRedactor, type Redactor } from "../logging/redact.js";

export interface ServerContext {
  /** Everything the API sends passes through this, built with the real secret values so none can leak. */
  readonly redactor: Redactor;
  readonly target: { readonly owner: string; readonly repo: string } | null;
  readonly branchPrefix: string;
  /** Kept in memory on the server. Never sent, never logged. */
  readonly githubToken: string | undefined;
  /** The config's dashboardOrigin (the Vite dev server), also allowed to start and stop a run. */
  readonly extraOrigins: readonly string[];
  /** Short and secret-free; why the config could not be used. */
  readonly configProblem: string | null;
}

/** Reads debtshift.config.json and .env the same way the crew does. Without them the site still shows run files. */
export function loadServerContext(rootDir: string, load: typeof loadConfig = loadConfig): ServerContext {
  try {
    const config = load(rootDir);
    const target = config.file.targets.find((t) => t.enabled);
    return {
      redactor: createRedactor(secretValues(config.env), homedir()),
      target: target === undefined ? null : { owner: target.owner, repo: target.repo },
      branchPrefix: config.file.branchPrefix,
      githubToken: config.env.GITHUB_TOKEN,
      extraOrigins: [config.file.dashboardOrigin.replace(/\/$/, "")],
      configProblem: target === undefined ? "no enabled target in debtshift.config.json" : null,
    };
  } catch {
    return {
      redactor: createRedactor([], homedir()),
      target: null,
      branchPrefix: "",
      githubToken: undefined,
      extraOrigins: [],
      configProblem: "debtshift.config.json or .env could not be loaded",
    };
  }
}

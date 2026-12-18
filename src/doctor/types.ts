import type { Config } from "../config/load.js";
import type { RunClaude } from "../integrations/claude-cli.js";
import type { RequestJson } from "../integrations/http.js";
import type { RunProcess } from "../integrations/process.js";

export type CheckStatus = "PASS" | "WARN" | "FAIL" | "SKIP";

export interface CheckOutcome {
  readonly status: CheckStatus;
  readonly detail: string;
}

export interface CheckResult extends CheckOutcome {
  readonly target: string;
  readonly check: string;
}

export interface CheckContext {
  readonly config: Config;
  readonly rootDir: string;
  readonly notify: boolean;
  readonly run: RunProcess;
  readonly claude: RunClaude;
  readonly request: RequestJson;
  /** Called before each check starts, so a long doctor run is not silent. */
  readonly onStart: (target: string, check: string) => void;
}

export const pass = (detail: string): CheckOutcome => ({ status: "PASS", detail });
export const warn = (detail: string): CheckOutcome => ({ status: "WARN", detail });
export const fail = (detail: string): CheckOutcome => ({ status: "FAIL", detail });
export const skip = (detail: string): CheckOutcome => ({ status: "SKIP", detail });

import { tmpdir } from "node:os";
import { join } from "node:path";

export type ChildEnv = Record<string, string>;
type SourceEnv = Readonly<Record<string, string | undefined>>;

const BASE_NAMES = [
  "PATH",
  "SystemRoot",
  "WINDIR",
  "SYSTEMDRIVE",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "USERNAME",
  "HOME",
  "TMPDIR",
];

/** ANTHROPIC_API_KEY is here so Claude can never switch from the plan to API billing. */
const FORBIDDEN_NAMES = new Set(["SONAR_TOKEN", "GITHUB_TOKEN", "DISCORD_WEBHOOK_URL", "ANTHROPIC_API_KEY"]);

function pick(source: SourceEnv, names: readonly string[]): ChildEnv {
  const wanted = new Map(names.map((name) => [name.toUpperCase(), name]));
  const picked: ChildEnv = {};
  for (const [key, value] of Object.entries(source)) {
    const name = wanted.get(key.toUpperCase());
    if (name !== undefined && value !== undefined) picked[name] = value;
  }
  return picked;
}

const withoutForbidden = (env: ChildEnv): ChildEnv =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !FORBIDDEN_NAMES.has(name.toUpperCase())));

/** For the claude and tirion CLIs. Tirion does not start without the two app-data folders. */
export function cliEnv(source: SourceEnv = process.env): ChildEnv {
return pick(source, [...BASE_NAMES, "APPDATA", "LOCALAPPDATA", "ComSpec", "PATHEXT", "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramW6432", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS"]);
}

/** A missing credential fails at once instead of waiting for an answer all night. */
export function gitEnv(source: SourceEnv = process.env): ChildEnv {
  return { ...pick(source, BASE_NAMES), GIT_TERMINAL_PROMPT: "0" };
}

/** For a target's install and test commands. npm gets a cache of its own, apart from the user's. */
export function targetEnv(extra: ChildEnv = {}, source: SourceEnv = process.env): ChildEnv {
  return {
    ...pick(source, BASE_NAMES),
    npm_config_cache: join(tmpdir(), "debtshift-npm-cache"),
    ...withoutForbidden(extra),
  };
}

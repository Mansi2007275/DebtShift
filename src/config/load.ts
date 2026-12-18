import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseDotenv } from "dotenv";
import type { z } from "zod";
import { ConfigError } from "../errors.js";
import { ConfigFileSchema, EnvSchema, type ConfigFile, type Env } from "./schema.js";

export const CONFIG_FILE_NAME = "debtshift.config.json";

export interface Config {
  readonly file: ConfigFile;
  readonly env: Env;
}

function readOptional(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Only the path and the rule are reported. The received value could be a token. */
function describeIssues(prefix: string, error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.map(String).join(".");
    return `${path === "" ? prefix : path}: ${issue.message}`;
  });
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false }; // The parser's message quotes the file, so it is dropped.
  }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

/**
 * Reads `.env` and the config file from `rootDir`. Secrets are returned, never written to `process.env`,
 * so a child process cannot inherit them by accident. Throws one ConfigError listing every problem.
 */
export function loadConfig(rootDir: string): Config {
  const problems: string[] = [];

  const env = EnvSchema.safeParse(parseDotenv(readOptional(join(rootDir, ".env")) ?? ""));
  if (!env.success) problems.push(...describeIssues(".env", env.error));

  const text = readOptional(join(rootDir, CONFIG_FILE_NAME));
  const json = text === undefined ? undefined : parseJson(text.replace(/^\uFEFF/, ""));
  if (json === undefined) problems.push(`${CONFIG_FILE_NAME}: cannot be read`);
  else if (!json.ok) problems.push(`${CONFIG_FILE_NAME}: is not valid JSON`);

  const file = json?.ok ? ConfigFileSchema.safeParse(json.value) : undefined;
  if (file?.success === false) problems.push(...describeIssues(CONFIG_FILE_NAME, file.error));

  if (!env.success || !file?.success) throw new ConfigError(problems);
  return deepFreeze({ file: file.data, env: env.data });
}

/** The values the redactor must remove from everything that is printed or written. */
export function secretValues(env: Env): string[] {
  return [env.SONAR_TOKEN, env.GITHUB_TOKEN, env.DISCORD_WEBHOOK_URL].filter((value) => value !== undefined);
}

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { CallRecord, RetryDeps } from "../src/integrations/retry.js";

const created: string[] = [];

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "debtshift-test-"));
  created.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

/** Retries without real waiting. Records every attempt and every wait. */
export function fastRetry() {
  const records: CallRecord[] = [];
  const waits: number[] = [];
  const deps: RetryDeps = {
    log: (record) => records.push(record),
    sleep: (ms) => Promise.resolve(waits.push(ms)),
    random: () => 0,
  };
  return { deps, records, waits };
}

/** Invented values in the right shape. They are not real credentials. */
export const FAKE_SONAR = "f".repeat(40);
export const FAKE_GITHUB = `github_pat_${"A".repeat(40)}`;

export interface RawConfig {
  [key: string]: unknown;
  sonar: Record<string, unknown>;
  targets: Record<string, unknown>[];
}

export const projectConfig = (): RawConfig =>
  JSON.parse(readFileSync(new URL("../debtshift.config.json", import.meta.url), "utf8")) as RawConfig;

export function writeProject(config: unknown, env?: string): string {
  const dir = tempDir();
  writeFileSync(join(dir, "debtshift.config.json"), typeof config === "string" ? config : JSON.stringify(config));
  writeFileSync(join(dir, ".env"), env ?? `SONAR_TOKEN=${FAKE_SONAR}\nGITHUB_TOKEN=${FAKE_GITHUB}\n`);
  return dir;
}

import { join } from "node:path";
import { z } from "zod";
import type { Command, Target } from "../config/schema.js";
import { ExternalServiceError } from "../errors.js";
import { targetEnv } from "../integrations/child-env.js";
import { resolveTool, type RunProcess } from "../integrations/process.js";
import type { SonarIssue } from "../integrations/sonar.js";

export type DependencyRoot = Target["dependencyRoots"][number];
export type BumpType = "patch" | "minor" | "major";

export interface DependencyFinding {
  readonly root: string;
  readonly packageName: string;
  readonly current: string | undefined;
  readonly wanted: string;
  readonly latest: string;
  readonly bump: BumpType;
  readonly vulnerability?: { readonly severity: string };
}

const OutdatedSchema = z.record(
  z.string(),
  z.looseObject({ current: z.string().optional(), wanted: z.string(), latest: z.string() }),
);
const AuditSchema = z.looseObject({
  vulnerabilities: z.record(z.string(), z.looseObject({ severity: z.string() })).default({}),
});

function parseJson<T>(schema: z.ZodType<T>, text: string, fallback: T): T {
  try {
    const result = schema.safeParse(JSON.parse(text));
    return result.success ? result.data : fallback;
  } catch {
    return fallback;
  }
}

const isDigit = (char: string | undefined): boolean => char !== undefined && char >= "0" && char <= "9";

/** Index just past the run of ASCII digits starting at `start` (possibly `start` itself, if none). */
function digitRunEnd(text: string, start: number): number {
  let i = start;
  while (isDigit(text[i])) i++;
  return i;
}

/**
 * Finds the first `digits.digits.digits` substring, matching the old `/(\d+)\.(\d+)\.(\d+)/` regex exactly, by
 * scanning left to right instead of backtracking a regex: no catastrophic backtracking on adversarial input.
 */
function versionTriple(version: string): [number, number, number] {
  let start = 0;
  while (start < version.length) {
    if (!isDigit(version[start])) {
      start++;
      continue;
    }
    const majorEnd = digitRunEnd(version, start);
    // Every position inside [start, majorEnd) is the same digit run, so it reaches this same majorEnd and fails
    // for the same reason: jump straight past the whole run instead of retrying one character at a time (that
    // retry-by-one was the quadratic part, since digitRunEnd would rescan the run from each inner position).
    if (version[majorEnd] !== ".") {
      start = majorEnd;
      continue;
    }
    const minorEnd = digitRunEnd(version, majorEnd + 1);
    if (minorEnd === majorEnd + 1 || version[minorEnd] !== ".") {
      start = majorEnd;
      continue;
    }
    const patchEnd = digitRunEnd(version, minorEnd + 1);
    if (patchEnd === minorEnd + 1) {
      start = majorEnd;
      continue;
    }
    return [
      Number(version.slice(start, majorEnd)),
      Number(version.slice(majorEnd + 1, minorEnd)),
      Number(version.slice(minorEnd + 1, patchEnd)),
    ];
  }
  return [0, 0, 0];
}

export function bumpType(from: string, to: string): BumpType {
  const [fMajor, fMinor] = versionTriple(from);
  const [tMajor, tMinor] = versionTriple(to);
  if (tMajor !== fMajor) return "major";
  if (tMinor !== fMinor) return "minor";
  return "patch";
}

export interface DependencyScanOptions {
  /** A checked-out, safety-scanned copy of the base branch (see `GitClient.ensureDependencyCheckout`). */
  readonly checkoutPath: string;
  readonly install: readonly Command[];
  readonly roots: readonly DependencyRoot[];
  readonly run: RunProcess;
}

async function runInRoot(run: RunProcess, cwd: string, args: readonly string[], timeoutMs: number) {
  const tool = resolveTool("npm");
  return run({ command: tool.command, args: [...tool.prefix, ...args], cwd, env: targetEnv(), timeoutMs });
}

/**
 * `npm outdated --json` and `npm audit --json` in every configured dependency root of a checked-out target
 * (docs/VERIFIED.md, Decisions #2: "Dependency jobs are on"). Patch/minor bumps and known vulnerabilities become
 * jobs through `toDependencyIssue`; a major bump is always flagged by `risk.ts`'s `majorDependencyBump`.
 */
export async function scanDependencies(options: DependencyScanOptions): Promise<DependencyFinding[]> {
  const findings: DependencyFinding[] = [];
  for (const root of options.roots) {
    if (root.manager !== "npm") {
      throw new ExternalServiceError("process", `dependency root ${root.cwd}: ${root.manager} is not supported yet`);
    }
    const cwd = join(options.checkoutPath, root.cwd);
    for (const command of options.install) {
      const tool = resolveTool(command.command);
      const run = await options.run({
        command: tool.command,
        args: [...tool.prefix, ...command.args],
        cwd: join(options.checkoutPath, command.cwd),
        env: targetEnv(command.env),
        timeoutMs: command.timeoutSeconds * 1000,
      });
      if (run.timedOut || run.exitCode !== 0) {
        throw new ExternalServiceError("process", `install before the dependency scan failed in ${command.cwd}`);
      }
    }
    // Both commands can exit non-zero just because they found something to report; only their JSON is read.
    const outdatedRun = await runInRoot(options.run, cwd, ["outdated", "--json"], 60_000);
    const auditRun = await runInRoot(options.run, cwd, ["audit", "--json"], 60_000);
    const outdated = parseJson(OutdatedSchema, outdatedRun.stdout, {});
    const audit = parseJson(AuditSchema, auditRun.stdout, { vulnerabilities: {} });

    for (const [packageName, info] of Object.entries(outdated)) {
      const from = info.current ?? info.wanted;
      const vulnerability = audit.vulnerabilities[packageName];
      findings.push({
        root: root.cwd,
        packageName,
        current: info.current,
        wanted: info.wanted,
        latest: info.latest,
        bump: bumpType(from, info.latest),
        ...(vulnerability === undefined ? {} : { vulnerability: { severity: vulnerability.severity } }),
      });
    }
  }
  return findings;
}

/** One dependency finding, shaped exactly like a SonarQube issue so it flows through the same pipeline. */
export function toDependencyIssue(finding: DependencyFinding, targetId: string): SonarIssue {
  const filePath = finding.root === "." ? "package.json" : `${finding.root}/package.json`;
  const type = finding.vulnerability === undefined ? "CODE_SMELL" : "VULNERABILITY";
  const severity =
    finding.vulnerability?.severity.toUpperCase() ?? (finding.bump === "major" ? "MAJOR" : finding.bump === "minor" ? "MINOR" : "INFO");
  const from = finding.current ?? "unknown";
  const message =
    finding.vulnerability === undefined
      ? `${finding.packageName} ${from} is outdated; latest is ${finding.latest} (${finding.bump} bump)`
      : `${finding.packageName} ${from} has a known ${finding.vulnerability.severity} vulnerability; latest is ${finding.latest}`;
  return {
    key: `dep:${targetId}:${filePath}:${finding.packageName}`,
    rule: `npm:outdated:${finding.packageName}`,
    severity,
    type,
    component: `${targetId}:${filePath}`,
    filePath,
    line: undefined,
    textRange: undefined,
    message,
    effortMinutes: finding.bump === "major" ? 60 : 10,
    tags: ["dependency", finding.bump],
  };
}

export const isDependencyIssue = (issue: SonarIssue): boolean => issue.key.startsWith("dep:");

import type { ChangedFile } from "../integrations/git.js";

export interface DiffGuardLimits {
  readonly maxFilesChanged: number;
  readonly maxChangedLines: number;
}

export interface DiffGuardInput {
  readonly diff: string;
  readonly changedFiles: readonly ChangedFile[];
  readonly limits: DiffGuardLimits;
  /** The issue's own file plus its test-file candidates (src/guards/repo-probe.ts's testFileCandidates). */
  readonly allowedPaths: readonly string[];
}

export interface DiffGuardResult {
  readonly ok: boolean;
  /** Each one names its rule before the colon, for example "forbidden_comment: ...". */
  readonly violations: readonly string[];
}

const FORBIDDEN_MARKERS = ["NOSONAR", "eslint-disable", "@ts-nocheck", "@ts-ignore", "istanbul ignore", "c8 ignore"];
/** A bare `@ts-expect-error` with nothing readable after it on the same line: no reason given. */
const TS_EXPECT_ERROR_NO_REASON = /@ts-expect-error\s*(?:\*\/\s*)?$/;
const SKIPPED_TEST_CALL = /\b(?:it|test|describe)\.(?:skip|only)\(|\bxit\(|\bxdescribe\(/;
const TEST_FILE = /\.(?:test|spec)\.[^./]+$|(?:^|\/)(?:tests?|__tests__)\//i;

const PROTECTED_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)\.github\//,
  /(?:^|\/)\.gitlab-ci\.ya?ml$/i,
  /(?:^|\/)azure-pipelines\.ya?ml$/i,
  /(?:^|\/)package-lock\.json$/,
  /(?:^|\/)pnpm-lock\.yaml$/,
  /(?:^|\/)yarn\.lock$/,
  /(?:^|\/)\.env(?:\..+)?$/,
  /(?:^|\/)\.?eslintrc(?:\..+)?$/i,
  /(?:^|\/)eslint\.config\.[cm]?[jt]s$/i,
  /(?:^|\/)tsconfig(?:\..+)?\.json$/i,
  /(?:^|\/)sonar-project\.properties$/,
];

function addedLinesOf(diff: string): string[] {
  return diff.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++"));
}

function countChangedLines(diff: string): number {
  return diff
    .split("\n")
    .filter((line) => (line.startsWith("+") && !line.startsWith("+++")) || (line.startsWith("-") && !line.startsWith("---")))
    .length;
}

/**
 * Blocks everything Prompt 06 names: a suppress comment, a deleted or skipped test, too many files or lines, a
 * change to a protected path, or a change outside the issue's own file and its test file. Pure and deterministic;
 * one call per Fixer `guard` step, before the diff is ever committed.
 */
export function checkDiff(input: DiffGuardInput): DiffGuardResult {
  const violations: string[] = [];
  const added = addedLinesOf(input.diff);

  for (const marker of FORBIDDEN_MARKERS) {
    if (added.some((line) => line.toLowerCase().includes(marker.toLowerCase()))) {
      violations.push(`forbidden_comment: an added line carries ${marker}`);
    }
  }
  if (added.some((line) => TS_EXPECT_ERROR_NO_REASON.test(line))) {
    violations.push("forbidden_comment: @ts-expect-error with no reason");
  }
  if (added.some((line) => SKIPPED_TEST_CALL.test(line))) {
    violations.push("test_skipped: an added line calls .skip(, .only(, xit( or xdescribe(");
  }

  const deletedTest = input.changedFiles.find((f) => f.status === "deleted" && TEST_FILE.test(f.path));
  if (deletedTest !== undefined) violations.push(`test_deleted: ${deletedTest.path}`);

  if (input.changedFiles.length > input.limits.maxFilesChanged) {
    violations.push(`too_many_files: ${input.changedFiles.length} files changed, limit ${input.limits.maxFilesChanged}`);
  }
  const changedLines = countChangedLines(input.diff);
  if (changedLines > input.limits.maxChangedLines) {
    violations.push(`too_many_lines: ${changedLines} lines changed, limit ${input.limits.maxChangedLines}`);
  }

  const protectedHit = input.changedFiles.find((f) => PROTECTED_PATTERNS.some((pattern) => pattern.test(f.path)));
  if (protectedHit !== undefined) violations.push(`protected_path: ${protectedHit.path}`);

  const outOfScope = input.changedFiles.filter((f) => !input.allowedPaths.includes(f.path));
  if (outOfScope.length > 0) {
    violations.push(`out_of_scope: ${outOfScope.map((f) => f.path).join(", ")}`);
  }

  return { ok: violations.length === 0, violations };
}

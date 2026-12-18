import { posix } from "node:path";
import { GuardBlockedError } from "../errors.js";

export type SafetyRule = "hidden_code" | "long_line" | "startup_loader";

export interface SafetyFinding {
  readonly path: string;
  readonly rule: SafetyRule;
  readonly line: number;
}

export interface RepoFile {
  readonly path: string;
  readonly size: number;
}

export const MAX_SCANNED_BYTES = 1024 * 1024;
const HIDDEN_GAP = 200;
const MAX_LINE = 5_000;

const LOCKFILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock"]);
const SKIPPED_FOLDERS = new Set(["dist", "vendor"]);
const MEDIA = /\.(png|jpe?g|gif|webp|avif|ico|bmp|svg|pdf|woff2?|ttf|otf|eot)$/i;
const CODE =
  /\.([cm]?[jt]sx?|vue|svelte|py|rb|php|pl|lua|go|rs|java|kt|cs|sh|bash|ps1|psm1|bat|cmd|ya?ml|toml|ini|cfg|conf|css|scss|html?)$/i;

export function shouldScan(file: RepoFile): boolean {
  const name = posix.basename(file.path);
  return (
    file.size <= MAX_SCANNED_BYTES &&
    !LOCKFILES.has(name) &&
    !/\.min\./i.test(name) &&
    !MEDIA.test(name) &&
    !posix
      .dirname(file.path)
      .split("/")
      .some((folder) => SKIPPED_FOLDERS.has(folder))
  );
}

/** Dotfiles such as .eslintrc count as extensionless. JSON data cannot run, so only package.json is included. */
const isCode = (path: string) =>
  CODE.test(path) || posix.extname(path) === "" || posix.basename(path) === "package.json";

/** True when a long run of blanks pushes later text out of view. A loop, because a regex here could be very slow. */
function hasHiddenText(line: string): boolean {
  let gap = 0;
  for (const char of line) {
    if (/\s/.test(char)) gap += 1;
    else if (gap >= HIDDEN_GAP) return true;
    else gap = 0;
  }
  return false;
}

/**
 * A file without an extension counts as data only when its first byte is NUL, as in .DS_Store: no script can start
 * like that. A NUL further on proves nothing, because it could be hidden in a comment.
 */
function isBinaryData(path: string, text: string): boolean {
  if (!isCode(path)) return text.includes("\0");
  return posix.extname(path) === "" && text.startsWith("\0");
}

export function scanText(path: string, text: string): SafetyFinding[] {
  const code = isCode(path);
  if (isBinaryData(path, text)) return [];
  const findings: SafetyFinding[] = [];
  text.split("\n").forEach((line, index) => {
    if (hasHiddenText(line)) findings.push({ path, rule: "hidden_code", line: index + 1 });
    if (code && line.length > MAX_LINE) findings.push({ path, rule: "long_line", line: index + 1 });
  });
  return findings;
}

function scriptsOf(packageJson: string): string[] {
  try {
    const parsed = JSON.parse(packageJson) as { scripts?: unknown } | null;
    const scripts = parsed?.scripts;
    if (scripts === null || typeof scripts !== "object") return [];
    return Object.values(scripts).filter((script) => typeof script === "string");
  } catch {
    return [];
  }
}

const withoutExtension = (path: string) => path.slice(0, path.length - posix.extname(path).length);

/** Finds package.json files whose scripts start a file that another rule already blocked. */
export function findStartupLoaders(
  packageFiles: ReadonlyMap<string, string>,
  blocked: ReadonlySet<string>,
): SafetyFinding[] {
  const targets = new Set([...blocked].flatMap((path) => [path, withoutExtension(path)]));
  const findings: SafetyFinding[] = [];
  for (const [path, text] of packageFiles) {
    const words = scriptsOf(text).flatMap((script) => script.split(/[\s"';&|()]+/));
    const starts = words.some((word) => word !== "" && targets.has(posix.join(posix.dirname(path), word)));
    if (starts) findings.push({ path, rule: "startup_loader", line: 1 });
  }
  return findings;
}

export interface SafetyReport {
  readonly scanned: number;
  readonly skipped: number;
}

/**
 * Reads a target's files as text and throws when one looks like hidden code. Nothing from the repo is run.
 * There is no override: a false positive is a question for a person. A pass does not prove a repo is safe.
 */
export async function assertRepoSafe(
  files: readonly RepoFile[],
  readText: (file: RepoFile) => Promise<string>,
): Promise<SafetyReport> {
  const scannable = files.filter(shouldScan);
  const packages = new Map<string, string>();
  const findings: SafetyFinding[] = [];
  for (const file of scannable) {
    const text = await readText(file);
    findings.push(...scanText(file.path, text));
    if (posix.basename(file.path) === "package.json") packages.set(file.path, text);
  }
  findings.push(...findStartupLoaders(packages, new Set(findings.map((finding) => finding.path))));
  if (findings.length > 0) {
    const list = findings.slice(0, 20).map((f) => `${f.path}:${f.line} (${f.rule})`);
    const more = findings.length > 20 ? ` and ${findings.length - 20} more` : "";
    throw new GuardBlockedError("repo_safety", `${list.join(", ")}${more}`);
  }
  return { scanned: scannable.length, skipped: files.length - scannable.length };
}

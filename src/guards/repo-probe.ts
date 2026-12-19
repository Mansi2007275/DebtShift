import type { GitHubClient } from "../integrations/github.js";
import type { SonarIssue } from "../integrations/sonar.js";

export interface RepoProbe {
  hasTestFile(filePath: string): Promise<boolean>;
  touchesExportedSymbol(filePath: string, issue: SonarIssue): Promise<boolean>;
}

/**
 * Looks like an exported or public declaration. This is Scout's own best-effort reading of a few lines of source,
 * not a verified API (docs/VERIFIED.md has no entry for "does this change a public symbol"), so it can only ever
 * add a risk point, never remove one.
 */
const EXPORT_PATTERN = /\bexport\b|\bmodule\.exports\b|\bpublic\s+(class|interface|static|final)\b/;

function splitExtension(path: string): { base: string; ext: string } {
  const dot = path.lastIndexOf(".");
  const slash = path.lastIndexOf("/");
  if (dot === -1 || dot < slash) return { base: path, ext: "" };
  return { base: path.slice(0, dot), ext: path.slice(dot) };
}

/** Candidate test file paths for a source file, by the conventions this crew's targets actually use. */
export function testFileCandidates(filePath: string): string[] {
  const { base, ext } = splitExtension(filePath);
  const slash = base.lastIndexOf("/");
  const dir = slash === -1 ? "" : base.slice(0, slash);
  const name = slash === -1 ? base : base.slice(slash + 1);
  const joined = (...parts: string[]) => parts.filter((p) => p !== "").join("/");
  const candidates = new Set<string>([
    `${base}.test${ext}`,
    `${base}.spec${ext}`,
    joined(dir, "test", `${name}.test${ext}`),
    joined(dir, "tests", `${name}.test${ext}`),
    joined(dir, "__tests__", `${name}${ext}`),
  ]);
  if (dir.includes("/src/") || dir.startsWith("src/") || dir === "src") {
    candidates.add(`${dir.replace(/(^|\/)src(\/|$)/, "$1test$2")}/${name}.test${ext}`.replaceAll(/\/+/g, "/"));
    candidates.add(`${dir.replace(/(^|\/)src(\/|$)/, "$1tests$2")}/${name}.test${ext}`.replaceAll(/\/+/g, "/"));
  }
  return [...candidates];
}

/** Built from `GitHubClient.getFileContent` against the target's base branch. */
export function createGitHubRepoProbe(github: Pick<GitHubClient, "getFileContent">, ref: string): RepoProbe {
  return {
    async hasTestFile(filePath) {
      for (const candidate of testFileCandidates(filePath)) {
        if ((await github.getFileContent(candidate, ref)) !== undefined) return true;
      }
      return false;
    },
    async touchesExportedSymbol(filePath, issue) {
      const content = await github.getFileContent(filePath, ref);
      if (content === undefined) return false;
      const line = issue.textRange?.startLine ?? issue.line;
      if (line === undefined) return EXPORT_PATTERN.test(content);
      const lines = content.split("\n");
      const window = lines.slice(Math.max(0, line - 3), line + 2).join("\n");
      return EXPORT_PATTERN.test(window);
    },
  };
}

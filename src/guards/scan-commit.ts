import { GuardBlockedError } from "../errors.js";
import { assertRepoSafe, type RepoFile, type SafetyReport } from "./repo-safety.js";

/** Reads every file of a commit from git as text and runs the safety scan. Nothing is checked out or run. */
export async function assertCommitSafe(
  git: (args: string[]) => Promise<string>,
  commit: string,
): Promise<SafetyReport> {
  const shaByPath = new Map<string, string>();
  const files: RepoFile[] = [];
  for (const entry of (await git(["ls-tree", "-r", "-l", "-z", commit])).split("\0")) {
    const match = /^\d+ blob ([0-9a-f]+) +(\d+)\t([\s\S]+)$/.exec(entry);
    if (match === null) continue; // The end of the list, or a submodule, whose files are never downloaded.
    const [, sha = "", size = "", path = ""] = match;
    shaByPath.set(path, sha);
    files.push({ path, size: Number(size) });
  }
  if (files.length === 0) throw new GuardBlockedError("repo_safety", "the repo has no files to scan");
  return assertRepoSafe(files, (file) => git(["cat-file", "blob", shaByPath.get(file.path) ?? ""]));
}

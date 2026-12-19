import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = fileURLToPath(new URL("../src", import.meta.url));
const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts"));

const FORBIDDEN: [string, RegExp][] = [
  ["merges a pull request", /pulls\.merge|repos\.merge|\/merges?\b|mergePullRequest|AutoMerge|["']merge["']/i],
  ["pushes with force", /--force\b|--force-with-lease/],
  ["changes a quality gate", /qualitygates\/(?!project_status)/],
];

describe("src never", () => {
  it("is empty, or this test would prove nothing", () => expect(files.length).toBeGreaterThan(20));

  it.each(FORBIDDEN)("%s", (_, pattern) => {
    expect(files.filter((file) => pattern.test(readFileSync(join(src, file), "utf8")))).toEqual([]);
  });

  it("has patterns that do match such calls", () => {
    const calls = ["octokit.rest.pulls.merge({})", '["push", "--force"]', "api/qualitygates/select?x"];
    calls.forEach((call, i) => expect(call).toMatch(FORBIDDEN[i]?.[1] ?? /$^/));
    expect("PUT /repos/a/b/pulls/1/merge").toMatch(FORBIDDEN[0]?.[1] ?? /$^/);
  });
});

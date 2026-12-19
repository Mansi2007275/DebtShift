import { describe, expect, it } from "vitest";
import { createGitHubRepoProbe, testFileCandidates } from "../src/guards/repo-probe.js";
import { issue } from "./pipeline-helpers.js";

describe("testFileCandidates", () => {
  it("offers sibling .test and .spec files, and a src/ -> test/ sibling tree", () => {
    const candidates = testFileCandidates("src/utils/date.js");
    expect(candidates).toContain("src/utils/date.test.js");
    expect(candidates).toContain("src/utils/date.spec.js");
    expect(candidates).toContain("src/utils/test/date.test.js");
    expect(candidates).toContain("test/utils/date.test.js");
  });

  it("works for a file with no directory", () => {
    expect(testFileCandidates("index.js")).toContain("index.test.js");
  });
});

function fakeGitHub(files: Record<string, string>) {
  return { getFileContent: (path: string) => Promise.resolve(files[path]) };
}

describe("createGitHubRepoProbe", () => {
  it("says a test file exists once any candidate is readable", async () => {
    const probe = createGitHubRepoProbe(fakeGitHub({ "src/foo.test.js": "it('x', () => {})" }), "master");
    expect(await probe.hasTestFile("src/foo.js")).toBe(true);
  });

  it("says no test file exists when none of the candidates are readable", async () => {
    const probe = createGitHubRepoProbe(fakeGitHub({}), "master");
    expect(await probe.hasTestFile("src/foo.js")).toBe(false);
  });

  it("finds an export near the issue's line", async () => {
    const content = ["line1", "line2", "export function fix() {}", "line4", "line5"].join("\n");
    const probe = createGitHubRepoProbe(fakeGitHub({ "src/foo.js": content }), "master");
    const near = { ...issue("K", "src/foo.js"), line: 3, textRange: undefined };
    expect(await probe.touchesExportedSymbol("src/foo.js", near)).toBe(true);
  });

  it("finds no export far from the issue's line", async () => {
    const content = ["export const x = 1;", "", "", "", "", "", "", "function helper() {}"].join("\n");
    const probe = createGitHubRepoProbe(fakeGitHub({ "src/foo.js": content }), "master");
    const far = { ...issue("K", "src/foo.js"), line: 8, textRange: undefined };
    expect(await probe.touchesExportedSymbol("src/foo.js", far)).toBe(false);
  });

  it("says no when the file cannot be read at all", async () => {
    const probe = createGitHubRepoProbe(fakeGitHub({}), "master");
    expect(await probe.touchesExportedSymbol("src/gone.js", issue("K", "src/gone.js"))).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { checkDiff, type DiffGuardInput } from "../src/guards/diff-guard.js";

const limits = { maxFilesChanged: 3, maxChangedLines: 60 };
const base: DiffGuardInput = {
  diff: "+line one\n",
  changedFiles: [{ path: "src/a.js", status: "modified" }],
  limits,
  allowedPaths: ["src/a.js", "src/a.test.js"],
};

describe("checkDiff", () => {
  it("passes a clean small diff on the issue's own file", () => {
    expect(checkDiff(base)).toEqual({ ok: true, violations: [] });
  });

  it.each(["NOSONAR", "eslint-disable", "@ts-nocheck", "@ts-ignore", "istanbul ignore next", "c8 ignore next"])(
    "blocks an added line with %s",
    (marker) => {
      const result = checkDiff({ ...base, diff: `+// ${marker}\n` });
      expect(result.ok).toBe(false);
      expect(result.violations[0]).toContain("forbidden_comment");
    },
  );

  it("blocks @ts-expect-error with no reason, but allows one with a reason", () => {
    expect(checkDiff({ ...base, diff: "+// @ts-expect-error\n" }).ok).toBe(false);
    expect(checkDiff({ ...base, diff: "+// @ts-expect-error: the vendor type is wrong here\n" }).ok).toBe(true);
  });

  it.each(["it.skip(", "it.only(", "test.skip(", "describe.only(", "xit(", "xdescribe("])(
    "blocks an added %s call",
    (call) => {
      const result = checkDiff({ ...base, diff: `+${call}"x", () => {});\n` });
      expect(result.ok).toBe(false);
      expect(result.violations[0]).toContain("test_skipped");
    },
  );

  it("blocks a deleted test file", () => {
    const result = checkDiff({ ...base, changedFiles: [{ path: "tests/a.test.js", status: "deleted" }] });
    expect(result.violations).toContain("test_deleted: tests/a.test.js");
  });

  it("blocks more files than the limit", () => {
    const changedFiles = [
      { path: "a.js", status: "modified" as const },
      { path: "b.js", status: "modified" as const },
      { path: "c.js", status: "modified" as const },
      { path: "d.js", status: "modified" as const },
    ];
    const result = checkDiff({ ...base, changedFiles, allowedPaths: changedFiles.map((f) => f.path) });
    expect(result.violations.some((v) => v.startsWith("too_many_files"))).toBe(true);
  });

  it("blocks more changed lines than the limit", () => {
    const diff = Array.from({ length: 61 }, () => "+x").join("\n");
    const result = checkDiff({ ...base, diff });
    expect(result.violations.some((v) => v.startsWith("too_many_lines"))).toBe(true);
  });

  it.each([
    ".github/workflows/ci.yml",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    ".env",
    ".env.production",
    ".eslintrc.json",
    "eslint.config.js",
    "tsconfig.json",
    "sonar-project.properties",
  ])("blocks a change to the protected path %s", (path) => {
    const result = checkDiff({ ...base, changedFiles: [{ path, status: "modified" }], allowedPaths: [path] });
    expect(result.violations.some((v) => v.startsWith("protected_path"))).toBe(true);
  });

  it("blocks a change outside the issue's own file and its test file", () => {
    const result = checkDiff({ ...base, changedFiles: [{ path: "src/other.js", status: "modified" }] });
    expect(result.violations).toContain("out_of_scope: src/other.js");
  });

  it("allows the issue's own file together with its test file", () => {
    const changedFiles = [
      { path: "src/a.js", status: "modified" as const },
      { path: "src/a.test.js", status: "modified" as const },
    ];
    expect(checkDiff({ ...base, changedFiles }).ok).toBe(true);
  });

  it("reports every violation at once, not just the first", () => {
    const result = checkDiff({ ...base, diff: "+// NOSONAR\n", changedFiles: [{ path: ".env", status: "modified" }] });
    expect(result.violations.length).toBeGreaterThan(1);
  });
});

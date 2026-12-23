import { describe, expect, it } from "vitest";
import { bumpType, scanDependencies, toDependencyIssue, type DependencyFinding } from "../src/guards/dependency-scan.js";
import type { ProcessResult, RunProcess } from "../src/integrations/process.js";

const ok = (stdout: string): ProcessResult => ({ exitCode: 0, stdout, stderr: "", timedOut: false, durationMs: 1 });

function fakeRun(byArgs: Record<string, ProcessResult>): { run: RunProcess; calls: string[][] } {
  const calls: string[][] = [];
  const run: RunProcess = (request) => {
    calls.push([...request.args]);
    const key = request.args.join(" ");
    const match = Object.entries(byArgs).find(([pattern]) => key.includes(pattern));
    return Promise.resolve(match?.[1] ?? ok(""));
  };
  return { run, calls };
}

describe("bumpType", () => {
  it.each([
    ["1.2.3", "1.2.4", "patch"],
    ["1.2.3", "1.3.0", "minor"],
    ["1.2.3", "2.0.0", "major"],
  ])("from %s to %s is %s", (from, to, expected) => {
    expect(bumpType(from, to)).toBe(expected);
  });

  it("treats a version with no digit.digit.digit triple as 0.0.0 (edge case)", () => {
    expect(bumpType("unknown", "unknown")).toBe("patch");
  });

  it("finds the first digit.digit.digit triple even with a leading non-digit prefix", () => {
    expect(bumpType("v1.2.3", "v2.0.0")).toBe("major");
  });

  it("handles a very long input without hanging (no catastrophic backtracking)", () => {
    const longDigits = "9".repeat(50_000);
    const started = Date.now();
    expect(bumpType(longDigits, longDigits)).toBe("patch");
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("toDependencyIssue", () => {
  const finding: DependencyFinding = { root: "backend", packageName: "left-pad", current: "1.0.0", wanted: "1.0.0", latest: "1.0.1", bump: "patch" };

  it("is a CODE_SMELL naming the package.json of its root, keyed so it never collides with a Sonar issue", () => {
    const result = toDependencyIssue(finding, "t1");
    expect(result).toMatchObject({
      key: "dep:t1:backend/package.json:left-pad",
      rule: "npm:outdated:left-pad",
      type: "CODE_SMELL",
      filePath: "backend/package.json",
      tags: ["dependency", "patch"],
    });
  });

  it("becomes a VULNERABILITY when npm audit also flagged the package", () => {
    const result = toDependencyIssue({ ...finding, vulnerability: { severity: "high" } }, "t1");
    expect(result).toMatchObject({ type: "VULNERABILITY", severity: "HIGH" });
    expect(result.message).toMatch(/known high vulnerability/);
  });

  it("a major bump gets severity MAJOR and more effort", () => {
    const result = toDependencyIssue({ ...finding, bump: "major" }, "t1");
    expect(result).toMatchObject({ severity: "MAJOR", effortMinutes: 60 });
  });
});

describe("scanDependencies", () => {
  const install = [{ cwd: "backend", command: "npm" as const, args: ["ci"], env: {}, timeoutSeconds: 10 }];

  it("reads outdated packages and matches them against npm audit's findings", async () => {
    const { run } = fakeRun({
      outdated: ok(JSON.stringify({ "left-pad": { current: "1.0.0", wanted: "1.0.0", latest: "1.0.1" } })),
      "audit --json": ok(JSON.stringify({ vulnerabilities: { "left-pad": { severity: "high" } } })),
    });
    const findings = await scanDependencies({ checkoutPath: "/repo", install, roots: [{ cwd: "backend", manager: "npm" }], run });
    expect(findings).toEqual([
      {
        root: "backend",
        packageName: "left-pad",
        current: "1.0.0",
        wanted: "1.0.0",
        latest: "1.0.1",
        bump: "patch",
        vulnerability: { severity: "high" },
      },
    ]);
  });

  it("never throws on unreadable JSON: it is read as no findings", async () => {
    const { run } = fakeRun({ outdated: ok("not json"), "audit --json": ok("not json either") });
    await expect(
      scanDependencies({ checkoutPath: "/repo", install, roots: [{ cwd: "backend", manager: "npm" }], run }),
    ).resolves.toEqual([]);
  });

  it("refuses a pnpm root", async () => {
    const { run } = fakeRun({});
    await expect(
      scanDependencies({ checkoutPath: "/repo", install: [], roots: [{ cwd: ".", manager: "pnpm" }], run }),
    ).rejects.toMatchObject({ code: "EXTERNAL_SERVICE" });
  });

  it("fails loudly when the install before the scan fails", async () => {
    const run: RunProcess = () => Promise.resolve({ exitCode: 1, stdout: "", stderr: "boom", timedOut: false, durationMs: 1 });
    await expect(
      scanDependencies({ checkoutPath: "/repo", install, roots: [{ cwd: "backend", manager: "npm" }], run }),
    ).rejects.toMatchObject({ code: "EXTERNAL_SERVICE" });
  });
});

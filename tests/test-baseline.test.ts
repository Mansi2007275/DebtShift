import { describe, expect, it } from "vitest";
import { judgeJestReport } from "../src/guards/test-baseline.js";

const report = (assertions: [string, string][], status = "failed") =>
  JSON.stringify({
    testResults: [
      {
        name: "/repo/tests/api.test.js",
        status,
        assertionResults: assertions.map(([fullName, result]) => ({ fullName, status: result })),
      },
    ],
  });

describe("judgeJestReport", () => {
  it("separates known failures from new ones", () => {
    const text = report([
      ["a", "passed"],
      ["old", "failed"],
      ["new", "failed"],
    ]);
    expect(judgeJestReport(text, ["old", "gone"])).toEqual({
      passed: 1,
      knownFailures: ["old"],
      newFailures: ["new"],
      recovered: ["gone"],
    });
  });

  it("treats a suite that crashed on load as a new failure", () => {
    expect(judgeJestReport(report([]), []).newFailures).toEqual(["suite did not run: api.test.js"]);
  });

  it.each(["", "{}"])("refuses an unreadable report %j", (text) => {
    expect(() => judgeJestReport(text, [])).toThrow(/missing or unreadable/);
  });
});

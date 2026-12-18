import { z } from "zod";
import { DebtShiftError } from "../errors.js";

const JestReportSchema = z.looseObject({
  testResults: z.array(
    z.looseObject({
      name: z.string(),
      status: z.string(),
      assertionResults: z.array(z.looseObject({ status: z.string(), fullName: z.string() })),
    }),
  ),
});

export interface TestVerdict {
  readonly passed: number;
  /** Failures already present on the base branch. */
  readonly knownFailures: readonly string[];
  readonly newFailures: readonly string[];
  /** Known failures that did not fail this time. */
  readonly recovered: readonly string[];
}

/** Compares a Jest JSON report with the failures we already know about. */
export function judgeJestReport(text: string, known: readonly string[]): TestVerdict {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  const report = JestReportSchema.safeParse(json);
  if (!report.success) throw new DebtShiftError("TEST_REPORT_INVALID", "the Jest report is missing or unreadable");

  const assertions = report.data.testResults.flatMap((suite) => suite.assertionResults);
  const failed = assertions.filter((a) => a.status === "failed").map((a) => a.fullName);
  // A suite that crashes on load has no assertions, so it would otherwise look like zero failures.
  const crashed = report.data.testResults
    .filter((suite) => suite.status === "failed" && !suite.assertionResults.some((a) => a.status === "failed"))
    .map((suite) => `suite did not run: ${suite.name.split(/[\\/]/).at(-1) ?? suite.name}`);
  return {
    passed: assertions.filter((a) => a.status === "passed").length,
    knownFailures: failed.filter((name) => known.includes(name)),
    newFailures: [...failed.filter((name) => !known.includes(name)), ...crashed],
    recovered: known.filter((name) => !failed.includes(name)),
  };
}

import { describe, expect, it } from "vitest";
import { isBorderline, scoreIssue, type RiskContext } from "../src/guards/risk.js";
import { issue } from "./pipeline-helpers.js";

const baseContext: RiskContext = {
  hasTestFile: true,
  changesExportedSymbol: false,
  ruleFailedTwiceBefore: false,
  riskThreshold: 40,
};

describe("scoreIssue", () => {
  it.each(["VULNERABILITY", "SECURITY_HOTSPOT"])("always sends a %s to a human, whatever the context", (type) => {
    const result = scoreIssue({ ...issue("K"), type, severity: "MINOR", effortMinutes: 1 }, baseContext);
    expect(result).toMatchObject({ verdict: "needs_human", score: 100 });
    expect(result.reasons[0]).toMatch(/always need a human/);
  });

  it.each(["BLOCKER", "CRITICAL"])("adds 30 for severity %s", (severity) => {
    const result = scoreIssue({ ...issue("K"), severity, effortMinutes: 15 }, baseContext);
    expect(result.score).toBe(30);
    expect(result.reasons).toEqual([`Severity is ${severity} (+30)`]);
  });

  it("adds 20 when the effort is over 30 minutes", () => {
    const result = scoreIssue({ ...issue("K"), effortMinutes: 31 }, baseContext);
    expect(result.score).toBe(20);
    expect(result.reasons).toContain("Estimated effort is 31 minutes, over 30 (+20)");
  });

  it("adds 20 when no test file covers the source file", () => {
    const result = scoreIssue({ ...issue("K"), effortMinutes: 11 }, { ...baseContext, hasTestFile: false });
    expect(result.score).toBe(20);
    expect(result.reasons[0]).toContain("No test file covers src/K.js");
  });

  it("adds 15 when the fix touches an exported or public symbol", () => {
    const result = scoreIssue({ ...issue("K"), effortMinutes: 11 }, { ...baseContext, changesExportedSymbol: true });
    expect(result.score).toBe(15);
    expect(result.reasons).toContain("Fixing this changes an exported or public symbol (+15)");
  });

  it("adds 25 when the rule failed twice before", () => {
    const result = scoreIssue({ ...issue("K"), effortMinutes: 11 }, { ...baseContext, ruleFailedTwiceBefore: true });
    expect(result.score).toBe(25);
    expect(result.reasons).toContain("Rule javascript:S7773 failed twice before (+25)");
  });

  it("subtracts 10 for a CODE_SMELL with 10 minutes of effort or less", () => {
    const result = scoreIssue({ ...issue("K"), type: "CODE_SMELL", effortMinutes: 10 }, baseContext);
    expect(result.score).toBe(-10);
    expect(result.verdict).toBe("queue");
  });

  it("does not subtract for a CODE_SMELL with more than 10 minutes of effort", () => {
    const result = scoreIssue({ ...issue("K"), type: "CODE_SMELL", effortMinutes: 11 }, baseContext);
    expect(result.score).toBe(0);
  });

  it("the LLM signal only adds, and is read from its own reason sentence", () => {
    const result = scoreIssue(
      { ...issue("K"), effortMinutes: 11 },
      { ...baseContext, runtimeBehaviourChange: { reason: "it touches a loop" } },
    );
    expect(result.score).toBe(15);
    expect(result.reasons[0]).toContain("it touches a loop");
  });

  it("a major dependency bump always needs a human", () => {
    const result = scoreIssue(issue("K"), { ...baseContext, majorDependencyBump: true });
    expect(result).toMatchObject({ verdict: "needs_human", score: 100 });
  });

  it("needs a human once the total score is over the threshold", () => {
    const result = scoreIssue(
      { ...issue("K"), severity: "BLOCKER", effortMinutes: 31 },
      { ...baseContext, hasTestFile: false, riskThreshold: 40 },
    );
    expect(result.score).toBe(70);
    expect(result.verdict).toBe("needs_human");
  });

  it("queues a score exactly at the threshold", () => {
    const result = scoreIssue({ ...issue("K"), severity: "BLOCKER", effortMinutes: 15 }, { ...baseContext, riskThreshold: 30 });
    expect(result.score).toBe(30);
    expect(result.verdict).toBe("queue");
  });

  it("every reason is a plain sentence that names its own points", () => {
    const result = scoreIssue({ ...issue("K"), severity: "BLOCKER", effortMinutes: 15 }, baseContext);
    expect(result.reasons.every((r) => /\(\+?-?\d+\)$/.test(r))).toBe(true);
  });
});

describe("isBorderline", () => {
  it("is true from threshold-10 (exclusive) to threshold (inclusive)", () => {
    expect(isBorderline(30, 40)).toBe(false);
    expect(isBorderline(31, 40)).toBe(true);
    expect(isBorderline(40, 40)).toBe(true);
    expect(isBorderline(41, 40)).toBe(false);
  });
});

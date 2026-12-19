import type { SonarIssue } from "../integrations/sonar.js";

export type RiskVerdict = "queue" | "needs_human";

export interface RiskContext {
  /** False when no test file was found for the issue's source file. */
  readonly hasTestFile: boolean;
  /** True when the line the issue points at looks like it exports or publishes a symbol. */
  readonly changesExportedSymbol: boolean;
  /** True when this rule was SKIPPED at least twice before, read from `src/memory/learning.ts`. */
  readonly ruleFailedTwiceBefore: boolean;
  readonly riskThreshold: number;
  /** Set once the LLM said yes to "could fixing this change runtime behaviour?". Never used to lower a score. */
  readonly runtimeBehaviourChange?: { readonly reason: string };
  /** A dependency bump whose major version changed. Always needs a human, exactly like a vulnerability. */
  readonly majorDependencyBump?: boolean;
}

export interface RiskResult {
  readonly score: number;
  readonly reasons: readonly string[];
  readonly verdict: RiskVerdict;
}

const ALWAYS_HUMAN_TYPES: ReadonlySet<string> = new Set(["VULNERABILITY", "SECURITY_HOTSPOT"]);

/**
 * Explainable risk scoring for one SonarQube issue (or a synthetic dependency issue, see
 * `src/guards/dependency-scan.ts`). Pure and deterministic: every point is a plain sentence a human can read in
 * the morning report. The LLM-based `runtimeBehaviourChange` signal may only add points, never remove them.
 */
export function scoreIssue(issue: SonarIssue, context: RiskContext): RiskResult {
  if (ALWAYS_HUMAN_TYPES.has(issue.type)) {
    const label = issue.type === "VULNERABILITY" ? "Vulnerabilities" : "Security hotspots";
    return { score: 100, reasons: [`${label} always need a human, whatever the score would be`], verdict: "needs_human" };
  }
  if (context.majorDependencyBump === true) {
    return { score: 100, reasons: ["A major dependency version bump always needs a human"], verdict: "needs_human" };
  }

  let score = 0;
  const reasons: string[] = [];
  const add = (points: number, reason: string): void => {
    score += points;
    reasons.push(`${reason} (${points >= 0 ? "+" : ""}${points})`);
  };

  if (issue.severity === "BLOCKER" || issue.severity === "CRITICAL") {
    add(30, `Severity is ${issue.severity}`);
  }
  if (issue.effortMinutes > 30) {
    add(20, `Estimated effort is ${issue.effortMinutes} minutes, over 30`);
  }
  if (!context.hasTestFile) {
    add(20, `No test file covers ${issue.filePath ?? issue.component}`);
  }
  if (context.changesExportedSymbol) {
    add(15, "Fixing this changes an exported or public symbol");
  }
  if (context.ruleFailedTwiceBefore) {
    add(25, `Rule ${issue.rule} failed twice before`);
  }
  if (issue.type === "CODE_SMELL" && issue.effortMinutes <= 10) {
    add(-10, "A code smell with 10 minutes or less of effort");
  }
  if (context.runtimeBehaviourChange !== undefined) {
    add(15, `The model says this could change runtime behaviour: ${context.runtimeBehaviourChange.reason}`);
  }

  const verdict: RiskVerdict = score > context.riskThreshold ? "needs_human" : "queue";
  return { score, reasons, verdict };
}

/** Scores between `threshold - belowBy` and `threshold` (inclusive) are borderline: Scout asks the LLM about them. */
export function isBorderline(score: number, riskThreshold: number, belowBy = 10): boolean {
  return score > riskThreshold - belowBy && score <= riskThreshold;
}

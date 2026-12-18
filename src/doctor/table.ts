import type { CheckResult, CheckStatus } from "./types.js";

const HEADER = ["TARGET", "CHECK", "STATUS", "DETAIL"] as const;

export function renderTable(results: readonly CheckResult[]): string {
  const rows = results.map((r) => [r.target, r.check, r.status, r.detail.replace(/\s+/g, " ").trim()]);
  const all = [[...HEADER], ...rows];
  const widths = HEADER.map((_, column) => Math.max(...all.map((row) => row[column]?.length ?? 0)));
  const lines = all.map((row) =>
    row.map((cell, column) => (column === HEADER.length - 1 ? cell : cell.padEnd(widths[column] ?? 0))).join("  "),
  );
  const count = (status: CheckStatus) => results.filter((r) => r.status === status).length;
  const summary = `${count("PASS")} pass, ${count("WARN")} warn, ${count("FAIL")} fail, ${count("SKIP")} skip`;
  return [...lines, "", summary].join("\n");
}

export const exitCodeFor = (results: readonly CheckResult[]): number =>
  results.some((result) => result.status === "FAIL") ? 1 : 0;

import { formatDuration, formatInt, formatUsd, NOT_RECORDED } from "./format.js";
import type { Measures, Summary } from "./types.js";

export interface HeadlineStat {
  id: string;
  label: string;
  /** A number to count up to, or null when the value is text only. */
  value: number | null;
  display: string;
  note: string | null;
}

/**
 * The headline numbers of one summary.json. Home and the morning report both call this with the same file, so the
 * two pages can never disagree.
 */
export function headlineStats(summary: Summary): HeadlineStat[] {
  const { kpis, run, debt, budget } = summary;
  const stat = (id: string, label: string, value: number, note: string | null = null): HeadlineStat => ({
    id,
    label,
    value,
    display: formatInt(value),
    note,
  });
  return [
    stat("ready", "Pull requests ready for review", kpis.readyPrs, "gate passed, tests green"),
    stat("retry", "Fixed on a gate retry", kpis.fixedOnRetry),
    stat("needsHuman", "Left for a human", kpis.needsHuman, "judged too risky to touch"),
    stat("skipped", "Skipped, with a reason", kpis.skipped),
    stat("guard", "Edits refused by the guard", kpis.guardBlocked),
    {
      id: "unattended",
      label: "Worked unattended",
      value: null,
      display: formatDuration(run.unattendedMs),
      note: `${formatInt(run.heartbeats)} heartbeats`,
    },
    {
      id: "debt",
      label: "Debt proposed in ready PRs",
      value: debt.proposedMinutes,
      display: `${formatInt(debt.proposedMinutes)} min`,
      note: `${formatInt(debt.actualMergedMinutes)} min merged by people`,
    },
    {
      id: "budget",
      label: "Model spend",
      value: null,
      display: formatUsd(budget.modelUsd),
      note: `${budget.modelUsdIsEstimate ? "estimate, " : ""}limit ${formatUsd(budget.limits.maxModelUsd)}`,
    },
  ];
}

export interface MeasureRow {
  label: string;
  before: string;
  after: string;
  /** after minus before, or null when either was not reported. */
  change: number | null;
}

const MEASURE_LABELS: readonly [keyof Measures, string][] = [
  ["code_smells", "Code smells"],
  ["bugs", "Bugs"],
  ["vulnerabilities", "Vulnerabilities"],
  ["sqale_index", "Technical debt (min)"],
  ["coverage", "Coverage (%)"],
];

const show = (value: number | undefined): string => (value === undefined ? NOT_RECORDED : String(value));

export function measureRows(summary: Summary): MeasureRow[] {
  return MEASURE_LABELS.map(([key, label]) => {
    const before = summary.sonar.before[key];
    const after = summary.sonar.after[key];
    return {
      label,
      before: show(before),
      after: show(after),
      change: before === undefined || after === undefined ? null : after - before,
    };
  });
}

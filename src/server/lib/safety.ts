import type { ReasonCount, SafetyBreakdown, Summary } from "./api-types.js";
import type { RawEvent } from "./events.js";

/** Skip reasons written by the diff guard start with this (for example guard:out_of_scope). */
export const GUARD_PREFIX = "guard:";

export function countReasons(reasons: readonly string[]): ReasonCount[] {
  const counts = new Map<string, number>();
  for (const reason of reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [...counts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

function breakdown(source: SafetyBreakdown["source"], reasons: readonly string[]): Omit<SafetyBreakdown, "totals"> {
  return {
    source,
    skipReasons: countReasons(reasons),
    guardRejections: countReasons(reasons.filter((reason) => reason.startsWith(GUARD_PREFIX))),
  };
}

/** From summary.json: each job's own skip reason, and the KPI totals as the Reporter counted them. */
export function safetyFromSummary(summary: Summary): SafetyBreakdown {
  const reasons = summary.jobs.flatMap((job) => (job.skipReason === undefined ? [] : [job.skipReason]));
  const { kpis } = summary;
  return {
    ...breakdown("summary", reasons),
    totals: { skipped: kpis.skipped, guardBlocked: kpis.guardBlocked, needsHuman: kpis.needsHuman },
  };
}

/** For a run without summary.json: the last SKIP reason of each job, and Scout's needs_human verdicts. */
export function safetyFromEvents(events: readonly RawEvent[]): SafetyBreakdown {
  const lastReason = new Map<string, string>();
  const needsHuman = new Set<string>();
  for (const event of events) {
    if (event.jobKey === undefined) continue;
    if (event.event === "SKIP" && event.reason !== undefined) lastReason.set(event.jobKey, event.reason);
    if (event.event === "SCOUT" && event.data?.["verdict"] === "needs_human") needsHuman.add(event.jobKey);
  }
  if (lastReason.size === 0 && needsHuman.size === 0) return emptySafety();
  const reasons = [...lastReason.values()];
  const result = breakdown("events", reasons);
  return {
    ...result,
    totals: {
      skipped: reasons.length,
      guardBlocked: result.guardRejections.reduce((sum, item) => sum + item.count, 0),
      needsHuman: needsHuman.size,
    },
  };
}

export function emptySafety(): SafetyBreakdown {
  return {
    source: "none",
    skipReasons: [],
    guardRejections: [],
    totals: { skipped: null, guardBlocked: null, needsHuman: null },
  };
}

import type { HeartbeatTimeline, TimelineGap, TimelineMarker, TimelineSpan } from "./api-types.js";
import type { RawEvent } from "./events.js";

/** Two heartbeats further apart than this many expected intervals are a gap: the crew was not running then. */
export const GAP_FACTOR = 2;

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid] ?? 0;
  if (sorted.length % 2 === 1) return upper;
  return ((sorted[mid - 1] ?? upper) + upper) / 2;
}

const iso = (ms: number): string => new Date(ms).toISOString();

function longestIndex(spans: readonly TimelineSpan[]): number | null {
  let best: number | null = null;
  let bestMs = -1;
  for (const [index, span] of spans.entries()) {
    const ms = Date.parse(span.end) - Date.parse(span.start);
    if (ms > bestMs) {
      best = index;
      bestMs = ms;
    }
  }
  return best;
}

/**
 * Groups heartbeat times into continuous spans. A span breaks where two heartbeats are more than GAP_FACTOR times the
 * median interval apart, and that break is reported as a gap, as it happened.
 */
export function buildTimeline(heartbeatTimes: readonly string[], markers: readonly TimelineMarker[]): HeartbeatTimeline {
  const times = heartbeatTimes
    .map((ts) => Date.parse(ts))
    .filter((ms) => Number.isFinite(ms))
    .sort((a, b) => a - b);
  const diffs = times.slice(1).map((ms, i) => ms - (times[i] ?? ms));
  const expected = median(diffs);
  const limit = expected === null ? Number.POSITIVE_INFINITY : expected * GAP_FACTOR;

  const spans: TimelineSpan[] = [];
  const gaps: TimelineGap[] = [];
  let start: number | undefined;
  let previous: number | undefined;
  let count = 0;
  for (const ms of times) {
    if (start === undefined || previous === undefined) {
      start = ms;
      count = 1;
    } else if (ms - previous > limit) {
      spans.push({ start: iso(start), end: iso(previous), heartbeats: count });
      gaps.push({ start: iso(previous), end: iso(ms), ms: ms - previous });
      start = ms;
      count = 1;
    } else {
      count += 1;
    }
    previous = ms;
  }
  if (start !== undefined && previous !== undefined) {
    spans.push({ start: iso(start), end: iso(previous), heartbeats: count });
  }

  const first = times[0];
  const last = times.at(-1);
  return {
    heartbeats: times.length,
    first: first === undefined ? null : iso(first),
    last: last === undefined ? null : iso(last),
    expectedIntervalMs: expected,
    spans,
    gaps,
    longestSpanIndex: longestIndex(spans),
    markers: [...markers].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
  };
}

/** Timeline of one run's events: its heartbeats plus every process start, end and resume. */
export function timelineFromEvents(events: readonly RawEvent[]): HeartbeatTimeline {
  const heartbeats: string[] = [];
  const markers: TimelineMarker[] = [];
  for (const event of events) {
    if (event.event === "HEARTBEAT") heartbeats.push(event.ts);
    if (event.agent !== "run") continue;
    if (event.event === "START") {
      const afterCrash = event.data?.["afterCrash"] === true;
      markers.push({ at: event.ts, kind: "start", label: afterCrash ? "started after a crash" : "started" });
    } else if (event.event === "END") {
      markers.push({ at: event.ts, kind: "end", label: `ended: ${event.reason ?? "no reason recorded"}` });
    } else if (event.event === "RESUME") {
      markers.push({ at: event.ts, kind: "resume", label: `resumed at ${event.step ?? "an unrecorded step"}` });
    }
  }
  return buildTimeline(heartbeats, markers);
}

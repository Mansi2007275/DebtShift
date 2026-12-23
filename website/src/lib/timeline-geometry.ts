import type { HeartbeatTimeline } from "./types.js";

export interface Segment {
  kind: "span" | "gap";
  /** Percent of the whole width, 0 to 100. */
  left: number;
  width: number;
  start: string;
  end: string;
  longest: boolean;
  heartbeats: number;
}

export interface MarkerPoint {
  left: number;
  at: string;
  kind: "start" | "end" | "resume";
  label: string;
}

/** Below this a span would be invisible, so it is drawn at least this wide. */
const MIN_WIDTH = 0.4;

/** Places spans, gaps and markers on one line from the earliest to the latest time recorded. */
export function layoutTimeline(timeline: HeartbeatTimeline): { segments: Segment[]; markers: MarkerPoint[] } {
  const times = [
    ...timeline.spans.flatMap((span) => [span.start, span.end]),
    ...timeline.markers.map((marker) => marker.at),
  ]
    .map((iso) => Date.parse(iso))
    .filter((ms) => Number.isFinite(ms));
  if (times.length === 0) return { segments: [], markers: [] };
  const from = Math.min(...times);
  const to = Math.max(...times);
  const total = Math.max(1, to - from);
  const at = (iso: string) => ((Date.parse(iso) - from) / total) * 100;

  const segments: Segment[] = [
    ...timeline.spans.map((span, index) => ({
      kind: "span" as const,
      left: at(span.start),
      width: Math.max(MIN_WIDTH, at(span.end) - at(span.start)),
      start: span.start,
      end: span.end,
      longest: index === timeline.longestSpanIndex,
      heartbeats: span.heartbeats,
    })),
    ...timeline.gaps.map((gap) => ({
      kind: "gap" as const,
      left: at(gap.start),
      width: Math.max(MIN_WIDTH, at(gap.end) - at(gap.start)),
      start: gap.start,
      end: gap.end,
      longest: false,
      heartbeats: 0,
    })),
  ].sort((a, b) => a.left - b.left);

  const markers = timeline.markers.map((marker) => ({
    left: at(marker.at),
    at: marker.at,
    kind: marker.kind,
    label: marker.label,
  }));
  return { segments, markers };
}

import { formatDateTime, formatDuration } from "../lib/format";
import { layoutTimeline } from "../lib/timeline-geometry";
import type { HeartbeatTimeline as Timeline } from "../lib/types";
import { EmptyBox } from "./DataState";

const MARKER_STYLE = { start: "bg-ink", end: "bg-muted", resume: "bg-amber" } as const;

/**
 * Heartbeats as continuous spans on one line. The longest span is marked; gaps (no heartbeat for more than twice the
 * usual interval) are drawn as hatched breaks and listed in the table below, so nothing is smoothed over.
 */
export function HeartbeatTimeline({ timeline }: { timeline: Timeline | null }) {
  if (timeline === null || timeline.heartbeats === 0) {
    return <EmptyBox>No heartbeats were recorded for this run.</EmptyBox>;
  }
  const { segments, markers } = layoutTimeline(timeline);
  const longest = timeline.longestSpanIndex === null ? undefined : timeline.spans[timeline.longestSpanIndex];

  return (
    <figure>
      <div className="relative mt-8 h-14" role="img" aria-label="Heartbeat timeline, described in the table below">
        <div className="absolute left-0 right-0 top-6 h-px bg-rule" aria-hidden="true" />
        {segments.map((segment) => (
          <div
            key={`${segment.kind}-${segment.start}`}
            title={`${segment.kind === "gap" ? "Gap" : "Running"}: ${formatDateTime(segment.start)} to ${formatDateTime(segment.end)}`}
            className={`absolute top-4 h-4 ${
              segment.kind === "gap"
                ? "border border-dashed border-amber bg-amber-soft"
                : segment.longest
                  ? "rounded-sm bg-teal"
                  : "rounded-sm bg-teal/45"
            }`}
            style={{ left: `${segment.left}%`, width: `${segment.width}%` }}
          />
        ))}
        {markers.map((marker) => (
          <span
            key={`${marker.kind}-${marker.at}`}
            title={`${marker.label}, ${formatDateTime(marker.at)}`}
            className={`absolute top-1 h-10 w-px ${MARKER_STYLE[marker.kind]}`}
            style={{ left: `${marker.left}%` }}
            aria-hidden="true"
          />
        ))}
      </div>
      <div className="mt-1 flex justify-between font-mono text-xs text-muted">
        <span>{formatDateTime(timeline.first)}</span>
        <span>{formatDateTime(timeline.last)}</span>
      </div>
      <figcaption className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted">
        <span className="inline-flex items-center gap-2">
          <span className="h-3 w-6 rounded-sm bg-teal" aria-hidden="true" /> Longest continuous span
          {longest !== undefined && (
            <strong className="font-mono font-normal text-ink">
              {formatDuration(Date.parse(longest.end) - Date.parse(longest.start))}
            </strong>
          )}
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="h-3 w-6 rounded-sm bg-teal/45" aria-hidden="true" /> Other spans
        </span>
        <span className="inline-flex items-center gap-2">
          <span
            className="h-3 w-6 border border-dashed border-amber bg-amber-soft"
            aria-hidden="true"
          />{" "}
          Gap ({timeline.gaps.length})
        </span>
        <span>
          Usual interval: <span className="font-mono text-ink">{formatDuration(timeline.expectedIntervalMs)}</span>
        </span>
      </figcaption>

      <details className="mt-5 text-sm">
        <summary className="cursor-pointer text-teal underline">Spans, gaps and process events as a table</summary>
        <table className="mt-3 w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-ink text-xs uppercase tracking-wider text-muted">
              <th scope="col" className="py-2 pr-3 font-medium">What</th>
              <th scope="col" className="py-2 pr-3 font-medium">From</th>
              <th scope="col" className="py-2 pr-3 font-medium">To</th>
              <th scope="col" className="py-2 font-medium">Length</th>
            </tr>
          </thead>
          <tbody className="font-mono text-xs">
            {segments.map((segment) => (
              <tr key={`row-${segment.kind}-${segment.start}`} className="border-b border-rule">
                <td className="py-2 pr-3 font-sans">
                  {segment.kind === "gap" ? "Gap" : `Span, ${segment.heartbeats} heartbeats`}
                  {segment.longest ? " (longest)" : ""}
                </td>
                <td className="py-2 pr-3">{formatDateTime(segment.start)}</td>
                <td className="py-2 pr-3">{formatDateTime(segment.end)}</td>
                <td className="py-2">{formatDuration(Date.parse(segment.end) - Date.parse(segment.start))}</td>
              </tr>
            ))}
            {markers.map((marker) => (
              <tr key={`row-${marker.kind}-${marker.at}`} className="border-b border-rule">
                <td className="py-2 pr-3 font-sans">Process {marker.label}</td>
                <td className="py-2 pr-3">{formatDateTime(marker.at)}</td>
                <td className="py-2 pr-3" />
                <td className="py-2" />
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

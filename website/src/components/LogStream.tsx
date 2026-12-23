import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef } from "react";
import { formatClock } from "../lib/format";
import { lineText, LOG_FILTERS, matchesFilter, type LogFilter } from "../lib/live-log";
import type { LiveLine } from "../lib/types";

interface LogStreamProps {
  lines: readonly LiveLine[];
  /** Ids of lines that arrived after the backlog: only those slide in. */
  freshFrom: number;
  filter: LogFilter;
  onFilter: (filter: LogFilter) => void;
  autoScroll: boolean;
  onAutoScroll: (on: boolean) => void;
}

const KIND_STYLE: Record<LiveLine["kind"], string> = {
  step: "text-teal",
  skip: "text-amber",
  error: "text-amber font-semibold",
  other: "text-muted",
};

export function LogStream({ lines, freshFrom, filter, onFilter, autoScroll, onAutoScroll }: LogStreamProps) {
  const reduce = useReducedMotion() === true;
  const box = useRef<HTMLDivElement>(null);
  const shown = lines.filter((line) => matchesFilter(line, filter));

  useEffect(() => {
    const el = box.current;
    if (autoScroll && el !== null) el.scrollTop = el.scrollHeight;
  }, [shown.length, autoScroll, filter]);

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule pb-3">
        <div role="group" aria-label="Filter the log" className="flex flex-wrap gap-1">
          {LOG_FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={filter === item.id}
              onClick={() => onFilter(item.id)}
              className={`rounded-sm px-3 py-1.5 text-sm ${
                filter === item.id ? "bg-ink text-paper" : "text-ink hover:bg-sheet"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            className="h-4 w-4 accent-teal"
            checked={autoScroll}
            onChange={(event) => onAutoScroll(event.target.checked)}
          />{" "}
          Auto-scroll
        </label>
      </div>
      <div
        ref={box}
        className="mt-3 h-[26rem] overflow-y-auto border border-rule bg-sheet px-3 py-2"
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        tabIndex={0}
        aria-label="Live crew log"
      >
        {shown.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted">No lines for this filter yet.</p>
        ) : (
          <ol className="font-mono text-[12.5px] leading-6">
            <AnimatePresence initial={false}>
              {shown.map((line) => (
                <motion.li
                  key={line.id}
                  initial={!reduce && line.id >= freshFrom ? { opacity: 0, x: -8 } : false}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.25 }}
                  className="grid grid-cols-[5.5rem_3.5rem_1fr] gap-2 border-b border-rule/60 last:border-b-0"
                >
                  <time dateTime={line.ts} className="text-muted tabular-nums">
                    {formatClock(line.ts)}
                  </time>
                  <span className="text-muted">{line.agent}</span>
                  <span className={`break-words ${KIND_STYLE[line.kind]}`}>{lineText(line)}</span>
                </motion.li>
              ))}
            </AnimatePresence>
          </ol>
        )}
      </div>
    </div>
  );
}

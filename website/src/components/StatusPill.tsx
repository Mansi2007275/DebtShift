import type { RunState } from "../lib/types";

const LABELS: Record<RunState, string> = { running: "Running", idle: "Idle", stopped: "Stopped" };

const STYLES: Record<RunState, { ring: string; dot: string }> = {
  running: { ring: "border-teal text-teal", dot: "bg-teal" },
  idle: { ring: "border-amber text-amber", dot: "bg-amber" },
  stopped: { ring: "border-rule-strong text-muted", dot: "bg-muted" },
};

/** The dot breathes while a night process is alive. */
export function StatusPill({ state }: { state: RunState }) {
  const style = STYLES[state];
  return (
    <span
      role="status"
      className={`inline-flex items-center gap-2 rounded-full border bg-sheet px-3 py-1 text-sm font-medium ${style.ring}`}
    >
      <span className="relative inline-flex h-2 w-2" aria-hidden="true">
        {state !== "stopped" && <span className={`breathe absolute inset-0 rounded-full ${style.dot}`} />}
        <span className={`relative inline-flex h-2 w-2 rounded-full ${style.dot}`} />
      </span>
      {LABELS[state]}
    </span>
  );
}

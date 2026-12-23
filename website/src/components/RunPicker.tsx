import { formatDateTime } from "../lib/format";
import type { RunListItem } from "../lib/types";

interface RunPickerProps {
  runs: readonly RunListItem[];
  value: string;
  onChange: (id: string) => void;
}

function optionLabel(run: RunListItem): string {
  const parts = [run.runId ?? run.id];
  if (run.startedAt !== null) parts.push(`started ${formatDateTime(run.startedAt)}`);
  if (!run.hasSummary) parts.push("no summary yet");
  return parts.join(" · ");
}

export function RunPicker({ runs, value, onChange }: RunPickerProps) {
  return (
    <label className="flex flex-wrap items-center gap-3 text-sm">
      <span className="kicker">Run</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-[16rem] rounded-sm border border-rule-strong bg-sheet px-3 py-2 font-mono text-sm text-ink"
      >
        {runs.map((run) => (
          <option key={run.id} value={run.id}>
            {optionLabel(run)}
          </option>
        ))}
      </select>
    </label>
  );
}

import type { LiveLine } from "./types.js";

export type LogFilter = "all" | "steps" | "skips" | "errors";

export const LOG_FILTERS: readonly { id: LogFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "steps", label: "Steps" },
  { id: "skips", label: "Skips" },
  { id: "errors", label: "Errors" },
];

export function matchesFilter(line: Pick<LiveLine, "kind">, filter: LogFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "steps":
      return line.kind === "step";
    case "skips":
      return line.kind === "skip";
    case "errors":
      return line.kind === "error";
  }
}

/** Keeps the newest `cap` lines. */
export function appendCapped<T>(lines: readonly T[], added: readonly T[], cap: number): T[] {
  const all = [...lines, ...added];
  return all.length > cap ? all.slice(all.length - cap) : all;
}

/** The text of a line after its time and agent, as night.log would print it. */
export function lineText(line: LiveLine): string {
  const parts: string[] = [line.event];
  if (line.jobKey !== null) parts.push(`job=${line.jobKey}`);
  if (line.step !== null) {
    const position = line.stepIndex !== null && line.stepTotal !== null ? ` (${line.stepIndex}/${line.stepTotal})` : "";
    parts.push(`step=${line.step}${position}`);
  }
  if (line.detail !== null) parts.push(line.detail);
  if (line.reason !== null) parts.push(`reason=${line.reason}`);
  return parts.join(" ");
}

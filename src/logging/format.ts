import type { LogEvent } from "./event.js";

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

/** ISO time with the UTC offset, for example 2026-12-20T23:02:10+05:30. `offsetMinutes` is minutes east of UTC. */
export function localTimestamp(date: Date, offsetMinutes = -date.getTimezoneOffset()): string {
  const local = new Date(date.getTime() + offsetMinutes * 60_000);
  const absolute = Math.abs(offsetMinutes);
  const sign = offsetMinutes < 0 ? "-" : "+";
  return `${local.toISOString().slice(0, 19)}${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

/** Anything that could break the one-line key=value layout is quoted as JSON, which also escapes newlines. */
function formatValue(value: unknown): string {
  if (typeof value !== "string") return JSON.stringify(value);
  return value === "" || /[\s"=\p{Cc}]/u.test(value) ? JSON.stringify(value) : value;
}

export function formatLine(event: LogEvent): string {
  const parts = [event.ts, event.level.padEnd(5), event.agent.padEnd(5), event.event];
  if (event.targetId !== undefined) parts.push(`target=${formatValue(event.targetId)}`);
  if (event.jobKey !== undefined) parts.push(`job=${formatValue(event.jobKey)}`);
  if (event.step !== undefined) parts.push(`step=${formatValue(event.step)}`);
  if (event.stepIndex !== undefined && event.stepTotal !== undefined) {
    parts.push(`(${event.stepIndex}/${event.stepTotal})`);
  }
  for (const [key, value] of Object.entries(event.data ?? {})) parts.push(`${key}=${formatValue(value)}`);
  if (event.reason !== undefined) parts.push(`reason=${formatValue(event.reason)}`);
  return parts.join(" ");
}

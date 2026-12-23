/** Shown wherever a value was not written by the crew. Never replaced by a guess. */
export const NOT_RECORDED = "not recorded";

export function formatInt(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NOT_RECORDED;
  return Math.round(value).toLocaleString("en-US");
}

/** 24941775 -> "6h 55m". Under a minute shows seconds. */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return NOT_RECORDED;
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NOT_RECORDED;
  return `$${value.toFixed(2)}`;
}

const DATE_TIME = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const TIME = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** In the reader's own time zone. */
export function formatDateTime(iso: string | null | undefined): string {
  if (iso === null || iso === undefined) return NOT_RECORDED;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? DATE_TIME.format(ms) : NOT_RECORDED;
}

export function formatClock(iso: string | null | undefined): string {
  if (iso === null || iso === undefined) return NOT_RECORDED;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? TIME.format(ms) : NOT_RECORDED;
}

/** "3 min ago" style, for heartbeats. */
export function formatAgo(iso: string | null | undefined, now: number): string {
  if (iso === null || iso === undefined) return NOT_RECORDED;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return NOT_RECORDED;
  const seconds = Math.max(0, Math.round((now - ms) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** guard:out_of_scope -> "guard: out of scope". */
export function humanReason(reason: string): string {
  return reason.replaceAll("_", " ").replace(/:(?=\S)/, ": ");
}

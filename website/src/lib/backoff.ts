export const RECONNECT_MIN_MS = 1_000;
export const RECONNECT_MAX_MS = 10_000;

/** 1s, 2s, 4s, 8s, then 10s for every later attempt. `attempt` starts at 0. */
export function reconnectDelay(attempt: number): number {
  const safe = Math.max(0, Math.floor(attempt));
  return Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** Math.min(safe, 10));
}

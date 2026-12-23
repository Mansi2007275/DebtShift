import type { HealthResponse } from "./types.js";

export type Mode = "live" | "snapshot";

/** True only for the exact answer of GET /api/health. A static host answering with HTML is not live. */
export function isHealthResponse(body: unknown): body is HealthResponse {
  if (body === null || typeof body !== "object") return false;
  const value = body as Record<string, unknown>;
  return (
    value["ok"] === true &&
    value["mode"] === "live" &&
    typeof value["runsFound"] === "number" &&
    typeof value["githubReachable"] === "boolean"
  );
}

export function modeFromHealth(body: unknown): Mode {
  return isHealthResponse(body) ? "live" : "snapshot";
}

/** A run id from the address bar is used only if it is one of the known runs. */
export function pickRunId(requested: string | null, known: readonly string[], fallback: string | null): string | null {
  if (requested !== null && known.includes(requested)) return requested;
  return fallback ?? known[0] ?? null;
}

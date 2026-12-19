export interface TimeboxInput {
  readonly now: number;
  readonly startedAt: number;
  readonly timeBoxHours: number;
  readonly stopNewJobsBeforeEndMinutes: number;
}

export const endsAt = (input: Pick<TimeboxInput, "startedAt" | "timeBoxHours">): number =>
  input.startedAt + input.timeBoxHours * 3_600_000;

export type TimeboxVerdict = { ok: true } | { ok: false; reason: "timebox_over" | "timebox_closing" };

/** New jobs stop `stopNewJobsBeforeEndMinutes` before the end, so that the last ones can finish. */
export function mayTakeNewJob(input: TimeboxInput): TimeboxVerdict {
  const end = endsAt(input);
  if (input.now >= end) return { ok: false, reason: "timebox_over" };
  if (input.now >= end - input.stopNewJobsBeforeEndMinutes * 60_000) return { ok: false, reason: "timebox_closing" };
  return { ok: true };
}

/** How long to wait after a job ends before the next one starts. */
export const gapRemainingMs = (lastJobEndedAt: number | undefined, gapMinutes: number, now: number): number =>
  lastJobEndedAt === undefined ? 0 : Math.max(0, lastJobEndedAt + gapMinutes * 60_000 - now);

export const refillDue = (lastRefillAt: number | undefined, refillEveryMinutes: number, now: number): boolean =>
  lastRefillAt === undefined || now - lastRefillAt >= refillEveryMinutes * 60_000;

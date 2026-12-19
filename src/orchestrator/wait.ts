import { setTimeout as delay } from "node:timers/promises";
import type { StopRequestedError } from "../errors.js";

export type Sleep = (ms: number) => Promise<unknown>;
export const realSleep: Sleep = (ms) => delay(ms);

const SLICE_MS = 2_000;

/** Waits, but looks at the stop request every couple of seconds. Returns the request when one came. */
export async function sleepUnlessStopped(
  ms: number,
  check: () => StopRequestedError | undefined,
  sleep: Sleep = realSleep,
  sliceMs = SLICE_MS,
): Promise<StopRequestedError | undefined> {
  let left = ms;
  while (left > 0) {
    const stop = check();
    if (stop !== undefined) return stop;
    const slice = Math.min(left, sliceMs);
    await sleep(slice);
    left -= slice;
  }
  return check();
}

export interface HeartbeatTimers {
  setInterval(handler: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

const realTimers: HeartbeatTimers = {
  setInterval: (handler, ms) => {
    const handle = setInterval(handler, ms);
    handle.unref();
    return handle;
  },
  clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
};

/** Calls `emit` every `minutes` until the returned function is called. */
export function startHeartbeat(minutes: number, emit: () => void, timers: HeartbeatTimers = realTimers): () => void {
  const handle = timers.setInterval(emit, minutes * 60_000);
  return () => timers.clearInterval(handle);
}

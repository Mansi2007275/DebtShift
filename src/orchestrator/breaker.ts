import type { ServiceName } from "../errors.js";

export const BREAKER_THRESHOLD = 3;
export const BREAKER_OPEN_MS = 10 * 60_000;

interface State {
  failures: number;
  openUntil: number;
}

/** Three failures in a row close a service for 10 minutes. One success starts the count again. */
export class CircuitBreakers {
  private readonly states = new Map<ServiceName, State>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  private state(service: ServiceName): State {
    let state = this.states.get(service);
    if (state === undefined) {
      state = { failures: 0, openUntil: 0 };
      this.states.set(service, state);
    }
    return state;
  }

  success(service: ServiceName): void {
    const state = this.state(service);
    state.failures = 0;
    state.openUntil = 0;
  }

  /** Returns true when this failure opened the breaker. */
  failure(service: ServiceName): boolean {
    const state = this.state(service);
    state.failures += 1;
    if (state.failures < BREAKER_THRESHOLD) return false;
    state.openUntil = this.now() + BREAKER_OPEN_MS;
    state.failures = 0;
    return true;
  }

  isOpen(service: ServiceName): boolean {
    return this.state(service).openUntil > this.now();
  }

  /** The services that are closed now, with the milliseconds until each is tried again. */
  open(): { service: ServiceName; waitMs: number }[] {
    const result: { service: ServiceName; waitMs: number }[] = [];
    for (const [service, state] of this.states) {
      if (state.openUntil > this.now()) result.push({ service, waitMs: state.openUntil - this.now() });
    }
    return result;
  }
}

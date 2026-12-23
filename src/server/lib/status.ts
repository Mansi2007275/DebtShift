import type { RunState, StatusResponse } from "./api-types.js";
import { currentStep, lastHeartbeat, stageOfAgent, type RawEvent } from "./events.js";

export interface StatusInput {
  /** The pid in state/night.lock, or null without a lock. */
  readonly lockPid: number | null;
  readonly lockAlive: boolean;
  /** The pid of the night this server started, or null. */
  readonly serverPid: number | null;
  readonly serverPidAlive: boolean;
  /** Recent events of the newest events.jsonl, oldest first. */
  readonly events: readonly RawEvent[];
  readonly runId: string | null;
  /** QUEUED jobs in the newest state/r-* run file, or null. */
  readonly stateQueued: number | null;
  readonly now: Date;
}

function stateOf(alive: boolean, hasStep: boolean, heartbeatState: unknown): RunState {
  if (!alive) return "stopped";
  if (hasStep) return "running";
  return heartbeatState === "idle" ? "idle" : "running";
}

function pidOf(input: StatusInput): number | null {
  if (input.lockAlive) return input.lockPid;
  if (input.serverPidAlive) return input.serverPid;
  return null;
}

/**
 * Running: a live night process is in a step or between steps. Idle: it is alive and its last heartbeat said idle.
 * Stopped: no live process holds the lock and this server started none.
 */
export function deriveStatus(input: StatusInput): StatusResponse {
  const alive = input.lockAlive || input.serverPidAlive;
  const step = alive ? currentStep(input.events) : null;
  const heartbeat = lastHeartbeat(input.events);
  const heartbeatQueue = heartbeat?.data?.["queue"];
  const lastEvent = input.events.at(-1);
  let stage = step === null ? null : stageOfAgent(step.agent);
  if (stage === null && alive && lastEvent?.agent === "scout") stage = "scout";
  return {
    state: stateOf(alive, step !== null, heartbeat?.data?.["state"]),
    runId: input.runId ?? lastEvent?.runId ?? null,
    pid: pidOf(input),
    startedByServer: input.serverPidAlive,
    currentJob: step,
    stage,
    queueSize: typeof heartbeatQueue === "number" ? heartbeatQueue : input.stateQueued,
    lastHeartbeatAt: heartbeat?.ts ?? null,
    lastEventAt: lastEvent?.ts ?? null,
    checkedAt: input.now.toISOString(),
  };
}

import type { CurrentJob, LiveKind, LiveLine, ResumeEvidence, Stage } from "./api-types.js";

/** One line of events.jsonl (src/logging/event.ts), read leniently: a line that lacks the core fields is dropped. */
export interface RawEvent {
  ts: string;
  level: string;
  agent: string;
  event: string;
  runId: string;
  jobKey?: string;
  step?: string;
  stepIndex?: number;
  stepTotal?: number;
  reason?: string;
  data?: Record<string, unknown>;
}

const DETAIL_MAX = 300;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

export function parseEventLine(line: string): RawEvent | undefined {
  const text = line.trim();
  if (text === "") return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const ts = str(value["ts"]);
  const level = str(value["level"]);
  const agent = str(value["agent"]);
  const event = str(value["event"]);
  const runId = str(value["runId"]);
  if (ts === undefined || level === undefined || agent === undefined || event === undefined || runId === undefined) {
    return undefined;
  }
  const out: RawEvent = { ts, level, agent, event, runId };
  const jobKey = str(value["jobKey"]);
  const step = str(value["step"]);
  const stepIndex = num(value["stepIndex"]);
  const stepTotal = num(value["stepTotal"]);
  const reason = str(value["reason"]);
  const data = value["data"];
  if (jobKey !== undefined) out.jobKey = jobKey;
  if (step !== undefined) out.step = step;
  if (stepIndex !== undefined) out.stepIndex = stepIndex;
  if (stepTotal !== undefined) out.stepTotal = stepTotal;
  if (reason !== undefined) out.reason = reason;
  if (isRecord(data)) out.data = data;
  return out;
}

export function parseEvents(text: string): RawEvent[] {
  const out: RawEvent[] = [];
  for (const line of text.split("\n")) {
    const event = parseEventLine(line);
    if (event !== undefined) out.push(event);
  }
  return out;
}

const STEP_EVENTS = new Set(["STEP", "STEP_DONE", "STEP_SKIPPED"]);

/** Which live log filter a line belongs to. Errors win over skips, skips over steps. */
export function classifyEvent(event: RawEvent): LiveKind {
  if (event.level === "ERROR" || event.event.endsWith("_FAILED") || event.event.startsWith("TIRION_FAILED")) {
    return "error";
  }
  if (event.event === "CALL" && event.data?.["ok"] === false) return "error";
  if (event.event === "SKIP") return "skip";
  if (STEP_EVENTS.has(event.event)) return "step";
  return "other";
}

function flatValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value) ?? "";
}

/** The data object written as `key=value` pairs, the way night.log prints it. */
export function flattenData(data: Record<string, unknown> | undefined): string | null {
  if (data === undefined) return null;
  const text = Object.entries(data)
    .map(([key, value]) => `${key}=${flatValue(value)}`)
    .join(" ");
  if (text === "") return null;
  return text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX)}…` : text;
}

export function toLiveLine(event: RawEvent, id: number): LiveLine {
  return {
    id,
    ts: event.ts,
    level: event.level,
    agent: event.agent,
    event: event.event,
    runId: event.runId,
    jobKey: event.jobKey ?? null,
    step: event.step ?? null,
    stepIndex: event.stepIndex ?? null,
    stepTotal: event.stepTotal ?? null,
    reason: event.reason ?? null,
    detail: flattenData(event.data),
    kind: classifyEvent(event),
  };
}

const CLOSES_STEP = new Set(["STEP_DONE", "STEP_FAILED", "STEP_SKIPPED"]);

/** The step that was started last and has not finished, in the events of the newest process. */
export function currentStep(events: readonly RawEvent[]): CurrentJob | null {
  const open = new Map<string, CurrentJob>();
  for (const event of events) {
    if (event.agent === "run" && (event.event === "START" || event.event === "END")) {
      open.clear();
      continue;
    }
    if (event.jobKey === undefined) continue;
    if (event.event === "SKIP") {
      for (const key of [...open.keys()]) if (key.startsWith(`${event.jobKey}|`)) open.delete(key);
      continue;
    }
    if (event.step === undefined) continue;
    const id = `${event.jobKey}|${event.step}`;
    if (event.event === "STEP") {
      open.delete(id);
      open.set(id, {
        key: event.jobKey,
        rule: str(event.data?.["rule"]) ?? null,
        step: event.step,
        stepIndex: event.stepIndex ?? null,
        stepTotal: event.stepTotal ?? null,
        agent: event.agent,
        since: event.ts,
      });
    } else if (CLOSES_STEP.has(event.event)) {
      open.delete(id);
    }
  }
  return [...open.values()].at(-1) ?? null;
}

export function lastHeartbeat(events: readonly RawEvent[]): RawEvent | undefined {
  return events.findLast((event) => event.event === "HEARTBEAT");
}

const STAGES: Readonly<Record<string, Stage>> = {
  scout: "scout",
  fixer: "fixer",
  baby: "babysitter",
  reporter: "reporter",
};

export function stageOfAgent(agent: string): Stage | null {
  return STAGES[agent] ?? null;
}

export function resumeEvidence(events: readonly RawEvent[]): ResumeEvidence[] {
  const out: ResumeEvidence[] = [];
  for (const event of events) {
    if (event.agent !== "run") continue;
    if (event.event === "RESUME") {
      out.push({
        at: event.ts,
        runId: event.runId,
        jobKey: event.jobKey ?? null,
        step: event.step ?? null,
        skippedDone: num(event.data?.["skippedDone"]) ?? null,
        afterCrash: false,
        source: "event",
      });
    } else if (event.event === "START" && event.data?.["afterCrash"] === true) {
      out.push({
        at: event.ts,
        runId: event.runId,
        jobKey: null,
        step: null,
        skippedDone: null,
        afterCrash: true,
        source: "event",
      });
    }
  }
  return out;
}

export interface RunBounds {
  startedAt: string | null;
  endedAt: string | null;
  stoppedBecause: string | null;
}

/** First START and, when the last process ended cleanly, its END. */
export function runBounds(events: readonly RawEvent[]): RunBounds {
  const starts = events.filter((e) => e.agent === "run" && e.event === "START");
  const lastStart = starts.at(-1);
  const lastEnd = events.findLast((e) => e.agent === "run" && e.event === "END");
  const ended = lastEnd !== undefined && (lastStart === undefined || Date.parse(lastEnd.ts) >= Date.parse(lastStart.ts));
  return {
    startedAt: starts[0]?.ts ?? null,
    endedAt: ended ? lastEnd.ts : null,
    stoppedBecause: ended ? (lastEnd.reason ?? null) : null,
  };
}

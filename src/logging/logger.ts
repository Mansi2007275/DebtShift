import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { DebtShiftError } from "../errors.js";
import { LogEventSchema, type LogEvent } from "./event.js";
import { formatLine, localTimestamp } from "./format.js";
import type { Redactor } from "./redact.js";

export type LogInput = Omit<LogEvent, "ts" | "runId">;

export interface RunLogger {
  readonly dir: string;
  log(event: LogInput): void;
}

export interface RunLoggerOptions {
  readonly runsDir: string;
  /** YYYY-MM-DD */
  readonly runDate: string;
  readonly runId: string;
  readonly redactor: Redactor;
  readonly now?: () => Date;
}

/** A killed process may leave half a line. Ending it keeps the next event on a line of its own. */
function endPartialLine(path: string): void {
  const fd = openSync(path, "a+");
  let partial = false;
  try {
    const { size } = fstatSync(fd);
    const last = Buffer.alloc(1);
    partial = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last.toString() !== "\n";
  } finally {
    closeSync(fd);
  }
  if (partial) appendFileSync(path, "\n");
}

/** Synchronous, flushed appends: a kill loses at most the line being written. */
export function createRunLogger(options: RunLoggerOptions): RunLogger {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.runDate)) {
    throw new DebtShiftError("LOG_SETUP_INVALID", "run date must be YYYY-MM-DD");
  }
  const dir = join(options.runsDir, options.runDate);
  mkdirSync(dir, { recursive: true });
  const textFile = join(dir, "night.log");
  const jsonFile = join(dir, "events.jsonl");
  endPartialLine(textFile);
  endPartialLine(jsonFile);
  const now = options.now ?? (() => new Date());

  return {
    dir,
    log(input) {
      const raw = { ...input, ts: localTimestamp(now()), runId: options.runId };
      const event = LogEventSchema.safeParse(options.redactor.deep(raw));
      if (!event.success) {
        const fields = event.error.issues.map((issue) => issue.path.join(".")).join(", ");
        throw new DebtShiftError("LOG_EVENT_INVALID", `invalid log event, check: ${fields}`);
      }
      appendFileSync(jsonFile, `${JSON.stringify(event.data)}\n`, { flush: true });
      appendFileSync(textFile, `${formatLine(event.data)}\n`, { flush: true });
    },
  };
}

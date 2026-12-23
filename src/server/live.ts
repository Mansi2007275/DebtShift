import { parseEventLine, toLiveLine } from "./lib/events.js";
import type { LogTail } from "./lib/tail.js";

export interface LiveStreamOptions {
  readonly tail: Pick<LogTail, "poll">;
  /** Applied to every payload before it is written. */
  readonly redact: (value: unknown) => unknown;
  /** Turns an absolute file path into a repo-relative one. */
  readonly displayPath: (path: string) => string;
  readonly now: () => Date;
  readonly pollMs: number;
  readonly pingMs: number;
}

export interface SseSink {
  write(chunk: string): unknown;
}

/** One Server-Sent Event. Data is one JSON line, so it never contains a raw newline. */
export function sseFrame(event: string, id: number, data: unknown): string {
  return `event: ${event}\nid: ${id}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Sends `hello` at once, then a `log` event for every new line of the newest events.jsonl, a `file` event when a
 * new night starts writing elsewhere, and a `ping` every pingMs. Returns the function that stops it.
 */
export function streamLive(sink: SseSink, options: LiveStreamOptions): () => void {
  let id = 0;
  const send = (event: string, data: unknown) => {
    id += 1;
    sink.write(sseFrame(event, id, options.redact(data)));
  };
  const sendLines = (lines: readonly string[]) => {
    for (const line of lines) {
      const event = parseEventLine(line);
      if (event !== undefined) send("log", toLiveLine(event, id + 1));
    }
  };
  const pump = () => {
    const result = options.tail.poll();
    if (result.switched && result.file !== undefined) {
      send("file", { logFile: options.displayPath(result.file), at: options.now().toISOString() });
    }
    sendLines(result.lines);
  };

  const first = options.tail.poll();
  send("hello", {
    logFile: first.file === undefined ? null : options.displayPath(first.file),
    at: options.now().toISOString(),
  });
  sendLines(first.lines);

  const poller = setInterval(pump, options.pollMs);
  const pinger = setInterval(() => send("ping", { at: options.now().toISOString() }), options.pingMs);
  return () => {
    clearInterval(poller);
    clearInterval(pinger);
  };
}

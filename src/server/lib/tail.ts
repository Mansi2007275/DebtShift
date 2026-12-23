const NEWLINE = 0x0a;

export interface TailFs {
  /** Size in bytes, or undefined when the file is gone. */
  size(path: string): number | undefined;
  /** Bytes from `start` up to, not including, `end`. */
  read(path: string, start: number, end: number): Buffer;
}

/** Splits bytes into complete lines. Bytes after the last newline are returned as the rest, never decoded half. */
export function splitChunk(bytes: Buffer): { lines: string[]; rest: Buffer } {
  const last = bytes.lastIndexOf(NEWLINE);
  if (last === -1) return { lines: [], rest: bytes };
  const lines = bytes
    .subarray(0, last)
    .toString("utf8")
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.trim() !== "");
  return { lines, rest: bytes.subarray(last + 1) };
}

export interface TailResult {
  file: string | undefined;
  lines: string[];
  /** True when the newest file changed since the last poll (a new night began). */
  switched: boolean;
}

/**
 * Follows the newest log file by polling its size, which works on synced folders where file watching does not.
 * The first poll of a file returns at most `backlogLines` of its end.
 */
export class LogTail {
  private file: string | undefined;
  private offset = 0;
  private rest: Buffer = Buffer.alloc(0);

  constructor(
    private readonly fs: TailFs,
    private readonly findFile: () => string | undefined,
    private readonly backlogBytes = 128 * 1024,
    private readonly backlogLines = 200,
  ) {}

  poll(): TailResult {
    const file = this.findFile();
    if (file === undefined) return { file: undefined, lines: [], switched: false };
    if (file !== this.file) return this.open(file);
    const size = this.fs.size(file);
    if (size === undefined) return { file, lines: [], switched: false };
    if (size < this.offset) {
      // The file was replaced or cut: read it again from the start.
      this.offset = 0;
      this.rest = Buffer.alloc(0);
    }
    if (size === this.offset) return { file, lines: [], switched: false };
    const chunk = this.fs.read(file, this.offset, size);
    this.offset = size;
    const { lines, rest } = splitChunk(Buffer.concat([this.rest, chunk]));
    this.rest = rest;
    return { file, lines, switched: false };
  }

  private open(file: string): TailResult {
    const switched = this.file !== undefined;
    this.file = file;
    const size = this.fs.size(file) ?? 0;
    const start = Math.max(0, size - this.backlogBytes);
    let bytes = size === 0 ? Buffer.alloc(0) : this.fs.read(file, start, size);
    if (start > 0) {
      // The backlog starts in the middle of a line: drop that part.
      const first = bytes.indexOf(NEWLINE);
      bytes = first === -1 ? Buffer.alloc(0) : bytes.subarray(first + 1);
    }
    this.offset = size;
    const { lines, rest } = splitChunk(bytes);
    this.rest = rest;
    return { file, lines: lines.slice(-this.backlogLines), switched };
  }
}

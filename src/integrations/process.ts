import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { DebtShiftError, ExternalServiceError } from "../errors.js";
import type { ChildEnv } from "./child-env.js";

const DEFAULT_MAX_OUTPUT_BYTES = 20 * 1024 * 1024;
/** How long to wait for pipes to close once the process itself is gone or was killed. */
const CLOSE_GRACE_MS = 3_000;

export interface ProcessRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /** The complete environment of the child. Nothing is inherited. */
  readonly env: ChildEnv;
  readonly timeoutMs: number;
  readonly stdin?: string;
  readonly maxOutputBytes?: number;
}

export interface ProcessResult {
  /** null when the process was killed. */
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly durationMs: number;
}

export type RunProcess = (request: ProcessRequest) => Promise<ProcessResult>;

function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    const taskkill = join(process.env["SystemRoot"] ?? String.raw`C:\Windows`, "System32", "taskkill.exe");
    const killer = spawn(taskkill, ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    const fallback = () => child.kill("SIGKILL");
    killer.once("error", fallback);
    killer.once("exit", (code) => {
      if (code !== 0) fallback();
    });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

/** Runs one program without a shell. On timeout, or when it prints too much, the whole process tree is killed. */
export const runProcess: RunProcess = (request) =>
  new Promise((resolve, reject) => {
    const started = Date.now();
    const limit = request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const child = spawn(request.command, [...request.args], {
      cwd: request.cwd,
      env: request.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    let timedOut = false;
    let tooLarge = false;
    let settled = false;
    let grace: NodeJS.Timeout | undefined;

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      child.stdout.destroy();
      child.stderr.destroy();
      if (tooLarge) {
        // Cut output is never returned: a caller could mistake it for the whole answer.
        reject(new ExternalServiceError("process", `output was larger than ${limit} bytes`));
        return;
      }
      resolve({
        exitCode,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        timedOut,
        durationMs: Date.now() - started,
      });
    };
    const stop = () => {
      killTree(child);
      grace ??= setTimeout(() => finish(null), CLOSE_GRACE_MS);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, request.timeoutMs);
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      if (tooLarge) return;
      bytes += chunk.length;
      if (bytes > limit) {
        tooLarge = true;
        stop();
      } else {
        into.push(chunk);
      }
    };

    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.once("error", (cause) => {
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      reject(new ExternalServiceError("process", "the program could not be started", { cause }));
    });
    // A background grandchild can hold the pipes open after the program has ended.
    child.once("exit", (code) => {
      grace ??= setTimeout(() => finish(code), CLOSE_GRACE_MS);
    });
    child.once("close", (code) => finish(code));
    child.stdin.on("error", () => undefined); // The program may exit without reading its input.
    child.stdin.end(request.stdin ?? "");
  });

/** Maps "node" and "npm" to real programs, so no shell or .cmd file is needed on Windows. */
export function resolveTool(tool: "node" | "npm" | "pnpm"): { command: string; prefix: string[] } {
  if (tool === "node") return { command: process.execPath, prefix: [] };
  if (tool === "pnpm") throw new DebtShiftError("NOT_SUPPORTED", "pnpm targets are not supported yet");
  const bin = dirname(process.execPath);
  const cli = [
    join(bin, "node_modules", "npm", "bin", "npm-cli.js"),
    join(bin, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ].find((path) => existsSync(path));
  if (cli === undefined) throw new ExternalServiceError("process", "npm was not found next to node");
  return { command: process.execPath, prefix: [cli] };
}

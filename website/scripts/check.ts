/**
 * `npm run website:check`: starts the local website server on a spare port, calls every API endpoint, checks that
 * each answers valid JSON with the expected fields, that the live stream sends an event within 15 seconds and that
 * the guards refuse what they must. Prints a PASS/FAIL table and stops the server. Starts no night run: the one POST
 * it sends carries no token and must be refused.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { request } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, "..", "..");
const PORT = Number.parseInt(process.env["DEBTSHIFT_CHECK_PORT"] ?? "", 10) || 4199;
const HOST = "127.0.0.1";
const START_TIMEOUT_MS = 30_000;
const LIVE_TIMEOUT_MS = 15_000;

interface Answer {
  status: number;
  body: string;
}

interface Result {
  name: string;
  ok: boolean;
  detail: string;
}

function call(path: string, options: { method?: string; headers?: Record<string, string> } = {}): Promise<Answer> {
  return new Promise((resolvePromise, reject) => {
    const req = request(
      { host: HOST, port: PORT, path, method: options.method ?? "GET", headers: options.headers ?? {}, timeout: 20_000 },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolvePromise({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
    req.end(options.method === "POST" ? "{}" : undefined);
  });
}

type Json = Record<string, unknown>;

function parse(answer: Answer): Json | undefined {
  try {
    const value: unknown = JSON.parse(answer.body);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : undefined;
  } catch {
    return undefined;
  }
}

type Kind = "string" | "number" | "boolean" | "array" | "object" | "string|null" | "number|null" | "object|null";

function hasKind(value: unknown, kind: Kind): boolean {
  if (kind.endsWith("|null") && value === null) return true;
  const base = kind.replace("|null", "");
  if (base === "array") return Array.isArray(value);
  if (base === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
  return typeof value === base;
}

/** Checks one JSON answer: status, then each field's kind. */
function expectFields(name: string, answer: Answer, status: number, fields: Record<string, Kind>): Result & { json?: Json } {
  if (answer.status !== status) return { name, ok: false, detail: `HTTP ${answer.status}, expected ${status}` };
  const json = parse(answer);
  if (json === undefined) return { name, ok: false, detail: "not a JSON object" };
  const wrong = Object.entries(fields)
    .filter(([key, kind]) => !hasKind(json[key], kind))
    .map(([key, kind]) => `${key} is not ${kind}`);
  if (wrong.length > 0) return { name, ok: false, detail: wrong.join("; ") };
  return { name, ok: true, detail: `HTTP ${status}, ${Object.keys(fields).length} fields ok`, json };
}

async function waitForServer(child: ChildProcess): Promise<boolean> {
  const until = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < until && child.exitCode === null) {
    try {
      const answer = await call("/api/health", { headers: { host: `${HOST}:${PORT}` } });
      if (answer.status === 200) return true;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

/** Reads the SSE stream until the first hello, log or ping event, or until 15 seconds pass. */
function checkLive(): Promise<Result> {
  const name = "GET /api/live (SSE)";
  return new Promise((resolvePromise) => {
    const started = Date.now();
    let buffer = "";
    let finished = false;
    const finish = (result: Result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      req.destroy();
      resolvePromise(result);
    };
    const req = request({ host: HOST, port: PORT, path: "/api/live", headers: { accept: "text/event-stream" } }, (res) => {
      if (res.statusCode !== 200 || !String(res.headers["content-type"]).startsWith("text/event-stream")) {
        finish({ name, ok: false, detail: `HTTP ${res.statusCode ?? 0}, ${String(res.headers["content-type"])}` });
        return;
      }
      res.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        const match = /event: (hello|log|ping)\n(?:id: \d+\n)?data: (.*)\n\n/.exec(buffer);
        if (match === null) return;
        try {
          JSON.parse(match[2] ?? "");
          finish({ name, ok: true, detail: `first event "${match[1] ?? ""}" after ${Date.now() - started} ms` });
        } catch {
          finish({ name, ok: false, detail: "event data is not JSON" });
        }
      });
    });
    req.on("error", () => finish({ name, ok: false, detail: "connection failed" }));
    req.end();
    const timer = setTimeout(() => finish({ name, ok: false, detail: "no event or heartbeat within 15 s" }), LIVE_TIMEOUT_MS);
  });
}

async function runChecks(): Promise<Result[]> {
  const results: Result[] = [];
  const add = (result: Result) => results.push({ name: result.name, ok: result.ok, detail: result.detail });

  const health = expectFields("GET /api/health", await call("/api/health"), 200, {
    ok: "boolean",
    mode: "string",
    runsFound: "number",
    latestRun: "string|null",
    githubReachable: "boolean",
    logFile: "string|null",
  });
  add(health);

  const runs = expectFields("GET /api/runs", await call("/api/runs"), 200, {
    runs: "array",
    latestWithSummary: "string|null",
  });
  add(runs);

  const latest = health.json?.["latestRun"];
  if (typeof latest === "string") {
    add(
      expectFields(`GET /api/runs/${latest}`, await call(`/api/runs/${latest}`), 200, {
        id: "string",
        runId: "string|null",
        summary: "object|null",
        reportMarkdown: "string|null",
        timeline: "object|null",
        safety: "object",
        resumes: "array",
      }),
    );
  } else {
    add({ name: "GET /api/runs/:id", ok: true, detail: "no run folder yet, nothing to read" });
  }
  add(expectFields("GET /api/runs/not-a-run (refused)", await call("/api/runs/..%2F.env"), 400, { ok: "boolean", reason: "string" }));

  add(
    expectFields("GET /api/prs", await call("/api/prs"), 200, {
      source: "string",
      reason: "string|null",
      rows: "array",
      fetchedAt: "string",
    }),
  );
  add(
    expectFields("GET /api/status", await call("/api/status"), 200, {
      state: "string",
      runId: "string|null",
      startedByServer: "boolean",
      currentJob: "object|null",
      queueSize: "number|null",
      lastHeartbeatAt: "string|null",
      checkedAt: "string",
    }),
  );
  add(expectFields("GET /api/session", await call("/api/session"), 200, { token: "string" }));
  add(
    expectFields(
      "POST /api/run/start without token (refused)",
      await call("/api/run/start", { method: "POST", headers: { "content-type": "application/json" } }),
      403,
      { ok: "boolean", reason: "string" },
    ),
  );
  add(
    expectFields(
      "GET /api/health with a foreign Host (refused)",
      await call("/api/health", { headers: { host: `rebind.example:${PORT}` } }),
      403,
      { ok: "boolean", reason: "string" },
    ),
  );
  add(await checkLive());
  return results;
}

function printTable(results: readonly Result[]): void {
  const width = Math.max(...results.map((r) => r.name.length), 8);
  process.stdout.write(`\n${"RESULT".padEnd(7)}${"CHECK".padEnd(width + 2)}DETAIL\n`);
  for (const result of results) {
    process.stdout.write(`${(result.ok ? "PASS" : "FAIL").padEnd(7)}${result.name.padEnd(width + 2)}${result.detail}\n`);
  }
  const failed = results.filter((r) => !r.ok).length;
  process.stdout.write(`\n${results.length - failed} passed, ${failed} failed\n`);
}

async function main(): Promise<number> {
  const child = spawn(process.execPath, ["--import", "tsx", join(rootDir, "src", "server", "index.ts")], {
    cwd: rootDir,
    env: { ...process.env, DEBTSHIFT_WEBSITE_PORT: String(PORT) },
    stdio: ["ignore", "ignore", "inherit"],
    windowsHide: true,
  });
  try {
    if (!(await waitForServer(child))) {
      printTable([{ name: "server start", ok: false, detail: `no answer on http://${HOST}:${PORT} within 30 s` }]);
      return 1;
    }
    const results = [{ name: "server start", ok: true, detail: `listening on http://${HOST}:${PORT}` }, ...(await runChecks())];
    printTable(results);
    return results.every((r) => r.ok) ? 0 : 1;
  } finally {
    child.kill();
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(`website:check failed: ${error instanceof Error ? error.message : "unknown error"}\n`);
    process.exit(1);
  },
);

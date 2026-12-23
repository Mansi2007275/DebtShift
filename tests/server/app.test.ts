import { mkdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { createRedactor } from "../../src/logging/redact.js";
import { buildApp, TOKEN_HEADER, type AppDeps } from "../../src/server/app.js";
import type { ServerContext } from "../../src/server/context.js";
import type { PullSource } from "../../src/server/github-prs.js";
import { CsrfTokens } from "../../src/server/lib/csrf.js";
import { RunController } from "../../src/server/runner.js";
import { tempDir } from "../helpers.js";
import { line, makeRoot } from "./fixtures.js";

const PORT = 4173;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;
const SECRET = `github_pat_${"S".repeat(40)}`;

const apps: FastifyInstance[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

function context(partial: Partial<ServerContext> = {}): ServerContext {
  return {
    redactor: createRedactor([SECRET], homedir()),
    target: { owner: "owner", repo: "repo" },
    branchPrefix: "debtshift/",
    githubToken: SECRET,
    extraOrigins: ["http://localhost:5173"],
    configProblem: null,
    ...partial,
  };
}

const noPulls: PullSource = {
  list: () => Promise.resolve({ pulls: null, reason: "GitHub answered HTTP 500" }),
  reachable: () => false,
};

function fakeRunner(alive = new Set<number>()) {
  return new RunController({
    spawnNight: () => {
      alive.add(99);
      return { pid: 99, onExit: () => undefined };
    },
    isAlive: (pid) => alive.has(pid),
    killTree: (pid) => {
      alive.delete(pid);
      return Promise.resolve({ ok: true });
    },
    readLockPid: () => null,
  });
}

async function app(partial: Partial<AppDeps> = {}): Promise<FastifyInstance> {
  const built = await buildApp({
    rootDir: makeRoot(),
    siteDir: null,
    port: PORT,
    context: context(),
    runner: fakeRunner(),
    pulls: noPulls,
    csrf: new CsrfTokens(),
    isAlive: () => false,
    now: () => new Date("2026-12-21T00:00:00.000Z"),
    ...partial,
  });
  apps.push(built);
  return built;
}

const get = (server: FastifyInstance, url: string, headers: Record<string, string> = {}) =>
  server.inject({ method: "GET", url, headers: { host: HOST, ...headers } });

describe("read endpoints", () => {
  it("answers health with the run count, newest run and log file", async () => {
    const res = await get(await app(), "/api/health");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      ok: true,
      mode: "live",
      runsFound: 1,
      latestRun: "2026-12-20",
      githubReachable: false,
      logFile: "runs/2026-12-20/events.jsonl",
    });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(String(res.headers["content-security-policy"])).toContain("default-src 'self'");
  });

  it("answers health on an empty root", async () => {
    const res = await get(await app({ rootDir: tempDir() }), "/api/health");
    expect(res.json()).toMatchObject({ runsFound: 0, latestRun: null, logFile: null });
  });

  it("refuses any other Host header, against DNS rebinding", async () => {
    const res = await get(await app(), "/api/runs", { host: "rebind.example:4173" });
    expect(res.statusCode).toBe(403);
  });

  it("lists runs and reads one, redacting secrets", async () => {
    const root = makeRoot({ report: `token ${SECRET}\n` });
    const server = await app({ rootDir: root });
    expect((await get(server, "/api/runs")).json()).toMatchObject({ latestWithSummary: "2026-12-20" });
    const detail = await get(server, "/api/runs/2026-12-20");
    expect(detail.statusCode).toBe(200);
    expect(detail.body).not.toContain(SECRET);
    expect(detail.json()).toMatchObject({ id: "2026-12-20", reportMarkdown: "token [redacted]\n" });
  });

  it("refuses a bad run id and says when a run is missing", async () => {
    const server = await app();
    expect((await get(server, "/api/runs/..%2F.env")).statusCode).toBe(400);
    expect((await get(server, "/api/runs/2026-01-01")).statusCode).toBe(404);
  });

  it("lists pull requests from local files when GitHub fails", async () => {
    const res = await get(await app(), "/api/prs");
    expect(res.json()).toMatchObject({
      source: "local",
      reason: "GitHub answered HTTP 500",
      rows: [{ number: 7, url: "https://github.com/owner/repo/pull/7" }],
    });
  });

  it("lists pull requests from GitHub, with the repo from the runs when no target is set", async () => {
    const pulls: PullSource = {
      list: () =>
        Promise.resolve({
          pulls: [
            {
              number: 7,
              url: "https://github.com/owner/repo/pull/7",
              title: "Fix",
              state: "open",
              draft: false,
              mergedAt: null,
              createdAt: "2026-12-20T11:00:00Z",
              headRef: "debtshift/K1",
              headSha: "abc",
            },
          ],
          reason: null,
        }),
      reachable: () => true,
    };
    const res = await get(await app({ pulls }), "/api/prs");
    expect(res.json()).toMatchObject({ source: "github", rows: [{ status: "Ready", gate: { status: "OK", matchesHead: true } }] });
    const local = await get(await app({ context: context({ target: null, configProblem: "no config" }) }), "/api/prs");
    expect(local.json()).toMatchObject({ reason: "GitHub answered HTTP 500" });
  });

  it("reports status from the lock, the state run and the newest events", async () => {
    const root = makeRoot({ lock: "1234" });
    const res = await get(await app({ rootDir: root, isAlive: (pid) => pid === 1234 }), "/api/status");
    expect(res.json()).toMatchObject({
      state: "idle",
      runId: "r-20261220",
      pid: 1234,
      startedByServer: false,
      queueSize: 2,
      checkedAt: "2026-12-21T00:00:00.000Z",
    });
    const empty = await get(await app({ rootDir: tempDir() }), "/api/status");
    expect(empty.json()).toMatchObject({ state: "stopped", runId: null, queueSize: null });
  });
});

describe("start and stop", () => {
  async function withToken(server: FastifyInstance): Promise<string> {
    return (await get(server, "/api/session")).json<{ token: string }>().token;
  }

  const post = (server: FastifyInstance, url: string, headers: Record<string, string>) =>
    server.inject({
      method: "POST",
      url,
      headers: { host: HOST, "content-type": "application/json", ...headers },
      payload: "{}",
    });

  it("refuses without our origin or without a page token", async () => {
    const server = await app();
    const token = await withToken(server);
    expect((await post(server, "/api/run/start", { [TOKEN_HEADER]: token })).statusCode).toBe(403);
    expect((await post(server, "/api/run/start", { origin: "http://evil.example", [TOKEN_HEADER]: token })).statusCode).toBe(403);
    const noToken = await post(server, "/api/run/stop", { origin: ORIGIN });
    expect(noToken.statusCode).toBe(403);
    expect(noToken.json()).toMatchObject({ ok: false, pid: null });
  });

  it("starts, refuses a second start, then stops its own run", async () => {
    const server = await app();
    const token = await withToken(server);
    const headers = { origin: ORIGIN, [TOKEN_HEADER]: token };
    expect((await post(server, "/api/run/stop", headers)).statusCode).toBe(409);
    const started = await post(server, "/api/run/start", headers);
    expect(started.statusCode).toBe(202);
    expect(started.json()).toEqual({ ok: true, reason: null, pid: 99 });
    expect((await post(server, "/api/run/start", headers)).statusCode).toBe(409);
    expect((await get(server, "/api/status")).json()).toMatchObject({ startedByServer: true, pid: 99 });
    const stopped = await post(server, "/api/run/stop", { origin: "http://localhost:5173", [TOKEN_HEADER]: token });
    expect(stopped.statusCode).toBe(200);
  });
});

describe("the website files", () => {
  it("explains that the site is not built", async () => {
    const res = await get(await app(), "/report");
    expect(res.statusCode).toBe(404);
    expect(res.body).toContain("npm run website:build");
  });

  it("serves files and sends page routes to index.html", async () => {
    const site = tempDir();
    writeFileSync(join(site, "index.html"), "<!doctype html><title>DebtShift</title>");
    mkdirSync(join(site, "assets"));
    writeFileSync(join(site, "assets", "app.js"), "console.log(1)");
    const server = await app({ siteDir: site });
    expect((await get(server, "/")).body).toContain("<title>DebtShift</title>");
    expect((await get(server, "/assets/app.js")).body).toBe("console.log(1)");
    const page = await get(server, "/live");
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("DebtShift");
    expect((await get(server, "/api/nothing")).json()).toEqual({ ok: false, reason: "not found" });
    const post = await server.inject({ method: "POST", url: "/somewhere", headers: { host: HOST } });
    expect(post.statusCode).toBe(404);
  });
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

describe("GET /api/live", () => {
  it("streams hello and the backlog as Server-Sent Events", async () => {
    const port = await freePort();
    const root = makeRoot({ events: [line({ agent: "fixer", event: "STEP", jobKey: "K1", step: "claim" })] });
    const server = await app({ rootDir: root, port, livePollMs: 50, livePingMs: 50 });
    await server.listen({ host: "127.0.0.1", port });

    const text = await new Promise<string>((resolve, reject) => {
      let buffer = "";
      const req = request({ host: "127.0.0.1", port, path: "/api/live" }, (res) => {
        expect(res.headers["content-type"]).toContain("text/event-stream");
        res.on("data", (chunk: Buffer) => {
          buffer += chunk.toString("utf8");
          if (buffer.includes("event: ping")) {
            req.destroy();
            resolve(buffer);
          }
        });
      });
      req.on("error", reject);
      req.end();
    });
    expect(text).toContain("event: hello");
    expect(text).toContain('"logFile":"runs/2026-12-20/events.jsonl"');
    expect(text).toContain('"kind":"step"');
  });
});

import { existsSync } from "node:fs";
import { join } from "node:path";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import type { ServerContext } from "./context.js";
import type { PullSource } from "./github-prs.js";
import type { ActionResponse, HealthResponse, SessionResponse } from "./lib/api-types.js";
import { allowedOrigins, isAllowedHost, isAllowedOrigin, type CsrfTokens } from "./lib/csrf.js";
import { buildPrRows } from "./lib/prs.js";
import {
  collectLocalJobs,
  displayPath,
  isRunDirId,
  listRunIds,
  listRuns,
  newestEventsFile,
  newestStateRun,
  nodeTailFs,
  readLockPid,
  readRecentEvents,
  readRunDetail,
  repoUrlFromRuns,
} from "./lib/run-files.js";
import { deriveStatus } from "./lib/status.js";
import { LogTail } from "./lib/tail.js";
import { streamLive } from "./live.js";
import type { RunController } from "./runner.js";

export const TOKEN_HEADER = "x-debtshift-token";

export interface AppDeps {
  readonly rootDir: string;
  /** website/dist, or null when the site is not built. */
  readonly siteDir: string | null;
  readonly port: number;
  readonly context: ServerContext;
  readonly runner: RunController;
  readonly pulls: PullSource;
  readonly csrf: CsrfTokens;
  readonly isAlive: (pid: number) => boolean;
  readonly now?: () => Date;
  readonly livePollMs?: number;
  readonly livePingMs?: number;
}

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
    "font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

function refused(reason: string): ActionResponse {
  return { ok: false, reason, pid: null };
}

/** The local API and, when it is built, the website. Binds nowhere itself: index.ts listens on 127.0.0.1. */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { rootDir, context, runner, pulls, csrf } = deps;
  const now = deps.now ?? (() => new Date());
  const origins = allowedOrigins(deps.port, context.extraOrigins);
  const redact = (value: unknown): unknown => context.redactor.deep(value);
  const app = Fastify({ logger: false });

  app.addHook("onRequest", (request: FastifyRequest, reply: FastifyReply, done: () => void) => {
    if (isAllowedHost(request.headers.host, deps.port)) {
      done();
      return;
    }
    void reply.code(403).send({ ok: false, reason: "this server only answers on 127.0.0.1 and localhost" });
  });
  app.addHook("onSend", (_request, reply, payload, done) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) reply.header(name, value);
    done(null, payload);
  });

  app.get("/api/health", (_request, reply) => {
    const runs = listRunIds(rootDir);
    const file = newestEventsFile(rootDir);
    const body: HealthResponse = {
      ok: true,
      mode: "live",
      runsFound: runs.length,
      latestRun: runs.at(-1) ?? null,
      githubReachable: pulls.reachable(),
      logFile: file === undefined ? null : displayPath(rootDir, file),
    };
    return reply.send(redact(body));
  });

  app.get("/api/runs", (_request, reply) => reply.send(redact(listRuns(rootDir))));

  app.get<{ Params: { id: string } }>("/api/runs/:id", (request, reply) => {
    const { id } = request.params;
    if (!isRunDirId(id)) return reply.code(400).send({ ok: false, reason: "a run id looks like 2026-12-20" });
    const detail = readRunDetail(rootDir, id);
    if (detail === undefined) return reply.code(404).send({ ok: false, reason: "no such run" });
    return reply.send(redact(detail));
  });

  app.get("/api/prs", async (_request, reply) => {
    const list = await pulls.list();
    const repoUrl =
      context.target === null
        ? repoUrlFromRuns(rootDir)
        : `https://github.com/${context.target.owner}/${context.target.repo}`;
    const body = buildPrRows({
      pulls: list.pulls,
      jobs: collectLocalJobs(rootDir),
      branchPrefix: context.branchPrefix,
      repoUrl,
      reason: list.reason ?? context.configProblem,
      now: now(),
    });
    return reply.send(redact(body));
  });

  app.get("/api/status", (_request, reply) => {
    const file = newestEventsFile(rootDir);
    const stateRun = newestStateRun(rootDir);
    const lockPid = readLockPid(rootDir);
    const serverPid = runner.ownPid();
    const status = deriveStatus({
      lockPid,
      lockAlive: lockPid !== null && deps.isAlive(lockPid),
      serverPid,
      serverPidAlive: serverPid !== null,
      events: file === undefined ? [] : readRecentEvents(file),
      runId: stateRun?.meta.runId ?? null,
      stateQueued: stateRun === undefined ? null : stateRun.jobs.filter((job) => job.state === "QUEUED").length,
      now: now(),
    });
    return reply.send(redact(status));
  });

  app.get("/api/session", (_request, reply) => {
    const body: SessionResponse = { token: csrf.issue() };
    return reply.send(body);
  });

  const checkAction = (request: FastifyRequest): string | null => {
    if (!isAllowedOrigin(request.headers.origin, origins)) return "this request did not come from the DebtShift page";
    if (!csrf.verify(request.headers[TOKEN_HEADER])) return "the page token is missing or expired; reload the page";
    return null;
  };

  app.post("/api/run/start", (request, reply) => {
    const problem = checkAction(request);
    if (problem !== null) return reply.code(403).send(refused(problem));
    const result = runner.start();
    return reply.code(result.ok ? 202 : 409).send(redact(result));
  });

  app.post("/api/run/stop", async (request, reply) => {
    const problem = checkAction(request);
    if (problem !== null) return reply.code(403).send(refused(problem));
    const result = await runner.stop();
    return reply.code(result.ok ? 200 : 409).send(redact(result));
  });

  app.get("/api/live", (_request, reply) => {
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      ...SECURITY_HEADERS,
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const stop = streamLive(raw, {
      tail: new LogTail(nodeTailFs, () => newestEventsFile(rootDir)),
      redact,
      displayPath: (path) => displayPath(rootDir, path),
      now,
      pollMs: deps.livePollMs ?? 1_000,
      pingMs: deps.livePingMs ?? 10_000,
    });
    raw.once("close", stop);
  });

  const siteDir = deps.siteDir !== null && existsSync(join(deps.siteDir, "index.html")) ? deps.siteDir : null;
  if (siteDir !== null) await app.register(fastifyStatic, { root: siteDir, prefix: "/" });

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith("/api/") || request.method !== "GET") {
      return reply.code(404).send({ ok: false, reason: "not found" });
    }
    if (siteDir === null) {
      return reply
        .code(404)
        .type("text/plain; charset=utf-8")
        .send("The website is not built yet. Run: npm run website:build");
    }
    // A page route of the single-page site (/live, /report ...): the browser router takes over.
    return reply.sendFile("index.html");
  });

  return app;
}

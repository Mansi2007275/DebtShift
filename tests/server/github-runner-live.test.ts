import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config/load.js";
import { createRequestJson } from "../../src/integrations/http.js";
import { loadServerContext } from "../../src/server/context.js";
import { createPullSource, noPullSource } from "../../src/server/github-prs.js";
import { sseFrame, streamLive } from "../../src/server/live.js";
import { RunController, safeChildEnv, type RunControllerDeps, type SpawnedNight } from "../../src/server/runner.js";
import { FAKE_GITHUB, fastRetry, projectConfig, writeProject } from "../helpers.js";
import { line } from "./fixtures.js";

const LIST = "https://api.github.com/repos/owner/repo/pulls";
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function source(token: string | undefined, now = () => 0) {
  const retry = fastRetry();
  return {
    retry,
    pulls: createPullSource({ owner: "owner", repo: "repo", token, request: createRequestJson(retry.deps), now }),
  };
}

const pull = {
  number: 7,
  html_url: "https://github.com/owner/repo/pull/7",
  title: "t",
  state: "open",
  draft: true,
  merged_at: null,
  created_at: "2026-12-20T11:00:00Z",
  head: { ref: "debtshift/K1", sha: "s" },
};

describe("GitHub pull source", () => {
  it("lists pulls with the token, caches them for a minute and shares a pending call", async () => {
    let calls = 0;
    let auth: string | null = null;
    server.use(
      http.get(LIST, ({ request }) => {
        calls += 1;
        auth = request.headers.get("authorization");
        expect(new URL(request.url).searchParams.get("state")).toBe("all");
        return HttpResponse.json([pull]);
      }),
    );
    let now = 0;
    const { pulls, retry } = source(FAKE_GITHUB, () => now);
    expect(pulls.reachable()).toBe(false);
    const [a, b] = await Promise.all([pulls.list(), pulls.list()]);
    expect(a).toBe(b);
    expect(a.pulls?.[0]?.number).toBe(7);
    expect(auth).toBe(`Bearer ${FAKE_GITHUB}`);
    expect(pulls.reachable()).toBe(true);
    await pulls.list();
    expect(calls).toBe(1);
    now = 61_000;
    await pulls.list();
    expect(calls).toBe(2);
    expect(retry.records[0]).toMatchObject({ service: "github", operation: "list_pull_requests", ok: true });
  });

  it("sends no Authorization header without a token", async () => {
    let auth: string | null = "unset";
    server.use(
      http.get(LIST, ({ request }) => {
        auth = request.headers.get("authorization");
        return HttpResponse.json([]);
      }),
    );
    await source(undefined).pulls.list();
    expect(auth).toBeNull();
  });

  it("reports a refusal and a lost connection without throwing", async () => {
    server.use(http.get(LIST, () => HttpResponse.json({ message: "no" }, { status: 404 })));
    const refused = source(FAKE_GITHUB).pulls;
    expect(await refused.list()).toEqual({ pulls: null, reason: "GitHub answered HTTP 404" });
    expect(refused.reachable()).toBe(false);

    server.use(http.get(LIST, () => HttpResponse.error()));
    const lost = source(FAKE_GITHUB);
    const answer = await lost.pulls.list();
    expect(answer.pulls).toBeNull();
    expect(answer.reason).toBe("github: could not be reached");
    expect(lost.retry.records).toHaveLength(4);
  });

  it("fails soft on an unexpected error", async () => {
    const pulls = createPullSource({
      owner: "o",
      repo: "r",
      token: undefined,
      request: () => Promise.reject(new Error("boom")),
    });
    expect(await pulls.list()).toEqual({ pulls: null, reason: "GitHub could not be reached" });
    expect(await noPullSource("no target").list()).toEqual({ pulls: null, reason: "no target" });
    expect(noPullSource("x").reachable()).toBe(false);
  });
});

describe("server context", () => {
  it("loads the target, prefix and redactor from a real config", () => {
    const context = loadServerContext(writeProject(projectConfig()));
    expect(context.configProblem).toBeNull();
    expect(context.target).not.toBeNull();
    expect(context.branchPrefix).toMatch(/\/$/);
    expect(context.githubToken).toBe(FAKE_GITHUB);
    expect(context.redactor.text(`token ${FAKE_GITHUB}`)).toBe("token [redacted]");
    expect(context.extraOrigins[0]).toMatch(/^http/);
  });

  it("still works without a config", () => {
    const context = loadServerContext(writeProject("{not json"));
    expect(context).toMatchObject({ target: null, branchPrefix: "", githubToken: undefined, extraOrigins: [] });
    expect(context.configProblem).toMatch(/could not be loaded/);
  });

  it("says when no target is enabled", () => {
    // The schema refuses a file with no enabled target, so disable them after a real load.
    const load: typeof loadConfig = (dir) => {
      const loaded = loadConfig(dir);
      const targets = loaded.file.targets.map((target) => ({ ...target, enabled: false, disabledReason: "test" }));
      return { ...loaded, file: { ...loaded.file, targets } };
    };
    const context = loadServerContext(writeProject(projectConfig()), load);
    expect(context.target).toBeNull();
    expect(context.configProblem).toMatch(/no enabled target/);
  });
});

function controller(overrides: Partial<RunControllerDeps> = {}) {
  const alive = new Set<number>();
  let exit: (() => void) | undefined;
  const spawned: SpawnedNight = { pid: 42, onExit: (listener) => (exit = listener) };
  const deps: RunControllerDeps = {
    spawnNight: vi.fn(() => {
      alive.add(42);
      return spawned;
    }),
    isAlive: (pid) => alive.has(pid),
    killTree: vi.fn((pid: number) => {
      alive.delete(pid);
      return Promise.resolve({ ok: true });
    }),
    readLockPid: () => null,
    ...overrides,
  };
  return { runner: new RunController(deps), deps, alive, exit: () => exit?.() };
}

describe("run controller", () => {
  it("starts once, refuses a second start, and stops only its own process", async () => {
    const { runner, deps } = controller();
    expect((await runner.stop()).reason).toMatch(/did not start/);
    expect(runner.start()).toEqual({ ok: true, reason: null, pid: 42 });
    expect(runner.ownPid()).toBe(42);
    expect((runner.start()).reason).toMatch(/still running/);
    expect(await runner.stop()).toEqual({ ok: true, reason: null, pid: 42 });
    expect(deps.killTree).toHaveBeenCalledWith(42);
    expect(runner.ownPid()).toBeNull();
  });

  it("refuses while state/night.lock belongs to a live process", () => {
    const { runner, alive } = controller({ readLockPid: () => 7 });
    alive.add(7);
    expect((runner.start()).reason).toMatch(/night.lock/);
  });

  it("starts when the lock is stale", () => {
    expect(controller({ readLockPid: () => 7 }).runner.start().ok).toBe(true);
  });

  it("forgets the pid when the process exits or dies", () => {
    const first = controller();
    first.runner.start();
    first.exit();
    expect(first.runner.ownPid()).toBeNull();
    const second = controller();
    second.runner.start();
    second.alive.delete(42);
    expect(second.runner.ownPid()).toBeNull();
  });

  it("reports a spawn that failed or a kill that failed", async () => {
    expect(
      controller({
        spawnNight: () => {
          throw new Error("ENOENT");
        },
      }).runner.start(),
    ).toMatchObject({ ok: false });
    expect(controller({ spawnNight: () => ({ pid: undefined, onExit: () => undefined }) }).runner.start()).toMatchObject({
      ok: false,
    });
    const failing = controller({ killTree: () => Promise.resolve({ ok: false }) });
    failing.runner.start();
    expect((await failing.runner.stop()).reason).toMatch(/could not be stopped/);
  });

  it("keeps tokens out of the night's environment", () => {
    const env = safeChildEnv({ PATH: "p", GITHUB_TOKEN: "a", SONAR_TOKEN: "b", DISCORD_WEBHOOK_URL: "c" });
    expect(env).toEqual({ PATH: "p" });
  });
});

describe("live stream", () => {
  it("frames events as SSE", () => {
    expect(sseFrame("ping", 3, { a: 1 })).toBe('event: ping\nid: 3\ndata: {"a":1}\n\n');
  });

  it("sends hello and the backlog, then new lines, file switches and pings, until stopped", () => {
    vi.useFakeTimers();
    try {
      const polls = [
        { file: "/root/runs/a/events.jsonl", lines: [line({ event: "STEP", jobKey: "K" }), "not json"], switched: false },
        { file: "/root/runs/b/events.jsonl", lines: [line({ event: "SKIP", jobKey: "K" })], switched: true },
        { file: undefined, lines: [], switched: true },
      ];
      const written: string[] = [];
      const stop = streamLive(
        { write: (chunk) => written.push(chunk) },
        {
          tail: { poll: () => polls.shift() ?? { file: undefined, lines: [], switched: false } },
          redact: (value) => JSON.parse(JSON.stringify(value).replaceAll("/root", "~")) as unknown,
          displayPath: (path) => path.replace("/root/", ""),
          now: () => new Date("2026-12-21T00:00:00.000Z"),
          pollMs: 1000,
          pingMs: 5000,
        },
      );
      expect(written[0]).toContain("event: hello");
      expect(written[0]).toContain('"logFile":"runs/a/events.jsonl"');
      expect(written[1]).toContain("event: log");
      expect(written[1]).toContain('"kind":"step"');
      expect(written).toHaveLength(2);
      vi.advanceTimersByTime(1000);
      expect(written[2]).toContain("event: file");
      expect(written[3]).toContain('"kind":"skip"');
      vi.advanceTimersByTime(4000);
      expect(written.some((chunk) => chunk.startsWith("event: ping"))).toBe(true);
      stop();
      const count = written.length;
      vi.advanceTimersByTime(20_000);
      expect(written).toHaveLength(count);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says hello with no log file when none exists", () => {
    const written: string[] = [];
    const stop = streamLive(
      { write: (chunk) => written.push(chunk) },
      {
        tail: { poll: () => ({ file: undefined, lines: [], switched: false }) },
        redact: (value) => value,
        displayPath: (path) => path,
        now: () => new Date(0),
        pollMs: 1000,
        pingMs: 1000,
      },
    );
    stop();
    expect(written[0]).toContain('"logFile":null');
  });
});

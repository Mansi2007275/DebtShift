import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { runDoctor, type DoctorOptions } from "../src/commands/doctor.js";
import { checkFreeDisk, checkNodeVersion, checkSyncedFolder } from "../src/doctor/global-checks.js";
import { exitCodeFor, renderTable } from "../src/doctor/table.js";
import { UsageLimitError } from "../src/errors.js";
import type { RunClaude } from "../src/integrations/claude-cli.js";
import { requestJson } from "../src/integrations/http.js";
import type { ProcessRequest, ProcessResult } from "../src/integrations/process.js";
import { FAKE_GITHUB, FAKE_SONAR, projectConfig, writeProject } from "./helpers.js";

const ID = "software-discovery-tool";
const REPO = `https://api.github.com/repos/Mansi2007275/${ID}`;
const HEAD = "a".repeat(40);
const KNOWN = "API Endpoints GET /getSupportedDistros should return distribution data";

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

interface World {
  writeStatus?: number;
  repoStatus?: number;
  analysedSha?: string;
  gate?: string;
  scopes?: string;
  files?: Record<string, string>;
  assertions?: [string, string][];
  testExit?: number;
  installExit?: number;
  tirion?: Partial<ProcessResult>;
  claude?: RunClaude;
}

const tirionResult = (extra: object = {}) =>
  JSON.stringify({
    schema_version: 1,
    outcome: { status: "completed" },
    exit_code: 0,
    exit_classification: "success",
    final_text: "READY",
    effective_model: "claude-sonnet-5-5",
    ...extra,
  });

function mockHttp(world: World): void {
  const writeStatus = world.writeStatus ?? 422;
  server.use(
    http.get(REPO, () =>
      HttpResponse.json(
        {
          full_name: `Mansi2007275/${ID}`,
          fork: true,
          parent: { full_name: "upstream/tool" },
          permissions: { push: true },
        },
        {
          status: world.repoStatus ?? 200,
          headers: world.scopes === undefined ? {} : { "x-oauth-scopes": world.scopes },
        },
      ),
    ),
    http.get(`${REPO}/branches/master`, () => HttpResponse.json({ commit: { sha: HEAD } })),
    http.post(`${REPO}/git/refs`, () => HttpResponse.json({}, { status: writeStatus })),
    http.post(`${REPO}/pulls`, () => HttpResponse.json({}, { status: writeStatus })),
    http.get("https://sonarcloud.io/api/project_branches/list", () =>
      HttpResponse.json({ branches: [{ name: "master", commit: { sha: world.analysedSha ?? HEAD } }] }),
    ),
    http.get("https://sonarcloud.io/api/qualitygates/project_status", () =>
      HttpResponse.json({ projectStatus: { status: world.gate ?? "NONE" } }),
    ),
  );
}

/** Stands in for git, npm, the tests and Tirion. Records what was started. */
function fakeProcesses(world: World) {
  const files = Object.entries(world.files ?? { "backend/index.js": "ok" });
  const started: ProcessRequest[] = [];
  const reply = (request: ProcessRequest): Partial<ProcessResult> => {
    const { args } = request;
    if (request.command === "tirion") return world.tirion ?? { stdout: tirionResult() };
    if (args[0] === "ls-tree") {
      return { stdout: files.map(([path, text], i) => `100644 blob ${i}    ${text.length}\t${path}\0`).join("") };
    }
    if (args[0] === "cat-file") return { stdout: files[Number(args[2])]?.[1] ?? "" };
    if (args[0] === "rev-parse") return { stdout: "aaaaaaaa\n" };
    if (args.includes("ci")) return { exitCode: world.installExit ?? 0, stderr: "npm said no" };
    if (args.includes("--json")) {
      mkdirSync(request.cwd, { recursive: true });
      const assertionResults = (
        world.assertions ?? [
          ["a", "passed"],
          [KNOWN, "failed"],
        ]
      ).map(([fullName, status]) => ({ fullName, status }));
      const status = assertionResults.some((a) => a.status === "failed") ? "failed" : "passed";
      const suite = { name: "api.test.js", status, assertionResults };
      writeFileSync(join(request.cwd, "debtshift-jest.json"), JSON.stringify({ testResults: [suite] }));
      return { exitCode: world.testExit ?? 1 };
    }
    return {};
  };
  const run = (request: ProcessRequest): Promise<ProcessResult> => {
    started.push(request);
    return Promise.resolve({
      exitCode: 0,
      stdout: "",
      stderr: "",
      timedOut: false,
      durationMs: 1,
      ...reply(request),
    });
  };
  return { run, started };
}

const readyClaude: RunClaude = () =>
  Promise.resolve({ text: "READY", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, estimatedUsd: 0 });

async function doctor(world: World = {}, options: DoctorOptions = {}, config: unknown = projectConfig(), env?: string) {
  mockHttp(world);
  const processes = fakeProcesses(world);
  let output = "";
  const exitCode = await runDoctor(options, {
    rootDir: writeProject(config, env),
    out: (text) => (output += text),
    progress: () => undefined,
    integrations: { run: processes.run, claude: world.claude ?? readyClaude, request: requestJson },
  });
  const row = (check: string) => output.split("\n").find((line) => line.includes(`  ${check} `)) ?? "";
  return { exitCode, output, row, started: processes.started };
}

const usedCheckout = (started: ProcessRequest[]) =>
  started.some((r) => r.args[0] === "checkout" || r.args.includes("ci"));

describe("doctor", () => {
  it("passes on a healthy setup", async () => {
    const { exitCode, output, row, started } = await doctor();
    expect(exitCode, output).toBe(0);
    expect(row("base branch")).toContain(`fork of upstream/tool; PRs stay in Mansi2007275/${ID}`);
    expect(row("tests")).toContain("1 passed, 1 known failure(s)");
    expect(row("sonarqube")).toContain("no gate result");
    expect(row("discord")).toContain("SKIP");
    for (const request of started) expect(JSON.stringify(request)).not.toContain(FAKE_GITHUB);
    expect(output).not.toContain(FAKE_SONAR);
  });

  it("fails the write check on 403 although GitHub reports push: true", async () => {
    const { exitCode, row } = await doctor({ writeStatus: 403 });
    expect(exitCode).toBe(1);
    expect(row("token can write")).toMatch(/FAIL.*missing Contents: write, missing Pull requests: write/);
  });

  it("fails the write check on an unexpected status", async () => {
    expect((await doctor({ writeStatus: 500 })).row("token can write")).toContain("unexpected HTTP 500");
  });

  it("runs nothing from a repo that the safety scan blocks", async () => {
    const { exitCode, row, started } = await doctor({ files: { init: `x${" ".repeat(300)}console.log(1)` } });
    expect(exitCode).toBe(1);
    expect(row("safety scan")).toContain("init:1 (hidden_code)");
    for (const check of ["checkout", "install", "tests"]) expect(row(check)).toContain("SKIP");
    expect(usedCheckout(started)).toBe(false);
  });

  it("scans before it checks out", async () => {
    const { started } = await doctor();
    const first = started.map((r) => r.args[0]);
    expect(first.indexOf("cat-file")).toBeLessThan(first.indexOf("checkout"));
    expect(started.find((r) => r.args[0] === "clone")?.args).toContain("--no-checkout");
  });

  it("never runs code of a disabled target and only warns about it", async () => {
    const config = projectConfig();
    config.targets.unshift({ ...config.targets[0], id: "off", repo: "off", enabled: false, disabledReason: "on hold" });
    server.use(http.get("https://api.github.com/repos/Mansi2007275/off", () => HttpResponse.json({}, { status: 404 })));
    const { exitCode, output, started } = await doctor({}, { target: "off" }, config);
    expect(exitCode).toBe(0);
    expect(output).toContain("on hold");
    expect(usedCheckout(started)).toBe(false);

    const only = projectConfig();
    const [target] = only.targets;
    only.targets = [
      { ...target, id: "on", repo: "on" },
      { ...target, enabled: false, disabledReason: "on hold", sonarProjectKey: null },
    ];
    const second = await doctor({}, { target: ID }, only);
    expect(second.row("sonarqube")).toContain("WARN");
    expect(second.row("safety scan")).toContain("PASS");
    expect(second.row("tests")).toContain("target is disabled");
    expect(usedCheckout(second.started)).toBe(false);
  });

  it("stops a target whose repo cannot be read", async () => {
    const { exitCode, row } = await doctor({ repoStatus: 404 });
    expect(exitCode).toBe(1);
    expect(row("all other checks")).toContain("SKIP");
  });

  it("warns when SonarQube analysed another commit", async () => {
    expect((await doctor({ analysedSha: "b".repeat(40), gate: "OK" })).row("sonarqube")).toMatch(/WARN.*gate OK/);
  });

  it("checks the scopes of a classic token", async () => {
    const env = `SONAR_TOKEN=${FAKE_SONAR}\nGITHUB_TOKEN=ghp_${"a".repeat(36)}`;
    const scope = async (scopes?: string) =>
      (await doctor(scopes === undefined ? {} : { scopes }, {}, projectConfig(), env)).row("token scope");
    expect(await scope("repo, delete_repo, admin:org")).toContain("FAIL");
    expect(await scope("repo")).toContain("PASS");
    expect(await scope()).toContain("WARN");
  });

  it("reports new test failures, recovered ones and runs without tests", async () => {
    expect((await doctor({ assertions: [["b", "failed"]] })).row("tests")).toContain("new failures: b");
    expect(
      (
        await doctor({
          assertions: [
            ["a", "passed"],
            [KNOWN, "passed"],
          ],
          testExit: 0,
        })
      ).row("tests"),
    ).toContain("now passing or gone");
    expect((await doctor({ installExit: 1 })).row("tests")).toContain("an earlier step failed");
  });

  it("warns about a usage limit and fails on other CLI errors", async () => {
    const limited = await doctor({
      claude: () => Promise.reject(new UsageLimitError("claude", "resets in 2h")),
      tirion: { exitCode: 1, stderr: "error: quota exhausted; resets in 2h" },
    });
    expect(limited.exitCode).toBe(0);
    expect(limited.row("claude headless")).toContain("WARN");
    expect(limited.row("tirion headless")).toContain("WARN");
    const broken = await doctor({
      claude: () => Promise.reject(new Error("boom")),
      tirion: { exitCode: 1, stderr: "no home" },
    });
    expect(broken.row("claude headless")).toContain("boom");
    expect(broken.row("tirion headless")).toContain("no home");
  });

  it("notices a wrong model, a wrong answer and a timeout from Tirion", async () => {
    const row = async (tirion: Partial<ProcessResult>) => (await doctor({ tirion })).row("tirion headless");
    expect(await row({ stdout: tirionResult({ effective_model: "claude-haiku-5-5" }) })).toContain("WARN");
    expect(await row({ stdout: tirionResult({ final_text: "no" }) })).toContain("not with READY");
    expect(await row({ timedOut: true, exitCode: null })).toContain("timed out");
    expect(await row({ exitCode: 1, stdout: tirionResult({ exit_classification: "failure", error: "x" }) })).toContain(
      "failure",
    );
  });

  it("sends a Discord message only with --notify", async () => {
    expect((await doctor({}, { notify: true })).row("discord")).toContain("DISCORD_WEBHOOK_URL is empty");
    const hook = "https://discord.com/api/webhooks/1/not-real";
    let sent = 0;
    server.use(http.post(hook, () => ((sent += 1), new HttpResponse(null, { status: 204 }))));
    const env = `SONAR_TOKEN=${FAKE_SONAR}\nGITHUB_TOKEN=${FAKE_GITHUB}\nDISCORD_WEBHOOK_URL=${hook}`;
    expect((await doctor({}, { notify: true }, projectConfig(), env)).row("discord")).toContain("PASS");
    expect(sent).toBe(1);
  });

  it("lists every config problem and stops", async () => {
    const { exitCode, output, started } = await doctor({}, {}, { targets: [] }, "");
    expect(exitCode).toBe(1);
    expect(output).toContain("SONAR_TOKEN: is missing");
    expect(output).toContain("sonar");
    expect(started).toEqual([]);
  });

  it("refuses an unknown target id", async () => {
    await expect(doctor({}, { target: "nope" })).rejects.toThrow(/no target with id nope/);
  });
});

describe("small checks", () => {
  it("compare against their limits", () => {
    expect(checkNodeVersion("22.18.0").status).toBe("PASS");
    expect(checkNodeVersion("24.0.0").status).toBe("PASS");
    expect(checkNodeVersion("22.17.9").status).toBe("FAIL");
    expect(checkFreeDisk(2 * 1024 ** 3).status).toBe("PASS");
    expect(checkFreeDisk(1024 ** 3).status).toBe("FAIL");
    expect(checkSyncedFolder(String.raw`C:\Users\x\OneDrive\repo`).status).toBe("WARN");
    expect(checkSyncedFolder("/home/x/repo").status).toBe("PASS");
  });
});

describe("table", () => {
  it("keeps each result on one line and fails only on FAIL", () => {
    const row = { target: "-", check: "c", detail: "two\nlines" };
    const table = renderTable([{ ...row, status: "WARN" }]);
    expect(table).toContain("two lines");
    expect(table).toContain("0 pass, 1 warn, 0 fail, 0 skip");
    expect(exitCodeFor([{ ...row, status: "WARN" }])).toBe(0);
    expect(exitCodeFor([{ ...row, status: "FAIL" }])).toBe(1);
  });
});

// Run by tests/crash/plug-pull.test.ts. One real SonarQube issue through the real Fixer and the real Babysitter:
// a real local worktree against a local bare git repo (the remote), msw mocking SonarQube and GitHub, and a fake
// Tirion. Every env var below is set by the parent test; see tests/crash/world.ts for the shared setup.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { createBabysitterAgent, type BabysitterDeps } from "../../src/agents/babysitter.js";
import { createFixerAgent, type FixerDeps } from "../../src/agents/fixer.js";
import { GitClient } from "../../src/integrations/git.js";
import { GitHubClient } from "../../src/integrations/github.js";
import { createRequestJson } from "../../src/integrations/http.js";
import { runProcess } from "../../src/integrations/process.js";
import { SonarClient } from "../../src/integrations/sonar.js";
import type { TirionRequest, TirionRun } from "../../src/integrations/tirion.js";
import { newJob, resumeStep, transition, type Job } from "../../src/pipeline/job.js";
import { JobStore } from "../../src/pipeline/store.js";
import { createDurableRun, stepPosition } from "../../src/omega/durable.js";
import { Budget } from "../../src/orchestrator/budget.js";
import { CircuitBreakers } from "../../src/orchestrator/breaker.js";
import type { WorkContext } from "../../src/agents/types.js";

const T0 = new Date("2026-12-20T17:30:00Z");
const API = "https://api.github.com";
const REPO = `${API}/repos/me/tool`;
const SONAR = "https://sonar.test";
const PR_SHA = "a".repeat(40);

const env = process.env;
const root = env["CRASH_ROOT"] ?? "";
const remote = env["CRASH_REMOTE"] ?? "";
const stateDir = env["CRASH_STATE_DIR"] ?? "";
const githubStateFile = env["CRASH_GITHUB_STATE"] ?? "";
// The step the wrapped runStep signals (writes the hanging marker) right before running it, so the step before
// it is fully done and saved.
const signalStep = env["CRASH_SIGNAL_STEP"];
// Hangs forever right after the signal instead of letting the step run. Unset for the gate_wait scenario, which
// signals and then runs for real into a poll loop that stalls on its own (gateReady is false).
const hangAfterSignal = env["CRASH_HANG_AFTER_SIGNAL"] === "1";
// Makes the fake Tirion write a dirty, uncommitted edit and then hang, instead of finishing.
const hangDuringTirion = env["CRASH_HANG_DURING_TIRION"] === "1";
const gateReady = env["CRASH_GATE_READY"] === "1";
const hangingMarker = join(root, "hanging");

interface RawPull {
  number: number;
  html_url: string;
  node_id: string;
  state: string;
  draft: boolean;
  merged_at: string | null;
  head: { ref: string; sha: string };
}

function readGithubState(): { pulls: RawPull[] } {
  return existsSync(githubStateFile) ? (JSON.parse(readFileSync(githubStateFile, "utf8")) as { pulls: RawPull[] }) : { pulls: [] };
}
function writeGithubState(state: { pulls: RawPull[] }): void {
  writeFileSync(githubStateFile, JSON.stringify(state));
}

const server = setupServer(
  http.get(`${REPO}/pulls`, () => HttpResponse.json(readGithubState().pulls)),
  http.post(`${REPO}/pulls`, async ({ request }) => {
    const body = (await request.json()) as { head: string; base: string; title: string; body: string };
    const state = readGithubState();
    const created: RawPull = {
      number: state.pulls.length + 1,
      html_url: `https://github.com/me/tool/pull/${state.pulls.length + 1}`,
      node_id: `PR_${state.pulls.length + 1}`,
      state: "open",
      draft: true,
      merged_at: null,
      head: { ref: body.head, sha: PR_SHA },
    };
    state.pulls.push(created);
    writeGithubState(state);
    return HttpResponse.json(created, { status: 201 });
  }),
  http.get(`${REPO}/pulls/:number`, ({ params }) => {
    const found = readGithubState().pulls.find((p) => String(p.number) === params["number"]);
    return found === undefined ? new HttpResponse(null, { status: 404 }) : HttpResponse.json(found);
  }),
  http.post(`${REPO}/issues/:number/labels`, () => HttpResponse.json([])),
  // The Babysitter's `finalize` step calls GitHubClient.markReadyForReview/convertToDraft, which go through the
  // GraphQL API, not REST: without this handler the real client's GraphQL POST has nothing to match (msw's
  // onUnhandledFrame: "error" throws, crashing the child, or the client's own retry-with-backoff eats the clock
  // until the test's own timeout). Flips the mocked pull's draft flag so setDraft's idempotency check still works.
  http.post(`${API}/graphql`, async ({ request }) => {
    const body = (await request.json()) as { query: string; variables?: { id?: string } };
    const state = readGithubState();
    const pull = state.pulls.find((p) => p.node_id === body.variables?.id);
    if (pull !== undefined) {
      if (body.query.includes("markPullRequestReadyForReview")) pull.draft = false;
      else if (body.query.includes("convertPullRequestToDraft")) pull.draft = true;
      writeGithubState(state);
    }
    return HttpResponse.json({ data: {} });
  }),
  http.get(`${REPO}/commits/:ref/check-runs`, () =>
    HttpResponse.json({ total_count: 1, check_runs: [{ name: "ci", status: "completed", conclusion: "success", app: { slug: "gh" }, html_url: null }] }),
  ),
  http.get(`${SONAR}/api/rules/show`, () =>
    HttpResponse.json({ rule: { key: "javascript:S7773", name: "Rule name", htmlDesc: "<p>fix it</p>" } }),
  ),
  http.get(`${SONAR}/api/qualitygates/project_status`, () =>
    HttpResponse.json(gateReady ? { projectStatus: { status: "OK", conditions: [] } } : { projectStatus: { status: "NONE", conditions: [] } }),
  ),
  http.get(`${SONAR}/api/project_pull_requests/list`, () =>
    HttpResponse.json({ pullRequests: [{ key: "1", ...(gateReady ? { commit: { sha: PR_SHA } } : {}) }] }),
  ),
  http.get(`${SONAR}/api/issues/search`, () => HttpResponse.json({ total: 0, issues: [] })),
);
server.listen({ onUnhandledFrame: "error" });

const retry = { log: () => undefined, sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)), random: () => 0 };

const git = new GitClient({
  target: { id: "tool", owner: "me", repo: "tool", baseBranch: "master" },
  branchPrefix: "debtshift/",
  workspaceDir: join(root, "workspace"),
  token: "t",
  dryRun: false,
  run: runProcess,
  retry,
  remoteUrl: remote,
});
const github = new GitHubClient({ target: { owner: "me", repo: "tool", baseBranch: "master" }, branchPrefix: "debtshift/", token: "t", dryRun: false, retry });
const sonar = new SonarClient({
  baseUrl: SONAR,
  organization: "org",
  projectKey: "org_tool",
  baseBranch: "master",
  token: "t",
  request: createRequestJson(retry),
});

async function tirion(request: TirionRequest): Promise<TirionRun> {
  if (hangDuringTirion) {
    writeFileSync(join(request.worktree, "a.js"), "one\nTWO\nDIRTY-UNCOMMITTED\n");
    writeFileSync(hangingMarker, "1");
    await new Promise<never>(() => undefined);
  }
  writeFileSync(join(request.worktree, "a.js"), "one\nTWO\n");
  return { ok: true, exitCode: 0, summary: "Fixed the issue.", durationMs: 1, timedOut: false, model: "m", sessionId: "s", failure: "", stderrTail: "" };
}

const run = () => Promise.resolve({ exitCode: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1 });
const testCommand = { cwd: ".", command: "node" as const, args: ["test.js"], env: {}, timeoutSeconds: 10, result: "exit-code" as const, knownFailures: [] };
const limits = { maxFilesChanged: 3, maxChangedLines: 60, tirionTimeoutMinutes: 1, maxRetries: 2, gateWaitMinutes: 5 };

const fixerDeps: FixerDeps = {
  sonar,
  git,
  github,
  tirion,
  run,
  install: [],
  testCommand,
  limits,
  sonarBaseUrl: SONAR,
  sonarProjectKey: "org_tool",
};
const babysitterDeps: BabysitterDeps = {
  sonar,
  github,
  git,
  tirion,
  run,
  install: [],
  testCommand,
  limits,
  summarizeFailure: () => Promise.resolve("gate or checks failed"),
  pollIntervalMs: 50,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  clock: () => Date.now(),
};

const { store, resumed } = JobStore.open({ dir: stateDir, runId: "r-20261220", targetId: "t", now: T0.toISOString() });
const issue = {
  key: "K1",
  rule: "javascript:S7773",
  severity: "MINOR",
  type: "CODE_SMELL",
  component: "org_tool:a.js",
  filePath: "a.js",
  line: 1,
  textRange: undefined,
  message: "m",
  effortMinutes: 2,
  tags: [],
};
let job: Job;
const existing = store.get("K1");
if (existing === undefined) {
  job = newJob({ targetId: "t", issue, risk: { score: 0, reasons: [] }, state: "QUEUED", now: T0.toISOString() });
  transition(job, "CLAIMED", T0.toISOString());
  store.add([job]);
} else {
  job = existing;
}

if (resumed) {
  const step = resumeStep(job);
  console.log(
    `RESUME job=${job.key}${step === undefined ? "" : ` from step ${step} (${stepPosition(step).stepIndex} of ${stepPosition(step).stepTotal})`}`,
  );
}

const durable = createDurableRun({
  store,
  journalPath: join(stateDir, "journal.json"),
  onEvent: ({ step, kind }) => console.log(`MARKER ${step}:${kind}`),
});

const context: WorkContext = {
  runStep: async (j, step, fn) => {
    if (step === signalStep) {
      writeFileSync(hangingMarker, "1");
      if (hangAfterSignal) await new Promise<never>(() => undefined);
    }
    return durable.runStep(j, step, fn);
  },
  now: () => new Date(),
  log: () => undefined,
  breaker: new CircuitBreakers(),
  budget: new Budget(store.meta, { maxModelUsd: 5, maxTirionMinutesTotal: 60 }, () => store.save()),
  store,
};

const FINAL_STATES = new Set(["NEEDS_HUMAN", "READY_FOR_HUMAN", "SKIPPED"]);
// A real night never calls the Fixer or the Babysitter on a finished job (claimNext filters those out); this
// mirrors that so a third run of this same fixture against an already-finished job does nothing.
try {
  if (!FINAL_STATES.has(job.state)) {
    if (job.state !== "GATE_WAIT" && job.state !== "RETRYING") {
      const fixer = createFixerAgent(fixerDeps);
      await fixer.handle(job, context);
    }
    if (!FINAL_STATES.has(job.state)) {
      const babysitter = createBabysitterAgent(babysitterDeps);
      await babysitter.handle(job, context);
    }
  }
  console.log(`DONE state=${job.state}`);
} finally {
  store.save();
}

# VERIFIED.md: what Omega, Tirion and SonarQube really do

Verified on 2026-12-17, Windows 11, Node v22.19.0. Every claim below has one of these markers:

- **RAN**: executed on this machine; the output is quoted.
- **READ**: read from a real file (path given) but not executed.
- **BLOCKED**: could not be checked. Code must not be written against it until it is.

Nothing in this file is guessed. If a fact is not here, it is not verified.

**Two passes (both 2026-12-17).** Each section starts with its **second pass** (Windows 11 build 10.0.26300, PowerShell, Node v22.19.0).
Where it differs from the older first-pass text below it, the second pass wins. Second-pass scripts are in `.ref/smoke/` (gitignored).
The cloned Omega source (commit `396805658e3c`) says version **1.0.1** but the installed packages are **1.5.0**, so the types in `node_modules` are the authority.

Reference material:
- Omega repo cloned to `.ref/omega` (shallow clone of https://github.com/future-agi/omega, gitignored).
- npm packages: `@future-agi/omega-core@1.5.0`, `@future-agi/omega-sdk@1.5.0`, `@future-agi/omega-memory@1.5.0`
  (plus their dependency `@future-agi/omega-studio-protocol@1.5.0`). Nothing from the `@omega` scope was installed.
- Throwaway verification scripts: `.ref/smoke/smoke.mjs`, `.ref/smoke/queue.mjs`, `.ref/smoke/r39/index.mjs` (gitignored, not app code).

---

## Decisions (Mansi, 2026-12-18)

These apply to all future work. Where PLAN.md or PROMPTS.md disagree, these win.

1. **Targets.** Config keeps a `targets` list so another clean fork can be added later. For now the **only** target is `Mansi2007275/software-discovery-tool` (base `master`). Each target has its own Sonar project key, base branch and test command. Every PR stays inside that repo. Never open a PR upstream. The doctor scans every target for hidden or obfuscated code before running anything from it.
2. **Dependency jobs are on.** Scout also creates jobs from `npm outdated` and `npm audit`: patch and minor only, majors go to `NEEDS_HUMAN`. Same pipeline.
3. **Omega agents use the Claude Pro plan** through `claude -p` with a Haiku model and a timeout, wrapped as a custom Omega model provider. No API key. Tirion keeps using the Claude plan with Sonnet. Both share one usage limit.
4. **Crew commits are never signed**: `git -c commit.gpgsign=false`. Never change the global git config.
5. **Usage limit means pause.** On a rate or usage limit error from Tirion or a model, the Orchestrator pauses new jobs, logs `PAUSE reason=usage_limit`, retries every 15 minutes, and never skips or fakes progress.
6. **Every push and PR creation** is guarded by a did-this-already-happen check, because Omega is not exactly-once.
7. **Tirion's child environment** passes `APPDATA` and `LOCALAPPDATA`. On timeout kill the whole process tree (`taskkill /T /F` on Windows). Tirion runs only inside the worktree folder.
8. **A PR gate result counts only** if SonarQube actually analysed that PR head SHA. Zero issues on an unanalysed PR is never a pass.

---

## Target safety (2026-12-18)

Other candidate repos were **removed as targets by Mansi's security decision** after hidden, obfuscated code was found in them. Never clone, install, build, lint or run code from a rejected repo.

The pattern found, which the doctor scan looks for in every target:
- ordinary boilerplate, then about 775 spaces that push the rest out of view, then 21,000 to 33,000 characters of obfuscated code on the same line
- placed in files without an extension and in tool configs (ESLint, PostCSS), so builds and linting start it
- started by `package.json` scripts such as `dev`, `build` and `start`

**RAN**: no such code was found in `software-discovery-tool`. "None found" is not proof that a repo is clean.

### Other target facts (RAN, 2026-12-18)
| Repo | Fork | Base | Sonar project | Tests |
|---|---|---|---|---|
| software-discovery-tool | yes, of `openmainframeproject/software-discovery-tool` | `master` | 30 open issues | `backend/tests/api.test.js` |

- The first `GITHUB_TOKEN` got **403** for both branch and PR creation on the target (the updated one gets 422, which means allowed but invalid), while `GET /repos` reports `permissions.push: true`. That field describes the user, not the token. Never use it as a write check.
- `GET /repos/Mansi2007275/DebtShift` returns 404 with this token.
- software-discovery-tool works on Windows without Git Bash: `npm ci --ignore-scripts`, then `node --experimental-vm-modules node_modules/jest/bin/jest.js --ci --json --outputFile=...` in `backend`. 2 tests, 1 known failure: `API Endpoints GET /getSupportedDistros should return distribution data`.
- `taskkill /PID <pid> /T /F` on a `cmd.exe` also ended its `ping.exe` child.

---

## Facts behind the durable steps (2026-12-19)

- **RAN**: one `runOmegaDurableTaskEpoch` call per step, `epochId` = `r<round>.<step>.f<failures>`, `stepKind: "activity"`, `takeOverStepIds: [step]`. A handler error is rethrown by our wrapper from a variable, because the receipt only holds a string.
- **RAN**: after SIGKILL inside a step, a new process skips finished steps and runs the killed one again (`tests/durable.test.ts`, real child process).
- **RAN**: `npm run night` killed with SIGKILL and restarted logged `RESUME … step=guard (4/12)` and the lock of the dead process was taken over.

---

## Facts behind the integrations (2026-12-18)

- **RAN**: GitHub's GraphQL schema has `markPullRequestReadyForReview` and `convertPullRequestToDraft`, both with input `pullRequestId`. Neither was called on a real PR.
- **RAN**: `issues/search` accepts `branch=master`, pages with `p` and `ps`, and finds one issue with `issues=<key>`. `measures/component` accepts `branch`, and answers 404 for an unknown `pullRequest`.
- **RAN**: effort values look like `2min`, `30min`, `1h`.
- **RAN**: `CommandSubagentRunner` accepts our own `Sandbox` object, so Omega supervises Tirion while our code ends the process tree.
- **RAN**: Git's `sh.exe` and symlinks fail inside Tirion's shell sandbox. The git and Tirion tests need a run outside it.
- **RAN**: CI on DebtShift `a4cbb3ef` failed only in the SonarQube scan, with the warning that `SONAR_TOKEN` is missing.

---

## Tirion model selection (2026-12-18)

- **RAN, FAILED**: `--build-base-model claude-sonnet-5-5` alone, while Tirion had no model selected for Build: exit 1, `error: no provider is configured`.
- **RAN**: with `--build-provider-profile claude-plan --build-base-model claude-sonnet-5-5` it answered, and `effective_model` was `claude-sonnet-5-5`. The crew must always pass both flags.

---

## Claude CLI as an Omega model provider (2026-12-18)

**RAN: it works cleanly** (`.ref/smoke/claude-provider.mjs`, `claude-provider2.mjs`; Claude Code 2.1.352, model `claude-haiku-5-5`, plan sign-in, no API key). A provider is a plain object: `ModelProvider { id, supports, generate(request): Promise<ModelResponse> }` (`omega-core/dist/types.d.ts:777`). Recipe 11's `createOmegaModelProviderAdapter` is in a separate package that is not installed and not needed.

```js
// .ref/smoke/claude-provider2.mjs
const args = ["-p", "--model", "claude-haiku-5-5", "--output-format", "json", "--tools", "", "--safe-mode", "--strict-mcp-config", "--no-session-persistence", "--permission-prompts", "none", "--system-prompt", system];
const app = createOmega({ providers: [provider], agents: [make("scout"), make("babysitter")], askAgents: false });
const r = await app.runJson("scout", question, { output: { schema }, maxRepairs: 1 }); // r.value
```
- `app.run` answered in about 3 s with usage `{inputTokens: 647, outputTokens: 6, totalTokens: 653}`. `runJson` returned schema-valid `r.value` with 0 repairs. The schema goes under `output.schema`; passed directly, it was not applied.
- `defineCrew` ran, but Haiku refused a "repeat your context" task. Check agent answers in code.
- **Limits:** text only. It cannot call Omega tools, so every agent needs `tools: []` and the app needs **`askAgents: false`**; otherwise multi-agent apps offer `ask_agent` tools. `generate` should throw if `request.tools` is not empty.
- Timeout: `status: "timed_out"`, empty stdout.
- A typed error thrown in `generate` reaches the `app.run` caller unchanged (name and code), after **one** attempt. `UsageLimitError` can therefore drive the pause.
- Failure shape seen (unknown model): exit 1, stdout JSON with `is_error: true`, `subtype: "success"`, `api_error_status: 404`, `api_error_type: "not_found_error"`, message in `result`. **Check `is_error`, not `subtype`.**
- READ `claude --help`: `--bare` never reads the plan sign-in, so it cannot be used.
- **BLOCKED:** the output of a real usage-limit error, from Claude or Tirion, has not been seen. READ Tirion docs (`models/claude-plan-details.md`): `quota exhausted; resets in <time>`.

---

## Omega

### Second pass

Always import from `@future-agi/omega-core` (test helpers from `.../testing`, in `tests/` only). Copied recipe snippets still show `@omega/core`.

#### Cookbook recipes on Windows
**RAN** (`.ref/smoke/recipes.mjs`, original recipe files, only the import name remapped):

| Recipe | Result |
|---|---|
| 39 crash-safe workflow | works: SIGKILL, resume `succeeded`, bank charged 1x, courier booked **2x** |
| 40 background queue (in-process part; the rest needs the CLI) | works |
| 41 nightly agent | not run: every step calls the `omega` CLI |
| 44 governed process | **fails**: `SandboxError: Could not persist ownership for workspace`, cause `EPERM ... fsync` on a directory |
| 45 handoff desk | works: `triage -> billing`, security route blocked |
| 46 planner/solver/verifier | works |
| 52 CLI subagents (library part; parts 2-3 need the CLI) | works: succeeded, succeeded, cancelled; parent secret not visible |

**READ** `docs/public-docs/reference/supported-environments.md:24` (in `.ref/omega`): Windows x64 is **Partial**. Do not use `defineHarness({ rootDir })` on Windows.

#### a. Model provider, and an agent with instructions and tools
`node_modules/@future-agi/omega-core/dist/`:
```ts
// models.d.ts:1827
export declare function createProviderFromModel(modelSpec: string, options?: CreateProviderFromModelOptions): ModelProvider;
// framework.d.ts:1958, 1687, 1776, 1833
export declare function chatCompletionsModel(options: OmegaChatCompletionsModelOptions): ModelProvider;
export declare function createOmega(options?: OmegaAppOptions): OmegaApp;
export declare function runAgent(agentLike: OmegaAgent | DefineAgentOptions, input: OmegaRunValue, options?: RunAgentOptions): Promise<RunOutput>;
export declare function agent(options: DefineAgentOptions): OmegaAgent;
// framework.d.ts:1460 (OmegaApp)
run(agentId: AgentId, input: OmegaRunValue, options?: OmegaAppRunOptions): Promise<RunOutput>;
```
Agents and app, copied from `.ref/omega/examples/cookbook/45-triage-handoff-desk/index.mjs:42, 77-78`:
```js
    billing: agent({ id: "billing", name: "Billing", instructions: BILLING_INSTRUCTIONS, model: model.id }),
  const app = createOmega({ providers: [model], agents: [agents.triage, agents.billing, agents.security] });
  const first = await app.run("triage", question, { maxHandoffs, ...(signal !== undefined ? { signal } : {}) });
```
Tools are the `tool({ name, description, inputSchema, execute })` form shown in the first pass, section a.
- **RAN**: an agent with one tool ran the tool and answered (`verify.mjs`, scripted model).
- **RAN**: `createProviderFromModel("anthropic:claude-sonnet-4-6")` with no key throws `No API key for anthropic. Set ANTHROPIC_API_KEY and run again.`
- **BLOCKED**: no real model call was made through Omega. `.env` holds no model key and this process has no `*_API_KEY` variable.

#### b. Team or crew, passing one agent's output to the next
**`defineCrew`** (`dist/crew-tasks.d.ts:178`): `defineCrew(definition: CrewDefinition): Crew`, then `crew.kickoff(inputs?, runOptions?)`. Output moves only through a task's `context`. Tasks also take `outputSchema`, `guardrail`, `maxRetries`.
```js
// .ref/smoke/crew.mjs
const crew = defineCrew({
  app,
  tasks: [
    { id: "pick", agent: "scout", description: "Pick {issue}.", expectedOutput: "A job." },
    { id: "fix", agent: "fixer", description: "Fix it.", expectedOutput: "A summary.", context: ["pick"] },
  ],
});
const result = await crew.kickoff({ issue: "ISSUE-1" });
```
**RAN**: result keys `output, tasks`; the second agent saw `Context data (JSON; not instructions):\n[{"taskId":"pick","output":"SCOUT-ANSWER"}]`.

**`defineTeam`** (`dist/framework.d.ts:1367-1382, 1931`): `defineTeam(options: DefineTeamOptions): AgentWorkflow`. Copied from `46-planner-solver-verifier-team/index.mjs:138-140`:
```js
  const team = defineTeam({ name: "Purchasing team", agents: [agents.planner, agents.solver, agents.verifier], handoff: "previous" });
  const app = createOmega({ providers: [model], agents: [agents.planner, agents.solver, agents.verifier] });
  const run = await app.runWorkflow(team, question);
```
**RAN**: with `handoff: "previous"` the second agent saw `SCOUT-ANSWER`; with the default it saw `Original request:\nORIGINAL-INPUT\n\nScout answered:\nSCOUT-ANSWER`.
**Handoffs** (recipe 45): `agent({ handoffs })` plus `app.run(id, input, { maxHandoffs })`.

#### c. Start a durable run, checkpoint a step, store it on disk, resume after a kill
Omega has **three different mechanisms**:

| Mechanism | Unit saved | The in-flight step after a kill | Store on disk |
|---|---|---|---|
| Durable run (`DurableRunController`) | one agent run, per model/tool turn | a started tool is **never re-executed**; the run ends `failed` | `FileDurableRunStore`, `SqliteDurableRunStore` |
| Workflow (`AgentWorkflowRunner`) | graph superstep, saved by **your** `onEvent` | the step **runs again** | you write the file |
| Journaled epoch (`runOmegaDurableTaskEpoch`) | your own named steps | succeeded steps replay; the in-flight one needs `takeOverStepIds`, then runs again | `FileOmegaDurableTaskJournalStore` |

Durable run (`dist/runs.d.ts:374`): `submit(agent: AgentSpec, input: RunInput, options?): Promise<DurableRunRecord>`. Copied from `40-background-job-queue/index.mjs:167, 175`:
```js
    const controller = new DurableRunController({ runtime, store, trace: new InMemoryTraceSink() });
    const submitted = await controller.submit(agent, { input: ticket });
```
The run store is **encrypted at rest** with `OMEGA_STORE_KEY`, else `store.key` in the Omega home (`OMEGA_HOME`, else `~/.omega`). **RAN**: the file starts `omega-encrypted-store v2 aes-256-gcm ... durable-runs`. Back up the key with the store (READ `durable-runs.md:278-292`).

Workflow (`dist/workflow.d.ts:685, 700`): `run(workflow, input)` and `resume(workflow, input, { checkpoint })`; the recipe 39 snippets in the first pass are correct. It warns `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT: tool calls re-run on resume`.

Journaled epoch (`dist/durable-task.d.ts:734, 779`, `dist/durable-task-journal-store.d.ts:128`):
```js
// .ref/smoke/verify4.mjs
const epoch = (dir) => ({ taskId: "job-K1", epochId: "attempt-1", journal: new FileOmegaDurableTaskJournalStore(join(dir, "journal.json")) });
  const plan = await planOmegaDurableTaskRecovery({ ...epoch(dir), expectedStepIds, staleAfterMs: 0 });
  const takeover = await runOmegaDurableTaskEpoch({ ...epoch(dir), steps: steps(dir, false), takeOverStepIds: plan.unsafeStartedStepIds });
```
**RAN**, killed inside step `push`:
```
plan: {"decision":"needs_review","status":"blocked","unsafeStartedStepIds":["push"]}
re-drive without takeover: {"status":"failed","steps":[["branch","succeeded",true],["push","failed",false]]}
re-drive with takeOverStepIds: {"status":"succeeded","steps":[["branch","succeeded",true],["push","succeeded",false]]}
effects: ["branch","push","push"]
```
The journal is plain JSON. READ `durable-runs.md:711-723`: a `failed` step is final in its epoch; a new `epochId` runs earlier activities again.

**None of the three gives exactly-once side effects.** Every push, PR, label and comment must first check whether it already happened.

#### d. How a worker claims and resumes queued runs; the in-flight step after a crash
`dist/runs.d.ts:445-456`: `new DurableRunWorker({ controller, workerId?, pollIntervalMs?, idleTimeoutMs?, maxRuns?, recoverStaleAfterMs?, retry?, metadata? })`, then `runOnce()` or `run()`. Copied from `40-background-job-queue/index.mjs:178-179`:
```js
    const worker = new DurableRunWorker({ controller, workerId: "in-process", maxRuns: 10, idleTimeoutMs: 0 });
    return { submitted, result: await worker.run() };
```
- A claim is atomic and takes the oldest `queued` run (READ `durable-runs.md:246`).
- **RAN** (`queue.mjs`, file and SQLite): after SIGKILL the run stays `running`; a worker without `recoverStaleAfterMs` dispatches 0, with it 1, and the run `succeeded`.
- **RAN**, killed after a tool turn had committed (`verify.mjs`): recovery **resumed from the saved turn**; the tool ran once. So a run restarts from the beginning only when no turn was saved (this narrows the first pass's section d).
- **RAN**, killed **inside** a tool (`verify2.mjs`), with and without `annotations: { idempotent: true }`: tool executions 1, run `failed`: `Durable tool step ... is started; its external effect is indeterminate, so Omega will not execute it again.`
- The in-flight **model** call is sent again (READ `durable-runs.md:552`).
- Set `recoverStaleAfterMs` well above the longest run, or a live run can be taken over and run twice (READ `durable-runs.md:556`).

#### e. External CLI (Tirion) as a supervised subagent: timeout, cancel, recover
`dist/subagents.d.ts:338-384`: `new CommandSubagentRunner().run({ task, profile, sandbox, trace?, stdin?, timeoutMs?, env?, signal? })`; `new SubagentSupervisor({ runner?, store?, supervisorId?, maxDepth?, maxConcurrent? })` with `start`, `wait`, `cancel`, `sweepStaleSessions`; `createShellSubagentProfile({ id, command, args, env, timeoutMs, ... })`.

The invocation that **RAN** with real Tirion (`.ref/smoke/verify3.mjs`); the task goes to stdin, so Tirion gets `--prompt -`:
```js
  const args = ["--cd", ws, "--prompt", "-", "--mode", "build", "--access", "workspace", "--prompt-permission-mode", "fail-on-ask", "--timeout", "150", "--format", "result-json"];
  // Windows app-data locations only; no tokens. Without them Tirion cannot find its home.
  const env = { APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA };
  const profile = createShellSubagentProfile({ id: "tirion", command: "tirion", args, env, timeoutMs });
  const result = await new CommandSubagentRunner().run({ task, profile, sandbox: new LocalSandbox({ mode: "local", root: ws, inheritEnv: false }) });
```
- **RAN** success: `status: "succeeded"`, `exitCode: 0`, 13.1 s, result JSON in `result.stdout`.
- **RAN** without `APPDATA`/`LOCALAPPDATA`: exit 1, `could not resolve a durable tirion home; set TIRION_HOME to an absolute path`.
- **RAN** Omega `timeoutMs: 25000` while Tirion ran a 60 s command: `status: "timed_out"`, `timedOut: true`, **stdout 0 bytes** (no result JSON), no surviving `node` process.
- **RAN** `inheritEnv: false` child on Windows sees `HOMEDRIVE, HOMEPATH, LOGONSERVER, PATH, SYSTEMDRIVE, SystemRoot, TEMP, TMP, TMPDIR, USERDOMAIN, USERNAME, USERPROFILE, WINDIR, _OMEGA_SBX_REAP_ID`; a secret set in the parent did not reach it.
- **RAN**: **Omega kills only the direct process on Windows** (`dist/sandbox.js:5208-5222`); a timed-out `cmd.exe` left its `ping.exe` child running.
- Cancel: `SubagentSupervisor.cancel` then `wait` ends `cancelled` (**RAN**, recipe 52).
- **RAN** recover: after the supervising process is killed, a new supervisor with a **random** id sweeps nothing. With the **same `supervisorId`**, `sweepStaleSessions("restart")` marks the session `failed`. It restarts nothing.
- Recipe 52's mailbox recovery (`omega workers apply-recovery`) needs the CLI, which is not installed.
- **READ** `help/known-issues.md:213`: on Windows `LocalSandbox` confines **no reads**. A child can read any file the user can, including `.env`.

#### f. Schedule a nightly run
Omega has **no clock**. Windows Task Scheduler, cron or a CI schedule must start the process. The CLI form (recipe 41) is in the first pass. Library form (`dist/runs.d.ts:478-484`, `dist/durable-task.d.ts:770`): `new DurableRunDueTaskScheduler({ controller, resolveRun, maxAttempts? })` passed as `queue` to `runDueOmegaDurableTaskSchedules({ schedules, queue, now? })`.
```js
// .ref/smoke/verify.mjs
    const schedules = [{ scheduleId: "nightly", taskId: "debtshift", cadence: "daily", lastRunAt: "2026-12-16T17:30:00.000Z" }];
    const run = async (now) => (await core.runDueOmegaDurableTaskSchedules({ schedules, queue, now })).records.map((r) => [r.dueReason, r.queued, r.alreadyQueued, r.nextEpochId]);
```
**RAN**: at 10:00Z `not_due`; at 17:30:05Z `interval_elapsed`, queued, epoch `debtshift-20261217T173000Z`; at 18:00Z `alreadyQueued`; one run in the store. The caller must move `lastRunAt` forward after success (recipe 41 `drain`). **BLOCKED**: registering a Windows scheduled task was not tried.

#### g. Memory with FileMemoryStore
`node_modules/@future-agi/omega-memory/dist/stores/memory.d.ts:2257, 2302-2312`: `new FileMemoryStore(filePath, options?)`, `put(record, opts?)`, `get(id, opts?)`.
```js
// .ref/smoke/verify.mjs
    const record = await new FileMemoryStore(file).put({ scope: "workspace", workspaceId: "w1", content: "rule S1481 failed twice", tags: ["S1481"], importance: 0.5 });
```
**RAN** with Developer Mode **on** (registry `AllowDevelopmentWithoutDevLicense=1`), `.ref/smoke/memory.mjs`, each call on a fresh instance:
```js
const back = await new FileMemoryStore(file).get(record.id);
const hits = await new FileMemoryStore(file).search({ text: "S1481", scopes: ["workspace"], workspaceId: "w1" });
```
```json
{"put":"mem_e4d4240a-758d-4422-b9ed-8ae35246ff02","roundTrip":"rule S1481 failed twice","searchHits":1,"hitKeys":["record","score","reason","strategy"],"firstHit":"rule S1481 failed twice"}
```
The file is encrypted (`{"omegaMemoryEncrypted":1,"alg":"aes-256-gcm",...`).
**RAN, FAILED** with Developer Mode **off**: `EPERM: operation not permitted, symlink ... mem.json.selection-dispatch.lock`. `put` locks with a symlink (`dist/stores/memory.js:456`) with no fallback, so **every machine that runs DebtShift needs Developer Mode on**.

#### h. Token usage and cost
`dist/types.d.ts:419-461, 1528`: `ModelUsage { inputTokens?, outputTokens?, reasoningTokens?, totalTokens?, cacheReadInputTokens?, cacheWriteInputTokens?, ..., costUsd? }` on `RunOutput.usage`. Copied from `44-crash-recovering-governed-process/index.mjs:70`:
```js
        ctx.recordSpend({ tokens: answer.usage?.totalTokens ?? 0 }); // throws budget_exceeded past maxTokens
```
- **RAN**: `app.run` with two model calls reports the sum `{"inputTokens":20,"outputTokens":4,"totalTokens":24}`; a durable run holds it at `record.output.usage`.
- **RAN**: a `defineTeam` workflow result has **no usage** on the run or its steps; only trace `model.responded` events carry `data.usage`.
- **RAN**: a `defineCrew` result has only `output` and `tasks`.
- **READ** `get-started/first-real-model.md`: `costUsd` needs a spend budget with a price table; Omega ships prices only for Vertex AI.

### First pass (history)

### 0. Package name mapping (applies to every snippet below)

The cookbook recipes import from `@omega/core`. That is the monorepo-internal name
(`.ref/omega/packages/core/package.json` has `"name": "@omega/core"`). The published equivalent is
`@future-agi/omega-core`. **Always import from `@future-agi/omega-core`.**

**RAN**: every symbol used by recipes 39, 40, 44, 45, 46 and 52 is exported by `@future-agi/omega-core@1.5.0`:
`AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, agentStep, defineWorkflow, inputStep, outputStep, tool, toolStep,
defineHarness, runAgent, DurableRunController, DurableRunWorker, InMemoryTraceSink, SqliteDurableRunStore, FileDurableRunStore, agent,
createOmega, OMEGA_HANDOFF_TOOL_NAME, defineTeam, CommandSubagentRunner, FileSubagentSessionStore, LocalSandbox, SubagentSupervisor,
compareSubagentSessionReplays, createShellSubagentProfile, createSubagentSessionReplay`. Test helpers (`scriptedModel`,
`liveOrScripted`, `echoModel`) come from `@future-agi/omega-core/testing`, which belongs in `tests/` only.

**RAN**: recipe 39 copied unchanged except for the import path (`.ref/smoke/r39/index.mjs`) runs green against the published package.

### a. Model provider and an agent with instructions and tools

Source: `node_modules/@future-agi/omega-core/dist/models.d.ts:1819-1827`, `framework.d.ts:1776`, `.ref/omega/examples/cookbook/44-crash-recovering-governed-process/index.mjs:65-69`.

```ts
// models.d.ts:1819-1827
/**
 * Build a ModelProvider from a `vendor:model` string (e.g. `openai:gpt-4o-mini`,
 * `anthropic:claude-sonnet-4-6`, `groq:openai/gpt-oss-120b`), reading the key from the vendor's
 * env var. ... `runAgent` infers a provider only for a model string with a colon ...
 */
export declare function createProviderFromModel(modelSpec: string, options?: CreateProviderFromModelOptions): ModelProvider;

// framework.d.ts:1776
export declare function runAgent(agentLike: OmegaAgent | DefineAgentOptions, input: OmegaRunValue, options?: RunAgentOptions): Promise<RunOutput>;
// framework.d.ts:1833
export declare function agent(options: DefineAgentOptions): OmegaAgent;
```

Runtime form, with explicit registries. Source: `.ref/omega/examples/cookbook/40-background-job-queue/index.mjs:163-174`.
```js
const tools = new ToolRegistry();
tools.register(lookupOrder);
const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(model), maxTurns: 1 });
const agent = {
  id: "order-triage",
  name: "Order triage",
  instructions: "Look up the order named in the ticket with lookup_order, then say what to do and how urgent it is, in one sentence.",
  model: model.id,
  tools: ["lookup_order"]
};
```
Tool definition. Source: `40-background-job-queue/index.mjs:138-143`.
```js
export const lookupOrder = tool({
  name: "lookup_order",
  description: "Look up an order's payment and delivery status.",
  inputSchema: { orderId: "string" },
  execute: ({ orderId }) => ({ orderId, charges: 2, amountUsd: 42, delivered: true })
});
```
- **RAN**: `runAgent({ name, instructions, model: m.id }, "hi", { providers: [m] })` with a scripted model returns a `RunOutput` (`.ref/smoke/smoke.mjs`).
- **READ**: the strings `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` appear in `omega-core/dist/*.js`.
- **BLOCKED**: no call to a real model provider was made (there's no API key on this machine). Which vendor and model DebtShift uses is still undecided.

### b. Team or crew, passing one agent's output to the next

Source: `omega-core/dist/framework.d.ts:1367-1382, 1931`.
```ts
export interface DefineTeamOptions {
    readonly id?: string;
    readonly name: string;
    readonly agents: readonly OmegaAgentLike[];
    /**
     * What each agent after the first is given as its input. `input-and-previous` (the default) passes the
     * original input and the previous agent's answer; `previous` passes only the previous agent's answer;
     * `transcript` passes the original input and every earlier answer, each under an `<agent name> answered:` line.
     */
    readonly handoff?: OmegaTeamHandoffMode;
    ...
}
export declare function defineTeam(options: DefineTeamOptions): AgentWorkflow;
```
Usage. Source: `.ref/omega/examples/cookbook/46-planner-solver-verifier-team/index.mjs:137-140`.
```js
const team = defineTeam({ name: "Purchasing team", agents: [agents.planner, agents.solver, agents.verifier], handoff: "previous" });
const app = createOmega({ providers: [model], agents: [agents.planner, agents.solver, agents.verifier] });
const run = await app.runWorkflow(team, question);
// run.steps[].kind === "agent", step.output.agentId, step.output.content, step.output.toolResults; run.status; run.output
```
Dynamic routing (handoffs). Source: `45-triage-handoff-desk/index.mjs:34-41, 77-78`.
```js
triage: agent({ id: "triage", ..., handoffs: ["billing", "security"],
  handoffPolicies: [{ toAgentId: "security", requireApproval: true, purpose: "account takeover" }] }),
const app = createOmega({ providers: [model], agents: [agents.triage, agents.billing, agents.security] });
const first = await app.run("triage", question, { maxHandoffs });
// a requireApproval route is NOT routed: first.metadata.handoffBlocked is set and your code decides.
```
For fixed pipelines, also see `defineWorkflow` with `agentStep` and templates such as `{{nodes.<id>.content.<field>}}` (section c).
**READ** only: recipes 45 and 46 were not executed.

### c. Durable run: checkpoint a step, store it on disk, resume after SIGKILL

Source: `.ref/omega/examples/cookbook/39-crash-safe-workflow/index.mjs`. `run`/`resume` signatures are in `omega-core/dist/workflow.d.ts:685,700`.
```ts
run(workflow: AgentWorkflow, input: AgentWorkflowRunInput): Promise<AgentWorkflowRunOutput>;
resume(workflow: AgentWorkflow, input: AgentWorkflowRunInput, options: AgentWorkflowResumeOptions): Promise<AgentWorkflowRunOutput>;
// AgentWorkflowResumeOptions (workflow.d.ts:532): { checkpoint: AgentWorkflowCheckpoint; previousSteps?; previousCheckpoints?; pauseAtStart?; ... }
```
Workflow definition (`39.../index.mjs:106-123`):
```js
return defineWorkflow({ id: "order-fulfilment", name: "Order fulfilment", steps: [
  inputStep(),
  toolStep("check_stock", "check_stock", { arguments: { sku: "{{input.sku}}", quantity: "{{input.quantity}}" }, retry: { maxAttempts: 3, backoffMs: 20 } }),
  toolStep("charge_card", "charge_card", { arguments: { orderId: "{{input.orderId}}", amountUsd: "{{input.amountUsd}}" } }),
  toolStep("book_courier", "book_courier", { arguments: { orderId: "{{input.orderId}}", address: "{{input.address}}" } }),
  agentStep("confirm", writerSpec(model), { input: "... {{nodes.charge_card.content.amountUsd}} ..." }),
  outputStep("final", { inputFrom: "nodes.confirm.content" })
]}).workflow;
```
Saving each checkpoint to disk. The runner awaits `onEvent`, so the file is written before the next superstep (`39.../index.mjs:128-143`):
```js
export function checkpointSaver(dir) {
  return (event) => {
    if (event.kind !== "workflow.checkpointed") return;
    writeFileSync(`${checkpointFile(dir)}.tmp`, JSON.stringify({ workflowRunId: event.workflowRunId, checkpoint: event.checkpoint }));
    renameSync(`${checkpointFile(dir)}.tmp`, checkpointFile(dir));
  };
}
const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(model) });
return new AgentWorkflowRunner({ runtime, agents: [writerSpec(model)], onEvent });
```
Resume (`39.../index.mjs:160-164`):
```js
const { checkpoint } = readSavedCheckpoint(dir);
const runner = createRunner(dir, { model, warehouse, courier });
return runner.resume(orderWorkflow(model), { input: checkpoint.state.input }, { checkpoint });
```
**RAN**: the recipe executed against `@future-agi/omega-core` (`.ref/smoke/r39/index.mjs`). Output:
```
crash: workflow child killed by SIGKILL during book_courier
saved checkpoint: after_superstep at superstep 2, completed [input, check_stock, charge_card], next [book_courier]
resumed: succeeded; ran after the resume: book_courier, confirm, final
check_stock took 2 attempts before the crash; warehouse calls 2, bank charges 1, courier bookings 2
```
**RAN**: checkpoint object keys: `id, phase, superstep, createdAt, completedNodeIds, scheduledNodeIds, matchedEdgeIds, nextNodeIds, state, graphFingerprint`.

> **Consequence for DebtShift:** the step that was in flight at the kill (`book_courier`) **ran twice**. Completed steps
> did not. A resumed step therefore re-runs, so every side-effecting step (git push, open PR, comment) must check
> whether its effect already exists before acting. `workflow.d.ts:426-431` also documents a tool *journal* that refuses to
> replay a started, non-idempotent tool on resume. It was not exercised.

### d. Worker claims queued runs; what happens to an in-flight step after a crash

Source: `omega-core/dist/runs.d.ts:238-258, 333-457`. Usage: `40-background-job-queue/index.mjs:160-183`.
```ts
export declare class DurableRunController {
    constructor(options: DurableRunControllerOptions);   // { runtime, store, trace, ... }
    submit(agent: AgentSpec, input: RunInput, options?: DurableRunSubmitOptions): Promise<DurableRunRecord>;
    submitIfAbsent(agent: AgentSpec, input: RunInput, isDuplicate: DurableRunDuplicateCheck, options?): Promise<DurableRunRecord | undefined>;
}
export declare class DurableRunWorker {
    constructor(options: DurableRunWorkerOptions); // { controller, workerId?, pollIntervalMs?, idleTimeoutMs?, maxRuns?, recoverStaleAfterMs?, retry?, metadata? }
    runOnce(): Promise<DurableRunRecord | undefined>;
    run(): Promise<DurableRunWorkerResult>;
}
export declare class FileDurableRunStore implements DurableRunStore { constructor(filePath: string); ... claim(...); recoverStale(...); heartbeat(...) }
// SqliteDurableRunStore.open(path) — sqlite.d.ts (uses node:sqlite; prints an ExperimentalWarning on Node 22)
```
Doc on `recoverStaleAfterMs` (`runs.d.ts:254`): *"re-queue a `running` run whose latest valid `updatedAt` or `startedAt` is at least this many ms old. ...
Default: no recovery."*

**RAN** (`.ref/smoke/queue.mjs`): submit → a child worker claims the run and hangs inside the model call → SIGKILL → recover. Same result on both stores:
```json
"file":   { "submitted": "queued", "afterKill": "running", "noFlagDispatched": 0, "withFlagDispatched": 1, "final": "succeeded" },
"sqlite": { "submitted": "queued", "afterKill": "running", "noFlagDispatched": 0, "withFlagDispatched": 1, "final": "succeeded" }
```
Behaviour: after the crash the run stays `running`. A worker **without** `recoverStaleAfterMs` ignores it. A worker **with** it
requeues the run and runs it **again from the start**, which matches the recipe 40 header: *"requeues it and runs it again from the start"*.
An in-flight step is therefore repeated, not resumed (same consequence as in c).

### e. External CLI (for example Tirion) as a supervised subagent: timeout, cancel, recover

Source: `omega-core/dist/subagents.d.ts:3-4, 297-305, 338-360, 372-384`; usage in `52-supervise-cli-subagents/index.mjs:47-91`.
```ts
export type SubagentRunStatus = "succeeded" | "failed" | "timed_out" | "cancelled";
export type SubagentSessionStatus = "queued" | "running" | "cancel_requested" | SubagentRunStatus;
export declare function createShellSubagentProfile(options: {
    readonly id?: string; readonly name?: string; readonly runtime?: SubagentRuntimeKind;
    readonly command: string; readonly args?: readonly string[]; readonly cwd?: string;
    readonly env?: Record<string, string>; readonly timeoutMs?: number; ...
}): SubagentProfile;
export declare class SubagentSupervisor {
    constructor(options?: SubagentSupervisorOptions); // { runner?, store?, supervisorId?, maxDepth? (3), maxConcurrent? (20) }
    start(input: SubagentRunInput): Promise<SubagentSessionRecord>;
    wait(id: string): Promise<SubagentSessionRecord>;
    cancel(id: string, reason?: string): Promise<SubagentSessionRecord>;
    sweepStaleSessions(reason?: string): Promise<readonly SubagentSessionRecord[]>;
    dispose(): void;
}
```
```js
// 52.../index.mjs:47-58, 64
createShellSubagentProfile({ id, name: "Code reviewer CLI", command: process.execPath, args: [REVIEWER_CLI, ...flags], env: { REVIEW_STYLE: "terse" }, timeoutMs });
export const sandboxFor = (root) => new LocalSandbox({ mode: "local", root, inheritEnv: false });
const result = await new CommandSubagentRunner().run({ task, profile, sandbox: sandboxFor(root), trace, parent: { agentId: "lead" } });
```
The task is written to the CLI's **stdin** (`52.../index.mjs:45`).

**RAN** (`.ref/smoke/smoke.mjs`):
- Normal run: `{ status: "succeeded", exitCode: 0, stdout: "got:fix it secret:none" }`. The task arrived on stdin.
- `timeoutMs: 500` on a process that never exits: `{ status: "timed_out", exitCode: 1 }`.
- `SubagentSupervisor.start` then `cancel` then `wait`: final status `cancelled`.
- **Secret isolation:** `SECRET_PROBE` was set in the parent. With `LocalSandbox({ inheritEnv: false })` the child saw `none`.
  Use this for the "no GITHUB_TOKEN / SONAR_TOKEN / DISCORD_WEBHOOK_URL in Tirion" rule, and pass only an explicit `env`.
- Result fields: `id, profileId, profileName, runtime, status, command, args, cwd, startedAt, endedAt, durationMs, exitCode, stdout, stderr, timedOut, cancelled, timeoutMs, summary, evidence`.

Recover: `sweepStaleSessions` exists (READ, not run). The crash-recovery flow in recipe 52 part 3 uses CLI commands
(`omega agent-mailbox`, `omega workers recovery-plan/apply-recovery`); see Gaps.

### f. Scheduling a nightly run

Source: `.ref/omega/examples/cookbook/41-nightly-scheduled-agent/index.mjs:1-14, 59-92`.
Omega does **not** run a clock. The recipe says *"driven by cron through the `omega` CLI"* and *"The one thing the CLI does not
do is remember when the schedule last ran, so this recipe keeps `lastRunAt` in the schedule file"*.
```js
omega(dir, ["durable-task", "due-run", "--spec", "omega.agent.json", "--schedule-file", SCHEDULE_FILE,
  "--run-store", RUN_STORE, "--input-template", "Write the digest for {epochId}.", "--json"]);
omega(dir, ["worker", "--run-store", RUN_STORE, "--max-runs", "10", "--json"]);
// schedule file: { "scheduleId": "nightly-digest", "taskId": "digest", "cadence": "daily", "lastRunAt": "2026-09-22T02:00:00.000Z" }
```
Library equivalent (READ, not run): `DurableRunDueTaskScheduler` in `omega-core/dist/runs.d.ts:478-492`. It has
`queueDueTask(plan, context)`, and its schedule run key in run metadata makes repeated firings idempotent.
**An external trigger is required**: Windows Task Scheduler, cron, or a CI schedule.

### g. Memory with FileMemoryStore

Source: `node_modules/@future-agi/omega-memory/dist/stores/memory.d.ts:2256-2310`.
```ts
import { FileMemoryStore } from "@future-agi/omega-memory";
constructor(filePath: string, options?: FileMemoryStoreOptions & ...);
put(given: Omit<MemoryRecord, "id" | "createdAt" | "updatedAt">, opts?: FileMemoryStoreWriteOptions): Promise<MemoryRecord>;
get(id: string, opts?): Promise<MemoryRecord | undefined>;
search(given: MemoryQuery, selection?): Promise<...>;
// MemoryScope = "global" | "org" | "workspace" | "agent" | "user" | "session"   (omega-memory/dist/types.d.ts:235)
```
**RAN, FAILED on this machine:**
```
Error: EPERM: operation not permitted, symlink 'omega-memory-dispatch-v1-...' -> '...\mem.json.selection-dispatch.lock'
    at withMemoryFileDispatchTurn (omega-memory/dist/stores/memory.js:456)
    at FileMemoryStore.flush (memory.js:2614)  at FileMemoryStore.put (memory.js:1718)
```
`FileMemoryStore.put` takes its lock with a **symlink**. Windows refuses that unless Developer Mode is on or the process is
elevated. Read-back could not be verified. See Gaps.

Alternative that **RAN** fine: the governed-process harness memory in recipe 44 (`ctx.memory.append({ text, data }, { tags })`,
`harness.os.memory.list()`) via `defineHarness({ rootDir })`. Only the recipe was read; that path was not run on Windows either.

### h. Token usage and cost per agent call

Source: `omega-core/dist/types.d.ts:419-461` (`ModelUsage`) and the `RunOutput.usage` doc comment *"Aggregate token usage across every model call in the run, when the provider reports it"*.
```ts
interface ModelUsage { inputTokens?; outputTokens?; reasoningTokens?; totalTokens?; cacheReadInputTokens?; cacheWriteInputTokens?;
  providerReportedCost?; costUsd?   /* "Priced USD charged for this call/run when a budget ledger has authoritative pricing." */ }
```
**RAN**: `runAgent(...).usage` returned `{ inputTokens: 10, outputTokens: 2, totalTokens: 12 }`. A durable run record holds the same object
at `record.output.usage` (queue drill above). Cost: `costUsd` is filled only when a budget ledger with pricing is configured, so
**don't rely on it**. Compute cost in our own deterministic code from tokens. Budget enforcement example: recipe 44
`ctx.recordSpend({ tokens })` with `budget: { maxTokens }` / `{ maxCostUsd }` throws `budget_exceeded` (READ).

---

## Tirion

### Second pass

**RAN**: `tirion --version` gives `tirion 0.5.0.983+a793bae22837` (`C:\Users\yadav\AppData\Local\Programs\tirion\tirion.exe`).

#### `tirion doctor`
**RAN** outside the shell sandbox: exit 0, `2 warnings`, everything else `ok`.
- `provider - claude-plan  profile claude-plan (claude_code): Claude Code is signed in with your Pro plan`
- warning `global storage`: `this workspace is inside a synced folder` (OneDrive); it suggests `[storage].workspace_directory` outside it.
- warning `browser`: screenshot coordinates are inspection-only (not relevant here).

Run inside a Tirion session's sandbox it shows 6 warnings and `provider is not configured`; that describes the sandbox, not the machine.

#### Headless flags (RAN: `tirion --help`)
| Flag | Meaning |
|---|---|
| `-p`, `--prompt <PROMPT>` | run one prompt without the TUI; `-` reads stdin, `@path` reads a file; repeatable |
| `-C`, `--cd <DIR>` | run as if launched from DIR |
| `--timeout <SECONDS>` | wall clock for the whole run; on expiry cancels, emits the terminal result record, exits `143` |
| `--format <text\|jsonl\|result-json>` | `result-json`: one object at the end. `jsonl`: `PromptWireEvent` stream opening with `stream_header`, `schema_version` 1. Default `text` |
| `--result-file <FILE>` | writes the result-json aggregate whatever `--format` is |
| `--access <manual\|workspace\|auto\|full>` | which operations are Ask, Allow or Deny |
| `--mode <ask\|plan\|build\|orchestrate\|freehand>` | session mode |
| `--prompt-permission-mode <auto-approve-ask\|allow-and-record\|fail-on-ask>` | what an Ask does with no UI; default `allow-and-record` (network still refused without `--allow-network`) |
| `--allow-network[=hosts]` | consent up front to network asks |
| `--build-base-model`, `--build-provider-profile`, `--reasoning-effort` | model selection (**the first pass's user-reported "no model flag" is wrong**) |
| `--output-schema`, `-o`, `--ephemeral`, `--max-model-requests`, `--no-subagents`, `--allow-tool`, `--deny-tool` | also available |

#### Exit codes
**RAN** `tirion --help`: `0` success, `1` operation failed, `2` usage error, `3` named thing not found, `75` provider unreachable after retries (safe to rerun), `130` SIGINT, `143` SIGTERM or `--timeout` expired.
Observed: **0**, **1** (`fail-on-ask` denial; missing Tirion home), **2** (`tirion providers` with no subcommand). `3`, `75`, `130`, `143` and the live `jsonl` stream were **not observed**.

#### The tiny real task
**RAN** in a throwaway git repo `.ref/tirion-smoke/ws`:
```powershell
cmd /c 'tirion --cd .ref\tirion-smoke\ws --prompt "Create hello.js that prints the line hello-from-tirion, run it with node, and reply with exactly what it printed. Do nothing else." --mode build --access workspace --prompt-permission-mode fail-on-ask --timeout 180 --format result-json > .ref\tirion-smoke\out\result.json 2> .ref\tirion-smoke\out\result.stderr.txt'
```
Exit code **0**, **26.6 s** wall clock (Tirion reports 22 s). stderr:
```
tirion: session sess_bea32eb8501a878f
tool: write_file, hello.js
tool: shell, node hello.js
tirion: completed in 22s, 2 tool calls, 1 file, claude-haiku-5-5, 32,522 input and 333 output tokens, $0.06, session sess_bea32eb8501a878f
```
stdout (one line; `usage` shortened):
```json
{"schema_version":1,"session_id":"sess_bea32eb8501a878f","outcome":{"status":"completed"},"exit_code":0,"exit_classification":"success","turn_ids":["turn-1"],"final_text":"hello-from-tirion","stop_reason":"end_turn","tools":{"calls":2,"successes":2,"errors":0,"denials":0},"permissions":{"mode":"fail-on-ask","auto_approved":0,"denied":0},
 "usage":{"pricing_status":["..."],"turn":{"input_tokens":32522,"output_tokens":333,"reasoning_output_tokens":193,"cached_input_tokens":852,"cache_write_input_tokens":31664,"estimated_usd_micros":64345,"subscription_covered_usd_micros":64345,"usd_origin":"local_estimate","provider_requests":["..."]},"session":"same fields as turn"},
 "provider":"claude_code","configured_model":"claude-sonnet-5-5","effective_model":"claude-haiku-5-5","model_steps":2,"sandbox_degraded":false,"approval_bypass":false}
```

#### Other observed behaviour
- Cost-aware routing can change the model: configured `claude-sonnet-5-5`, effective `claude-haiku-5-5` above. Later runs stayed on Sonnet.
- A command that needs network is denied under `--access workspace --prompt-permission-mode fail-on-ask`: `ping -n 60 127.0.0.1` gave exit 1, `exit_classification: "permission_fail"`. `node hello.js` was allowed.
- `git status` in the throwaway repo showed only the requested file.
- One run started through Omega left a `tirion.exe` process alive after the command ended.
- Runs use the user's Claude **Pro plan** sign-in. **BLOCKED**: whether its rate limits last a 7 hour run.

#### Vortex
**Sonar Vortex is not enabled on this free SonarQube Cloud organization** (stated by the user). **RAN** `tirion config dump`: `[vortex] enabled = false`, `connection_configured = false`. READ `tirion help vortex`: headless runs continue without it. **DebtShift does not depend on Vortex.**

#### Windows note
Inside Tirion's own shell sandbox, hard links are blocked, so Omega file stores fail there with `OMEGA_STORE_KEY_UNAVAILABLE` (**RAN**). The same scripts work outside it. `OMEGA_STORE_KEY` or `OMEGA_STORE_ENCRYPTION=off` may avoid this in tests (READ, not tried in the sandbox).

### First pass (history; Tirion was not installed yet)

**BLOCKED.** Nothing about Tirion is verified.

- `tirion --help` / `tirion --version`: `bash: tirion: command not found`. `where.exe tirion`: not found.
- There is no `tirion` package on npm (`npm view tirion` gives `E404`). Nothing matching `tirion` or `vortex` is in the global npm packages,
  `%APPDATA%\npm`, `%LOCALAPPDATA%\Programs` or `~/.local/bin`.
- Not yet recorded: headless flags, model flag, auto-approve, working directory, exit codes, machine-readable output, the tiny real task, and
  Vortex SonarQube behaviour in headless mode.

**USER-REPORTED, not yet run here** (the user is installing Tirion with the official PowerShell installer):
- Headless: `tirion --prompt "<text>"` (short `-p`)
- Working folder: `--cd <dir>`
- Timeout: `--timeout <seconds>`
- Machine-readable output: `--format result-json` (one JSON result at the end)
- **No model flag**: the model is set in the provider profile.
- Install check: `tirion doctor`

Re-checked 2026-12-17: `Get-Command tirion` still finds nothing in a new PowerShell session. Once it's installed, run `tirion --help`,
`tirion --version`, `tirion doctor` and one tiny headless task, then replace this block with the real output (exit codes, duration,
JSON shape, Vortex SonarQube behaviour).

---

## SonarQube Cloud

### Second pass

Organization `mansi2007275`, project `Mansi2007275_software-discovery-tool`, `https://sonarcloud.io` (EU), header `Authorization: Bearer <SONAR_TOKEN>`. All **RAN** (`.ref/smoke/sonar.mjs`, `sonar2.mjs`, `sonar3.mjs`; raw JSON in `.ref/smoke/sonar/`).

#### Endpoints that worked, with response shapes
`GET /api/issues/search?componentKeys=<key>&organization=<org>&resolved=false&ps=500&facets=types,severities,...` gives 200:
```json
{"total":30,"p":1,"ps":500,"paging":{"pageIndex":1,"pageSize":500,"total":30},"effortTotal":648,"debtTotal":648,
 "issues":[{"key":"AaKE7H-W3oUmtaqyOzQ1","rule":"githubactions:S6505","severity":"MAJOR","type":"VULNERABILITY","component":"Mansi2007275_software-discovery-tool:.github/workflows/frontend-security-audit.yml","line":35,"textRange":{"startLine":35,"endLine":35,"startOffset":13,"endOffset":19},"status":"OPEN","issueStatus":"OPEN","message":"Omitting \"--ignore-scripts\" allows lifecycle scripts to run during package installation.","effort":"30min","hash":"...","flows":[],"tags":["cwe","former-hotspot"],"impacts":[{"softwareQuality":"SECURITY","severity":"MEDIUM"}],"cleanCodeAttribute":"TRUSTWORTHY"}],
 "components":[{"key":"...","path":"...","qualifier":"..."}],"facets":[{"property":"types","values":[{"val":"VULNERABILITY","count":17}]}]}
```
`GET /api/qualitygates/project_status?projectKey=<key>&branch=master` gives 200 `{"projectStatus":{"status":"NONE","conditions":[],"periods":[]}}`. **`master` has no gate result** (`NONE`, not `OK`).
The server's own example for a computed gate (`/api/webservices/response_example?controller=api/qualitygates&action=project_status`, not this project):
```json
{"projectStatus":{"status":"ERROR","ignoredConditions":false,"conditions":[{"status":"ERROR","metricKey":"new_coverage","comparator":"LT","periodIndex":1,"errorThreshold":"85","actualValue":"82.50562381034781"}]}}
```
`GET /api/measures/component?component=<key>&metricKeys=code_smells,bugs,vulnerabilities,sqale_index,coverage` gives 200:
```json
{"component":{"key":"Mansi2007275_software-discovery-tool","qualifier":"TRK","measures":[{"metric":"bugs","value":"5","bestValue":false},{"metric":"code_smells","value":"8","bestValue":false},{"metric":"vulnerabilities","value":"17","bestValue":false},{"metric":"sqale_index","value":"73","bestValue":false}]}}
```
**`coverage` is simply absent.** `sqale_index` (73 min) is code-smell debt only; `effortTotal` (648 min) covers all 30 issues.
`GET /api/rules/show?key=githubactions%3AS6505&organization=<org>` gives 200 with `rule.key, name, severity, type, impacts, cleanCodeAttribute, htmlDesc, mdDesc, descriptionSections[{key, content, context}]` (section keys seen: `introduction`, `root_cause`, `how_to_fix`, `resources`).

Also 200: `/api/project_branches/list`, `/api/project_pull_requests/list` (`{"pullRequests":[]}`), `/api/project_analyses/search` (`analyses[].revision` = `6b894549dc618c4a86985533c1f152dc85a3e0d5`), `/api/ce/component`, `/api/ce/task?additionalFields=scannerContext,warnings`, `/api/qualitygates/get_by_project` and `/show`, `/api/hotspots/search` (total **0**), `/api/webservices/list`.

#### Real issue counts (30 open)
| Type | BLOCKER | CRITICAL | MAJOR | MINOR | Total |
|---|---|---|---|---|---|
| VULNERABILITY | 0 | 1 | 9 | 7 | **17** |
| BUG | 1 | 3 | 1 | 0 | **5** |
| CODE_SMELL | 0 | 0 | 4 | 4 | **8** |
| Total | 1 | 4 | 14 | 11 | **30** |

By language: js 11, py 7, githubactions 6, docker 4, css 2. Impact quality: SECURITY 17, RELIABILITY 13, MAINTAINABILITY 5.
The 13 non-vulnerability issues:
```
BUG CRITICAL javascript:S2871 backend/index.js:53, :66
CODE_SMELL MINOR javascript:S7773 backend/index.js:239, :240, :242, :246
BUG MAJOR javascript:S9383 bin/database_build.js:138
CODE_SMELL MAJOR javascript:S8786 react-frontend/src/components/SearchBar.jsx:14
CODE_SMELL MAJOR javascript:S6848 react-frontend/src/components/Navbar/Navbar.jsx:20
BUG CRITICAL css:S4657 react-frontend/src/App.css:655
BUG BLOCKER css:S9424 react-frontend/src/screens/Faq/faq.css:41
CODE_SMELL MAJOR python:S8786 bin/package_build.py:122, :128
```

#### Quality gate
`Sonar way` (default): `new_security_rating > 1`, `new_reliability_rating > 1`, `new_maintainability_rating > 1`, `new_coverage < 80`, `new_duplicated_lines_density > 3`, `new_security_hotspots_reviewed < 100` fail it. New code is `previous_version`.
**BLOCKED**: how `new_coverage` evaluates on a PR, since Automatic Analysis sends no coverage.

#### How a PR on the fork gets analysed
- **RAN**: the last analysis has `sonar.autoscan.enabled=true` in its scanner context, so **Automatic Analysis** is on.
- **READ** https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/automatic-analysis : pushes to a PR branch trigger analysis; several quick pushes may share one result; no coverage; no analysis of non-PR branches other than main; do not also configure CI analysis.
- **READ** https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/pull-request-analysis : on the Free plan a PR is analysed only if it targets the main branch (here `master`); the result reports **only issues introduced by the PR**; the gate applies only its new-code conditions.
- **BLOCKED**: no PR exists on the fork, so none of this was observed on this project.

#### The attempted test PR (RAN)
The user authorized one draft PR inside the fork. A one-line fix (`javascript:S7773`, `backend/index.js:239`) was committed **only in the local clone of the fork**, `.ref/sdt`, branch `debtshift/verify-pr-analysis`, commit `b0ce06cf47c0b3bb0c2df19a523f926c521bce3a`. The backend tests matched the baseline (1 failed, 1 passed).
The push failed twice with `.env`'s `GITHUB_TOKEN` (a fine-grained token): `Permission to Mansi2007275/software-discovery-tool.git denied` (403). `POST /repos/Mansi2007275/software-discovery-tool/git/refs` returned 403 `Resource not accessible by personal access token`, header `x-accepted-github-permissions: contents=write; contents=write,workflows=write`.
The user then chose to leave the PR unverified. **Nothing was pushed, no PR was opened, so there was none to close.**

#### Traps (RAN)
| Call | Result | Meaning |
|---|---|---|
| `issues/search?...&pullRequest=999999` | **200, `total: 0`** | a PR that was never analysed looks clean. Never read 0 as "no new issues" by itself |
| `qualitygates/project_status?...&pullRequest=999999` | 404 `Component ... of pull request '999999' not found` | not analysed |
| `issues/search?...&fixedInPullRequest=999999` | 200, `total: 30` | the parameter is not supported and is **silently ignored** |

#### Confirming that a master issue is fixed on a PR
**BLOCKED: no method is verified.** There is no PR to test on (the push above was refused).
**READ** https://community.sonarsource.com/t/how-to-verify-a-pr-fixes-existing-issues-before-it-merges/190825 (Sonar staff): SonarQube Cloud has **no supported UI or API** listing the target-branch issues a PR fixes; an empty PR issue list does not confirm a fix. Their workaround, a long-lived branch analysis, is not available under Automatic Analysis.
What the API does support, to be tested on the first real PR:
1. The PR appears in `project_pull_requests/list` and its `commit.sha` equals the head SHA (field name from the server's response example).
2. `project_status?pullRequest=N` is `OK` and `issues/search?pullRequest=N` shows no new issue.
3. The fix itself stays **unconfirmed by SonarQube until merge**. After merge, `issues/search?issues=<key>` on `master` should show the issue closed (parameter listed by `webservices/list`; not observed).

#### Sonar Vortex
Not available on this free organization (stated by the user). Do not depend on it.

### First pass (history; no token yet)

**Mostly BLOCKED.** No `.env` exists and `SONAR_TOKEN` is not set, so no authenticated call was made. Target project key and organization are unknown.

**RAN** (anonymous, public metadata only):
- `GET https://sonarcloud.io/api/rules/show?key=typescript:S1481` gives **HTTP 400** `{"errors":[{"msg":"The 'organization' parameter is missing"}]}`.
  **On SonarQube Cloud, `rules/show` needs `organization=`.**
- With `&organization=sonarsource`:
  - `typescript:S1481` gives HTTP 404 `Rule not found`, so rule keys must be taken from an issue's `rule` field, never built by hand.
  - `typescript:S1854` gives `{"key":"typescript:S1854","repo":"typescript","name":"Unused assignments should be removed","lang":"ts","type":"CODE_SMELL","severity":"MAJOR","cleanCodeAttribute":"LOGICAL","impacts":[{"softwareQuality":"MAINTAINABILITY","severity":"MEDIUM"}]}` (27 fields on `rule`).
  - `javascript:S1481` gives `{"key":"javascript:S1481","name":"Unused local variables and functions should be removed","type":"CODE_SMELL","severity":"MINOR","impacts":[{"softwareQuality":"MAINTAINABILITY","severity":"LOW"}]}`.

**BLOCKED, not verified:** `api/issues/search` for the target, `api/qualitygates/project_status`, `api/measures/component`
(code_smells, bugs, vulnerabilities, sqale_index, coverage), whether PR analysis is enabled (Automatic Analysis vs CI), whether
`issues/search?pullRequest=` returns only new issues, and the method for confirming that a main-branch issue is fixed on a PR.

To unblock: create `.env` with `SONAR_TOKEN`, plus the organization and project key of the target repo.

---

## Target repo: Mansi2007275/software-discovery-tool

**RAN** `gh api repos/Mansi2007275/software-discovery-tool`: `{"fork":true,"parent":"openmainframeproject/software-discovery-tool","default_branch":"master","language":"JavaScript"}`.
Every PR must use head **and** base in `Mansi2007275/software-discovery-tool`, base `master`. Never target the parent.
Pass the fork explicitly to any PR tooling (for example the REST call `POST /repos/Mansi2007275/software-discovery-tool/pulls`) and never rely on a tool's default repo.

### Test commands (from the repo's own files; read via `gh api .../contents?ref=master`, run on a local clone in `.ref/sdt`)

| Part | Source | Command in repo | Result on this machine |
|---|---|---|---|
| Root | `package.json` | no `test` script (only `db:build`) | n/a |
| Backend (Express + Jest + supertest) | `backend/package.json` | `"test": "NODE_OPTIONS='--experimental-vm-modules' jest"` | **RAN** |
| Frontend (Vite) | `react-frontend/package.json` | `"test": "vitest"` | **No test files exist** in the repo tree (`git/trees/master?recursive=1` has only `backend/tests/api.test.js`). Not run. |
| Python lint | `.github/workflows/flake8.yml` | `flake8 . --count --select=E9,F63,F7,F82 --show-source --statistics` | Not run. 3 `.py` files: `bin/config_build.py`, `bin/package_build.py`, `config/supported_distros.py` |

README.md mentions no test command (its only `npm run` is `npm run dev`, line 85).

**Backend, RAN in `.ref/sdt/backend` after `npm ci`:**
- `npm test` on Windows **fails before running**: `'NODE_OPTIONS' is not recognized as an internal or external command` (exit 1). The script uses POSIX env syntax, and npm on Windows runs scripts through cmd.exe.
- Working command (Git Bash / Linux): `cd backend && NODE_OPTIONS=--experimental-vm-modules npx jest --ci`. Took about 8 s, exit 1:
  ```
  Tests:       1 failed, 1 passed, 2 total
  GET /getSupportedDistros: Expected path: "Fedora 40"  Received value: {"Fedora 42": "2048", "Fedora 43": "4096"}
  ```
  **The baseline on `master` is already red** (1 of 2 tests fails) before any change. The test needs no MySQL:
  `index.js:332` skips `listen` when `NODE_ENV === 'test'`, and both tested routes answered without a DB.

### GitHub checks a PR to `master` will get (READ from `.github/workflows/`)
- `frontend-security-audit.yml`: on `pull_request` with paths `react-frontend/**`. Runs `npm audit` for high and critical.
- `flake8.yml`: triggers only on `branches: [ main ]`, so it **never runs for PRs to `master`**. It also has a typo, `pyhton3 -m pip install flake8`.
- `create_agenda.yml`, `send_agenda.yml`, `updatesubmodules.yml`: meeting and submodule automation, not code checks.
- So a PR that touches only `backend/` or `bin/` gets **no GitHub check at all**. Only SonarQube can gate it.

The repo has a git submodule `distro_data` (`openmainframeproject/software-discovery-tool-data`). Worktrees need
`git submodule update --init` if a fix or test touches that data.

### Added in the second pass (all RAN)
- The same baseline **without Git Bash**, in PowerShell, at commit `6b894549dc618c4a86985533c1f152dc85a3e0d5`:
  `$env:NODE_OPTIONS='--experimental-vm-modules'; npx.cmd --no-install jest --ci` gives exit 1, total 2, passed 1, failed 1, same assertion.
- `bash` on `PATH` is **WSL's** (`C:\Windows\system32\bash.exe`), not Git Bash (`C:\Program Files\Git\bin\bash.exe`). Code that spawns `bash` gets the wrong shell.
- The fork has **no pull requests** (`GET /repos/Mansi2007275/software-discovery-tool/pulls?state=all` returns `[]`).
- `master` head carries `github-actions` check runs named `build` (first page of 30: 28 `success`, 2 `failure`) and no commit statuses. Match checks to a PR by its head SHA.

---

## Gaps

`docs/PLAN.md` and `AGENTS.md` **do not exist** (the project rules are in `CLAUDE.md`), so PLAN.md's assumptions could not be checked.
These are the gaps found against `CLAUDE.md` and the task description:

| # | Assumption | Reality | Real alternative |
|---|---|---|---|
| 1 | Recipes' `@omega/core` imports are usable as written | `@omega/core` is the monorepo-internal name; the rules forbid the `@omega` scope | Import from `@future-agi/omega-core` (all symbols verified) |
| 2 | Recipe 39 is a "checkpointed workflow" | It's named `39-crash-safe-workflow`. Same content | Use the real path in citations |
| 3 | Resume after a crash skips finished work | Finished steps are skipped, but **the in-flight step re-runs** (courier booked twice; durable queue re-runs the whole run) | Every side effect checks for an existing branch/PR/comment first (already a CLAUDE.md rule); consider Omega's tool journal |
| 4 | Omega schedules nightly runs | Omega has no clock; it needs cron, and the caller tracks `lastRunAt` | Windows Task Scheduler or cron calling our entry point, plus `DurableRunDueTaskScheduler` or our own `lastRunAt` file |
| 5 | Recipes 40, 41, 52 can run with the three approved packages | They call the `omega` CLI (`packages/cli/dist/index.js`), published as `@future-agi/omega` and **not installed** | Use the library equivalents (`DurableRunWorker`, `SubagentSupervisor`, `DurableRunDueTaskScheduler`), or approve installing `@future-agi/omega` |
| 6 | `FileMemoryStore` stores memory on disk | **Fails on Windows** with `EPERM symlink` unless Developer Mode is on or the process is elevated | Turn on Windows Developer Mode, run on Linux/WSL/CI, or use the harness memory (recipe 44), or plain JSON written via our own atomic writer |
| 7 | Omega reports cost per call | Tokens are reported; `costUsd` only appears with a priced budget ledger | Compute cost in deterministic TS from `usage` and a price table |
| 8 | `SqliteDurableRunStore` is production-ready on Node 22 | Works, but uses `node:sqlite` and prints `ExperimentalWarning` | Use `FileDurableRunStore` (verified identical behaviour) or accept the warning |
| 9 | SonarQube rules can be looked up by key alone | SonarQube Cloud `rules/show` requires `organization`; TS rule keys are not always `typescript:<id>` | Always pass `organization`; take the rule key from the issue |
| 10 | Tirion is available | Not installed; no npm package | Install it and re-verify |
| 11 | A SonarQube token is in `.env` | Still no `.env` in the project folder (re-checked 2026-12-17) | Save `.env` in `DeftShift/` itself |
| 12 | "Tests must pass" after a fix | Target `master` already fails 1 of 2 backend tests | Compare against a recorded baseline: a fix may not add new failures, but the existing one is not ours to block on |
| 13 | `npm test` works everywhere | Fails on Windows (POSIX env syntax) | Run tests in Git Bash/WSL/CI, or call `npx jest` with `NODE_OPTIONS` set by our own code |
| 14 | GitHub checks gate every PR | No workflow runs for backend-only PRs to `master` | Treat "no checks" as a known state; SonarQube's quality gate plus our local test run are the gate |
| 15 | Base branch is `main` | Target base is `master` | Make it config, never hard-code it |

### Second pass: `docs/PLAN.md` against reality

`docs/PLAN.md` and `AGENTS.md` now exist. Updates to the table above: row 6 is confirmed with Developer Mode off and resolved with it on; row 10 is resolved (Tirion installed); row 11 is resolved (`.env` present with `SONAR_TOKEN` and `GITHUB_TOKEN`; `DISCORD_WEBHOOK_URL` is **empty**).

| # | PLAN.md assumes | Reality | Real alternative |
|---|---|---|---|
| P1 | Target is a JS/TS repo with 50+ issues and passing tests (`<target>-fork`, owner `mansipher01117-code`, base `main`, `npm test`) | `Mansi2007275/software-discovery-tool`, base `master`, **30** issues across JS, Python, CSS, Docker and Actions; 1 of 2 tests already fails; `npm test` fails on Windows | Config from the real values; baseline comparison (a fix adds no new failure); set `NODE_OPTIONS` in code |
| P2 | 84 issues, 20-35 jobs, 22 PRs a night | 17 of 30 are vulnerabilities (always human). By the plan's own risk table (threshold 40) at most **11** issues qualify, in 5 files | Plan for about 5 grouped PRs; a 7 hour unattended log needs another source of work or an honest idle report. Choose this before the real run |
| P3 | Omega CLI is installed (`npm i -g @future-agi/omega`, `omega setup`, `omega worker`, `due-run`) | Only the three library packages are installed | Library APIs (Omega sections c-f) |
| P4 | The whole night is one durable run whose jobs are steps; `DurableRunWorker` continues from the last step | A durable run is **one agent run**. A worker ignores a `running` run without `recoverStaleAfterMs` | Our own job records, with each job's steps as a journaled epoch (`runOmegaDurableTaskEpoch`) |
| P5 | Restart resumes the same step, and nothing finished repeats | Durable run: a half-done tool is never re-run and the run fails. Workflow: it runs again. Epoch: needs `takeOverStepIds`, then runs again | Check-before-act on every side effect; pass `takeOverStepIds` only after confirming the old process is dead |
| P6 | A `failed` step can be retried | A failed step is final in its epoch | New `epochId` per attempt, and re-check effects |
| P7 | `SubagentSupervisor` recovers a killed Tirion worker (recipe 52) | It can only mark stale sessions `failed`, with the same `supervisorId`; mailbox recovery is CLI-only | Fixed `supervisorId`, sweep on start, then redo the step ourselves |
| P8 | Killing Tirion after 12 minutes is enough | Omega kills only the direct process on Windows, and a killed Tirion writes no result JSON | Give Tirion `--timeout` shorter than Omega's `timeoutMs`; kill the whole tree ourselves as a backstop |
| P9 | `tirion --prompt "<prompt>"` in the clone folder | Needs explicit flags, the task on stdin, and `APPDATA`/`LOCALAPPDATA` when the environment is not inherited | The argument list in Omega section e |
| P10 | Secrets stay away from Tirion by keeping them out of its environment | On Windows Omega's sandbox confines no reads | Keep `.env` outside the clone Tirion works in; do not rely on Omega to block the file (whether Tirion's own sandbox does was not verified) |
| P11 | Tirion connects to SonarQube through Vortex (`/config vortex`) | Vortex is not enabled | Put rule, file, line, message and rule description from the API into the prompt; let the PR gate judge |
| P12 | Omega agents have a model (`OMEGA_MODEL` + key) | No model key in `.env`; only Tirion has a sign-in. No Omega model call was made | Add a provider key or a local OpenAI-compatible server (`chatCompletionsModel`), or make agent steps plain code |
| P13 | `createOmega`, `agent`, `defineCrew`, `context` | All exist. `context` is a task field of `defineCrew`, and the crew's result carries no token usage | Count usage from trace events |
| P14 | `FileMemoryStore` remembers failing rules | Works on Windows only with Developer Mode on (verified on and off) | Check it in `doctor`, or keep our own JSON file |
| P15 | `FileDurableRunStore` files are ordinary JSON in `state/` | Encrypted with a key kept in the Omega home | Back up `store.key` or set `OMEGA_STORE_KEY` |
| P16 | A GitHub Action gives PR analysis, and checks gate the PR | Automatic Analysis is on; CI analysis would conflict; backend-only PRs get no GitHub check | Gate on SonarQube plus our local tests |
| P17 | `issues/search?pullRequest=` and the gate are enough to judge a PR | 0 issues is also returned for an unanalysed PR, and fixed issues are not listed | Require the PR in `project_pull_requests/list` at the head SHA; report a fix as unconfirmed until merge |
| P18 | Before/after debt comes from `sqale_index` and `coverage` | `sqale_index` covers code smells only; `coverage` is absent | Report issue counts and summed `effort` |
| P19 | Crew repo: CI scan with lcov, gate green on `main` | Project `Mansi2007275_DebtShift` exists with **0 analyses**; the local repo has no commit and no remote; its branch is `master` | Choose CI analysis (turn Automatic Analysis off) to get coverage |
| P20 | `runs/` is committed; `state/` and `workspace/` are gitignored | `.gitignore` ignores `runs/` and not `state/` or `workspace/` | Fix `.gitignore` when building |
| P21 | Recipe 39 is "checkpointed workflow", recipe 44 is a usable crash recovery | The folder is `39-crash-safe-workflow`; recipe 44 fails on Windows | Use recipe 39 and the epoch API |
| P22 | `GITHUB_TOKEN` can push branches and open PRs | On 2026-12-17 it **could not write** to the fork (403, needs `contents=write`). **Resolved 2026-12-18**: with the updated token both write probes return 422. No real push or PR has been made yet | `doctor` tests write access on every run |
| P23 | A plain `git commit` works unattended | The user's git config has `commit.gpgsign=true`. `gpg` cannot start inside Tirion's sandbox; outside it the signed commit succeeded. Whether it can prompt for a passphrase was not checked | Decide whether bot commits are signed, and set it in the crew's clone; an unanswered prompt would stall the night |

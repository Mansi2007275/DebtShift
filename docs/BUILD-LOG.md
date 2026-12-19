# Build log

## 2026-12-19 · Prompt 05: Scout agent with explainable risk scoring

Only target: `Mansi2007275/software-discovery-tool`. Dependency jobs on (`npm outdated` + `npm audit`, patch/minor auto, major always `NEEDS_HUMAN`). Nothing was committed or pushed.

**Built**
- `src/guards/risk.ts`: `scoreIssue(issue, context)` — every signal from the Prompt 05 table (VULNERABILITY/SECURITY_HOTSPOT and a major dependency bump always `needs_human`; BLOCKER/CRITICAL +30; effort over 30 min +20; no test file +20; exported/public symbol +15; rule failed twice +25; CODE_SMELL ≤10 min effort −10; the LLM's "yes" +15). Each reason is a plain sentence ending in its own `(+N)`/`(-N)`. `isBorderline` picks the threshold−10..threshold band Scout asks the LLM about
- `src/agents/scout.ts`: the real Scout — fetches open Sonar issues plus (when configured) dependency findings, drops skip-listed rules, scores every issue, asks the LLM only for borderline scores, groups nothing itself (file-grouping already lives in `src/orchestrator/plan.ts`), and orders the queue lowest-score first, then higher severity, then lower effort. Logs one `SCOUT` event per issue
- `src/omega/claude-provider.ts`: wraps the Claude CLI's Haiku plan sign-in as a real Omega `ModelProvider` (`generate`, text only, `tools: []` enforced) — the exact recipe in docs/VERIFIED.md ("Claude CLI as an Omega model provider")
- `src/omega/scout-asker.ts`: `createOmega({ providers: [claudeProvider], agents: [...], askAgents: false })` plus `app.runJson` with a yes/no + one-sentence-reason schema, for the one borderline-risk question in Prompt 05. Any failure (bad JSON, timeout, usage limit) is read as "no answer": it can never lower or force the score
- `src/memory/learning.ts`: `LearningStore` on Omega's real `FileMemoryStore` (`workspace` scope, one record per rule, JSON content holding `{ ready, skipped, mergedByHuman, closedByHuman }`). `failedTwice` backs the "rule failed twice before" signal; `skipList` returns every rule a human has closed at least once
- `src/guards/repo-probe.ts`: `hasTestFile` (checks `.test`/`.spec` siblings and a `src/` → `test(s)/` mirror via `GitHubClient.getFileContent`) and `touchesExportedSymbol` (a best-effort regex near the issue's line — explicitly never authoritative, so it can only add a risk point)
- `src/guards/dependency-scan.ts`: `scanDependencies` runs `npm outdated --json` and `npm audit --json` in every configured `dependencyRoots` entry of a checked-out target; `toDependencyIssue` turns a finding into a `SonarIssue`-shaped record (key prefixed `dep:`) so it flows through the same scoring and job pipeline; `bumpType` classifies patch/minor/major from two version strings
- `GitHubClient.getFileContent` (new): reads one file's text at a ref, 404 → `undefined`, never a write
- `GitClient.ensureDependencyCheckout` (new): a detached, read-only worktree of the base branch for the dependency scan, reusing the base clone's own safety scan and never a crew branch
- `src/agents/real-scout.ts`: wires the pieces above from the running config; `src/commands/once.ts` + `npm run once -- --scout-only` prints the real queue as a table (key, rule, file, score, verdict, top reason)

**Differences from Prompt 05**
- The "group by file" rule is not duplicated in Scout: it already lives in `src/orchestrator/plan.ts` (Prompt 04), which defers a second same-file job to another night
- A dependency finding with a known vulnerability (from `npm audit`) is typed `VULNERABILITY`, so it always needs a human exactly like a Sonar vulnerability — the prompt only named major version bumps explicitly, but an audit-flagged CVE reads as at least as risky as a flagged Sonar vulnerability
- `FileMemoryStore`'s real lock is a symlink, which fails with `EPERM` outside Developer Mode on Windows (docs/VERIFIED.md, "g. Memory"); `LearningStore` takes an injectable `MemoryBackend` so tests never depend on that, and this machine has Developer Mode on (doctor confirms "symlinks can be created"), so the real queue run above used the real file store

**Real queue** (`npm run once -- --scout-only`, software-discovery-tool, this session): 57 jobs — **19 queued, 38 need a human**. Every row carries a reason. Lowest-risk jobs first: 10 dependency patch/minor bumps at score −10 (`CODE_SMELL` with ≤10 min effort), then real Sonar `CODE_SMELL`/`BUG` issues at score 10–20 (mostly "no test file"), all `QUEUED`. `NEEDS_HUMAN` holds every Sonar `VULNERABILITY` (GitHub Actions, Docker, Python, JS rules), two `CRITICAL`/`BLOCKER` severity issues (score 50, still over the 40 threshold), 10 major dependency bumps, and several `npm audit`-flagged dependencies.

**SonarQube issues:** target `software-discovery-tool`, read during this queue run; none worked on (Scout only, no Fixer yet).

**Tests**
- `lint`, `typecheck`: pass
- New test files: `tests/risk.test.ts`, `tests/scout.test.ts`, `tests/learning.test.ts`, `tests/dependency-scan.test.ts`, `tests/repo-probe.test.ts`, `tests/claude-provider.test.ts`, `tests/scout-asker.test.ts`, plus additions to `tests/github.test.ts` (`getFileContent`), `tests/git.test.ts` (`ensureDependencyCheckout`) and `tests/cli.test.ts` (`once`)
- `test:coverage`, run outside Tirion's own shell sandbox (git/tirion tests need it, docs/VERIFIED.md's Windows note): **375 tests, 35 files, all pass**. Lines 94.81 %, statements 92.97 %, functions 92.05 %, branches 87.38 %. Two process-killing tests and one worktree-kill test failed once under heavy concurrent load (an unrelated background coverage run competing for CPU/disk) and passed cleanly both alone and in the final full run — confirmed as environmental flakiness, not a regression
- `npm run doctor`: 14 pass, 2 warn, 1 fail, 1 skip — same pre-existing `tirion headless` fail as Prompt 04 (`Build Provider profile "claude-plan" is not defined in the admitted settings`, a local Tirion config gap, unrelated to this prompt's code). All `software-discovery-tool` target checks pass

**Not verified:** the LLM's borderline-question answer against a real Haiku call inside the real queue run above (the real `npm run once -- --scout-only` run found no issue in the 30–40 score band this time, so `askRuntimeBehaviourQuestion` was never actually invoked against the live target; it is covered by `tests/scout-asker.test.ts` and `tests/claude-provider.test.ts` against a real `claude -p` call, matching docs/VERIFIED.md's "Claude CLI as an Omega model provider" recipe). `LearningStore`'s `failedTwice`/skip-list signals against real accumulated history (no rule has failed twice yet in any real run). No commit or push was made.

## 2026-12-19 · Prompt 04: job model, durable runs, Orchestrator

Only target: `Mansi2007275/software-discovery-tool`. Nothing was committed or pushed.

**Built**
- `pipeline/job.ts`: 10 states, 12 steps, an explicit transition table (illegal moves throw), `advanceTo` so a restarted step is harmless
- `pipeline/store.ts`: the night's jobs in `state/<run>/run.json`, written to a temp file and renamed, so a kill never leaves half a file
- `omega/durable.ts`: `runStep` runs each step in an Omega journaled epoch (`runOmegaDurableTaskEpoch` + `FileOmegaDurableTaskJournalStore`, one epoch per try of each step). A finished step is skipped on restart; a step killed mid-run is taken over (`takeOverStepIds`) and runs again, so it must check first whether its effect happened. Errors are rethrown unchanged, so a `UsageLimitError` stays one
- `orchestrator/`: `lock` (one process per night), `claims`, `plan` (one job per file), `budget` (saved in the run file, labelled estimate), `heartbeat`, `stop` (STOP file, SIGINT, SIGTERM, checked before every step), `breaker` (3 failures open it for 10 min), `timebox`, `pause` (usage limit: `PAUSE reason=usage_limit`, retry every 15 min, `UNPAUSE`, never skips and never counts an attempt), `orchestrator` (every decision logged as `ORCH` with a reason)
- `npm run night` and `npm run status`. Scout and the worker are **stubs**: Scout takes real SonarQube issues unscored; the worker only walks the steps and ends each job SKIPPED with `stub_agents_no_real_work`, never READY

**Real kill test** (`npm run night`, then SIGKILL during step 4 of 12, then restart):
`RESUME … job=AaKE7H8E3oUmtaqyOzQj step=guard (4/12) run=r-20261219 skippedDone=0`, then `STEP_SKIPPED` for claim, worktree and tirion_fix, and the job ran on from `guard` to the end. The lock left by the dead process was taken over (`afterCrash=true`).

**Differences from Prompt 04**
- Job states: no `PR_OPENED`; `CLAIMED`/`PR_DRAFT` as in the prompt. `TESTING` may go back to `FIXING` (Tirion retry with test output)
- The durable run is our own run file plus an Omega journal, not one Omega `DurableRun`: a durable run is one agent run and cannot hold a night of jobs (docs/VERIFIED.md, P4)
- No exactly-once: a step that was running at the kill runs again. The real Fixer must check before it pushes or opens a PR (decision 6)
- Added `--stub-limit`, `--stub-step-seconds`, `--exit-when-idle` to `night`; these are for the stubs only

**SonarQube issues:** crew repo: not analysed (nothing pushed since Prompt 03; CI still lacks the `SONAR_TOKEN` secret). Target: 30 open issues, none worked on.

**Fixed in this session:** `tests/fixtures/crash-child.ts` had a literal `\n`-escaped string instead of real newlines (left over from an earlier generation), which ESLint's parser rejected. Rewrote it as a normal multi-line object literal; no behaviour changed, confirmed against `SonarIssue`'s real shape in `src/integrations/sonar.ts`.

**Tests**
- `lint`, `typecheck`: pass
- `test:coverage`, run outside Tirion's own shell sandbox (its `sh.exe`/symlink block fails `git.test.ts` and `tirion.test.ts` inside it, exactly as docs/VERIFIED.md's Windows note describes; both pass cleanly run outside it): 317 tests in 28 files pass. Lines 95.96 %, statements 94.58 %, functions 94.77 %, branches 90.01 %. `src/index.ts` and `src/scripts/smoke-integrations.ts` are untested entrypoints (0 % each); every module under `src/pipeline`, `src/agents`, `src/orchestrator` (98.5 %+), `src/omega` and `src/logging` is at or near 100 %
- A test kills a real child process in the middle of a step and checks that finished steps are not repeated
- `npm run doctor` (latest run, this session): 14 pass, 2 warn, 1 fail, 1 skip. The fail is `tirion headless`: `Build Provider profile "claude-plan" is not defined in the admitted settings` — a local Tirion provider-profile configuration gap on this machine, unrelated to Prompt 04's code (an earlier run the same day, with a different local Tirion config, had shown 15 pass, 0 fail). Warnings: the repo is inside OneDrive (sync can lock worktree files) and GitHub can't list the fine-grained token's scopes (checked by hand that it has no Administration). All `software-discovery-tool` target checks pass (repo readable, base branch, token write, SonarQube, safety scan, checkout, install, tests, cleanup)

**Left behind:** the kill test's `state/` and `runs/2026-12-19/` folders are stub output, not a real night. Delete them before the real run (`runs/` is committed on purpose).

**Not verified:** a real usage-limit pause (tested with a fake clock and a fake error only), the breaker against a real outage, a Windows `SIGTERM` (Windows does not deliver it the way Linux does; `STOP` file and Ctrl+C are the reliable stops), and fixing the local `claude-plan` Tirion provider-profile gap (outside this task's scope). No commit or push was made this session.

## 2026-12-18 · Prompt 03: integrations

Only target: `Mansi2007275/software-discovery-tool`. The agent committed and pushed nothing, and opened no pull request.

**Built**
- `retry.ts`, `http.ts`: up to 3 retries with exponential backoff and jitter, on 429, 5xx, rate limits and lost connections. Honours `Retry-After`. `UsageLimitError` is never retried. Every attempt of a client call is logged through a callback; `call-log.ts` turns it into a run log event
- `sonar.ts`: issues (all pages), PR issues, gate, measures, rules, `isIssueFixed`. An unanalysed PR gives `undefined` or `NONE`, never a clean result
- `github.ts`: draft PRs, ready/draft, labels, check runs. Fixed to one repo, looks for an existing PR before creating one, has no merge function
- `git.ts`: bare base clone, safety scan before any checkout, worktrees, unsigned bot commits, push without force that first checks the remote
- `tirion.ts`: `tirionProfile` and `tirionModel` from config, only inside a worktree, supervised by Omega's `CommandSubagentRunner`, whole tree ended with `taskkill /T /F`
- `discord.ts`, `index.ts` (builds all clients), `npm run smoke`
- The doctor now uses the same Tirion client, safety scan and retries

**Differences from Prompt 03**
- `workspace/targets/<id>/base` and `wt/<key>` instead of `workspace/base` and `workspace/wt`, so that targets cannot mix
- Tirion gets no retry after a tool ran, because the worktree may be half changed
- On a PR, `isIssueFixed` answers `still_present` or `unknown`, never `fixed`: SonarQube Cloud cannot confirm it there
- `runClaude` and the doctor's own git commands have a timeout but no retry. Claude's retries belong with the Omega provider

**Found by the tests:** the Sonar client accepted a short last page as a complete list. Fixed.

**SonarQube issues**
- Crew repo: 0 open issues on `main` at `a4cbb3ef`. Gate `NONE`. The Prompt 03 code is not pushed, so it is **not analysed yet**
- CI on `a4cbb3ef` **failed**, only in the SonarQube scan step: it ran without a `SONAR_TOKEN` secret. Lint, typecheck and tests passed there
- Target: 30 open issues, none worked on

**Tests**
- `lint`, `typecheck`: pass
- `test:coverage`: 240 tests in 22 files pass. Lines 95.09 %, statements 93.58 %, functions 95.73 %, branches 90.48 %. One type assertion in a test was removed afterwards and that file passed again
- `npm run smoke` (real services): 30 issues read, rule and measures read, unknown PR gives gate `NONE`, real worktree created and removed
- `npm run doctor`: 15 pass, 2 warn, 0 fail, 1 skip

**Not verified:** a real push, PR, label or draft change on GitHub, SonarQube's analysis of a real PR, a real usage-limit error, and a Discord message. These are covered by local or mocked tests only.

## 2026-12-18 · Prompt 02: scaffold, config, logging, CLI, doctor

Built from `docs/plan-02.md`. Nothing was committed or pushed.

**Security decision:** three candidate repos were removed from the config, docs and plan after hidden code was found in them. The only target is `Mansi2007275/software-discovery-tool` (base `master`).

**Built**
- Tooling: TypeScript 6.0, ESLint, Prettier, Vitest with coverage, CI workflow, SonarQube settings, README, MIT license
- `src/config`: zod schemas and a loader that lists every problem at once and never repeats a value
- `src/errors.ts`: typed errors, including `UsageLimitError`
- `src/logging`: redaction, the `night.log` line format and crash-safe appends
- `src/integrations`: child processes with a whole-tree kill, allowlisted child environments, Claude CLI, usage-limit detection, HTTP
- `src/guards`: the hidden-code scan and the test baseline comparison
- `doctor`: real checks. `night`, `once`, `status`, `report`, `plug-test` and `live` say `not built yet` and exit 1

**Differences from the plan**
- Added `models.tirionProfile` (default `claude-plan`). Tirion had no model selected for Build, so `--build-base-model` alone failed with `no provider is configured`.
- The scan skips an extensionless file whose first byte is NUL. The target's `.DS_Store` (macOS Finder data) was a false positive.
- Extra files: `src/integrations/http.ts`, `src/guards/test-baseline.ts`, `src/doctor/run-check.ts`.
- HTTP requests have a timeout but no retries yet. The retrying clients are Prompt 03.

**SonarQube issues**
- Crew repo: not analysed. It has no commit and no remote, so no issue count or quality gate exists yet.
- Target: 30 open issues when last read on 2026-12-17. None were worked on in this prompt.

**Tests**
- `lint` and `typecheck`: pass
- `test:coverage`: 14 files pass. Lines 96.28 %, statements 93.95 %, functions 95.47 %, branches 89 %
- `npm run doctor`: 14 pass, 2 warn, 1 fail, 1 skip, exit code 1. The failure is `GITHUB_TOKEN`, which has no write access to the target

**Not verified:** CI on GitHub, a real usage-limit error, the 422 answer expected from a token that can write, and the Discord message (no webhook URL is set).

**Follow-up, same day:** after `GITHUB_TOKEN` was updated in `.env`, `npm run doctor` gave 15 pass, 2 warn, 0 fail, 1 skip, exit code 0. Both write probes returned the expected 422. No code changed. `lint`, `typecheck` and `test:coverage` (145 tests) had each passed on this code.

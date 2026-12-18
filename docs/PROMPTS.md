# DebtShift: build prompts for Tirion (step by step)

How to use this file

1. Put the build plan in the repo as `docs/PLAN.md` (export the DebtShift doc as Markdown).
2. Put this file in the repo as `docs/PROMPTS.md`.
3. Create `AGENTS.md` in the repo root with the text of **Prompt 00** below. Tirion and any other coding agent read it every session.
4. Open Tirion in the repo, run `/config vortex`, start screen recording.
5. Paste one prompt at a time. Do not start the next prompt until every **Done when** item of the current one is true. Commit after each prompt with the given message.
6. If Tirion gets stuck or something in `docs/VERIFIED.md` contradicts the plan, stop and fix the plan first.

Rule for the whole build: the app never uses sample, mock or demo data. Every number comes from a real SonarQube, GitHub, Tirion or Omega result. Mocks and fixtures are allowed only inside `tests/`.

Timeline: Prompts 01 to 07 by Dec 19 (one real issue becomes a green PR, crash recovery works). Prompts 08 to 09 on Dec 20, then the real overnight run. Prompts 10 to 13 on Dec 21 and 22.

---

## Prompt 00: project rules (save as AGENTS.md, do not paste as a task)

```markdown
# DebtShift project rules for coding agents

## What this project is
DebtShift is an autonomous overnight engineering crew. An Orchestrator supervises four Omega agents
(Scout, Fixer, Babysitter, Reporter). They take safe SonarQube issues from a target repo, have Tirion
fix them in isolated git worktrees, open draft pull requests, wait for the SonarQube quality gate and
GitHub checks on the latest head SHA, retry with Tirion when the gate fails, and leave an honest
morning report. Nothing is ever merged automatically. Full plan: docs/PLAN.md. Verified APIs: docs/VERIFIED.md.

## Hard rules
- Never invent an API. Omega, Tirion and SonarQube usage must match docs/VERIFIED.md. If something is
  missing, stop and say so instead of guessing.
- Never add sample, mock, placeholder or demo data to src/ or dashboard/src/. Mocks and fixtures live only in tests/.
- Never write code that merges a pull request, pushes to the base branch, or changes quality gate settings.
- Never pass GITHUB_TOKEN, SONAR_TOKEN or DISCORD_WEBHOOK_URL into the Tirion process environment.
- Never log or write secrets. Everything written to runs/ or sent to the dashboard goes through src/logging/redact.ts.
- Decisions that can cause harm (what to push, where, how many files, merge, retry limits, budgets) are plain
  deterministic TypeScript. An LLM may only recommend, summarise or raise a risk score, never lower one or bypass a guard.
- Every pipeline step must be idempotent: before any external side effect, check whether it already happened.

## Code style
- TypeScript strict, ES modules, Node 22.18+. No `any` unless commented with a reason.
- Small files with one responsibility. External calls only inside src/integrations/.
- Every external call has a timeout, 3 retries with exponential backoff and jitter, and a structured log line.
- Errors are typed (src/errors.ts) and carry a short reason that ends up in logs and reports.
- Tests with Vitest. Coverage at least 80 percent lines and branches on new code. Use msw for HTTP mocks.
- Keep the SonarQube quality gate green on every commit. Fix Sonar issues you introduce before finishing a task.

## Workflow for every task
1. Read docs/PLAN.md and docs/VERIFIED.md parts relevant to the task.
2. Write a short plan and list the files you will create or change. Wait for approval.
3. Build one module at a time with tests.
4. Run: npm run lint && npm run typecheck && npm run test:coverage. All must pass.
5. Summarise what changed, what was verified against real services, and what is still unverified.
```

---

## Prompt 01: verify the real APIs before writing app code

```text
Read AGENTS.md and docs/PLAN.md fully. In this task do NOT write application code. Your only job is to find out how Omega, Tirion and SonarQube really work so the rest of the build uses real APIs.

1. Omega
   - git clone https://github.com/future-agi/omega into ./.ref/omega and add .ref/ to .gitignore.
   - Read examples/cookbook/README.md and the full code of recipes 39 (checkpointed workflow), 40 (background job queue), 41 (nightly scheduled agent), 44 (crash-recovering governed process), 45 (triage desk with handoffs), 46 (planner solver verifier team) and 52 (supervise CLI subagents). Read docs/public-docs get-started and the durable runs docs.
   - npm install @future-agi/omega-core @future-agi/omega-sdk @future-agi/omega-memory (never install anything from the @omega scope). Read the exported types in node_modules.
   - Answer precisely, with the exact import path and signature for each:
     a. How to configure a model provider and define an agent with instructions and tools.
     b. How to define a team or crew and pass the output of one agent to another.
     c. How to start a durable run, checkpoint a step, store it on disk, and resume after SIGKILL.
     d. How a worker claims and resumes queued runs and what happens to an in-flight step after a crash.
     e. How to run an external CLI (like Tirion) as a supervised subagent with timeout, cancel and recover.
     f. How to schedule a nightly run.
     g. How memory is stored with FileMemoryStore and read back.
     h. Whether Omega reports token usage or cost per agent call, and how to read it.
2. Tirion
   - Run tirion --help and tirion --version. Record the exact flags for: headless prompt mode, choosing the model, auto-approving edits, setting the working directory, non-interactive exit codes, and machine-readable output if any.
   - Run one tiny real headless task in a throwaway folder and record the exact command, exit code, duration and where the summary appears in stdout.
   - Confirm how the Vortex SonarQube connection behaves in headless mode.
3. SonarQube Cloud
   - Using the real SONAR_TOKEN from .env, call: api/issues/search for the target project, api/qualitygates/project_status for the main branch, api/measures/component for code_smells bugs vulnerabilities sqale_index coverage, api/rules/show for one rule.
   - Find out whether pull request analysis is enabled on the target project and how a PR gets analysed (Automatic Analysis or CI). Find out whether api/issues/search with pullRequest returns only new issues, and how we can confirm that an existing main-branch issue is fixed on a PR (branch analysis, issue status on the PR, or a local rule check). Record the method that actually works.
4. Write docs/VERIFIED.md with sections: Omega (a to h with code snippets copied from real files and their paths), Tirion (exact command line and observed behaviour), SonarQube (endpoints that worked with sample response shapes, PR analysis setup, issue-verification method), Gaps (every place docs/PLAN.md assumes something that is not true, with the real alternative).

Done when: docs/VERIFIED.md exists, every answer cites a real file or a real command output, and nothing in it is guessed.
Commit: docs: verify Omega Tirion and SonarQube APIs
```

---

## Prompt 02: project scaffold, config, logging, CLI, doctor

```text
Read AGENTS.md, docs/PLAN.md (Folder structure, Config, Tech stack) and docs/VERIFIED.md. Plan first, wait for approval, then build.

Create the DebtShift crew project in this repo.

1. Tooling
   - package.json, "type": "module", engines node >=22.18.
   - Dependencies: the three @future-agi/omega packages, commander, zod, dotenv, execa, @octokit/rest, pino.
   - Dev: typescript, tsx, vitest, @vitest/coverage-v8, msw, eslint with typescript-eslint, prettier.
   - Scripts: build, typecheck, lint, format, test, test:coverage, night, once, status, report, doctor, plug-test, live, dashboard, dashboard:build.
   - tsconfig strict with noUncheckedIndexedAccess. Vitest config writes coverage/lcov.info and fails under 80 percent.
2. src/errors.ts: DebtShiftError base class with code and reason, plus ConfigError, ExternalServiceError (service, status), GuardBlockedError (rule), BudgetExceededError, StopRequestedError.
3. src/config.ts
   - Load .env with dotenv and debtshift.config.json. Validate with zod. Export a frozen Config object.
   - Config schema:
     target { owner, repo, baseBranch }
     sonar { organization, projectKey, baseUrl default https://sonarcloud.io }
     testCommand
     night { timeBoxHours, gapMinutes, stopNewJobsBeforeEndMinutes, refillEveryMinutes }
     limits { maxFilesChanged, maxChangedLines, maxRetries, tirionTimeoutMinutes, riskThreshold, gateWaitMinutes }
     budget { maxModelUsd, maxTirionMinutesTotal }
     heartbeatMinutes
     branchPrefix default "debtshift/"
     dashboardOrigin
   - Env schema: SONAR_TOKEN, GITHUB_TOKEN, OMEGA_MODEL, the model provider key named in VERIFIED.md, DISCORD_WEBHOOK_URL, DEBTSHIFT_DRY_RUN optional.
   - Invalid config throws ConfigError listing every bad field.
4. src/logging/redact.ts: removes every env secret value, any string that looks like a token (ghp_, github_pat_, sqp_, sk-, Discord webhook URLs) and absolute home paths. Pure function plus a deep redact for objects.
5. src/logging/logger.ts
   - createRunLogger(runDate): writes runs/<YYYY-MM-DD>/night.log lines in the format
     2026-12-20T23:02:10+05:30 INFO  fixer STEP job=AZ12 step=tirion_fix (3/10) rule=typescript:S1128
     and the same event as JSON in runs/<date>/events.jsonl.
   - Event shape: { ts, level, agent, event, runId, jobKey?, step?, stepIndex?, stepTotal?, data?, reason? }.
   - Every write passes through redact. Writes are appended and flushed so a SIGKILL loses at most one line.
6. src/index.ts with commander: night, once (--issue <key>, --scout-only), status, report (--date), doctor, plug-test (--at-step), live. Unbuilt commands print "not built yet" and exit 1.
7. doctor command (src/commands/doctor.ts) does REAL checks and prints a pass or fail table:
   config valid / SonarQube token valid and project exists / quality gate readable / GitHub token can read the target repo / GitHub token has no admin or delete scope / tirion binary runs with the headless command from VERIFIED.md / target repo clone works / target test command passes / Discord webhook returns 2xx with a test message only if --notify is passed / disk has at least 2 GB free.
8. Files: .env.example with every env var and a comment, debtshift.config.example.json, .gitignore (.env state/ workspace/ .ref/ coverage/ node_modules/ dist/), LICENSE (MIT, Mansi Yadav), README.md skeleton, sonar-project.properties pointing at coverage/lcov.info and excluding tests from duplication, .github/workflows/ci.yml running npm ci, lint, typecheck, test:coverage and the SonarQube Cloud scan action.

Tests: config (valid, each invalid field), redact (every token pattern, nested objects), logger line format.
Done when: npm run doctor shows all real checks passing against my real setup, CI is green on GitHub, and the SonarQube quality gate on main is green.
Commit: feat: scaffold crew with config logging cli and doctor
```

---

## Prompt 03: integrations

```text
Read AGENTS.md, docs/PLAN.md (Integrations) and docs/VERIFIED.md (SonarQube and Tirion). Plan first.

Build typed clients in src/integrations/. Shared helper src/integrations/http.ts: fetch with timeout, 3 retries, exponential backoff with jitter on 429 and 5xx, honours Retry-After, logs each attempt, throws ExternalServiceError.

1. sonar.ts
   - searchIssues({ statuses open, types, page through all pages }) returns SonarIssue[] with key, rule, severity, type, component, filePath, line, textRange, message, effortMinutes, tags.
   - issuesForPullRequest(prNumber)
   - qualityGateForPullRequest(prNumber) returns { status: OK | ERROR | NONE, conditions[], analysedSha if available }
   - measures(branch or pullRequest) for code_smells bugs vulnerabilities sqale_index coverage
   - ruleDetail(ruleKey) cached in memory for the run
   - isIssueFixed(issue, prNumber or branch) using the exact method from VERIFIED.md. Returns fixed | still_present | unknown. Never returns fixed without evidence.
2. github.ts (Octokit)
   - createDraftPullRequest, markReadyForReview, convertToDraft, addLabels, removeLabel, getPullRequest (head sha, state, merged, draft), findOpenPullRequestForBranch, listCheckRunsForSha, isMerged.
   - There is no merge function and a test asserts that no file in src/ calls a merge endpoint.
3. git.ts (execa, all commands with timeout)
   - ensureBaseClone() into workspace/base, fetch origin.
   - createWorktree(issueKey) at workspace/wt/<issueKey> on branch <branchPrefix><issueKey> from fresh origin/<baseBranch>. If the worktree or branch already exists, reuse it.
   - diffStat(worktree), diffText(worktree), changedFiles(worktree)
   - commit(worktree, message) with author debtshift-bot <debtshift-bot@users.noreply.github.com>
   - push(worktree): refuses if branch does not start with branchPrefix or equals baseBranch. Push uses a token from env through a credential helper, never written to disk.
   - headSha(worktree), remoteBranchSha(branch), removeWorktree(issueKey), resetWorktree(issueKey)
4. tirion.ts
   - runTirion({ worktree, prompt, timeoutMinutes }) using the exact command from VERIFIED.md.
   - Child env is built from an allowlist (PATH, HOME, the model provider key Tirion needs, Tirion config vars). GITHUB_TOKEN, SONAR_TOKEN and DISCORD_WEBHOOK_URL are never present.
   - On timeout kill the whole process tree. Returns { exitCode, summary, durationMs, timedOut }.
   - If VERIFIED.md says Omega should supervise CLI subagents (recipe 52), wrap this with that API.
5. discord.ts: postMessage(text) trims to 1900 characters and appends a link line.

Tests with msw and a fake git repo created in a temp dir: pagination, retries, Retry-After, timeout, push refusal rules, Tirion env never contains the three secrets, isIssueFixed returns unknown when evidence is missing.
Done when: tests pass with coverage, and a small script src/scripts/smoke-integrations.ts (run manually) lists real Sonar issues, reads the real gate and creates then removes a real worktree.
Commit: feat: add sonar github git tirion and discord integrations
```

---

## Prompt 04: job model, durable runs and the Orchestrator

```text
Read AGENTS.md, docs/PLAN.md (Agents, End-to-end flow, Crash-safe state and resume) and docs/VERIFIED.md (Omega durable runs). Plan first and show me which real Omega APIs you will use.

1. src/pipeline/job.ts
   type JobState = 'QUEUED' | 'NEEDS_HUMAN' | 'CLAIMED' | 'FIXING' | 'TESTING' | 'PR_DRAFT' | 'GATE_WAIT' | 'RETRYING' | 'READY_FOR_HUMAN' | 'SKIPPED'
   type StepName = 'claim' | 'worktree' | 'tirion_fix' | 'guard' | 'test' | 'verify_issue' | 'commit' | 'push' | 'open_draft_pr' | 'gate_wait' | 'retry_fix' | 'finalize'
   interface Job {
     key: string; issue: SonarIssue; risk: { score: number; reasons: string[] };
     state: JobState; attempts: number; branch?: string; worktree?: string;
     prNumber?: number; headSha?: string; testedSha?: string; gate?: { status: string; sha: string; checkedAt: string };
     issueVerified?: 'fixed' | 'still_present' | 'unknown';
     lastStep?: StepName; skipReason?: string; steps: { name: StepName; startedAt: string; endedAt?: string; result?: string }[];
   }
   An explicit transition table. Illegal transitions throw.
2. src/omega/durable.ts
   - One durable run per night with id r-<YYYYMMDD>. Store under state/ with the real Omega file store.
   - runStep(job, stepName, fn) checkpoints before and after the step through Omega. On restart, completed steps are skipped and the first incomplete step re-runs.
   - On start detect an unfinished run and resume. Log:
     RESUME run=<id> job=<key> from step=<name> (<n> of <m>) skipped_done=<count of finished jobs>
3. src/orchestrator/ (deterministic, no LLM decides here)
   - plan.ts: takes Scout's queue and makes the nightly plan.
   - claims.ts: atomic claim of one job at a time through the durable store. A claimed job that is not finished after restart is resumed, not claimed twice.
   - budget.ts: tracks estimated model USD (from Omega usage if VERIFIED.md says it exists, else from a conservative per-call estimate that is clearly labelled as an estimate) and total Tirion minutes. When a budget is hit: finish the current step, take no new jobs, log the reason.
   - heartbeat.ts: every heartbeatMinutes writes HEARTBEAT run=<id> state=<what is running> queue=<n> budget=<used/limit>.
   - stop.ts: if a file named STOP exists in the repo root, finish the current step, checkpoint and exit cleanly. SIGINT and SIGTERM do the same.
   - breaker.ts: circuit breaker per external service. 3 consecutive failures opens it for 10 minutes, jobs needing that service wait.
   - timebox.ts: stop taking new jobs stopNewJobsBeforeEndMinutes before the end. Gap of gapMinutes between jobs. Refill from Scout every refillEveryMinutes when the queue is empty.
   - Every decision is logged as an ORCH event with a reason, for example ORCH decision=skip_new_jobs reason=budget_tirion_minutes used=118 limit=120.
4. src/commands/night.ts and status.ts wire the Orchestrator. Agents are stubs in this prompt.

Tests: every legal and illegal transition, claim cannot happen twice, resume picks the right step, budget stop, STOP file, SIGTERM, breaker open and close, heartbeat timing with fake timers.
Done when: npm run night with stub agents runs, I kill it with kill -9, restart it, and the log shows a correct RESUME line.
Commit: feat: add job model durable runs and orchestrator
```

---

## Prompt 05: Scout agent

```text
Read AGENTS.md, docs/PLAN.md (Scout and risk table) and docs/VERIFIED.md (Omega agents). Plan first.

1. src/guards/risk.ts: scoreIssue(issue, context) returns { score, reasons[], verdict: 'queue' | 'needs_human' }.
   Signals: VULNERABILITY or SECURITY_HOTSPOT means needs_human always. BLOCKER or CRITICAL +30. effort over 30 min +20. no test file for the source file +20. exported or public symbol changes +15. rule failed twice before (from memory) +25. CODE_SMELL with effort 10 min or less -10. Score over riskThreshold means needs_human.
   Each reason is a plain sentence, for example "No test file covers src/utils/date.ts (+20)".
2. src/agents/scout.ts as a real Omega agent (APIs from VERIFIED.md).
   - Fetch all open issues for the target. Drop issues in the skip-list.
   - Score each one. For scores between threshold-10 and threshold ask the LLM one question through Omega: could fixing this change runtime behaviour, answer yes or no with one sentence. Yes adds +15 and the sentence as a reason. The LLM can never lower the score.
   - Group by file so no two jobs touch the same file in one night. Order: lowest risk first, then higher severity, then lower effort.
   - Output jobs in QUEUED or NEEDS_HUMAN with their reasons. Log one SCOUT event per issue.
3. src/memory/learning.ts with Omega memory (FileMemoryStore): records per rule how many PRs were READY, SKIPPED, merged by a human or closed by a human. Scout reads it for the "failed twice" signal and the skip-list.
4. npm run once -- --scout-only prints the real queue as a table: key, rule, file, score, verdict, top reason.

Tests for every risk signal, the LLM never lowering a score (mock the agent), grouping, ordering and skip-list.
Done when: the real queue for my real target repo looks sensible and every row has reasons.
Commit: feat: add scout agent with explainable risk scoring
```

---

## Prompt 06: Fixer agent and diff guard

```text
Read AGENTS.md, docs/PLAN.md (Fixer, Safety rules, Tirion prompt template) and docs/VERIFIED.md. Plan first.

1. src/guards/diff-guard.ts: checkDiff(diff, changedFiles, limits) returns { ok, violations[] }. Block:
   - added lines containing NOSONAR, eslint-disable, @ts-ignore, @ts-nocheck, @ts-expect-error without a reason, istanbul ignore, c8 ignore
   - deleted test files, or added .skip( .only( xit( xdescribe(
   - more than maxFilesChanged files or maxChangedLines changed lines
   - any change to .github/, CI files, package-lock.json, pnpm-lock.yaml, yarn.lock, .env*, sonar-project.properties, eslint or tsconfig files
   - changes to files other than the issue's file and its own test file
2. src/agents/fixer.ts, every step through runStep so it checkpoints and is idempotent:
   claim -> worktree -> tirion_fix -> guard -> test -> verify_issue -> commit -> push -> open_draft_pr
   - tirion_fix builds the prompt from the template in PLAN.md with real ruleDetail text, file path, line, message, limits and the test command.
   - guard: on violation reset the worktree, SKIP with reason guard:<rule>.
   - test: run testCommand in the worktree with a timeout. On failure give Tirion the last 150 lines of output once, re-run guard and tests. Still failing: SKIP with reason tests_failed. Save testedSha.
   - verify_issue: sonar.isIssueFixed or the local method from VERIFIED.md. Store fixed / still_present / unknown. still_present means one Tirion retry, then SKIP.
   - commit message: fix(sonar): <rule> in <file> [debtshift <issueKey>]
   - push: skip if remote branch sha equals local sha.
   - open_draft_pr: reuse an open PR for this branch if one exists. Always draft. Title: Fix <rule>: <short message>. Body sections: SonarQube issue (link), Why it is safe (risk reasons), What Tirion changed (summary), Tests (command and result), Issue verification (fixed / unknown with how), and the line "This PR was written by the DebtShift agent crew using Tirion. A human must review it before merge." Labels: debtshift.
3. Worktree is removed only after the job reaches a final state.

Tests: every diff guard rule, idempotent re-run of each step (simulate restart after push and after PR creation), PR body content, SKIP reasons.
Done when: npm run once -- --issue <a real issue key> creates a real draft PR on my target repo with a clean diff and a full body, and running the same command again creates no duplicate.
Commit: feat: add fixer agent and diff guard
```

---

## Prompt 07: Babysitter agent

```text
Read AGENTS.md, docs/PLAN.md (Babysitter) and docs/VERIFIED.md. Plan first.

src/agents/babysitter.ts, steps gate_wait -> retry_fix -> finalize, all through runStep.
1. gate_wait: poll every 60 seconds up to gateWaitMinutes. Read the PR head SHA from GitHub each time. Accept a SonarQube gate result and GitHub check runs only if they belong to the current head SHA. A result for an older SHA is ignored and logged as GATE stale_result.
2. Pass on the current SHA and verify_issue is not still_present: mark the PR ready for review, label debtshift:ready, state READY_FOR_HUMAN.
3. Fail: collect new PR issues from SonarQube and the failed check run output. Ask an Omega agent for a 3 line plain summary of what failed. Give Tirion that summary plus the raw issue list on the same worktree. Then guard, test, verify_issue, commit, push again. attempts + 1.
4. After maxRetries still failing: keep draft, label debtshift:failed, state SKIPPED with reason gate_failed:<condition names>.
5. Timeout waiting for analysis: SKIP with reason gate_timeout and keep the PR as draft.
6. Never merges and never edits quality gate settings.

Tests: stale SHA ignored, pass path, fail then pass on retry, max retries, timeout, idempotent finalize.
Done when: on the real target one real issue goes all the way from Sonar issue to a ready (non-draft) PR with a green gate on its latest SHA, and the log shows every step. Record this run on screen.
Commit: feat: add babysitter with sha-bound gate checks and tirion retries
```

---

## Prompt 08: Reporter, summary.json and honest metrics

```text
Read AGENTS.md and docs/PLAN.md (Logs and morning report, Web dashboard data contract). Plan first.

1. src/report/schema.ts: zod schema SummaryV1 written to runs/<date>/summary.json:
   { schemaVersion: 1, run: { id, target, startedAt, endedAt, unattendedMs, resumes: [{ at, jobKey, step, skippedDone }], heartbeats: number, stoppedBecause },
     kpis: { readyPrs, fixedOnRetry, skipped, needsHuman, guardBlocked },
     sonar: { before: Measures, after: Measures },
     debt: { proposedMinutes, actualMergedMinutes, mergedPrs },
     budget: { modelUsd, modelUsdIsEstimate, tirionMinutes, limits },
     agents: { [name]: { jobs, activeMs, llmCalls, modelUsd } },
     orchestrator: [{ at, decision, reason }],
     jobs: Job[] with steps and timestamps, prUrl, risk reasons, verify result, skipReason }
2. src/agents/reporter.ts
   - Takes Sonar measures at run start (stored in the durable run) and at run end.
   - proposedMinutes = sum of effortMinutes of jobs in READY_FOR_HUMAN. actualMergedMinutes = only PRs GitHub says are merged at report time. They are always shown separately and never added together.
   - Writes summary.json and morning-report.md. All numbers come from code. An Omega agent writes only a 2 to 3 line summary and one plain sentence per skip reason group.
   - morning-report.md sections: headline, Ready for you (links), Fixed on retry, Skipped and why, Needs a human, Crash and recovery, SonarQube (proposed vs actual), Budget used, What went wrong, What I will do differently tomorrow.
   - Discord: a short version with the top lines and the link to the report on GitHub.
3. npm run report -- --date <date> rebuilds from the stored run. npm run report -- --refresh-merged re-checks merged PRs and updates actualMergedMinutes.

Tests: schema round trip, debt split never mixes, report renders from a schema-valid fixture inside tests/, Discord length limit.
Done when: after a real short run the report and summary.json are correct against what I see on GitHub and SonarQube.
Commit: feat: add reporter with honest metrics and summary json
```

---

## Prompt 09: crash-safety proof and plug-test

```text
Read AGENTS.md and docs/PLAN.md (Crash-safe state and resume). Plan first.

1. tests/crash/ integration tests using a local bare git repo as the remote and msw for SonarQube and GitHub. Start the crew as a child process, wait for a log marker, send SIGKILL, restart, assert:
   - kill during tirion_fix: job resumes at tirion_fix with a clean worktree
   - kill right after push: no second commit, no second push
   - kill right after open_draft_pr: no second PR, the existing PR number is reused
   - kill during gate_wait: waiting resumes, attempts unchanged
   - finished jobs are never repeated and the RESUME line is correct
2. npm run plug-test -- --at-step tirion_fix runs the REAL crew against the real target with a 1 job limit, watches night.log for the step, sends SIGKILL, restarts, waits for completion and then checks GitHub: exactly one PR for that branch and one commit with the debtshift marker. Prints PASS or FAIL with evidence lines.
3. README section "Pull-the-plug in 60 seconds" with the exact commands a judge runs.

Done when: all crash tests pass and plug-test prints PASS on the real target. Record it.
Commit: test: prove crash recovery and add plug-test
```

**After Prompt 09: the real overnight run (Dec 20)**

Before 11 PM: npm run doctor, check budget limits, charger on, sleep disabled, Wi-Fi stable, `STOP` file absent. Start `npm run night`. Do not touch the laptop until morning. Commit `runs/<date>/` in the morning without editing it.

---

## Prompt 10: live server

```text
Read AGENTS.md and docs/PLAN.md (Web dashboard). Plan first.

src/server/live.ts started by npm run live, Node http only:
- GET /api/health
- GET /api/runs returns dates that have summary.json or an active run
- GET /api/runs/:date/summary returns redacted summary.json, or a live summary built from the durable run if the run is active
- GET /api/stream Server-Sent Events tailing the active events.jsonl, with event ids so the browser can reconnect with Last-Event-ID
- Read-only, binds to 127.0.0.1 by default, CORS only for dashboardOrigin, every payload passes deep redact.
Tests: each endpoint, reconnect from Last-Event-ID, redaction, 404s.
Commit: feat: add read-only live server with sse
```

---

## Prompt 11: dashboard foundation and design system

```text
Read AGENTS.md and docs/PLAN.md (Web dashboard: design, panels, what not to show). Plan first and show me the design tokens before building screens.

Create dashboard/ with Vite, React, TypeScript, Tailwind, shadcn/ui, Recharts, Framer Motion, lucide-react, react-diff-viewer-continued, TanStack Query.

Design direction. It must look hand-crafted by a product designer for engineers, like Linear, Vercel or Sentry. It must not look like an AI template.
- Forbidden: purple or blue gradients, glassmorphism, glowing blobs, emoji in UI, generic hero sections, stock illustrations, lorem ipsum, centered marketing layouts, random rounded-2xl cards everywhere.
- Fonts: Geist Sans for UI, Geist Mono for logs, SHAs, rule keys and file paths. font-variant-numeric: tabular-nums for every number.
- Layout: 4px spacing scale, 1px hairline borders, 8px radius, max one level of shadow, a dense but calm 12 column grid, left aligned text, clear section headers in small caps style labels.
- Theme Night to Dawn: while a run is active a deep ink navy background (#0B1020 range, not pure black), muted slate text, one warm amber accent. When the run is finished the page animates once (600 ms, reduced-motion respected) to a warm off-white dawn theme with the same accent. Both themes pass WCAG AA contrast.
- Tokens defined once in dashboard/src/styles/tokens.css and Tailwind config: agent colours (Orchestrator, Scout, Fixer, Babysitter, Reporter) and status colours (ready green, retry amber, skipped red, needs human slate). Never hard-code colours in components.
- Microcopy sounds like a teammate: "Good morning Mansi. 14 pull requests are ready for you." Relative times with the exact local time in a tooltip.
- Every view has a real empty state (explains how to run npm run night), a loading skeleton and an error state with a retry button.
- Keyboard: g h home, g r runs, j and k move in tables, enter opens, / focuses log search, ? shows shortcuts.
- Responsive: the morning view works well at 390px width.
- Accessibility: focus rings, aria labels on icon buttons, charts have text summaries.

Data layer:
- Live mode reads /api/runs, /api/runs/:date/summary and /api/stream.
- Static mode (npm run dashboard:build) copies real runs/*/summary.json into the build and reads them. There is NO sample data file anywhere in dashboard/src.
- Validate incoming data with the same zod schema as the crew (share it from a small packages or src/report/schema.ts import).

Build only the app shell, routing (Home, Runs, Run detail), tokens, theme switch logic, data layer and empty, loading and error states in this prompt.
Commit: feat: add dashboard foundation and design system
```

---

## Prompt 12: dashboard panels

```text
Read AGENTS.md and docs/PLAN.md (Web dashboard panel table and wireframe). Plan first, then build panel by panel with a component test each. Tests may use fixtures in dashboard/tests only, shaped by the real schema.

Home (latest run) top to bottom:
1. Top bar: run date, status pill (Running, Finished, Resumed n times, Stopped by budget or STOP), unattended duration like 7h 02m, target repo link.
2. KPI cards: PRs ready, fixed on retry, skipped, needs human, issues before to after, proposed debt hours (and actual merged debt hours if any, labelled clearly). Each card links to the filtered list.
3. Crew pipeline: Orchestrator on top, Scout Fixer Babysitter Reporter below. Each shows current job and step from SSE, a subtle pulse only while active, and an animated handoff when a job moves to the next agent.
4. Night timeline: x axis is real time from start to end. One bar per job coloured by final state, retry segments in amber, a red dashed line at each crash with a Resumed marker, tiny heartbeat ticks on the axis. Hover shows job, rule, file, duration. Click opens the job drawer.
5. Pull-the-plug proof card: crash time, resume time, job and step resumed, finished jobs skipped, duplicate PRs found (computed from real GitHub data in summary.json).
6. Orchestrator panel: decision feed with reasons, queue length, budget bars (model USD and Tirion minutes vs limits, estimate labelled), circuit breaker events, STOP or shutdown events.
7. Needs you (PR inbox): table with rule, file, risk score with a tooltip listing every risk reason, gate badge with the short SHA it applies to, attempts, verify result, PR link, View diff. Sort and filter. An "Open all ready PRs" button that only opens GitHub links in new tabs.
8. Job drawer: step checklist with timestamps and durations, Tirion summary, diff viewer, SonarQube issue link, verify result and how it was verified, gate history per SHA, skip reason if any.
9. SonarQube impact: before vs after bars for bugs, code smells, vulnerabilities and debt minutes. Proposed and actual merged debt shown as two separate numbers with an explanation tooltip.
10. What went wrong: skip reasons grouped with counts and one plain sentence each.
11. Live log terminal: Geist Mono, colour by level, filter by agent and level, search, pause autoscroll, copy line.
12. Safety panel: the hard rules and live counters: diff guard blocks, pushes refused, merges attempted (always 0).
13. Morning report preview: rendered morning-report.md, Copy for Discord button, download markdown.
Runs page: run history list with KPIs per night and an issues trend line.
Replay: on a finished run, a Replay button plays the real events.jsonl of that night in 60 seconds on the timeline and pipeline, with play, pause and speed controls.

Done when: the dashboard shows my real run with no console errors, works at 390px, passes axe accessibility checks in tests, and every number matches summary.json.
Commit: feat: add dashboard panels replay and morning view
```

---

## Prompt 13: final polish and submission readiness

```text
Read AGENTS.md and docs/PLAN.md (Demo video and submission). Do a final hardening pass.

1. README.md, written for a judge who has 5 minutes:
   - One line: DebtShift is an autonomous overnight engineering crew.
   - Architecture diagram (Mermaid) with Orchestrator, four agents, Tirion, SonarQube, GitHub, Omega durable store.
   - How Tirion and SonarQube are used, how Omega is used, how they work together (every change made by Tirion, nothing reaches a human until the SonarQube gate passes on the latest SHA).
   - Setup, doctor, night, status, report, plug-test, live, dashboard, with exact commands.
   - Pull-the-plug in 60 seconds.
   - Safety rules and what the crew never does.
   - Real results from the real run: numbers copied from summary.json with the date.
   - Honest limitations.
   - AI tools used besides Tirion, if any.
2. Verify: main branch CI green, coverage above the gate, SonarQube quality gate green on main, no secrets in git history (run gitleaks or trufflehog), runs/ only contains redacted logs, LICENSE present.
3. Run npm run doctor and a 20 minute real run. Fix anything that breaks. Write anything still weak into README limitations instead of hiding it.
Commit: docs: final readme and submission hardening
```

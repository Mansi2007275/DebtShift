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

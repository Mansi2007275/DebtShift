# Build log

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

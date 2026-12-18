# Build log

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

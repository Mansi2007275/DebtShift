# DebtShift website

The website is a multi-page React site in `website/`, plus a small local API server in `src/server/`. It runs in
one of two modes:

- **Live**: on the machine that runs the crew. The server reads `runs/` and `state/` and the GitHub API, and
  streams the newest `events.jsonl`. You can start and stop a night from the Live page.
- **Snapshot**: on GitHub Pages. The site reads JSON files that `website/scripts/snapshot.ts` wrote from `runs/`.
  Status, the log stream and start/stop are hidden.

The site only shows real data. A value that no run file recorded is shown as "not recorded".

## Run it

```sh
npm install                      # root: adds fastify and @fastify/static
npm --prefix website install     # the website's own dependencies
npm run website                  # builds website/dist, then serves site + API on http://127.0.0.1:4173
```

- `npm run website:serve` serves without building again.
- `npm run website:build` only builds `website/dist`.
- `npm --prefix website run dev` starts Vite on http://localhost:5173 with `/api` proxied to the server on 4173.
  Run `npm run website:serve` next to it. The config's `dashboardOrigin` (default `http://localhost:5173`) is the
  one extra origin that may start and stop a run.
- `DEBTSHIFT_WEBSITE_PORT` changes the port. The server always binds to 127.0.0.1 only.

## Pages

| Route     | Page           | What it shows                                                                                  |
| --------- | -------------- | ---------------------------------------------------------------------------------------------- |
| `/`       | Home           | Hero, the problem, the crew pipeline, latest results, safety rules, crash-resume, built with   |
| `/live`   | Live           | Status pill, current job, queue, last heartbeat, start/stop, pipeline, streaming log           |
| `/report` | Morning report | Run picker (`?run=YYYY-MM-DD`), headline stats, SonarQube table, heartbeat timeline, report.md |
| `/prs`    | Pull requests  | PR link, rule, SonarQube gate, Draft/Ready status, opened time; refreshes every 60 s           |
| `/safety` | Safety         | Skip reasons and guard rejections as bar charts with table views, honest limits               |

Home and Report compute their headline numbers with the same function (`website/src/lib/stats.ts`) from the same
`summary.json`: the newest run that has one (`latestWithSummary`).

## API

All endpoints answer only when the `Host` header is `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding guard).
Every JSON answer passes through `src/logging/redact.ts` with the real secret values. No token or `.env` value is
ever sent. No endpoint merges, pushes, changes SonarQube settings or edits config.

| Method | Path              | Answer                                                                                         |
| ------ | ----------------- | ---------------------------------------------------------------------------------------------- |
| GET    | `/api/health`     | `{ ok, mode, runsFound, latestRun, githubReachable, logFile }`                                 |
| GET    | `/api/runs`       | `{ runs: RunListItem[], latestWithSummary }`, newest first                                     |
| GET    | `/api/runs/:id`   | `RunDetail`: summary, morning report, heartbeat timeline, safety breakdown, resumes. 400 on a bad id, 404 if missing |
| GET    | `/api/prs`        | `{ source: "github" \| "local", reason, rows, fetchedAt }`. Falls back to run files if GitHub fails |
| GET    | `/api/status`     | `{ state: running \| idle \| stopped, runId, pid, startedByServer, currentJob, stage, queueSize, lastHeartbeatAt, lastEventAt, checkedAt }` |
| GET    | `/api/live`       | Server-Sent Events: `hello`, then `log` per line, `file` when a new night starts, `ping` every 10 s |
| GET    | `/api/session`    | `{ token }`: the per-page-load confirm token                                                   |
| POST   | `/api/run/start`  | Starts `npm run night` detached. 409 if a night holds `state/night.lock` with a live pid        |
| POST   | `/api/run/stop`   | Kills the process tree of the night this server started, by pid. 409 for any other night       |

Start and stop need both an allowed `Origin` and the `x-debtshift-token` header from `/api/session`. The API sends
no CORS headers, so another site cannot read a token.

The night is started with `GITHUB_TOKEN`, `SONAR_TOKEN` and `DISCORD_WEBHOOK_URL` removed from its environment; it
reads `.env` itself, as always. The server never stops a night it did not start (use the `STOP` file or its own
terminal for that).

Shapes are defined once in `src/server/lib/api-types.ts`; the website imports the same types.

### Where the data comes from

| Data                     | Source                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------- |
| Headline numbers         | `runs/<date>/summary.json`, validated with `src/report/schema.ts`                       |
| Morning report           | `runs/<date>/morning-report.md`                                                         |
| Heartbeats, resumes      | `HEARTBEAT`, `START`, `END`, `RESUME` events in `runs/<date>/events.jsonl` (that night's run id only) |
| Skip reasons             | Job `skipReason` in summary.json, or the last `SKIP` event per job without a summary   |
| Status                   | `state/night.lock` (pid alive?), newest `state/r-*/run.json`, last 256 KB of the newest events file |
| Pull requests            | GitHub `GET /repos/{owner}/{repo}/pulls` (first 100) joined with state and summary jobs |
| Gate                     | The job's `gate` in `state/r-*/run.json`, compared with the PR's head SHA; or `READY_FOR_HUMAN` in a summary |

## How live and snapshot mode connect

`website/src/lib/api.ts` is the only data layer. On load it calls `GET /api/health`.

- It answers with the health shape: **live**. `getRuns`, `getRun`, `getPrs`, `getStatus` call `/api/...`;
  `subscribeLive` opens an `EventSource` on `/api/live` and reconnects after 1, 2, 4, 8, then every 10 seconds;
  `startRun`/`stopRun` fetch the page token once and POST.
- It does not answer (GitHub Pages): **snapshot**. The same functions read `data/runs.json`, `data/runs/<id>.json`
  and `data/prs.json`. `getStatus` returns null, `subscribeLive` reports "unavailable", start and stop throw.

The header shows a **Live** or **Snapshot** badge. `website/scripts/snapshot.ts` writes the snapshot files with the
same server functions the API uses, so a snapshot shows the same numbers the live site showed.

Refresh: status every 10 s, pull requests every 60 s, Report and Safety when the run picker changes. After Start or
Stop the Live page polls `/api/status` every 1.5 s until the state changes (up to 90 s), then updates.

## GitHub Pages

`.github/workflows/pages.yml` runs on every push to `main`: installs both packages, runs the snapshot, builds with
`DEBTSHIFT_BASE=/<repo>/` and deploys `website/dist`. It needs `website/package-lock.json` committed (run
`npm --prefix website install` once) and Pages set to "GitHub Actions" in the repo settings.

## Check it

```sh
npm run website:check
```

Starts the server on port 4199 (`DEBTSHIFT_CHECK_PORT` to change it), calls every endpoint, checks each answer is
JSON with the expected fields, checks that a bad run id, a POST without a token and a foreign `Host` are refused,
waits up to 15 s for a live event or heartbeat, prints a PASS/FAIL table and stops the server. It never starts a
night. Exit code 1 if anything failed.

Unit tests: `tests/server/*.test.ts` (parsing, status, timeline, PRs, tail, CSRF, routes) and
`tests/website/*.test.ts` (formatting, stats, filters, backoff, geometry) run with the root `npm run test`.

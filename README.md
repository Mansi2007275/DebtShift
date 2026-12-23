# DebtShift

**Tech debt paid down while you sleep.**

[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=Mansi2007275_DebtShift&metric=alert_status)](https://sonarcloud.io/project/overview?id=Mansi2007275_DebtShift)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=Mansi2007275_DebtShift&metric=coverage)](https://sonarcloud.io/project/overview?id=Mansi2007275_DebtShift)

[Watch the demo](https://youtu.be/DyRDbjDtHxE) · [6.83 hour run log](runs/2026-12-22/night.log) · [Morning report](runs/2026-12-22/morning-report.md)

DebtShift is an overnight agent crew. It picks safe SonarQube issues and has Tirion fix each one in its own git worktree. It opens draft pull requests and waits for the SonarQube quality gate. In the morning you get an honest report. It never merges anything.

Built for the WeMakeDevs Night Shift hackathon (Sonar x Future AGI).

## For judges

- SonarQube finds each issue and Tirion writes each fix. A pull request is marked ready only after the quality gate passes.
- Omega saves every step. After a crash the crew resumes the same job at the same step.
- Try the plug test yourself: finish the setup in [Run it](#run-it), start `npm run night`, close the terminal in the middle of a job, then run `npm run night` again. Look for `RESUME` in `runs/<date>/night.log`. There is also `npm run plug-test -- --at-step <step>`, which does the kill and restart for you.
- Evidence: [6.83 hour run log](runs/2026-12-22/night.log) and [morning report](runs/2026-12-22/morning-report.md).

## The problem

Every codebase has small known issues that nobody has time to fix. They are easy to list and boring to do. A nightly crew can do the boring part as long as it is safe to leave alone and honest about what it did not finish.

## How it works

![How DebtShift works: SonarQube to Scout to Tirion to the guard and tests to a draft pull request. Babysitter checks the gate. A fail goes back to Tirion and a pass goes to a human.](docs/images/architecture.png)

| Agent | Job |
|---|---|
| Orchestrator | Deterministic code. Runs the queue and the timebox. |
| Scout | Reads SonarQube issues and scores the risk. Drops issues that already have an open PR. |
| Fixer | Runs Tirion on one issue in one worktree. A guard and the test suite check the result. |
| Babysitter | Waits for the SonarQube gate on the exact head commit. Sends failures back to Tirion up to 2 times. |
| Reporter | Writes the morning report and posts to Discord. |

## How each tool is used

- **Tirion** writes every fix the crew ships. It runs headless with workspace access only. It was also the main tool used to build this repo.
- **Omega** runs the agents. Durable runs and checkpoints let a killed night resume where it stopped. Omega is not exactly-once so every push and PR has its own idempotency check.
- **SonarQube Cloud** is the source of the work and the judge of the result. A PR is marked ready only after its gate passes.

## Real results

Target: [Mansi2007275/software-discovery-tool](https://github.com/Mansi2007275/software-discovery-tool) which is a fork of an Open Mainframe Project repo.

| Result | Value |
|---|---|
| Pull requests opened by the crew | 8 |
| Ready for review after a passed gate | 2 ([#7](https://github.com/Mansi2007275/software-discovery-tool/pull/7) and [#8](https://github.com/Mansi2007275/software-discovery-tool/pull/8)) |
| Merged by the crew | 0 by design |
| Longest unattended run | 6.83 hours on 22 to 23 Dec 2026 with a heartbeat every 5 minutes and no gaps |

Logs and reports for every night are in [`runs/`](runs/).

### A real pull request

Tirion wrote the fix in [#8](https://github.com/Mansi2007275/software-discovery-tool/pull/8). The checks passed so the crew marked it ready. A human still has to merge it.

![Pull request 8 with the debtshift:ready label and all checks passed](docs/images/pr-ready.png)

### Our own quality gate

SonarQube found 4 issues in this repo. Tirion fixed all 4.

![SonarQube Cloud shows quality gate passed with 0 issues and 83.8% coverage](docs/images/quality-gate.png)

### The morning report

It goes to Discord and it admits a bad night.

![Discord report that says ready 0 and skipped 12 and needs human 38](docs/images/morning-report.png)

### Pull-the-plug test

We killed the process in the middle of a job and started it again. It resumed from the checkpoint and opened one draft PR ([#2](https://github.com/Mansi2007275/software-discovery-tool/pull/2)) with no duplicate.

We did it again on 23 Dec. The log shows `afterCrash=true` and then `RESUME` at the same job and the same step. 40 finished jobs were skipped.

![Log lines that show the crash and the resume at the tirion_fix step](docs/images/crash-resume.png)

## Safety rules

- The crew never merges and never pushes to the base branch.
- Pull requests stay inside the fork. Nothing is opened upstream.
- Tirion never receives the GitHub token or the Sonar token or the Discord webhook.
- The guard rejects any edit outside the files allowed for that issue.
- Quality gate settings are never changed.
- Every target is scanned for hidden code before it is used.

## Run it

You need Node 22.18 or newer plus git and the Tirion CLI and the Claude Code CLI. On Windows turn on Developer Mode.

1. Install

   ```sh
   npm install
   ```

2. Create `.env` in the root with your own values

   ```sh
   SONAR_TOKEN=
   GITHUB_TOKEN=
   DISCORD_WEBHOOK_URL=
   ```

3. Set your target repo in `debtshift.config.json`

4. Start

   ```sh
   npm run doctor
   npm run night
   npm run report -- --date YYYY-MM-DD
   ```

## Local website

A small website shows the live run and the reports. It reads the same log files as the crew. The code is in the [`website`](website) folder.

| Home | Live run |
|---|---|
| ![Website home page](docs/images/website-home.png) | ![Live page that shows Tirion at step 3 of 12](docs/images/website-live.png) |

![Heartbeat timeline with a longest continuous span of 6 hours 50 minutes](docs/images/website-timeline.png)

```sh
npm install
npm --prefix website install
npm run website
```

Then open http://127.0.0.1:4173

## Honest limits

- It works on one target repo at a time.
- The 6.83 hour run produced no ready pull request. Both ready ones came from earlier runs.
- The website is new and has had less real use than the crew.
- The automated crash recovery tests are flaky on CI. Two of the four time out there, even though the real crash and resume worked in the 23 Dec log.
- It only takes small low-risk issues. Dependency updates are switched off.
- Once the safe issues run out the crew sits idle until the timebox ends. A large part of the 6.83 hour run was idle time with regular checks for new work.
- Earlier nights had gaps because the laptop went to sleep. Those logs are kept as they are.
- PRs #1 to #6 were opened before SonarQube analysis was set up on pull requests. That is why the crew did not mark them ready.
- The guard can reject a good fix when the crew's own test report file is left in the worktree. This is a known bug.
- The `tirionMinutes` counter in the log always shows 0. This is a known bug. Real Tirion durations are in each CALL line.
- The target repo has 1 known failing test. The crew treats it as the baseline.
- We disabled the "Frontend Security Audit" workflow in the fork. It was already failing on master before this project.

## AI tools used

- **Tirion**: main build tool and the crew's fixer
- **Claude Code**: review and debugging. Its CLI also serves as the model provider for the Omega agents
- **GitHub Copilot**: listed as co-author on 10 early commits
- **Claude**: planning and prompts and the first draft of this README, demo video editing and drafts of the submission text

## License

See [LICENSE](LICENSE).

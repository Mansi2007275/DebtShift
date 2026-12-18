# DebtShift: complete build plan

Dec 17, 2026 · @Mansi yadav

## Overview

DebtShift ek Omega agent crew hai jo raat bhar SonarQube ke safe issues ko Tirion se fix karwata hai, har fix ka PR kholta hai, aur PR ka quality gate fail ho toh khud fix karke dubara push karta hai. Subah tujhe sirf green PRs approve karne hote hain. Crew kabhi kuch merge nahi karta.

**Tagline:** Your tech debt gets paid off while you sleep, and no PR is left broken.

**Kya combine kiya hai:**

- Idea 1, Tech debt night crew: SonarQube issues padhna aur Tirion se fix karwana
- Idea 7, Pull request babysitter: PR ka check fail ho toh Tirion se fix karke dubara push karna
- Idea 2, Dependency night watch (stretch, sirf agar 21 Dec tak core ready ho): outdated ya vulnerable packages ko same pipeline se update karna

**Target prize:** Best use of both tools ($1,500), aur saath mein Best Morning Report bonus (AirPods).

| Judging criterion | Points | DebtShift ka jawab |
| --- | --- | --- |
| Tirion + SonarQube use | 25 | Har fix Tirion karta hai. SonarQube issues hi input hain aur SonarQube gate hi exit hai. Crew repo ka apna gate bhi green hai. |
| Omega use | 25 | 4 agents ke clear roles aur handoffs. Har step durable checkpoint hota hai, restart pe koi finished kaam repeat nahi hota. 7 ghante ka run aur readable log. |
| Dono tools saath | 20 | Best tier: har code change Tirion se banta hai aur SonarQube pass kiye bina PR human ke paas nahi jata. |
| Real team chhodegi? | 20 | Risk score se sirf safe issues, diff guard (NOSONAR ya test delete karke cheat nahi), aur human approval ke bina merge nahi. |
| Demo | 10 | Ek issue ka poora loop, gate fail se retry, aur pull-the-plug, sab 3 minute mein. |

## How a user uses DebtShift

User ka kaam sirf 3 jagah hai: ek baar setup, raat ko start, aur subah approve. Beech ka sab crew karta hai.

**1. Ek baar setup (10 minute)**

1. Crew repo clone karo, `npm install` chalao.
2. Target repo ko SonarQube Cloud pe import karo aur uska project key note karo.
3. `.env.example` ko `.env` mein copy karke tokens bharo: SonarQube token, GitHub token (sirf target repo ka access), model key, Discord webhook.
4. `debtshift.config.json` mein target repo, branch, test command aur limits set karo.
5. `npm run doctor` chalao. Ye check karta hai ki Sonar, GitHub, Tirion aur tests sab kaam kar rahe hain.

**2. Raat ko (1 command)**

1. `npm run night` chalao. Crew 7 ghante ke time box mein chalega.
2. Optional: cron ya Omega schedule se ye roz raat 11 baje khud chale (Omega recipe 41 jaisa).
3. Laptop ko sleep se bachao aur so jao.

**3. Subah (5 minute)**

1. Discord pe morning report padho: kitne fix hue, kitne skip, kya fail hua, aur kya tumhe chahiye.
2. Report ke links se har PR kholo. Har PR mein Sonar issue link, Tirion ka summary, test result aur gate status hota hai.
3. Sahi lage toh merge karo, galat lage toh close karo. Close kiya hua issue crew agli raat dobara nahi uthata.
4. `runs/<date>/` mein poora log aur report rehta hai.

**4. Crash ho jaye toh**

Kuch karna nahi hai. Bas `npm run night` dobara chalao. Crew saved state padhke usi job ke usi step se aage chalta hai, aur log mein likhta hai ki kahan se resume hua.

**Baaki commands**

| Command | Kaam |
| --- | --- |
| `npm run night` | Poora night run, 7 ghante ka time box |
| `npm run once -- --issue <key>` | Sirf ek issue pe pura loop (testing aur demo ke liye) |
| `npm run status` | Abhi kaun sa job kis step pe hai |
| `npm run report` | Morning report abhi bana ke bhejo |
| `npm run doctor` | Setup check |

## Architecture

DebtShift do repos pe kaam karta hai: crew repo (tera submission) aur target repo (jiska tech debt fix hota hai). Crew repo ek TypeScript Node app hai jisme Omega agents chalte hain, aur wo target repo ki local clone mein Tirion chalake PR kholta hai.

*Diagram: Every fix passes through Tirion and the SonarQube gate before you see it (DebtShift architecture · 4 agents, 4 external services, 1 durable store)*

Upar bahar ki services hain aur neeche Omega crew. Kaam left se right chalta hai, aur har step ka checkpoint neeche wale durable store mein save hota hai.

**Do repos**

| Repo | Kya hai | SonarQube |
| --- | --- | --- |
| Crew repo (`debtshift`) | Tera project. Isi ka link, README, run log aur demo submit hoga. | Apna SonarQube Cloud project. Main branch pe gate pass hona zaroori hai. |
| Target repo (`<target>-fork`) | Koi purana JS/TS repo jisme 50+ Sonar issues aur chalne wale tests hon. Crew isi pe PR kholta hai. | Alag SonarQube Cloud project. Issues yahin se aate hain, aur har PR ka gate yahin check hota hai. |

**Components**

| Component | Kaam | Kaise bana |
| --- | --- | --- |
| CLI (`src/index.ts`) | `night`, `once`, `status`, `report`, `doctor` commands | Node + commander |
| Omega app | Agents, crew aur model provider setup | `createOmega`, `agent`, `defineCrew` |
| Durable runner | Har job ke steps checkpoint karna aur crash ke baad resume | `DurableRunController`, `FileDurableRunStore`, `DurableRunWorker` |
| Scout agent | Sonar issues laana, risk score dena, queue banana | Code + LLM judgement |
| Fixer agent | Tirion se fix, tests, commit, push, PR | `tirion --prompt` as CLI worker (recipe 52) |
| Babysitter agent | PR ka gate aur checks dekhna, fail pe Tirion retry | Code + LLM failure summary |
| Reporter agent | Morning report aur metrics | Code + LLM summary |
| Guards | Risk score, diff guard, repo allowlist | Plain TypeScript, poori tarah unit tested |
| Integrations | SonarQube API, GitHub API, git, Tirion, Discord | `fetch`, Octokit, `execa` |
| Logger | Timestamped `night.log` + `events.jsonl` in `runs/` | pino ya chhota custom logger, secrets redact |

**Tech stack:** Node.js 22.18+, TypeScript, Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`), Octokit, execa, zod (config), vitest + coverage (lcov), GitHub Actions + SonarQube scan, Discord webhook.

**LLM kahan aur code kahan:** jo kaam galat hone pe nuksaan kare (merge, push kahan, kitni files) wo plain code hai. LLM sirf judgement ke liye hai: issue fix karne layak hai ya nahi, gate kyun fail hua, aur report kaise likhe. Isse judges ko trust dikhta hai aur model ka kharcha bhi kam rehta hai.

## Tech stack

Poora project TypeScript mein hai: crew backend Node.js pe aur dashboard React pe. Dono ek hi repo mein hain, toh ek hi SonarQube project aur ek hi quality gate rahega.

**Crew (backend)**

| Layer | Tool | Kyun |
| --- | --- | --- |
| Runtime | Node.js 22.18+, TypeScript 5 | Omega ki minimum requirement 22.18 hai |
| Agent framework | `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`, Omega CLI | Agents, crew, durable runs, schedule, memory. Hackathon ka required tool |
| Coding agent | Tirion (CLI `tirion --prompt`) + Vortex se SonarQube connection | Har fix yahi likhta hai. Hackathon ka required tool |
| LLM | `OMEGA_MODEL` (`vendor:model`). Agents ke liye sasta aur fast model, Tirion ke liye achha coding model | Kharcha kam aur fix quality high |
| CLI | `commander` | `night`, `once`, `status`, `report`, `doctor`, `demo:plug` |
| Config | `zod` + `dotenv` | Galat config pe run shuru hi na ho |
| Shell + git | `execa` | Tirion, git aur test command chalana, timeout ke saath |
| GitHub | `@octokit/rest` | PR, labels, draft, check runs |
| SonarQube | Native `fetch` | 4 endpoints hi chahiye, library ki zaroorat nahi |
| Logging | `pino` (ya chhota custom logger) | JSON lines + readable `night.log` |
| Live events | Node `http` + Server-Sent Events (SSE) | Dashboard ko live job updates bhejna |
| Notifications | Discord webhook | Morning report |

**Dashboard (frontend)**

| Layer | Tool | Kyun |
| --- | --- | --- |
| Framework | Vite + React + TypeScript | Fast build, static site ban jati hai |
| Styling | Tailwind CSS + shadcn/ui | Saaf aur professional UI jaldi |
| Charts | Recharts | Before/after bars, timeline, trend lines |
| Animation | Framer Motion | Agent handoff, live pulses, night to dawn transition |
| Icons | lucide-react | Agents aur status ke icons |
| Code diff | `react-diff-viewer-continued` | PR ka diff dashboard mein hi dikhe |
| Hosting | Vercel ya GitHub Pages | Free, judges ke liye ek public link |

**Quality aur CI**

| Tool | Kaam |
| --- | --- |
| Vitest + `@vitest/coverage-v8` (lcov) | Unit tests aur coverage, SonarQube ko report jati hai |
| `msw` ya `nock` | Sonar, GitHub, Discord APIs ko tests mein mock karna |
| ESLint + Prettier | Code style, Sonar issues kam |
| GitHub Actions | Har push pe tests, coverage aur SonarQube scan |
| SonarQube Cloud + `sonarqube-scan-action` | Crew repo ka quality gate (main branch pe green rakhna) |

**Data contract:** Reporter har raat `runs/<date>/summary.json` likhta hai (KPIs, jobs, steps, crash/resume, before/after metrics). Dashboard sirf isi file aur `events.jsonl` se banta hai. Isliye dashboard ko koi secret ya API key nahi chahiye, aur ise publicly deploy kar sakte ho.

## Agents

Crew mein 4 agents hain aur kaam ek line mein aage badhta hai: Scout queue banata hai, Fixer PR kholta hai, Babysitter PR ko green karta hai ya skip karta hai, aur Reporter subah sab batata hai. Har handoff ek job record hota hai jo durable store mein save hota hai.

### Scout

- **Input:** SonarQube issues (open, unresolved) aur `skip-list` (pehle skip ya human ne close kiye issues).
- **Kaam:**
  1. `api/issues/search` se issues laana.
  2. Har issue ka risk score nikalna (neeche table).
  3. Score 40 se upar wale issues `needs-human` list mein daalna, fix nahi karna.
  4. Bache hue issues ko file ke hisaab se group karna, taaki ek file ke 2 issues alag PR mein conflict na karein.
  5. Queue ko low risk se high risk order mein save karna.
- **LLM ka use:** borderline issues (score 30 se 40) pe ek chhota LLM check: kya ye fix behaviour badal sakta hai?
- **Output:** `job` records, har ek `QUEUED` state mein.
- **Refill:** queue khaali ho aur time bacha ho toh har 20 minute mein naye issues dobara check karta hai.

| Risk signal | Points |
| --- | --- |
| Type VULNERABILITY ya security hotspot | turant skip (needs human) |
| Severity BLOCKER ya CRITICAL | +30 |
| Sonar effort 30 min se zyada | +20 |
| File ka koi test nahi | +20 |
| Public API ya exported function badlega | +15 |
| Rule pehle 2 baar fail ho chuka hai | +25 |
| Type CODE\_SMELL aur effort 10 min ya kam | -10 |

### Fixer

- **Input:** ek `QUEUED` job.
- **Kaam:**
  1. Target clone ko latest main pe reset karna.
  2. Branch banana: `debtshift/<issue-key>`.
  3. `tirion --prompt` chalana, prompt mein issue ka rule, file, line, message aur limits.
  4. Diff guard chalana (Safety section dekho). Fail hua toh changes hatao aur job skip.
  5. Test command chalana. Fail hua toh Tirion ko ek baar test output ke saath dobara bolna.
  6. Commit, push, aur PR kholna. PR body mein Sonar issue link, Tirion ka summary aur test result.
- **Output:** job state `PR_OPENED`, PR number save.
- **Limit:** ek waqt pe sirf ek Tirion process, taaki laptop aur model limit dono bache.

### Babysitter

- **Input:** `PR_OPENED` job.
- **Kaam:**
  1. SonarQube PR analysis aur GitHub checks ka wait (poll har 60 second, max 20 minute).
  2. Gate PASSED aur checks green: label `debtshift:ready`, job `READY_FOR_HUMAN`.
  3. Gate FAILED: Sonar se PR ke naye issues laana, LLM se chhota failure summary banana, aur Tirion ko usi branch pe fix karne bolna. Phir diff guard, tests aur push.
  4. 2 retries ke baad bhi fail: PR draft mein convert, label `debtshift:failed`, job `SKIPPED` with reason.
- **Output:** final state `READY_FOR_HUMAN` ya `SKIPPED`.
- **Kabhi nahi:** merge karna, main pe push karna, gate settings chhona.

### Reporter

- **Input:** saare jobs, `events.jsonl`, aur Sonar measures (run se pehle aur baad).
- **Kaam:** morning report banana (markdown + Discord), metrics nikalna (issues before/after, technical debt minutes), aur crashes ya resumes ki list.
- **LLM ka use:** sirf summary ke 2 to 3 lines aur har skip ka plain reason. Numbers hamesha code se aate hain, LLM se nahi.
- **Output:** `runs/<date>/morning-report.md` aur Discord message.

### Handoffs ka contract

Har job ek record hai jisme ye fields hain: `issueKey`, `rule`, `file`, `risk`, `state`, `attempts`, `branch`, `prNumber`, `headSha`, `lastStep`, `skipReason`, `timestamps`. Agents ek doosre ko seedha call nahi karte. Har agent bas apni state wale jobs uthata hai aur unhe agli state mein daal deta hai. Isse crash ke baad kaun kya kar raha tha, ye kabhi confuse nahi hota.

## End-to-end flow

Har Sonar issue ek job banta hai aur fixed states se guzarta hai. Ek job ka poora loop lagbhag 10 se 20 minute leta hai, toh 7 ghante mein 20 se 35 jobs aaram se ho jaate hain.

*Diagram: Nothing reaches you until the SonarQube gate passes (one job's lifecycle · Scout to Fixer to Babysitter)*

Gate fail hone pe Tirion usi branch pe retry karta hai aur guard aur tests dobara chalte hain. 2 retries ke baad bhi fail ho toh job skip hota hai. Guard ya tests fail hon tab bhi job skip hota hai, aur reason report mein jata hai.

**Job states**

| State | Kaun set karta hai | Matlab |
| --- | --- | --- |
| `QUEUED` | Scout | Safe issue, fix ke liye ready |
| `NEEDS_HUMAN` | Scout | Risky issue, crew isko chhuega nahi, report mein jayega |
| `FIXING` | Fixer | Branch bani, Tirion chal raha hai |
| `TESTING` | Fixer | Diff guard pass, tests chal rahe hain |
| `PR_OPENED` | Fixer | Push hua, PR khula |
| `GATE_WAIT` | Babysitter | Sonar PR analysis aur checks ka wait |
| `RETRYING` | Babysitter | Gate fail, Tirion retry (max 2) |
| `READY_FOR_HUMAN` | Babysitter | Gate pass, tests pass, approve karne ke liye ready |
| `SKIPPED` | Koi bhi | Guard ya tests ya gate fail, reason saved |

**Ek raat ka timeline (example)**

1. 23:00: `npm run night` start, run id bana, Sonar measures ka before snapshot.
2. 23:02: Scout 84 issues laata hai: 36 `QUEUED`, 9 `NEEDS_HUMAN`, baaki low value ya duplicate.
3. 23:05 se 05:45: Fixer aur Babysitter ek ke baad ek jobs chalate hain. Har job ke beech 5 se 15 minute ka gap (config), taaki Sonar API aur model limit safe rahe.
4. Koi bhi time: crash. Restart pe resume, log mein `RESUME` line.
5. 05:45: naye jobs lena band. Jo PR `GATE_WAIT` mein hain unka wait.
6. 06:00: time box khatam. Reporter after snapshot leta hai aur report bhejta hai.

**Pipeline kabhi ruk na jaye, uske rules**

- Har external call (Sonar, GitHub, Tirion) ka timeout aur 3 retries with backoff.
- Ek job fail ho toh sirf wo job skip hota hai, poora run nahi rukta.
- Tirion 12 minute se zyada chale toh kill, job skip with reason `tirion_timeout`.
- Agents tujhse kabhi sawaal nahi poochte. Kuch unclear ho toh skip karke report mein likhte hain. Isse 6 ghante ka run unattended rehta hai.

## Crash-safe state and resume

Resume do layer pe hota hai: Omega ka durable store batata hai ki kaun sa step complete hua, aur har step khud check karta hai ki uska kaam bahar (git, GitHub) pehle ho chuka hai ya nahi. Dono milke guarantee dete hain ki crash ke baad koi finished kaam repeat nahi hoga.

**Layer 1: Omega durable run**

- Poori raat ek durable run hai, aur har job uske andar steps ki list hai.
- `DurableRunController` + `FileDurableRunStore` har step ke baad checkpoint disk pe likhte hain (`state/` folder, gitignored).
- Restart pe `DurableRunWorker` unfinished run uthata hai aur last checkpoint ke baad wale step se chalta hai.
- Reference: Omega cookbook recipe 39 (checkpointed workflow, SIGKILL ke baad resume) aur 44 (crash-recovering process). Exact API in recipes se copy karna.

**Layer 2: har step idempotent**

| Step id | Kaam | Restart pe pehle kya check |
| --- | --- | --- |
| `claim` | Job ko `FIXING` mein daalna | State pehle se aage hai toh skip |
| `branch` | `debtshift/<key>` branch banana | Remote pe branch hai toh usi pe checkout |
| `tirion_fix` | Tirion se fix | Branch pe `debtshift` commit hai toh skip. Working tree gande hain toh reset aur dobara Tirion |
| `guard` | Diff guard | Hamesha dobara chalao, sasta hai |
| `test` | Tests | Result `headSha` ke saath save hai aur sha same hai toh skip |
| `push` | Push | Remote sha local sha ke barabar hai toh skip |
| `open_pr` | PR kholna | Is branch ka open PR hai toh uska number le lo |
| `gate_wait` | Gate ka wait | Bas dobara poll karo, koi side effect nahi |
| `retry_fix` | Tirion retry | `attempts` counter saved hai, 2 ke baad skip |
| `finalize` | Label aur final state | Label pehle se hai toh skip |

**Rule:** jo step bahar kuch badalta hai (push, PR, label), uska result turant job record mein save hota hai, aur step dobara chale toh pehle bahar check karta hai. Isse beech mein crash ho toh bhi duplicate PR ya duplicate commit nahi banta.

**Pull-the-plug test (demo aur judges ke liye)**

1. `npm run night` chalao aur kuch jobs complete hone do.
2. Jab log mein `tirion_fix` chal raha ho, terminal band karo ya `kill -9` karo.
3. `npm run night` dobara chalao.
4. Log mein dikhna chahiye: `RESUME run=<id> job=<key> from step tirion_fix (step 3 of 10). 7 finished jobs skipped.`
5. GitHub pe check karo: koi duplicate PR ya commit nahi.

README mein ek section rakho: **Pull-the-plug in 60 seconds**, jisme `npm run demo:plug` ho. Ye ek chhota run start karta hai, 40 second baad khud SIGKILL karta hai, phir restart karke resume dikhata hai. Judges top finalists pe ye test khud chalayenge, toh unke liye ye ek command ka kaam hona chahiye.

## Integrations

Chaar bahar ki cheezein hain: SonarQube Cloud API, Tirion CLI, GitHub, aur Omega. Har ek ka apna chhota client file hai `src/integrations/` mein, taaki tests mein inhe mock kiya ja sake.

**SonarQube Cloud API** (`src/integrations/sonar.ts`, base `https://sonarcloud.io`, header `Authorization: Bearer <SONAR_TOKEN>`)

| Kaam | Endpoint |
| --- | --- |
| Open issues laana | `GET /api/issues/search?componentKeys=<key>&organization=<org>&resolved=false&ps=100` |
| Ek PR ke naye issues | same endpoint + `&pullRequest=<prNumber>` |
| PR ka gate status | `GET /api/qualitygates/project_status?projectKey=<key>&pullRequest=<prNumber>` |
| Before/after metrics | `GET /api/measures/component?component=<key>&metricKeys=code_smells,bugs,sqale_index,coverage` |
| Rule ki detail (Tirion prompt ke liye) | `GET /api/rules/show?key=<ruleKey>&organization=<org>` |

Note: PR pe Sonar analysis tabhi chalega jab target repo mein PR analysis on ho (Automatic Analysis ya GitHub Action se). Isse pehle din hi test karna.

**Tirion CLI** (`src/integrations/tirion.ts`)

- Headless mode: `tirion --prompt "<prompt>"`, target clone ke folder ke andar chalana. Exact flags `tirion --help` se confirm karna (model select, auto-approve, output format).
- Tirion mein `/config vortex` se SonarQube connect rakho, taaki wo apne likhe code ko khud check kare.
- Omega side pe ise CLI worker ki tarah chalana: recipe 52 (`CommandSubagentRunner`, `SubagentSupervisor`) jo run, cancel, replay aur recover handle karta hai.
- Fix prompt ka template:

```text
Fix exactly one SonarQube issue in this repo.
Rule: <ruleKey> <ruleName>
File: <path> line <line>
Message: <message>
Rule guidance: <short rule description>
Limits: change only <path> unless a test file needs an update. Max 60 changed lines.
Do not add NOSONAR or eslint-disable comments. Do not delete or skip tests.
After the fix run: <testCommand>. Keep SonarQube checks passing.
End with a 2 line summary of what you changed and why.
```

**GitHub** (`src/integrations/github.ts` aur `git.ts`)

- Git kaam local clone mein `execa` se: fetch, reset, branch, commit, push.
- API kaam Octokit se: PR kholna, label lagana, draft banana, check runs padhna (`GET /repos/{owner}/{repo}/commits/{sha}/check-runs`).
- Token fine-grained ho aur sirf target repo pe Contents aur Pull requests ka write access ho. Merge permission dene ki zaroorat hi nahi.
- Commits ka author `debtshift-bot`, aur message: `fix(sonar): <ruleKey> in <file> [debtshift <issueKey>]`.

**Omega** (`src/omega/`)

| Cheez | Kaam | Reference |
| --- | --- | --- |
| `createOmega`, `agent` | Model provider aur 4 agents define karna | README quickstart |
| `defineCrew`, `context` | Agents ko crew mein jodna aur output aage dena | README teams section |
| `DurableRunController`, `FileDurableRunStore`, `DurableRunWorker` | Checkpoint aur resume | Recipe 39, 44 |
| `CommandSubagentRunner`, `SubagentSupervisor` | Tirion ko worker ki tarah chalana | Recipe 52 |
| `omega durable-task due-run`, `omega worker` | Nightly schedule | Recipe 41 |
| `FileMemoryStore` (omega-memory) | Yaad rakhna kaun se rules baar baar fail hote hain | README |

Omega ke exact function signatures yahan guess hain. Coding se pehle recipes 39, 41 aur 52 ka code padh ke match karna.

**Discord** (`src/integrations/discord.ts`): webhook URL pe ek POST. Message 2000 characters se chhota rakhna, baaki report ka link.

## Folder structure

Har kaam ki ek fixed jagah hai. Agents sirf decide karte hain, aur bahar ke saare calls `integrations/` se hote hain, taaki tests mein sab mock ho sake aur coverage aaram se 80% ke upar rahe.

```text
debtshift/
  src/
    index.ts                 CLI: night, once, status, report, doctor, demo:plug
    config.ts                debtshift.config.json + .env load aur zod validation
    omega/
      app.ts                 createOmega, model provider, 4 agents ki definition
      crew.ts                defineCrew aur handoffs
      durable.ts             DurableRunController, FileDurableRunStore, worker setup
      schedule.ts            nightly schedule (recipe 41), optional
    agents/
      scout.ts               issues laana, risk score, queue
      fixer.ts               branch, Tirion, guard, test, push, PR
      babysitter.ts          gate wait, retry, finalize
      reporter.ts            metrics aur morning report
    pipeline/
      job.ts                 Job type aur states
      steps.ts               step ids aur har step ka idempotent code
      runner.ts              time box, gaps, refill, shutdown
    guards/
      risk.ts                risk score
      diff-guard.ts          NOSONAR, test delete, file limit, line limit check
      allowlist.ts           sirf config wala repo aur branch prefix
    integrations/
      sonar.ts  github.ts  git.ts  tirion.ts  discord.ts
    logging/
      logger.ts              night.log + events.jsonl
      redact.ts              tokens hatana
    report/
      morning-report.ts      markdown + Discord message
      summary.ts             runs/<date>/summary.json (dashboard ka data)
    server/
      live.ts                SSE endpoint, dashboard ka live mode
  dashboard/                 Vite + React + Tailwind dashboard (Web dashboard section)
  tests/                     vitest, har guard aur step ka test, APIs mocked
  runs/                      COMMITTED: har raat ka night.log, events.jsonl, morning-report.md
  state/                     gitignored: Omega durable store
  workspace/                 gitignored: target repo ki clone
  .github/workflows/ci.yml   tests + coverage + SonarQube scan
  sonar-project.properties
  debtshift.config.json
  .env.example  README.md  LICENSE (MIT)
```

**`debtshift.config.json` example**

```json
{
  "target": { "owner": "mansipher01117-code", "repo": "<target>-fork", "baseBranch": "main" },
  "sonar": { "organization": "<org>", "projectKey": "<target-key>" },
  "testCommand": "npm test",
  "night": { "timeBoxHours": 7, "gapMinutes": 10, "stopNewJobsBeforeEndMinutes": 15 },
  "limits": { "maxFilesChanged": 3, "maxChangedLines": 60, "maxRetries": 2, "tirionTimeoutMinutes": 12, "riskThreshold": 40 },
  "branchPrefix": "debtshift/"
}
```

## Features

Must-have features ke bina project qualify nahi karega, toh 20 Dec raat ke real run se pehle ye sab ready hone chahiye. Should-have features score aur bonus badhate hain. Stretch tabhi, jab baaki sab ho jaye.

**Must-have (20 Dec tak)**

- [ ] Config + `.env` load aur validation, `npm run doctor`
- [ ] Scout: Sonar issues laana, risk score, queue, `NEEDS_HUMAN` list
- [ ] Fixer: branch, `tirion --prompt`, tests, commit, push, PR
- [ ] Babysitter: gate poll, Tirion retry (max 2), ready ya skip label
- [ ] Diff guard: NOSONAR ya eslint-disable add karna, test delete ya skip karna, file aur line limit todna, sab block
- [ ] Omega durable run: har step checkpoint, restart pe resume, koi duplicate PR nahi
- [ ] Timestamped `night.log` + `events.jsonl` in `runs/<date>/`
- [ ] 7 ghante ka time box, jobs ke beech gap, aur khaali queue pe refill
- [ ] Morning report (markdown + Discord), jo fail hua wo bhi honestly
- [ ] Crew repo ke tests + coverage + CI SonarQube scan, main pe gate green
- [ ] README: kya karta hai, setup, run, pull-the-plug, kaun se AI tools use hue

**Should-have (21 to 22 Dec)**

- [ ] `npm run demo:plug`: auto kill aur restart, judges ke liye one-command test
- [ ] Before/after metrics: issues aur technical debt minutes (`sqale_index`)
- [ ] Web dashboard (poori list Web dashboard section mein)
- [ ] Same file ke issues ek PR mein group karna (max 3), taaki PR spam na ho
- [ ] Omega memory: jo rule 2 baar fail hua uska risk agli raat badh jaye
- [ ] Human ne PR close kiya toh wo issue skip-list mein, dobara nahi uthega
- [ ] Nightly schedule (recipe 41) taaki crew roz raat khud chale

**Stretch (sirf agar 21 Dec tak core ready ho): Dependency night watch**

- [ ] Scout ka doosra source: `npm outdated --json` aur `npm audit --json`
- [ ] Naya job type `dep`: Fixer `npm install <pkg>@<version>` karta hai, phir tests fail hon toh Tirion code theek karta hai
- [ ] Major version jumps hamesha `NEEDS_HUMAN`, sirf patch aur minor auto
- [ ] Baaki pipeline (guard, tests, PR, gate, Babysitter) bilkul same

**Jaan bujhke NAHI banana**

- Auto-merge, chahe gate green ho
- Security vulnerabilities ka auto fix
- Ek se zyada target repo (demo mein bas ek repo saaf dikhe)
- Fancy web UI, jab tak must-have adhoore hain

## Config, env vars and safety rules

Saare secrets sirf `.env` mein rehte hain aur `.env` kabhi commit nahi hota. Safety rules code mein hard-coded hain, LLM unhe badal nahi sakta.

**`.env.example`**

| Variable | Kya hai |
| --- | --- |
| `SONAR_TOKEN` | SonarQube Cloud user token (target aur crew dono projects padh sake) |
| `GITHUB_TOKEN` | Fine-grained token, sirf target repo, Contents + Pull requests write |
| `OMEGA_MODEL` | Agents ka model, `vendor:model` format mein |
| Model provider key (jaise `OPENAI_API_KEY` ya `ANTHROPIC_API_KEY`) | Omega aur Tirion ke model ke liye |
| `DISCORD_WEBHOOK_URL` | Morning report ke liye |
| `DEBTSHIFT_DRY_RUN` | `true` ho toh push aur PR nahi, sirf log (testing ke liye) |

**Safety rules (hard-coded)**

1. Crew kabhi merge nahi karta, aur `main` ya `baseBranch` pe kabhi push nahi karta. Sirf `debtshift/` prefix wali branches.
2. Sirf config wala ek target repo. Koi aur repo aaya toh run band (`allowlist.ts`).
3. Diff guard har Tirion run ke baad. Ye block karta hai:
   - `NOSONAR`, `eslint-disable`, `@ts-ignore` jaise suppress comments add karna
   - koi test file delete karna, ya `.skip` aur `.only` add karna
   - `maxFilesChanged` (3) ya `maxChangedLines` (60) se zyada badlaav
   - config, CI, lockfile, `.env` jaisi files chhona (dep jobs mein sirf `package.json` aur lockfile allowed)
4. Security vulnerabilities aur hotspots kabhi auto-fix nahi, hamesha `NEEDS_HUMAN`.
5. Har PR pe label `debtshift` aur PR body mein clear likha ho ki ye AI ne banaya hai aur human review chahiye.
6. Logs mein tokens redact hote hain (`redact.ts`), kyunki `runs/` folder public repo mein commit hota hai.
7. Quality gate settings kabhi nahi chhoona. Rules ke hisaab se gate weaken karna mana hai.

Yahi rules “Would a real team leave this running?” wale 20 points dilate hain, toh README aur demo mein inhe dikhana.

## Logs and morning report

Har raat `runs/<date>/` mein teen files banti hain aur commit hoti hain: insaan ke padhne ke liye `night.log`, machine ke liye `events.jsonl`, aur `morning-report.md`. Yahi 6 ghante ke unattended run ka proof hai, toh ise kabhi haath se edit mat karna. Faked logs pe disqualification hai.

**`night.log` format**

```text
2026-12-20T23:00:04+05:30 INFO  run   START run=r-1220 timebox=7h target=mansipher01117-code/<target>-fork
2026-12-20T23:01:51+05:30 INFO  scout QUEUE issues=84 queued=36 needs_human=9
2026-12-20T23:02:10+05:30 INFO  fixer STEP job=AZ12 step=tirion_fix (3/10) rule=typescript:S1128
2026-12-20T23:09:33+05:30 INFO  fixer STEP job=AZ12 step=open_pr (7/10) pr=#41
2026-12-20T23:16:02+05:30 WARN  baby  GATE job=AZ12 pr=#41 status=FAILED new_issues=1 retry=1/2
2026-12-20T23:24:40+05:30 INFO  baby  GATE job=AZ12 pr=#41 status=PASSED -> READY_FOR_HUMAN
2026-12-21T03:12:07+05:30 INFO  run   RESUME run=r-1220 job=BQ07 from step=tirion_fix (3/10) skipped_done=13
2026-12-21T06:00:01+05:30 INFO  run   END ready=22 skipped=6 needs_human=9 resumes=1
```

Har line: ISO time with timezone, level, agent, event, job aur step. `events.jsonl` mein yahi cheez JSON mein, ek line ek event.

**Morning report (Discord + markdown)**

Report chhota aur honest ho. Judges ka tip hai ki galti maanne wala report sirf jeet dikhane wale se behtar hai.

```markdown
Good morning Mansi. DebtShift night report, 20 to 21 Dec

Ready for you: 22 PRs (gate passed, tests green)
Fixed on retry: 4 PRs failed the gate first, Tirion fixed them
Skipped: 6 (2 tests failed twice, 3 diff guard blocked, 1 Tirion timeout)
Needs a human: 9 risky issues, not touched
Crash: 03:12 the process died. 03:13 resumed job BQ07 from step 3 of 10. Nothing repeated.
SonarQube: issues 87 to 65 after merge, debt down 5h 20m
What went wrong: rule S3776 (complex functions) failed every time. I will skip it tomorrow.

Start here: PR #41 #42 #45 ... (links)
```

**Bonus ke liye extra (should-have):** report ke saath ek one-page HTML dashboard: ek timeline jahan har job ek bar ho (green ready, yellow retry, red skip), aur crash ka point marked. Demo mein ye 10 second dikhana.

## Web dashboard

Dashboard ek page hai jo 10 second mein bata de ki raat mein kya hua, aur judges ko teen proof ek saath dikhaye: Tirion + SonarQube ne kaam check kiya, Omega ne crash ke baad kaam wahin se chalaya, aur 6+ ghante unattended run hua. Ye morning report ka visual version hai, toh AirPods bonus aur demo dono mein kaam aayega.

**Design ka idea: Night to Dawn**

- Run chal raha ho toh dark navy “night” theme, halke stars, aur agents ke cards pe live pulse.
- Run khatam hote hi page ek smooth animation se “dawn” theme mein badalta hai, aur upar likha aata hai: “Good morning Mansi. Here’s your night.”
- Har agent ka ek fixed rang aur icon: Scout (search), Fixer (wrench), Babysitter (shield), Reporter (sun). Ye rang poore page pe same rahte hain.
- Status rang hamesha ek jaise: green ready, amber retry, red skipped, grey needs human.
- Logs aur code ke liye monospace font. Baaki sab Inter ya Geist.
- Mobile pe bhi saaf dikhe, kyunki subah report phone pe dekhi jayegi.

**Har panel jo dikhna chahiye (upar se neeche)**

| # | Panel | Kya dikhega | Kyun zaroori |
| --- | --- | --- | --- |
| 1 | Top bar | Run date, status pill (Running, Finished, Resumed), run duration (jaise 7h 02m unattended), target repo ka naam | 6 ghante ka proof sabse upar |
| 2 | KPI cards | PRs ready, fixed on retry, skipped, needs human, issues before to after, debt saved (hours) | 10 second mein poori raat |
| 3 | Live agent pipeline | 4 agent cards with current job aur step, handoff pe animated arrow, queue length | Omega crew aur handoffs dikhe |
| 4 | Night timeline | Har job ek bar (start se end), rang outcome ke hisaab se, crash pe red line aur resume pe marker | Poori raat ek nazar mein |
| 5 | Pull-the-plug proof card | Crash time, resume time, kis job ke kis step se resume, kitne finished jobs skip hue, duplicate PRs: 0 | Omega ke 25 points ka seedha proof |
| 6 | Needs you (PR inbox) | Table: Sonar rule, file, risk score, gate badge, attempts, PR link, “View diff” button | Subah ka asli kaam yahin se |
| 7 | Job detail drawer | 10 steps ki checklist with timestamps, Tirion ka summary, diff viewer, Sonar issue before/after, gate result | Har fix ka poora hisaab |
| 8 | SonarQube impact | Before/after bars (bugs, code smells, debt minutes), crew repo ka quality gate badge | Tirion + Sonar ke 25 points |
| 9 | What went wrong | Skip reasons grouped (guard blocked, tests failed, Tirion timeout, gate failed twice), har ek ka plain reason | Honest report, judges ka tip |
| 10 | Live log terminal | `night.log` stream, filter by agent aur level, search, auto-scroll | Real run ka feel, demo mein achha lagta hai |
| 11 | Safety panel | Crew kya kabhi nahi karta (merge, main pe push, NOSONAR), diff guard ne kitne fixes block kiye | Real team trust ke 20 points |
| 12 | Run history | Pichhli raaton ki list, har raat ke KPIs, issues ka trend line | Ye roz chalne wala tool lagta hai |
| 13 | Morning report preview | Discord message ka preview, Copy button, markdown download | Bonus prize ke liye |

*Diagram: Proof first: run status, KPIs and the crash-resume card sit above the fold (dashboard layout · desktop wireframe, 13 panels)*

Sabse upar wo cheezein hain jo judges sabse pehle dhoondhenge: kitne ghante chala, kya bana, aur crash ke baad resume ka proof. Timeline mein green ready hai, amber retry aur red skipped, aur dashed line crash ka point hai. Neeche roz ke kaam wale panels hain.

**Features checklist**

Must-have (21 Dec tak):

- [ ] `summary.json` se KPI cards, PR inbox, timeline, pull-the-plug card, what went wrong
- [ ] SonarQube before/after chart
- [ ] Night to dawn theme aur mobile layout
- [ ] Static build Vercel ya GitHub Pages pe, README mein link

Should-have (22 Dec tak):

- [ ] Live mode: crew ka SSE endpoint, agent cards aur log terminal live update
- [ ] Job detail drawer with diff viewer
- [ ] Run history aur trend line
- [ ] Morning report preview with Copy button

Wow features (time bache toh):

- [ ] Replay button: poori raat ka timeline 60 second mein chal ke dikhe (demo ka hook)
- [ ] Crash moment pe screen halki si glitch animation, phir “Resumed from step 3 of 10” toast
- [ ] Har PR pe “Why is this safe?” tooltip jo risk score ke reasons dikhaye
- [ ] “Open all green PRs” button jo saare ready PRs GitHub pe ek saath khole (merge kabhi nahi)

**Kya NAHI dikhana**

- Koi token, webhook URL ya private path (dashboard public hai)
- Fake ya sample numbers. Har number `summary.json` se aaye, jo asli run se bana ho
- Bahut saare chhote charts. Ek timeline aur ek before/after chart kaafi hai

**Code kahan rahega:** `dashboard/` folder (Vite app) aur crew mein `src/server/live.ts` (SSE). `npm run dashboard` local pe live mode chalata hai, aur `npm run dashboard:build` static site banata hai.

## Day-wise plan (17 to 23 Dec, IST)

Asli 6 ghante ka run 20 Dec raat ko hai, aur 21 ya 22 Dec raat backup hai. Iska matlab core pipeline 19 Dec tak ek issue pe end-to-end chal jani chahiye.

**17 Dec (aaj): setup + target repo**

- [ ] WeMakeDevs pe register karo aur Omega ko GitHub pe star karo (HomeView draw)
- [ ] Tirion install karo, model choose karo, `/config vortex` se SonarQube connect karo
- [ ] Omega install karo (`npm i -g @future-agi/omega`, `omega setup`), Node 22.18+ check karo
- [ ] Target repo chuno: JS/TS, 5k se 30k lines, tests 2 minute se kam mein chalein, 50+ Sonar issues, open source license. Apna koi purana JS/TS hackathon repo bhi chalega
- [ ] Target fork karo, SonarQube Cloud pe import karo, PR analysis on karo, issues count check karo
- [ ] Crew repo `debtshift` banao (public, MIT LICENSE), SonarQube Cloud pe import karo
- [ ] Screen recording on karke Tirion mein starter prompt chalao (Section: Tirion starter prompt)

**18 Dec: Scout + Fixer**

- [ ] Config, `.env`, logger, `doctor` command
- [ ] `sonar.ts`: issues aur rule detail
- [ ] Scout + risk score + unit tests
- [ ] `git.ts`, `tirion.ts`, `github.ts`
- [ ] Fixer: ek issue pe `npm run once -- --issue <key>` se poora PR khul jaye
- [ ] Diff guard + unit tests

**19 Dec: Babysitter + durable resume**

- [ ] Babysitter: gate poll, retry, labels
- [ ] Omega durable run: steps checkpoint, `kill -9` ke baad resume
- [ ] Har step idempotent (duplicate PR test)
- [ ] CI workflow: tests + lcov coverage + SonarQube scan. Crew repo ka gate green
- [ ] Raat ko 2 ghante ka trial run, subah log padho

**20 Dec: report + polish, raat ko REAL RUN**

- [ ] Trial run se mile bugs fix karo
- [ ] Reporter: markdown + Discord, before/after metrics
- [ ] Time box, gap, refill, graceful stop
- [ ] `npm run demo:plug`
- [ ] Pull-the-plug ka alag recording (demo ke liye)
- [ ] Raat 11 baje: 7 ghante ka real run start. Laptop charger pe, sleep off, Wi-Fi stable, model limit check

**21 Dec: run check + should-haves**

- [ ] Log aur report check karo. 6 ghante pure hue? Koi gap ya crash?
- [ ] Report ke PRs dekho, kuch merge karo (real use dikhe)
- [ ] Should-haves: dashboard, grouping, memory, skip-list
- [ ] Stretch tabhi: dependency jobs
- [ ] Raat ko backup run agar 20 Dec wala run kamzor tha

**22 Dec: demo + docs + posts**

- [ ] README final: kya karta hai, architecture diagram, setup, run, pull-the-plug, safety, AI tools list
- [ ] Demo video record aur edit, 3 minute se kam
- [ ] X aur LinkedIn posts (Sonar, Future AGI, WeMakeDevs tag), dono pe Night Shift hackathon mention
- [ ] Crew repo ke main pe gate phir se green check karo

**23 Dec: submit (dopahar tak)**

- [ ] Submission form: repo, SonarQube project link, demo video, feedback form, post links
- [ ] Ek baar fresh clone se README follow karke chalake dekho

## Demo video and submission

Demo 3 minute se chhota ho aur usme teen cheezein zaroor dikhen: Tirion SonarQube checks ke saath build karta hua, agents kaam karte hue, aur pull-the-plug. Demo ke 10 points hain, aur baaki judges bhi isi video se samjhenge.

**Demo script (2:50)**

| Time | Screen pe kya | Kya bolna hai |
| --- | --- | --- |
| 0:00 to 0:15 | Morning report Discord pe | Problem aur hook: raat bhar 22 PRs ready, main bas approve karti hoon |
| 0:15 to 0:35 | Architecture diagram | 4 agents, Tirion fix karta hai, SonarQube gate decide karta hai, kuch auto-merge nahi |
| 0:35 to 1:05 | Tirion recording: crew ka code likhte hue, Sonar issue pakad ke fix | Crew khud Tirion se bana, aur crew repo ka gate green hai |
| 1:05 to 1:50 | Ek job live: Scout pick, Tirion fix, PR, gate fail, Babysitter retry, gate pass | Best tier: SonarQube pass kiye bina kuch human tak nahi jata |
| 1:50 to 2:25 | Pull-the-plug: `kill -9`, restart, `RESUME` line, GitHub pe koi duplicate nahi | Omega checkpoint se crash ke baad wahin se |
| 2:25 to 2:40 | `runs/` log ka start aur end time (6+ ghante) | Real unattended run ka proof |
| 2:40 to 2:50 | Safety rules + repo link | Real team ise isliye chala sakti hai |

**Tips:** live part 1.5x speed pe chalao par logs readable rahen. Gate fail wala retry demo ke liye real hona chahiye, staged nahi. Agar real run mein retry hua tha toh wahi clip use karo.

**Submission checklist**

- [ ] Public crew repo, hackathon ke dauraan bana, MIT LICENSE, README, koi secret nahi
- [ ] README mein: kya karta hai, kaise chalana hai, pull-the-plug, safety, aur Tirion ke alawa koi AI tool use hua toh uski list
- [ ] SonarQube Cloud project link, main branch pe gate passed
- [ ] `runs/` mein 6+ ghante lagatar run ka log, hackathon ke dauraan ka
- [ ] Demo video 3 minute se kam
- [ ] Tirion aur Omega feedback form
- [ ] X aur LinkedIn post links (Keyboard prize ke liye), 23 Dec se pehle post
- [ ] Morning report demo mein dikhaya (AirPods prize ke liye)

## Tirion starter prompt

Crew repo ke khaali folder mein Tirion kholo, screen recording on karo, aur ye prompt paste karo. Pehle Tirion se plan banwao, plan check karo, phir build. Har feature ke baad commit karo.

```text
Create a TypeScript Node.js project called DebtShift: an Omega agent crew that fixes SonarQube tech debt overnight and babysits its own pull requests.

Install @future-agi/omega-core @future-agi/omega-sdk and @future-agi/omega-memory from npm (never install anything from the @omega scope). Use github.com/future-agi/omega as the reference: examples/cookbook/39 for checkpointed workflows and resume after SIGKILL, 41 for the nightly schedule, 44 for crash recovery, and 52 for supervising a CLI coding agent as a worker.

Build four agents that hand work to each other through job records with states QUEUED NEEDS_HUMAN FIXING TESTING PR_OPENED GATE_WAIT RETRYING READY_FOR_HUMAN SKIPPED:
1. Scout reads open issues for the target project from the SonarQube Cloud API (api/issues/search). It gives each issue a risk score and queues only safe ones. Vulnerabilities and security hotspots always go to NEEDS_HUMAN.
2. Fixer resets a local clone of the target repo, creates branch debtshift/<issueKey>, runs tirion --prompt to fix exactly that issue, runs a diff guard, runs the test command, commits, pushes and opens a pull request.
3. Babysitter polls api/qualitygates/project_status with pullRequest and the GitHub check runs. On pass it labels the PR debtshift:ready. On fail it reads the new PR issues and asks Tirion to fix them on the same branch, at most 2 retries, then marks the PR as draft with label debtshift:failed and records the reason.
4. Reporter writes an honest morning report to runs/<date>/morning-report.md and posts it to a Discord webhook, with before and after SonarQube measures.

Rules in plain code, not in prompts: never merge, never push to the base branch, only the one target repo from config. The diff guard rejects NOSONAR eslint-disable or ts-ignore comments, deleted or skipped tests, more than 3 files or 60 changed lines, and edits to CI config lockfiles or env files.

Checkpoint every step with Omega durable runs so a restarted process resumes from its last saved step. Make every step idempotent: before acting check if the branch push or pull request already exists. Log a RESUME line on restart.

Run inside a 7 hour time box with a configurable gap between jobs and refill the queue when it empties. Write a timestamped night.log and events.jsonl to runs/<date>/ and redact tokens.

Add a CLI with night once status report doctor and demo:plug commands. Read settings from debtshift.config.json and .env validated with zod. Put all external calls in src/integrations so they can be mocked. Write vitest tests with lcov coverage above 80 percent and a GitHub Actions workflow that runs tests and the SonarQube scan. Add a README with setup steps a pull-the-plug section and an MIT LICENSE, plus a .env.example.

Plan first, then build one module at a time, and keep the SonarQube checks passing.
```

## Open questions

- Event ka quality gate kaun sa hai? Agar default Sonar way hai toh new code pe 80% coverage chahiye. Isliye crew repo mein CI scan + lcov pehle din se rakho, aur Discord pe confirm karo.
- Apna purana repo target ki tarah use karna theek hai? FAQ ke hisaab se apna project ya fork chalta hai, phir bhi Discord pe ek baar confirm kar lo.
- `tirion --prompt` ke exact flags (model, auto-approve, non-interactive) `tirion --help` se check karne hain.
- Omega ke exact API signatures recipes 39, 41, 52 ke code se match karne hain. Is doc mein naam README aur cookbook list se liye gaye hain.
- Kaun sa model? Tirion aur Omega dono ke liye sasta aur fast model, aur 7 ghante ke run ka budget pehle estimate karo.

## Sources

- [Night Shift overview and FAQ](https://www.wemakedevs.org/hackathons/nightshift)
- [Night Shift rules](https://www.wemakedevs.org/hackathons/nightshift/rules)
- [Omega README](https://github.com/future-agi/omega)
- [Omega cookbook list](https://github.com/future-agi/omega/blob/main/examples/cookbook/README.md)
- [Tirion docs](https://www.tirioncode.com/docs/)

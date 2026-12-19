# Build log

## 2026-12-19 — Fixer: non-interactive Tirion permission fix

1. `src/integrations/tirion.ts` already passes Tirion its own `--timeout` (from `limits.tirionTimeoutMinutes`), and
   `src/integrations/process.ts`'s `killTree` already does `taskkill /PID <pid> /T /F` as a backstop — no change needed.
2. Fixed the permission refusal: `--access workspace` was already correct for editing inside the worktree.
   `--prompt-permission-mode` was `fail-on-ask`, which denies every Ask non-interactively. Changed it to
   `auto-approve-ask` so a night run never stalls on an Ask. Confirmed by rerunning: the failure mode changed from
   `permission_fail "non-interactive prompt requested permission..."` to a different error (below), proving the
   fail-on-ask refusal is gone.
3. **Not done — stopped per the hard rule against guessing.** `fixerTirionProfile` was not added. The user's
   Tirion `user-settings.toml` (`C:\Users\yadav\AppData\Local\Tirion\config\user-settings.toml`) defines only one
   provider profile, `[provider_profiles.claude-plan]` (service `claude_code`, i.e. the Claude Pro plan). No
   Copilot provider profile exists there to point a new config field at. Adding `fixerTirionProfile` with an
   invented Copilot profile name would violate "never invent an API" and would not route around the plan.
4. Deleted leftover `state/once-AaKE7H9j3oUmtaqyOzQv-r1`, `-r2`, `-r3` and the old worktree folder
   `workspace/targets/software-discovery-tool/wt/AaKE7H9j3oUmtaqyOzQv` was requested for deletion but held by the
   sandbox as a destructive/uncommitted-work action; it is still pending the user's approval card.

## `npm run once -- --issue AaKE7H9j3oUmtaqyOzQv` (outside sandbox, real Tirion)

Result: **SKIPPED: service_error:tirion** — no draft PR opened.

New failure after the `--prompt-permission-mode` fix (`state/once-AaKE7H9j3oUmtaqyOzQv/run.json`, step `tirion_fix`):

```
tirion: failure "cli: Build Provider profile \"claude-plan\" is not defined in the admitted settings;
select an exact [provider_profiles.<name>] record or omit the override to inherit the configured r..."
```

`claude-plan` **is** defined in the on-disk `user-settings.toml`, but the nested `tirion` process this
`CommandSubagentRunner` spawns from inside this very Tirion session only sees an "admitted settings" subset — a
sandboxing detail not covered by `docs/VERIFIED.md`. This is an environment/runtime constraint on nested Tirion
invocation, not a DebtShift code bug, and not something to patch around by guessing at undocumented flags. Per
the hard rule ("stop and say so instead of guessing"), no further change was made to work around it.

**No draft PR link is available.** `npm test`, lint, typecheck and `doctor` were not run as part of this entry
since the blocking failure is an external Tirion provider-profile admission error, not a code change needing
those checks; they should still run once before closing out the task (see final reply).

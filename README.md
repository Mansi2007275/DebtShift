# DebtShift

An autonomous overnight engineering crew. It takes safe SonarQube issues from a target repo, has Tirion fix them in isolated git worktrees, and opens draft pull requests for a person to review. It never merges anything.

**Status:** early. The configuration, logging, `doctor` and service clients are built. The agents are not.

## Setup

Needs Node.js 22.18 or later, git, the `tirion` CLI and the `claude` CLI, both signed in. On Windows, turn on Developer Mode.

1. `npm install`
2. Copy `.env.example` to `.env` and fill it in.
3. Edit `debtshift.config.json` for your own target repo. `debtshift.config.example.json` is a copy to start from.
4. `npm run doctor`

## Commands

| Command                                      | What it does                                            |
| -------------------------------------------- | ------------------------------------------------------- |
| `npm run doctor`                             | Checks the real setup. Uses a little of the Claude plan |
| `npm run doctor -- --target <id>`            | Checks one target only                                  |
| `npm run doctor -- --notify`                 | Also sends a Discord test message                       |
| `npm run lint`, `typecheck`, `test:coverage` | Checks for this repo                                    |

`npm run smoke` reads from the real services and creates and removes one real worktree. It pushes nothing.

Not built yet: `night`, `once`, `status`, `report`, `plug-test`, `live` and the dashboard.

## Safety rules

- It never merges, never pushes to the base branch and never changes a quality gate.
- Pull requests stay inside the configured repo, never in a fork's parent.
- Every target is scanned for hidden code before anything from it is run. A pass lowers the risk; it does not prove that a repo is safe.
- Secrets are read from `.env` only. They are never passed to Tirion or Claude, and they are removed from all output.

## License

MIT

---
status: accepted
---

# Agents run on accounts, and the first of each CLI is the terminal's own

A user can have more than one sign-in to Claude or Codex, such as one of their own and one from work. Each CLI keeps its
sign-in, settings and conversations in one config folder, and one environment variable points it at another:
`CLAUDE_CONFIG_DIR` for Claude Code, `CODEX_HOME` for Codex. Until now every agent ran on whichever sign-in the user's
terminal uses. The board has to know which account a project's new agents start on and which one an agent is on, without
ever handling the sign-in itself, and a user with one account must see no difference.

## Decision

The daemon's database holds a list of **accounts**. An account is a CLI, a name and, for an added one, the config folder
its CLI is pointed at. Each zone has one account for Claude and one for Codex, and each agent has the one it started on.

### The first account

- **Each CLI has one first account, which has no folder.** It is the one the user's terminal uses. agent-board sets no
  variable for it and changes nothing in its folder, so its agents start as they always have.
- **In an agent's or a zone's row, no account (`NULL`) means the first.** The migration that brings accounts in
  rewrites no agent and no zone.
- **It can't be removed.**

### What the daemon keeps, and what it says

- **No secret.** The database holds an added account's folder path and nothing from inside the folder. agent-board never
  opens, reads, copies, links, logs or shows a CLI's sign-in: `.credentials.json`, `auth.json`, `.claude.json` or its
  keychain item.
- **The folder's path stays in the daemon.** `Account` in the protocol has an id, a name, a CLI and a state. The app,
  agents and paired devices see no more than that.
- **One function turns an account into environment variables** (`accountEnv`): nothing for a first account, one variable
  for an added one.
- **The path is given to the CLI exactly as it was added, every time.** A CLI may know a sign-in by how its folder is
  spelled. We haven't checked whether either does, so we assume so: a tidied path could look like another account.

### Which account

- **A new zone starts on the accounts marked for new projects**, one for each CLI. Marking another changes no zone there
  is.
- **An agent keeps the account it started on** for as long as its tile exists, whatever becomes of its zone or the
  account. So an account is never deleted, only marked removed, and keeps its folder.
- **Nothing quietly uses another account.** A zone refuses one that is unknown, removed or of the other CLI. A deleted
  zone that is brought back has the accounts it had, one removed in the meantime included: the board doesn't pick
  another for it. A zone brought back from before there were accounts is on the first ones.
- **An agent can list accounts but not change a zone's.** `account.list` is open to a board token; `zone.configure`
  isn't, as before. A `read` device can list them too (ADR-0021).

## Consequences

- The migration only adds, so an older daemon opens the database. But it knows nothing of `agents.account`, and would
  resume an added account's agents on the first account. A board with only the first accounts isn't affected.
- Accounts added and later removed stay in the table. There are few of them, and each row is small.

## Considered and rejected

- **Writing the first account's id into every agent and zone.** It would rewrite every row for no gain, and rows an
  older daemon adds would still have none.
- **Storing the folder the first account uses** (`~/.claude`, `~/.codex`). Setting the variable, even to the usual
  folder, isn't the same as leaving it unset, and the user's terminal may set its own.
- **Sending the path to the app, to show in Settings.** Everything the protocol carries can reach agents, devices and
  logs. A name is enough to tell accounts apart.
- **Putting a restored zone on the first account when its own has been removed.** Its next agents would run on, and
  spend, an account the user hadn't picked for it.

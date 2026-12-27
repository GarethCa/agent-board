---
status: accepted
---
# Sessions live in a separate daemon process

All sessions, PTYs, the SQLite database, the scheduler and the webhook listener live in `agent-board daemon` — the same `agent-board` executable started with a `daemon` subcommand — and the Electron app is only a client. This is what lets sessions survive window closes and app restarts, tmux-style.

- **Lifetime.** The app starts the daemon (detached) if none is running. On app quit the daemon keeps running while any session is alive, so a relaunch reattaches; it exits on its own when the last session ends and no client is connected. *Amended:* it also stays up while any agent has an enabled schedule, since a schedule relaunches its agent when it fires, and while any intake flow has a clock source with a time to fire at (ADR 0029), so its items come on time with the app closed: a paused flow too, as it still collects, but not a draft or a flow that isn't set up. A daemon with no app open is `agent-board serve` (ADR-0021).
- **Transport.** Clients talk to the daemon over a local socket (Unix domain socket; named pipe on Windows) using JSON-RPC requests plus a server-pushed event stream. PTY output is streamed as UTF-8 strings per session.
- **Hook ingress.** The daemon also listens on `127.0.0.1:<port>` (HTTP) for harness hooks. Each spawned session gets a per-session token in its environment, so hook calls authenticate and map to a session without guessing.
- **Reattach.** The daemon keeps a scrollback ring buffer per session and a headless terminal model (`@xterm/headless` + serialize addon) so a reconnecting window gets the current screen instantly.

## Considered options

- **PTYs in the Electron main process** — simplest, but every app quit or crash kills every agent. Rejected: the definition of done requires sessions to survive a relaunch.
- **tmux as the session owner** — gives persistence for free, but adds a hard dependency, hides PTY bytes behind tmux's own renderer, and is awkward on Windows.

## Amendments

**Update**:

- **Output as strings.** PTY output reaches clients as UTF-8 strings inside the JSON-RPC events (`session.snapshot`, `session.output`), as node-pty decodes it, rather than as raw bytes. Output that is not valid UTF-8 is not passed through byte for byte. Switch to base64 bytes if a binary-safe passthrough is ever needed.
- **Reattach and backpressure.** The headless terminal's scrollback (10 000 lines) is the per-session ring buffer. A snapshot is sent in pieces of at most 1 Mi UTF-16 code units, so it never hits the protocol's line cap. A client that falls more than 4 MiB behind stops getting output and is sent a fresh snapshot once it drains. A slow window therefore never makes the daemon buffer without bound, and never stalls the shell for other windows.
- **Hook tokens for shell sessions.** Shell sessions get a hook token row, because the column is NOT NULL, but the token is never put in their environment: a plain shell has no harness hooks. Agents get theirs in the environment as above.

**Update**:

- **The login shell's PATH.** A daemon started by an app opened from the Dock or Finder inherits launchd's bare PATH, where Homebrew-installed CLIs are missing. At start, before it spawns anything, the daemon reads its login shell's PATH (3 s cap, else it keeps its own) and puts it first in its own environment. Every CLI it runs, `git`, `gh`, and the harnesses and shells of its sessions, finds its program there. The harness launch still goes through the login shell too, which also gives it the profile's other variables. On Apple silicon, when that shell is Intel-only, the shell execs the harness through `arch -arm64 -x86_64`: an Intel process passes its x86_64 preference to everything it starts, so without this every tool an agent runs would go through Rosetta, whose translation daemon has been the one to hit the kernel's voucher limit under heavy process churn.

**Update**: one exception to the per-session token. External sessions (ADR-0004) are not spawned, so they
have no token of their own: their global hooks post to `/external/<harness>` with one daemon-wide token, read from
`~/.agent-board/external-hook.json` (0600), and the payload's `session_id` says which session it is. That token only
lets a caller report external sessions, never reach an agent's session.

**Update**: shell tiles and their panes. Each pane is its own daemon session; a shell tile is a row in the
`shells` table holding its zone, folder and pane layout (a split tree of sessions and ratios), so the layout outlives
the app like the sessions do. A pane does not close when its shell exits: it says so until the user closes it. Panes
end with the daemon like every session; what a restart brings back is below ("A restart brings back what it stopped").

**Update**: tiles keep their place. A shell tile's zone may be none (loose on the board, its shells started
at home), and agents, shells and external sessions each keep where their tile was put (x, y relative to the zone, and z)
in their own rows, NULL until the board slots the tile in and saves that. A plain shell made by `session.createShell`
gets a loose shell tile as it is made, so no session is off the board (sessions end with the daemon, so there are
none to adopt at start).

**Update**: a daemon whose data dir is gone exits (`data-dir-removed`), whether or not a client is
connected or a session is live: nothing can reach it any more. Because that ends every session, only a definite ENOENT
counts (any other stat error, such as an unreachable volume, does not), and it must persist for 3 s of idle-timer ticks
(about a second apart), so the exit comes a few seconds after the removal. The idle exit above is unchanged and still
holds under e2e, where the tests reap their own daemons (`e2e/launch.ts`).

**Update**: placement is visual. An agent's zone may be any zone or none, so each agent records its own
`repo_root` (taken from the zone it was started in); deleting it, its pull request lookup, linking an issue and a
scheduled relaunch's Codex setting go by that repo's zone (`repoZoneOf`), never by where its tile sits. An external
session keeps where its tile was put, in any zone or loose, until that zone is removed; its folder only says where it
first goes.

**Update**: the board survives reboots. A session that ends because its daemon went away is marked
`stopped_by_restart`: those a dead daemon left live (found at start, as before), and those the daemon ends as it shuts
down (a reboot's SIGTERM, `daemon.stop` with force, a removed data dir), which before were `done` or `failed` from their
exit. The user stopping or killing a session never marks it, even when the shutdown lands while that stop is under way. `agent.resume` and
`shell.resumePane` start one again under the same session id, which clears the mark; the next daemon's start does so
for what its restart stopped (see "A restart brings back what it stopped", below, which supersedes "nothing restarts
on its own"). Each session's
screen and scrollback are saved to `<data dir>/scrollback/<id>.json` (atomically, once its output has been quiet for 2 s,
at most every 20 s while it never is, and as it exits: serializing a full scrollback holds the daemon's one thread for
tens of milliseconds), so attaching to an ended session sends its saved screen and then `session.exited`, instead of
failing. A shell session's folder is looked up after output (`lsof` on macOS, `/proc` on Linux) and kept as `last_cwd`,
where a resumed pane starts. This supersedes the earlier "panes shown as ended": they are ended, and resumable.

**Update**: when an agent's process exits, not at a daemon shutdown and not for a reviewer, its pane drops
into a shell in its folder (`$SHELL -l`, under its saved screen), and `agent.resume` restarts any ended agent. That
shell is not a session to the user, so it does not count as live. It neither keeps the daemon from its idle exit nor
makes `daemon.stop` ask, and `daemon.health`'s `liveSessions` leaves it out. Shutting down ends it with the rest.
Nothing brings it back after a restart: the pane shows the agent's saved screen, and Restart still works. Restarting from the board asks first if the shell is running something.

**Update**: every wake as Wake. Nothing starts an ended agent over its shell without
the check Wake makes. A scheduled run, a hand-off, a resend and a retried start go through the same check (`wakeRefusal`) as the board's Restart, never forced. None starts it while its shell runs
something or its own harness runs there, and none starts a reviewer whose round is over (a retried start aside).
None of these paths can ask the user, so a run or hand-off refused for its shell is kept as not delivered on the
agent, with the reason, for the user to Resend once the shell is free. A board notice never wakes a paused agent: it
is busy, and tried again later.
Each of them, an orchestrator's `send` and the composer's answer decide what becomes of a message (typed now, kept
until the turn ends or the session is up, a wake, or refused) by one plan (`planMessage`).

**Upgrades**: an app shows nothing of a daemon from another build. The daemon outlives the app, so after an upgrade the
new app may find the old build's daemon still running, and code from one build can't read another's state. So every
window first asks `daemon.health`, and on another build shows only the offer to restart it. `agent-board restart-daemon`
does the same for the app's updater. It refuses to run inside a session of the daemon it restarts, as stopping the daemon
would end it first.

**Resuming a cut-off turn**: sessions still end with their daemon, so one at work has its turn cut off, and the daemon
records that. A resume the user or an orchestrator asks for types one fixed line telling the agent to carry on. That
relays the ask; it is not the app acting on its own. A turn the user stopped with Esc is not cut off.

**A restart brings back what it stopped**: the next daemon's start resumes each agent and shell pane the restart
stopped, in its conversation, tile, worktree and branch, and types nothing to it, so it is not the app acting on the
agents' behalf: a relaunched harness sits at its prompt as it was left. A paused, done or exited agent stays as it was.
Each session is tried once. The board says how many came back and how many were cut off mid-turn; telling those to carry
on is the user's Continue. How each part works is in [restarting the daemon](../reference/daemon-restarts.md).

Keeping the agents themselves alive across a daemon restart was considered and left for later. A PTY is owned by the
process that opened it, so it would take a holder process per agent and a protocol to reattach to it; and each agent
is launched with the daemon's hook and board MCP URLs, on a port the daemon picks afresh at each start, so a surviving
agent would report to nothing until that port were kept too. A restart for an upgrade, the common case, also has to
replace the code that would hold them.

**Intake webhooks**: a second exception. An intake flow's webhook source (ADR-0029) has an address of its
own on the hook listener, `POST /in/<address>`, and anything that can send a webhook posts to it. It carries no token
of the board's: it is signed with the source's own secret, or bears it, so its body (64 KB at most) is read to check
it. It reaches only that source, and the listener stays on 127.0.0.1.

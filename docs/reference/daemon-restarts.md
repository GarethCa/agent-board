# Restarting the daemon

What happens to the app, the agents and the shells when the daemon restarts, for an upgrade or a reboot. The decisions and their reasons are in [ADR-0002](../adr/0002-session-daemon.md).

## Upgrades

An app shows nothing of a daemon from another build. The daemon outlives the app, so after
an upgrade the new app may find the old build's daemon still running, and code from one build can't read another's
state: the new board read fields the old daemon never sent, threw while rendering, and left its window blank, the offer
to restart the daemon with it. So the board and every popped-out window first ask `daemon.health`, and on another build
show only that offer, until the restart. `agent-board restart-daemon --data-dir <dir>` restarts the daemon as its own
build for the app's updater: it stops the old daemon with force, so its sessions are stopped by restart, starts its
own, and waits while that daemon's start brings back each agent and shell pane the stop ended (`daemon.afterRestart`).
It says what it restarted and what came back, and names the agents it cut off mid-turn, which wait at their prompt for
the user's Continue. It fails when another build's daemon answers in its place, which may bring back nothing. It starts the daemon from the home folder, with the caller's environment less every `AGENT_BOARD_*`, pnpm's script
variables, the Claude Code session it may run in, and `node_modules/.bin` on PATH, which a daemon would otherwise hand
all its sessions. It refuses to run inside a session of the daemon it restarts (that daemon an ancestor of it), as
stopping the daemon would end it first, and when it can't tell (no `ps`, or Windows). `pnpm update:app` runs
it between installing the app and opening it, unless told `--no-restart`, or run inside such a session (or unsure of it), where it leaves
the daemon running and the app offers the restart.

## Resuming a cut-off turn

Sessions still end with their daemon. An agent whose daemon went away while
it was at work (running, thinking, or on a permission prompt) has its turn cut off; the daemon records that
(`agents.turn_cut_off`) as its session ends at a shutdown, or at the next start for a daemon that died, where the
agent's last state is still the one it had. A Claude agent whose transcript ends in Claude's own "Request interrupted by
user" was stopped by the user with Esc, which Claude fires no hook for, so it is not cut off. Any resume in its
conversation that the user or an orchestrator asks for (`agent.resume`: Resume, Wake all; and an orchestrator's restart
or wake of its crew) carries on its conversation with the harness's own resume and types one fixed line as its next message, "The app
restarted; carry on from where you were." Each was asked for, by the user or an orchestrator they set going, so it is
that ask relayed, not the app acting on its own. The record stays until a turn begins, so a restart before the line
could be typed tells it again; it goes once its session ends any other way, or it starts on a new conversation. An agent
that was idle, or had ended its turn on a question, is told nothing. With no conversation to carry on it starts afresh
on its task, as before. `Agent.cutOffMidTurn` says it is still to be told, which is how `restart-daemon` names the
agents cut off, rather than guessing from their states before the stop. The daemon's own start never types it. A resume after a restart is normal, so it puts no
notice on the tile. Only an agent that had turns but lost its conversation is told so, until a turn begins.

## A restart brings back what it stopped

After the app or the machine restarts, every agent comes back as it was, and
the user presses nothing. The daemon marks each session its own shutdown ends, or each that a dead daemon left live, as
the latest restart's (`sessions.resume_at_start`, set with `stopped_by_restart`; the migration that adds it marks the
latest batch an older daemon stopped as it shut down, so the first start onto this build brings that back too). Once its
socket listens, the next
start brings back each marked agent still stopped by restart, one at a time, with a quiet resume: in its conversation,
tile, worktree and branch, typing nothing to it. An agent that was idle comes back idle at its prompt; one cut off
mid-turn comes back at its prompt too, still `cutOffMidTurn`, and its tile reads `backAfterRestart`. A task the agent
never had (its first prompt never reached it) is still typed, as that was its own start; one it had is not typed
again. Each marked shell pane is reopened. A paused, done or exited agent was never marked, and stays as it was; so
does one an earlier restart stopped, as every start spends the marks (a start that brings nothing back, as the e2e
suite runs with `AGENT_BOARD_RESUME_AFTER_RESTART=0`, clears them). Each session is tried once: one that fails stays
stopped by restart, named in `daemon.afterRestart`'s `notResumed`, and waits for its Wake. The agent of a clock run the
restart stopped is left to its clock, which closes or keeps it. One woken while the start ran is counted as back if it
is live, and otherwise left as it was then (paused, done or exited): the start resumes only what is still stopped by
restart and still marked. A daemon that shuts down while its start is running resumes nothing more, waits for the
resume in hand, and leaves the untried their marks for the next start. This relaunches what was running and never prompts
anyone, so it is not the app acting on the agents' behalf beyond what the harness does: a relaunched harness sits at
its prompt as it was left. The board's restart banner says how many came back, how many were cut off mid-turn and how
many stayed stopped; its Continue (`agent.carryOn`) types the fixed line to the cut-off ones only, once each is up,
and wakes nothing; it is the user's ask, as Wake all's line is. One it couldn't tell keeps its Continue, and Wake all is
offered for what stayed stopped once none is left to tell. One cut off on a permission prompt is counted as neither by
the start nor by the banner. The banner waits while the start is still bringing agents back
(`Agent.comingBackAfterRestart`), so a Wake all pressed then can't race the start's own resume. `wake` (an orchestrator's, or the CLI's) takes an agent stopped by a restart as well as a
paused one, as `restart` does.

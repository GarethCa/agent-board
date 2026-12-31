# Agent state

How the daemon turns hooks into the states the board shows. The decisions and their reasons are in [ADR-0004](../adr/0004-agent-telemetry.md).

## Claude Code

The mapping is in `packages/daemon/src/claude-state.ts`.

- A spawned agent is idle until its `SessionStart`.
- `SessionStart` and `PreToolUse` → running. `UserPromptSubmit` and `PostToolUse` → thinking.
- `Stop` → idle, never done. An agent is `done` once its session ends: on `SessionEnd`, or on a clean exit (code 0).
  The `exited` in ADR-0004 is not a separate agent state.
- A crash, a non-zero exit or a kill → failed. So is an agent whose session a restarted daemon finds lost.
- `StopFailure` → rate-limited when `error` is `rate_limit`, otherwise failed. Claude is still running then, and its
  next prompt moves it on, so `failed` doesn't always mean the process has ended. A rate-limited agent stays so
  through its `idle_prompt`: Claude still shows its rate-limit menu, or `continue` at its prompt, until a turn starts.
- Hooks that land after the process exited (in flight when it was killed) are ignored.
- `Notification` `permission_prompt` → needs-permission. `idle_prompt` and `agent_needs_input` → waiting, except the
  `agent_needs_input` that says `Claude wants to use your computer`: it asks for approval of computer use, with no
  `PermissionRequest` and no `permission_prompt`, so it → needs-permission too. It counts as one pending prompt, held
  until the agent's own next hook that isn't a `Notification`: a subagent's hooks and its `idle_prompt` come with it still
  up. Stuck watch flags it as it does a permission prompt. It is kept in memory only, and answered in the terminal.
- `Notification`s other than `permission_prompt`, `idle_prompt` and `agent_needs_input` leave the state alone, as do
  `SubagentStart`/`SubagentStop` and any event the mapping doesn't know.

## Subagents

In `packages/daemon/src/subagents.ts`, and for what only Claude's records say, `subagent-records.ts`.

The rules for a Claude subagent, by what is known of it. *Foreground*: its call hasn't returned. *Background*: its call
returned with it launched. *Workflow*: a workflow's script started it (`workflow-subagent`), and that workflow runs.
*Resumed*: it ended, and started again under the same id. `test/subagent-rules.test.ts` has a test for each cell.

| What happens | Foreground | Background | Workflow | Resumed |
|---|---|---|---|---|
| It makes a call | `doing` it | `doing` it | `doing` it | `doing` it |
| Its `SubagentStop` | done | done | done | done |
| Its own `StopFailure`, with or without a `SubagentStop` after | failed | failed | failed | failed |
| Its own rate limit | rate-limited, live | rate-limited, live | rate-limited, live | rate-limited, live |
| Its call returns `completed` | done | – | – | – |
| Its call fails, or is interrupted | failed, or stopped | – | – | – |
| The agent's `Stop`, or a next message to it | stopped, or goes on if the live subagent that started it does | goes on | goes on | goes on |
| Esc | stopped, or goes on if the live subagent that started it does | goes on | goes on | goes on |
| The agent's turn ends with no word | done, or goes on if the live subagent that started it does | goes on | goes on | goes on |
| Its hooks after Esc (they never move the agent) | only its result | move it | move it | move it |
| A `TaskStop` of it | – | stopped | – | stopped |
| The notice of its end | – | done, failed or stopped | – | done, failed or stopped |
| A notice older than its start | – | nothing | – | nothing |
| The agent's last workflow ends | – | – | stopped | – |
| The agent's process exits | stopped | stopped | stopped | stopped |
| Once ended: its `SubagentStart` | resumed | resumed | resumed | resumed |
| Once ended: a call it makes within 2 s | nothing | nothing | nothing | nothing |
| Once ended: a call it makes later | resumed | resumed | resumed | resumed |
| Once failed: the user's next message | goes | goes | goes | goes |

- *Stopped* is `done` with `stopped: true`. Every end sets `endedAt`, but for its own `StopFailure`, which leaves it null
  until its `SubagentStop`.
- A resumed one gets a new `startedAt` and loses its old end, and keeps its task, call and parent. It counts as in the
  background, whatever it was before.
- Two assumptions, neither seen in a recorded hook: that Claude runs a resumed one in the background (its docs say so of a
  subagent sent a message), and that a hook more than 2 s after an end is of new work, not a late one (a chosen limit).
- A launch whose result is still to come at Esc is waited for: a call that asked for the background, or a workflow's. It
  goes on once the result lands, and is stopped if the call fails, or hasn't returned by the agent's next `Stop` or message.
  A call that asked for nothing is taken for a foreground one, and its subagent goes on again if it lands as launched.
- A subagent that another one waits for is stopped as that one ends or fails. One it launched in the
  background goes on past its end.
- `SubagentStart` adds a running subagent (`agent_id`, `agent_type`) to its agent; `SubagentStop` gives it
  `last_assistant_message` as its result.
- Hooks fired inside a subagent carry its `agent_id` and move it through their harness's agent mapping, its own
  `StopFailure` too. They still move the parent agent as before, but not after Esc.
- Its own `PreToolUse` says what it is `doing`: the tool, and on what in a few plain words. That goes as the call ends.
- When the parent's process exits as `failed`, its live subagents are `failed` too. Under Codex none is `stopped`: they are
  `done`, and Esc ends them all.
- A finished or stopped subagent stays on the agent for 10 s so its tile can show it leave; after that the daemon no longer
  reports it. A failed one stays until the user's next message to the agent: not another agent's, the board's, or Claude's
  notice of a task's end. There is no timer: they are pruned whenever the agent is next read or hooked, so no broadcast
  says one went (the tile has long stopped drawing it).
- Subagents live in the daemon's memory only, on the `Agent` it sends clients. They can't outlive the daemon, as their
  agent's session can't.

For the agents agent-board starts under Claude, the records add:

- **Task and call.** The `.meta.json` beside its transcript gives its `description` and the `toolUseId` of the call that
  started it. It is looked for a few times over the first 4 s. The hooks of that call give the `parentId`, when a subagent
  made it.
- **`background`.** Whether that call returned with it launched (`async_launched`) or `completed`. `completed` ends it too,
  whether or not its `SubagentStop` came. One found live with its call no longer running was started again, so it is in the
  background.
- **How it ended.** `SubagentStop` doesn't say. A call that fails makes its subagent `failed`, or `stopped` when it was
  interrupted, also when the file that names the call is read only later. A `TaskStop` makes it `stopped`. For one in the
  background, the notice Claude queues in the agent's transcript says so (`task-ends.ts`, read only while one runs). A
  notice written before the subagent last started is of an earlier end, and is left out.

## External sessions

In `packages/daemon/src/external-hooks.ts` and `external-sessions.ts`.

- **One opt-in for both harnesses.** The global `command` hook goes into `~/.claude/settings.json` and also
  `~/.codex/hooks.json` (the daemon does not scan rollouts). Codex treats it as any user hook: it asks for review
  the first time, then runs it.
- **Same forwarder, same shim.** The hook runs `"<HOME>/.agent-board/bin/agent-board-hook" external <harness>`. The
  daemon's address and a daemon-wide token live in `~/.agent-board/external-hook.json` (0600), written at start and
  removed at shutdown. With no file, the shim exits before starting the app; with a stale one, the post fails fast.
  The hook never prints, so it can't answer a `PermissionRequest` or block anything.
- **Not twice.** Agents agent-board spawns also run the global hooks; the forwarder skips any session with
  `AGENT_BOARD_HOOK_TOKEN` set.
- **Mapping.** External sessions go through the same Claude and Codex mappings and subagent tracking as agents. There
  is no process to watch, so `done` comes only from `SessionEnd`, and a session killed without one stays in its last
  state until dismissed (or dropped after a week of silence).
- **Hook files are the user's.** Install and uninstall edit through symlinks (dotfile managers), keep the file's
  layout, and leave every other hook alone. The daemon-wide token is an exception to ADR-0002's per-session tokens.
- **Turn it off before removing the app.** The hooks name the shim, so with `~/.agent-board` deleted and the setting
  still on, every session runs a missing command (a hook error, not a failure) until the hooks are taken out by hand.
- **Residual:** several daemons (dev, e2e without `AGENT_BOARD_EXTERNAL_HOOK_FILE`) share the one file; the last to
  start gets the reports until it stops.

## Codex

The mapping is in `packages/daemon/src/codex-state.ts`. It follows the State mapping in ADR-0004, plus these rules, shared with Claude Code:

- Idle until `SessionStart`.
- `PreToolUse`/`PreCompact` → running; `UserPromptSubmit`/`PostToolUse` → thinking.
- `PostCompact` with `trigger: auto` leaves the state alone.
- `SessionEnd` → done. Exit and crash handling are shared with Claude (`stateAfterExit`).
- **Subagents.** Codex's `SubagentStart`/`SubagentStop` go through the same subagent tracking, so Codex tiles
  show characters as Claude's do.

## Scheduled agents

In `packages/daemon/src/agents.ts` and `schedules.ts`.

- **`scheduled` is shown, never stored.** The hooks still put a session in one of the other states (`SessionState`).
  An agent with an enabled schedule whose session is live shows `scheduled` while it sits at its prompt: `idle`, or
  `waiting` that came from `idle_prompt` straight after `Stop`, with no permission prompt pending and its last message
  not asking anything. Subagents and external sessions are never `scheduled`.
- **A turn that ends on a question waits for you.** Claude fires `idle_prompt` about a minute into any idle stretch, so
  it can't tell a finished run from one that ended on a question in prose. So the daemon reads the agent's last message
  (`lastMessage`, from `Stop`'s `last_assistant_message`): if its last paragraph has a `?`, the scheduled agent shows
  `waiting` and lands in the needs-you inbox, and every fire time is skipped until the user answers. Otherwise
  `idle_prompt` after `Stop` means "waiting for its next run" and keeps it out of the inbox. A question asked mid-turn
  (`agent_needs_input`) or a permission prompt puts a run in the inbox too. It is a heuristic: a rhetorical question
  holds the schedule until answered, which errs towards never acting blindly. Unscheduled agents are unchanged:
  `idle_prompt` makes them `waiting`.
- **A run is the schedule's prompt typed at the agent's prompt**, the same way as an inbox answer, while the agent sits
  at its prompt (or after a failed turn). A fire time is skipped, and recorded so, while it is still working,
  rate-limited (typing would fail the same way), waiting for you, or the user has a draft at its prompt: text typed
  into its terminal and not yet submitted with Enter or cleared with Ctrl-C or Ctrl-U (`src/terminal-input.ts`;
  focus, mouse and arrow-key reports don't count). Ctrl-U (which the app sends for ⌘⌫ too) clears only the wrapped
  row the cursor is on, up to the cursor, so it ends only a draft the board can count: one line, typed with the cursor
  at its end, short enough for one row of the terminal's width. A draft of several lines (Shift+Enter, a paste), one
  that wraps, or one whose cursor moved stays a draft until Enter or Ctrl-C.
- **An ended agent is relaunched.** When a fire time comes and the agent's session has ended (stopped, crashed, or
  lost with a daemon restart), the daemon starts its harness again in its worktree under the same session id, with
  the schedule's prompt as its first message and a new hook token. Claude gets `--resume <id>`, so it
  carries on its conversation. Codex starts a new one, unless the agent was paused: then it gets `resume <id>` and carries on too. A Codex
  worktree that now has Codex config of its own, or a worktree that is gone, skips the run saying why.

## Background commands

In `packages/daemon/src/background-commands.ts`.

- **A second source, for liveness only.** An agent can end its turn while a command it started runs on (a gate, a
  build, a dev server). Hooks name such a command but don't say when it ends: Claude Code reports that by starting a
  turn, if at all, and Codex not at all. So the daemon also reads the process table (`ps`), never terminal output. It
  decides nothing but whether a command still runs; the state machine is unchanged.
- **Naming.** Claude's `PreToolUse` for `Bash` with `tool_input.run_in_background: true` records the command and when
  it started; its `PostToolUse` carries the `backgroundTaskId`. A command moved to the background after it started (Claude's timeout,
  or Ctrl-B) has only that: a `PostToolUse` with a `backgroundTaskId` records it then. A `KillShell`/`KillBash`/`TaskStop` call naming it
  drops it. Codex has no such flag: its commands are found in the process table alone.
- **Liveness.** A command runs while a shell running it (`<sh|bash|zsh|fish|dash|ksh> [flags] -c …`, Claude Code's
  `eval '…'` wrapper taken off) is a child of the agent's harness process, or of Codex's sandbox (`sandbox-exec`,
  `bwrap`) under it. Nothing deeper counts: a shell under an MCP server (`npx` runs its server in `sh -c`) or inside a
  command is not a command the agent ran, and nor are other children (`caffeinate`) or the hook forwarder's runs. A
  recorded command names the shell running exactly its text, quoting aside, one shell each; an unrecorded one takes its
  text from the shell's argv and its start from `ps`'s elapsed time.
- **Only once the turn is over.** The table is read only for live agents whose turn is over (`turnOver`), as a command
  under an agent mid-turn may be the turn's own. That is an agent at its prompt, asking you something or not, and one
  whose turn failed or hit its usage limit. It is read when a turn ends, finished, failed or interrupted, then every 5 s
  while such an agent has a recorded command or is a Codex agent. A pause reads it first for the same two, as Codex's
  hooks name no command: a Codex agent is paused only after a read. Between a turn's end and that first read, the commands the turn
  started in its last seconds count as running, so the tile doesn't flash idle; older ones wait for the read, as they may
  have ended in the turn. A read during which a turn hook comes from an agent says nothing of that agent, as it may list
  what ran before the turn: the table is read once more if the agent's turn is over by then.
- **A shell's output is for people to read, never for the daemon.** `agent.shellOutput` gives the last lines, at most 20,
  of the file Claude Code writes a background shell's output to. It is read only when a person opens the shell's card,
  and it never decides an agent's state, or anything else: it is not logged, stored, indexed for search or put in an
  event. The caller names the call that started the shell; the file's path comes only from what the daemon read in that
  agent's own transcript. It is opened only when it is the plain file Claude names (in the `tasks` folder of that session, no link
  on the way, the user's own), and only its last 16 KB are read (`packages/daemon/src/shell-output.ts`). Codex names no
  such file, and Windows can't open one without following links, so neither has any.
- **The workflows of an agent.** `Agent.workflows` lists the workflows a Claude agent runs in the background, mid-turn
  too, apart from `commands`, as no process shows one. A hook tells of each launch. None tells of an end, but Claude
  queues the notification in the transcript as the workflow ends, so the daemon reads what the transcript gains, once a
  second, only while one runs (`packages/daemon/src/workflows.ts`). Each launch is looked for a little way back too, as
  its end may have been read before its hook was taken, and a transcript the conversation leaves (`/clear`) is read to
  its end first. It ends too when the agent stops it, and with the agent's process, as Claude writes no end when it
  quits. An agent at its prompt with one running is `on-command`, and it isn't paused, rested or removed unasked, as
  with a command: that would end the workflow. One a subagent launched isn't listed.
- **What a workflow is at is for people to read too.** `agent.workflow` gives a run's phases, with how many agents each
  has running and done, and its agents, each running one with its start and latest tool call. It is read only when a
  person opens the workflow's card, and like a shell's output it decides nothing and is not logged, stored or put in an
  event. Claude Code documents none of the files it comes from (seen in 2.1.358), and agents can write there, so all of
  it is untrusted. The folder is made from the session's transcript and a run id that was checked, never from a path the
  result gives; no link is followed; and every size, count and text is bounded (`packages/daemon/src/workflow-run.ts`).
  Calls that come together share one read, and the journal is read again only once it has changed. Phases count every
  agent it names; at most 500 are listed, the running ones first of all. Planned phases are read from the script as
  text, never run. Whatever is missing or odd makes the run `unreadable`, and the app shows its name and that it runs.
  The files say nothing of how many agents are still to come, so nothing does. An agent is done once the journal has its
  result. Whether one that failed or was stopped gets a line there isn't known (no run seen had one): without it, that
  agent counts as running until the workflow ends, and from then on as `unfinished`. The folder never says that a run
  ended, so `Agent.workflows` decides which it is.
- **A workflow's agents are subagents too.** Claude fires `SubagentStart` and `SubagentStop` for them, as the records of
  runs on 2.1.358 have it: its hook docs only say that they fire for subagents. Which of them fire for one that fails or
  is cut off isn't known. Their tool hooks carry their `agent_id`. So each one stands on the agent's tile as any
  subagent does, with no rule of its own: the tile draws five and counts the rest ("+N"), and a finished one leaves the
  list after 10 seconds. The list itself has no cap; Claude runs up to 16 agents of a workflow at once unless it is set
  otherwise.
- **The shells of a working agent.** `Agent.shells` lists the commands Claude's hooks named that still run, mid-turn
  too, each with the call that started it. It is a list of its own: `commands`, `on-command`, a pause and a removal don't
  read it, so they still know nothing of an agent mid-turn. The same poll reads the table for it when no other read is under way. A shell counts only
  for a command the hooks named, by its text and by its start falling in that call's time, so the turn's own foreground
  command never does, even one with the same text. No hook tells of a call that was refused, so one that hasn't
  returned is taken to have started nothing once the same command is called again or the turn ends, unless it returns
  after all. A shell a read has found stays listed until one finds it ended, though only the newest 20 commands are kept
  for the rest. A failed read changes nothing in the list; a machine with no `ps` lists none. Codex's hooks name no
  command, so its list is always empty. A change to it is broadcast only after the hook that made it has saved the
  agent's state: sooner, an agent on a command would be told of as idle just as its next turn starts.
- **A read that fails.** `ps` failing, or taking over 2 s, says nothing of what runs: it is logged, and what is known of
  every command stays as it was until a read works. A command only the hooks named stops showing once reads have
  failed for two polls' time (10 s), as none ever saw it run, but its record stays, so the next good read finds it. A
  pause (a rest, a clock's, a board's) whose own read failed reads once more, and if that fails too is refused while the
  agent has a command on record, or is a Codex agent, as it might end one; a paused board tries again at the next good read. A machine with no `ps` at all lists no processes, as
  Windows does: it is logged once, and refuses no pause. Nothing is learnt from such a read, so records stay and what runs is unknown.
- **State.** Such an agent at its prompt, asking nothing, is `on-command`, derived like `scheduled`: out of the needs-you
  inbox. One whose turn failed, hit its limit or ended on a question keeps that state, as it still needs you, and shows its
  commands beside it. Neither may be paused, as a pause ends the commands with the session. A paused board tries again
  when the last of them ends, if no turn follows to try after: for a Codex agent, and one whose turn failed, whether its
  `idle_prompt` has fired since or not. A Claude agent that ended on a question takes the command's end up in a turn, so its
  board waits for that one. Claude's
  `idle_prompt` while a command runs leaves its row `idle`, not `waiting`, so the command's end, in the seconds before
  Claude takes up its result, never shows it waiting for you. A question, a permission prompt or a turn takes over. Once no shell of its
  commands runs, it is `idle` or `waiting` again, whatever its status says: a status that still says "running" is
  then visibly stale.
- **After an interrupt.** Hooks of the interrupted turn's work can still land, and must not bring it back. The turn in
  which Claude takes up a command's end fires no `UserPromptSubmit`, so its hooks are told from those by `prompt_id`
  (Claude's hooks reference): they name a prompt the agent had not seen when it was interrupted. A late hook moves neither
  the state nor what was found running. From a Claude whose hooks name no prompt, every such hook counts as late until
  the next `UserPromptSubmit`.
- **The npm wrapper.** Codex installed from npm is a node wrapper whose child is the real `codex`, so its shells sit
  one level deeper: the scan steps once through a child named `codex`, and no further.
- **Gaps.** Linux `bwrap --unshare-pid` adds a process level between the sandbox and the shell, which isn't followed,
  so a Codex agent sandboxed that way never shows `on-command`. A command that daemonises (`nohup … &`, `setsid`) leaves the tree and isn't seen. Windows has no `ps`, so
  agents there are never `on-command` for a command; for a workflow they are, as that needs none.

## A turn left running

In `packages/daemon/src/claude-state.ts` and `quiet-turns.ts`.

- A Claude `SessionStart` from `compact` or `clear` leaves the state alone, no longer → running. Claude compacts
  mid-turn, and also at its prompt between turns ("Compacted while idle"), and `/clear` restarts the session at its
  prompt. Neither starts a turn, so between turns no `Stop` would follow to take the agent off `running`.
- The transcript and the screen together decide a state once, as a safety net under a lost `Stop` (the exceptions at
  the top of ADR-0004).

## Waiting at its prompt

In `packages/daemon/src/hook-states.ts`, `claude-state.ts` and `agents.ts`.

- Claude 2.1.312 fires `agent_needs_input` for more than a question of the agent's own. Its binary also sends it
  when a background session it tracks becomes blocked (`<label> needs your input[: …]`), and as two dialogs of its own
  open: `Teammate setup needs your input` and `Auto mode has a classifier billing notice to acknowledge`. All of this
  is read from the binary's strings, not seen firing.
- One landing once the agent's turn is over moved it to `waiting` with no `idle_prompt` behind it, so it counted as
  away from its prompt and refused every message sent to it.
- So any `waiting` entered from `idle`, or from a failed turn, counts as at the prompt, as `idle_prompt` after `Stop`
  always did: messages and runs are typed there, and its orchestrator hears no needs-you. A rate-limited agent stays
  `rate-limited`, as through its `idle_prompt`. A notification once its turn is over doesn't replace its last message.
- Claude's own two dialogs, known by their exact text, are the exception: a question of its own up, as one asked
  mid-turn is, whether they open before its `idle_prompt` or after it (usually after: the agent is already `waiting`
  at its prompt, and only the mark changes). The agent shows `waiting` for you with the dialog's text as its last
  message, unseen and logged, and a message sent to it is refused, quoting it, as typed keys and Enter would pick a row.
  Crew events keep whether each agent needed the user at its last update, so its orchestrator hears needs-you though
  the state stayed `waiting`.
- A `waiting` entered mid-turn (from `running`, `thinking`) is a question of its own up, and so is a dialog. The
  quiet-turn net (`quiet-turns.ts`) times both. After `QUIET_TURN_MS` with no hook or output, its transcript saying its turn ended
  and its screen showing Claude's prompt, it moves to idle. That frees an agent whose `Stop` was lost before such a
  notification, or whose dialog was closed in its terminal with no hook. A question Claude really asks is a tool call
  (its transcript shows the turn under way) and stays. One left waiting is looked at again every `QUIET_TURN_MS`, as a
  dialog closed in its terminal brings no hook, but the log says so once until its next hook: a question may stay up
  for hours.
- Esc at a question asked mid-turn, or at the approval of computer use, ends the turn with no hook. The transcript then
  ends in Claude's `[Request interrupted by user…]`, so the daemon reads it at the agent's `idle_prompt` and again
  whenever the quiet-turn net looks, and moves the agent to idle. With no such line the ask is still up, and it stays.
- The daemon log says why each agent went `waiting`: the hook, its notification type and message, and whether its
  turn had ended. A message refused for a question of its own quotes that question and says to answer it in its
  terminal. No board action answers it yet.
- Limits:
  - A dialog Claude adds later, not on the list, counts as the prompt between turns: a message is typed into it, and
    no needs-you is raised. A screen check before typing was left out: no screen of these dialogs has been seen to
    calibrate it against, and a wrong one would refuse messages to agents at their prompt again.
  - Word of another session that lands mid-turn shows the agent `waiting` until its next hook, quoting that word.
  - The net can't tell a dialog closed from one drawn below an unchanged prompt box. One still up after the net's
    look counts as the prompt.

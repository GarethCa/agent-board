---
status: accepted
---
# Agent telemetry: harness hooks first, transcripts for chat, screen-scraping never

Agent state comes from each harness's **hook system**, posted to the daemon; the chat view comes from the harness's **transcript file**; we never infer state by reading terminal output.

Narrow exceptions read the screen the daemon keeps of a terminal. Two decide a step, never an agent's state: Continue on credits reads Claude's rate-limit menu, and a starting Claude agent's first prompt reads Claude's trust screen and its prompt (below). Each matches the screen text recorded from a real build and only acts on what it recognises.

One decides a state, as a safety net under a lost `Stop` (`quiet-turns.ts`). A Claude agent `running` or `thinking` (however that state came, a hook or a decision on the board) with no hook and no terminal output for 5 minutes moves to idle only if both of these hold, and the daemon log says which way it went and why:

- **Its transcript says the turn ended.** Its last entry of the conversation is a reply that called no tool. A tool call with no result yet, a prompt or a tool result means the turn is still at work, however silent. This is the main guard. Under reduced motion Claude 2.1.312 stops redrawing its spinner, so a long silent command is quiet on screen.
- **Its screen shows Claude's prompt between turns.** That means its prompt box, with no spinner line (a glyph of `·✢✳✶✻✽*`, a verb and an ellipsis) and no footer hint (`… to interrupt`, or `… to return to team lead` in team mode) over it. The hint's key follows the user's binding and a narrow terminal truncates its row, so neither sign is sure to show.

Its final message is not handed on, as no hook carried it. A hook or output while the transcript and screen are being read cancels the move. The signs were read from the 2.1.312 bundle, not captured from a running session.

## Claude Code (verified against code.claude.com/docs, Claude Code 2.1.x)

- **Injection.** For sessions the app spawns, hooks are passed per session with `claude --settings <json>`, so we never edit the user's settings. Hooks are `type: "http"` hooks to the daemon carrying the session token, except `SessionStart`: Claude runs no `http` hook for it (found in v0.6.3, when the first prompt began waiting on it), so it is a `command` hook that posts its stdin with curl, the URL and token read from the session's environment.
- **State mapping.** `SessionStart` → running · `UserPromptSubmit`/`PreToolUse`/`PostToolUse` → running/thinking · `Notification` with `permission_prompt` → needs-permission, `idle_prompt` / `agent_needs_input` → waiting · `PermissionRequest` → needs-permission (and can be **answered** from the inbox by returning `decision.behavior` allow/deny) · `Stop` → idle/done, with `last_assistant_message` as the edge payload · `StopFailure` → rate-limited or failed by error type · `SubagentStart`/`SubagentStop` (with `agent_id`, `agent_type`) → characters appear and fade · `SessionEnd` → exited.
- **Chat view.** Tail the JSONL at `transcript_path` (`~/.claude/projects/<project>/<session-id>.jsonl`). Its format is documented as internal and unstable, so parsing lives behind a versioned adapter with recorded fixtures and degrades to "TUI only" on unknown entries.
- **External sessions.** Optional, opt-in: install a global `command` hook in `~/.claude/settings.json` that forwards events to the daemon if it is running and silently no-ops otherwise. `claude agents --json` lists Claude's own background sessions.

## Codex (verified by the spike against codex-cli 0.162.0-alpha.2, an alpha build)

- **Injection.** For sessions the app spawns, hooks are passed per session with `-c` overrides (one per event), so we never edit `~/.codex`:
  - `-c 'hooks.<Event>=[{hooks=[{type="command",command="\"<HOME>/.agent-board/bin/agent-board-hook\" codex",timeout=<T>}]}]'` for each of the 12 events (`SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `SubagentStart`, `SubagentStop`, `Stop`, `Interrupt`, `PreCompact`, `PostCompact`), plus `-c 'shell_environment_policy.exclude=["AGENT_BOARD_HOOK_*"]'` (`AGENT_BOARD_*` until ADR-0010 let the board env through to the model).
  - **Forwarder.** Codex has no `http` hook type, so the hook is a forwarder that reads the payload on stdin and POSTs it to the daemon.
  - **Stable launcher.** The command is a shim the daemon (re)writes at `~/.agent-board/bin/agent-board-hook`, which execs whatever app binary is current. The command string never changes across app moves and updates. That matters because Codex's hook trust hash covers the command string (see Trust). Only the installed app writes the shim there. A dev build, a test or any daemon that honours test overrides writes it in its own data dir (`<dataDir>/bin/agent-board-hook`) unless told otherwise, so it never points the live board's hooks at a build that may be removed; its Codex agents trust that path's command string instead. Nor does such a build turn the global hooks on or off in the user's own `~/.claude/settings.json` and `~/.codex/hooks.json`: it refuses, because those would then name its data dir, which the installed app never rewrites.
  - **Tile identity.** The tile id and daemon token travel in `AGENT_BOARD_*` env vars on the `codex` process. Hooks inherit them; the `exclude` policy hides the hook URL and token (`AGENT_BOARD_HOOK_*`) from the model's shell commands (both verified). The board env, a separate board token among it, is meant for the model (ADR-0010). Treat the token as readable by the agent anyway (e.g. via the parent process's env): per ADR-0002 it can only forge events for its own tile.
  - **Timeouts.** `T` = 86,410 for `PermissionRequest`, a day and 10 s (the forwarder holds it open until the user answers; see "Codex's prompts held until answered"; it was 600 before), 3 for `SessionEnd`/`Interrupt` (Codex's cap), and 5 for the rest. The forwarder never blocks on any other event, and exits at once with no output if the daemon is unreachable. The `T` values are part of the trusted hook definition, so changing them means re-trusting.
- **Trust (decided by the maintainer).** Codex runs non-managed hooks only once they're trusted.
  - **Default: bypass flag.** The app launches every Codex agent it spawns with `--dangerously-bypass-hook-trust`. Accepted trade-off: for that session the flag also skips review for every *other* enabled hook (user, plugin, project). The first time a Codex agent is spawned, the app shows a one-time notice explaining the flag and the opt-out.
  - **Opt-out: trust once.** A per-zone setting drops the flag. Codex then shows its "Hooks need review" modal in the tile's terminal on the first launch; after "Trust all" our hooks run in every later session with no prompt (verified). That relies on the stable command string above.
  - **Worktree risk.** Hooks run outside the Codex sandbox. Worktrees inherit their repo's trust, and agents and fetched PRs write to branches, so a branch that adds or edits `.codex/hooks.json` or `[hooks]` in `.codex/config.toml` would otherwise run unprompted in the next flagged session in that worktree. Codex has no `-c` switch to turn off project-layer hooks alone.
  - **Mitigation (proposed; the maintainer's sign-off came before this risk was raised and should be re-confirmed).** Before each spawn, the daemon looks for project hook config (`.codex/hooks.json`, or a `hooks` table in `.codex/config.toml`) from the session cwd up to the worktree root. If any exists, it launches *without* the flag for that session, so Codex's own review modal gates those hooks.
  - **Rejected candidates.** A per-session `CODEX_HOME` overlay still needs trust, needs a copy of `auth.json` (refresh-token rotation can log one copy out), drops the user's config, and moves rollouts out of `~/.codex`. Managed hooks need root or MDM and apply machine-wide. Precomputing trust hashes means forging Codex's internal trust records.
  - **Last resort:** the legacy `notify` program (turn-complete only; no permission, subagent or interrupt states; also fires for Codex's hidden title thread), so tiles would only show running/idle.
- **Folder trust is separate.** The first TUI session in a git repo the user has never trusted in Codex shows a blocking "Trust this folder?" screen in the tile's terminal. `-c projects.…trust_level` can't suppress it. Worktrees (ADR-0007) inherit their main repo's trust, so the user answers at most once per repo, and Codex writes the answer to its own config.
- **State mapping** (matching the Claude mapping above):
  - `SessionStart`/`UserPromptSubmit`/`PreToolUse`/`PostToolUse` → running/thinking.
  - `PermissionRequest` → needs-permission. Verified: a hook that blocks (15s tested, `timeout=600`) and then returns `hookSpecificOutput.decision.behavior` allow or deny is honoured, and the TUI shows "Running hook" instead of its own prompt. So the inbox *can* answer, by holding the request open, but then the user can't answer in the terminal. A later decision settles whether to hold, or to return no decision at once so the TUI prompts. Read from Codex's source since: there is no maximum, and a timeout gives no decision ("Codex's prompts held until answered"). The state leaves needs-permission on the next `PostToolUse`, `Stop` or `Interrupt` (a denied call gets no `PostToolUse`).
  - `Stop` → idle/done, with `last_assistant_message` as the edge payload.
  - `Interrupt` → idle (no `Stop` follows).
  - `PreCompact` → running; `PostCompact` → idle when `trigger` is `manual` (no `Stop` follows `/compact`), and stays running when `auto` (mid-turn).
  - `SubagentStart`/`SubagentStop` (`agent_id`, `agent_type`; the child's `turn_id`; `SubagentStop.agent_transcript_path`) → characters.
  - `SessionEnd` → exited.
  - **No waiting state.** Codex has no `idle_prompt`-style notification, so Codex agents never enter `waiting`; they reach the needs-you inbox only via needs-permission.
  - **Before the first prompt.** In the TUI, `SessionStart` fires with the first prompt, not at launch, so a freshly spawned tile is `idle` until then (or the app passes the first prompt as an argument).
  - **Rate limits and failures.** No hook reports them; they come from the transcript adapter.
- **Chat view.** Tail the rollout JSONL at `transcript_path`, which is always present: `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<local-timestamp>-<session_id>.jsonl`. It goes behind the same versioned-adapter pattern. Rollouts hold account IDs and full system prompts, so any rollout fixture must be scrubbed; none is committed yet. `codex app-server` (JSON-RPC) is the richer structured option but would replace the native TUI, so it is not v1.
- **External sessions.** Rollouts under `$CODEX_HOME/sessions/`, with titles in `$CODEX_HOME/session_index.jsonl`, can be discovered without hooks.
- **Alpha build.** Payload fields, trust keys and TUI screens are undocumented and may change. Re-capture with `scripts/codex-capture/` when Codex is upgraded.

## Consequences

- Fake `claude`/`codex` binaries in the test suite must emit the same hook calls and transcript lines as the real CLIs, driven by scripted scenarios. Real Codex payloads and ordered scenarios live in `fixtures/codex/` (its README lists per-event field sets and what is not covered).
- "Thinking" vs "running" is a heuristic (between a prompt/tool result and the next tool call); it is cosmetic and allowed to be wrong.
- A Claude agent's own tools can read its hook token, and this is accepted. The token is in Claude's env (`AGENT_BOARD_HOOK_TOKEN`, set where `agent-spawns.ts` starts it) because three things Claude runs read it there: its `http` hook header, its `SessionStart` command hook (`CLAUDE_SESSION_START_COMMAND`) and its status line command (`claudeStatusLineCommand`). Claude Code can't hide one variable from its Bash tool. Each session has its own token, so a process that reads it can forge hook events only for that agent's own tile. It can also post a plan usage reading to `/usage`, and that reading is the board's one (ADR-0025): the toolbar, `agent-board usage` and the MCP `usage` tool would show what it posted. That is accepted too, because the app only shows the reading and never acts on it, and the process runs as the user, who could write the same data directly. Codex agents have the token removed from their tool shell (`shell_environment_policy.exclude` on `AGENT_BOARD_HOOK_*`, ADR-0010).

## Amendments

**Update**: the Claude mapping as built (`packages/daemon/src/claude-state.ts`):

- A spawned agent is idle until its `SessionStart`.
- `SessionStart` and `PreToolUse` → running. `UserPromptSubmit` and `PostToolUse` → thinking.
- `Stop` → idle, never done. An agent is `done` once its session ends: on `SessionEnd`, or on a clean exit (code 0).
  The `exited` above is not a separate agent state.
- A crash, a non-zero exit or a kill → failed. So is an agent whose session a restarted daemon finds lost.
- `StopFailure` → rate-limited when `error` is `rate_limit`, otherwise failed. Claude is still running then, and its
  next prompt moves it on, so `failed` doesn't always mean the process has ended. A rate-limited agent stays so
  through its `idle_prompt`: Claude still shows its rate-limit menu, or `continue` at its prompt, until a turn starts.
- Hooks that land after the process exited (in flight when it was killed) are ignored.
- `Notification`s other than `permission_prompt`, `idle_prompt` and `agent_needs_input` leave the state alone, as do
  `SubagentStart`/`SubagentStop` and any event the mapping doesn't know.
- `PermissionRequest` is answered at once with no decision, so Claude's TUI prompts as usual. Answering from the
  inbox is a later amendment.

**Update**: Claude subagents as built (`packages/daemon/src/subagents.ts`):

- `SubagentStart` adds a running subagent (`agent_id`, `agent_type`) to its agent; `SubagentStop` marks it `done` with
  `last_assistant_message` as its result. A finished subagent stays on the agent for 10 s so its tile can show it
  leave. After that the daemon no longer reports it. There is no timer: it is pruned whenever the agent is next read
  or hooked, so no broadcast says it went (the tile has long stopped drawing it).
- Hooks fired inside a subagent carry its `agent_id` and move it through the agent mapping above. They still move the
  parent agent as before.
- The parent's `Stop` makes still-running subagents `idle` (background subagents outlive the turn); its `StopFailure`
  makes them rate-limited or failed. When the parent's process exits, its live subagents end with it: `failed` if the
  agent failed, otherwise `done`.
- Subagents live in the daemon's memory only, on the `Agent` it sends clients. They can't outlive the daemon, as their
  agent's session can't.

**Update**: external sessions as built (`packages/daemon/src/external-hooks.ts`, `external-sessions.ts`):

- **One opt-in for both harnesses.** The global `command` hook goes into `~/.claude/settings.json` and also
  `~/.codex/hooks.json` (the rollout scan above is not used). Codex treats it as any user hook: it asks for review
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
- **Status file.** A session whose worktree has `.agent-board/status.json` shows its state, summary and doc paths;
  if the file names a `session_id`, only that session does.
- **Hook files are the user's.** Install and uninstall edit through symlinks (dotfile managers), keep the file's
  layout, and leave every other hook alone. The daemon-wide token is an exception to ADR-0002's per-session tokens.
- **Residual:** several daemons (dev, e2e without `AGENT_BOARD_EXTERNAL_HOOK_FILE`) share the one file; the last to
  start gets the reports until it stops.

**Update**: Codex as built (`packages/daemon/src/agents.ts` `codexLaunch`, `codex-state.ts`,
`codex-config-guard.ts`, `hook-forwarder.ts`). Checked against the real `codex-cli 0.162.0-alpha.2`, run on a local fake
Responses API so no tokens were spent: a throwaway `CODEX_HOME` with a custom `model_provider`, and the TUI driven in a
PTY.

- **Forwarder.**
  - The shim runs the app's own executable as Node: `agent-board hook codex`.
  - It posts stdin to `$AGENT_BOARD_HOOK_URL` with `$AGENT_BOARD_HOOK_TOKEN` and prints the answer.
  - It gives up half a second before Codex's timeout. Both come from one table, `CODEX_HOOK_TIMEOUTS`; the `T` values
    are as recorded above.
- **Mapping.** As the State mapping above, plus the rules:
  - Idle until `SessionStart`.
  - `PreToolUse`/`PreCompact` → running; `UserPromptSubmit`/`PostToolUse` → thinking.
  - `PostCompact` with `trigger: auto` leaves the state alone.
  - `SessionEnd` → done. Exit and crash handling are shared with Claude (`stateAfterExit`).
- **Subagents.** Codex's `SubagentStart`/`SubagentStop` go through the subagent tracking too, so Codex tiles
  show characters as Claude's do.
- **PermissionRequest is not held.** The daemon answers at once with no decision, so Codex prompts in its terminal, as
  for Claude. Holding it for an inbox answer is a later amendment.
- **Mitigation, widened and fail-closed.**
  - The flag is left out when *any* entry named `.codex` exists from the session's start folder up to the worktree
    root, not only hook config. That is where Codex loads project config from, and any config there can add hooks.
  - It is checked with `lstat`: a dangling symlink counts, since its target could appear later.
  - A path that can't be checked counts as present.
  - Deeper `.codex` folders are ignored: Codex doesn't load them for that session.
  - The check runs on every launch through `codexLaunch`. There is no resume yet, and it must go through the same
    function.
- **Asked before spawn.**
  - When the check finds config, `agent.spawn` fails with `AGENT_ERROR.projectCodexConfig`. The new worktree is
    removed again.
  - The agent's starting tile keeps the failure (`AgentStart.confirm`). Its Retry shows why and offers "Start anyway"
    (`agent.retryStart` with `allowProjectCodexConfig`), which starts Codex without the flag.
- **"Trust all" bundles hooks (verified).** Codex's review lists the project's hooks with ours, each with its source
  (project config path, or session flags) and command. `t` in the review list trusts *all* of them; that was verified
  by accident, as it wrote 9 trust records. Trusting one hook at a time was not verified. So the warning tells the user
  that trusting all trusts both, and to read the repo's hooks first. It does not promise a per-hook path.
- **Session starts inside a running TUI (verified).**
  - Codex reads hook config when a session starts.
  - Later in the same turn, the next turn, a subagent (`spawn_agent`) and `/compact`: config the agent wrote
    mid-session did not run.
  - `/new` and `/fork`: it **did** run, unreviewed, under the still-active flag.
  - `/resume`: inconclusive. The picker reopened the current chat. Assume it reloads too.
  - So, while a flagged Codex agent runs, the daemon guards it (`guardCodexConfig`):
    - It watches every folder from the start folder up to the worktree root, and checks again on each of the agent's
      hooks.
    - It polls once a second, because macOS drops watch events (seen in tests, just after a watch starts).
    - A folder it can't watch counts as found.
    - Once a `.codex` appears, the daemon kills the session and records why in `agents.notice`, which the tile shows.
      The agent ends `failed`, and its work stays on its branch. Verified against the real codex: an agent with
      `danger-full-access` that wrote `.codex/hooks.json` was stopped before its tool call finished.
  - This holds whatever the sandbox. Under `workspace-write` (`codex sandbox -P :workspace`), `<cwd>/.codex` can't be
    written at all, but users may run `danger-full-access` or approve escalations.
  - **Residual:** `/new` also offers "New worktree", a managed checkout outside the guarded folders. A `.codex`
    committed on the agent's branch would load there. That is reachable only with write access to `.git`, which
    `workspace-write` denies.
- **Shim.**
  - Checked before each Codex spawn and rewritten if it differs (another daemon may point it at its own app).
  - The folder and the shim are `0700`.
  - A shim that can't be written only refuses Codex spawns; the daemon still starts.
  - **Residual:** a second daemon (dev or e2e without `AGENT_BOARD_HOOK_SHIM`) can repoint the shared shim while
    agents run. Their hooks then run the other app until the next Codex spawn or daemon start rewrites it.
- **Env exclude.** `-c shell_environment_policy.exclude=["AGENT_BOARD_*"]` *replaces* any `exclude` list in the user's
  Codex config for agent sessions. Merging would mean reading Codex's layered config (profiles, project layers), so it
  is left as a known gap.
- **Opt-out (verified).** Without the flag, Codex lists agent-board's 12 hooks for review. If the user continues
  without trusting, the turn runs without them and the tile stays idle. The dialog says so when the setting is off.
- **One-time notice.** The renderer explains the flag and the per-zone opt-out ("Skip Codex's hook review in this
  zone") before the first Codex agent that would use it. The setting is saved when the agent starts. The notice counts
  as seen once that spawn succeeds, and is remembered per app profile.

**Update**: the needs-you inbox as built (`packages/daemon/src/permissions.ts`):

- **Holding.** `PermissionRequest` is no longer answered at once. The daemon holds the hook's HTTP response open for
  up to 20 s. Claude's hook `timeout` for that event is the hold plus 10 s, so the daemon always answers first. The
  inbox answers with `hookSpecificOutput.decision.behavior` `allow` or `deny` (plus `message` for a deny).
  Unanswered, the hold lapses with an empty reply and Claude prompts in its terminal. That is the TUI fallback.
- **Several prompts at once.** Every request is held as its own permission prompt, keyed by request and tagged with
  the asking subagent's `agent_id`/`agent_type`, so parallel subagents can ask at once.
  - While any prompt is pending (held, or lapsed and asking in the terminal), the agent is `needs-permission`,
    whatever a sibling's or a parallel call's hook says.
  - Only a hook from the agent or subagent that asked settles its prompt:
    - a `PostToolUse` of the same tool and input (it ran);
    - `Stop`, `StopFailure`, Codex's `Interrupt` or `UserPromptSubmit` (for the agent);
    - `SubagentStop` (for a subagent).
  - `PreToolUse` and other calls settle nothing, since they may run beside it. A prompt denied in the terminal
    therefore stays listed until the asker's turn ends.
  - Once a hook settles the last prompt, an agent left at `needs-permission` is `running`. So is an agent straight
    after an inbox decision, unless prompts remain.
- **Verified since (below, "Prompts asked beside the hold"): real Claude does.** Does real Claude show its own permission dialog while the hook is
  held? The docs say hooks and a `--permission-prompt-tool` race ("whichever decides first applies"), which suggests
  it does.
  - If it does, an answer typed in the terminal settles the prompt by the rules above, and the held hook is released
    with no decision.
  - If it doesn't, the terminal is blocked for up to the hold. The fake claude models this case. That is why the hold
    is 20 s, not longer, and why the session window says the request is held for the inbox, with a countdown.
  - Record the result here, and lengthen the hold if the dialog does show.
- **Codex too (supersedes the earlier "PermissionRequest is not held").** Codex agents' hooks go through the same holds.
  - The forwarder waits up to 599.5 s on `PermissionRequest` (`CODEX_HOOK_TIMEOUTS`), well past the 20 s hold, and
    prints the daemon's reply.
  - Codex reads the same `hookSpecificOutput.decision.behavior`, so an inbox decision settles the call. A lapse
    prints nothing, and Codex prompts in its terminal.
  - Codex's `Interrupt` also settles a prompt, since it ends a turn with no `Stop`.
  - The hold is verified for Codex (a blocking hook's decision is honoured and the TUI shows "Running hook"),
    so its terminal is blocked while a prompt is held. This is the same case as the fake claude, with the same 20 s
    cap. Superseded by "Codex's prompts held until answered" below: it is held until the user answers.
- **Allowing for the session.** A request from Claude carries `permission_suggestions`, the rules its menu's "don't ask
  again" would add. An allow with `scope: 'session'` (`agent.decidePermission`) replies with them as the decision's
  `updatedPermissions`, each with its `destination` set to `session`, so the grant ends with the run and nothing is written
  to a settings file. A prompt shows it only where the suggestion can be put in words (`sessionGrant`: "npm run:*", "all edits"), and the
  button names it; the daemon refuses it otherwise. `agent.releasePermission` lets the harness ask in its terminal at once, as a
  lapse does, for the pane's Review…. Codex's hook reply takes only `allow` or `deny` as far as is known, so a Codex prompt has no such
  button: its "for this session" choice is its terminal's.
- **Answering a waiting agent.** The daemon types the text into its PTY and submits it with `\r` 50 ms later. Line
  breaks are flattened to spaces, and answers to one agent are typed one at a time. A line over 512 bytes goes as a
  bracketed paste instead: Claude 2.1.312 kept only the end of a longer line typed as keys (2,691 characters sent, the
  last 695 in its transcript, starting mid-word, a cut that falls on the 1 KiB reads a macOS terminal gives), while
  first prompts of 4 to 6 KB, always pasted, arrived whole.
  A paste of over 800 characters or three line breaks is then folded by Claude to `[Pasted text #1 +3 lines]` and
  wrapped in `<pasted_content>`, so the model reads the user's words as pasted material. So a long message at a Claude
  agent goes as smaller pastes, none over 600 characters or two line breaks, all in one write. A message starting
  with `!` or `/`, one with an image, one over 30,000 characters and one of over 199 pieces go as one paste, which
  reaches the model as pasted, though the chat shows it in full. Measured by hand at Claude 2.1.318's prompt, in a 200-column
  terminal unless said: 800 characters and 3 lines stayed text, 801 characters and 4 lines folded; two pastes of 500 characters
  stayed apart at every gap from 0 to 500 ms; 28,885 characters in 58 pieces in one write arrived exactly, whitespace-only
  pieces and pieces ending in a space included (that one ran in bash mode, left on by the `!` probe below), and 29,163 in
  55 written apart arrived exactly as a prompt, with no wrapper; a tab became four spaces; at 8 rows a paste of 2 lines
  folded, where at 12 rows 3 did not; a small first piece starting with `!` put the prompt in bash mode, which stayed on, so
  Enter ran it. One Ctrl-U cleared only one wrapped row of a line, and one per row, with more than needed, cleared it.
  Then at Claude 2.1.322, every prompt stopped by a `UserPromptSubmit` hook before the model and its text compared:
  every piece in one write, submitted as a prompt, arrived exactly, unwrapped, at 199 pieces (398 short lines, and 398
  lines of 40 characters, also with every core busy), at 28,831 characters in 58 pieces, at 3,000 CJK characters, and for
  a 12-question answer and a 20-line message with tabs; a paste's start marker split across two writes 1, 20 and 100 ms
  apart did no harm; a message ending in `@pack` or `/tmp/fo` arrived as sent, though in an empty folder, with nothing for
  Enter to pick as a suggestion, so what a suggestion does was not measured. One whole paste starting with `/` arrived
  wrapped, in full, not run as a command; after one whole paste starting with `!`, or pieces starting with it, the board's
  Clear left the prompt out of bash mode.
  Not measured: a long message at a Claude agent mid-turn, and any of this under Codex, which
  takes one paste on recollection that it expands one as it submits it, with no wrapper.
- **Last message.** The agent keeps what it last said to the user, in memory, as the inbox's context: its own `Stop`'s
  `last_assistant_message`, or the `message` of an `agent_needs_input` notification. A `UserPromptSubmit` clears it.

**Update**: scheduled agents (`packages/daemon/src/agents.ts`, `schedules.ts`):

- **`scheduled` is shown, never stored.** The hooks still put a session in one of the states above (`SessionState`).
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
  the schedule's prompt as its first message and a new hook token. Claude gets `--resume <id>`, so it carries on its
  conversation; Codex gets a fresh launch (`codexLaunch`, the same as a spawn), so it starts a new one. A Codex
  worktree that now has Codex config of its own, or a worktree that is gone, skips the run saying why.

**Update**: the chat view as built (`packages/daemon/src/transcript-adapters.ts`, `transcripts.ts`):

- **Where the transcript is.** The daemon keeps the `transcript_path` the agent's own hooks name (not a subagent's: a
  Codex `SubagentStart` names the child's rollout) on its row. Until its first hook the chat shows "No conversation
  yet".
- **"Degrades to TUI only on unknown entries" is per transcript, not per entry** (to be confirmed by the maintainer). Real
  Claude transcripts are mostly bookkeeping entries (attachments, queue operations, titles, hook summaries) and gain
  new kinds with every release, so an unknown entry *type* inside a known format is skipped. The whole transcript is
  unsupported, and the chat shows a "Terminal only" notice saying why, when:
  - any entry, anywhere in the file, is from a major version older than the adapter's (Claude Code 2.x; Codex 0.x,
    from `session_meta.cli_version`), or one it can't tell;
  - a line isn't JSON, an entry lacks its format's envelope (Claude: a string `type`; Codex: `type` and a `payload`
    object), or a rollout doesn't open with `session_meta`;
  - an entry the chat is made of doesn't match: a Claude `user` or `assistant` entry without its `version` or its
    `message` object;
  - a line runs past 16 MB.
- **A newer major version is read as far as the adapter can.** Formats mostly outlast a release, so a transcript from
  a newer major (a session started, or resumed, under one) goes through the current adapter all the same: what it
  reads is kept, and a line that isn't JSON, lacks its envelope, or is a chat entry that doesn't match is skipped
  instead of ending the transcript. A line over 16 MB still ends it. The chat shows one line above it ("Claude Code
  3.x: some messages may be missing"), and the daemon log names the version once a session, so a format break is easy
  to spot.
  - Only the lines the chat is made of (Claude: `user`, `assistant`, `system` and a `queued_command` attachment;
    Codex: `response_item`) and the lines it can't read count toward the decision. Bookkeeping is most of a real
    transcript (about three lines in four, and eleven in twelve near its start) and is read as nothing either way, so counting it would hide messages
    that can no longer be read.
  - It falls back to unsupported, for good, when more than half of the first 50 counted lines from the newer version
    on can't be read. Until 50 are counted, it is unsupported while more than half so far can't be, once five are,
    and reads again once most can; so one unreadable line doesn't take away a resumed session's chat.
  - Which comes first decides a Claude message entry with no `version` at all: after a newer-major line it is skipped
    as unreadable, before one it is a format the adapter doesn't know and ends the transcript, as it did before.
- **A message sent mid-turn, where Claude took it.** Claude Code 2.1 writes a message typed while a turn runs not as a
  `user` entry but as an `attachment` of type `queued_command` (`commandMode: "prompt"`, its text in `prompt`), at
  the step of that turn where it handed it to the model, after a tool call. The chat reads it there as the user's
  message. A subagent's report (`isMeta`) is left out, as its `user` form is. A background task's notification
  (`commandMode: "task-notification"`) is a `notified` entry, as its `user` form is.
- **How a shell left running ended.** Claude gives the exit code of a background command only in its
  `<task-notification>`: `completed` (finished), `failed`, or `killed` and `stopped` (stopped; `stopped` after a restart,
  one notification for several tasks). The `notified` entry carries it as `shell`, with the call that started the
  command; one that lists several shells is an entry for each. Subagents and monitors report with the same tag, so it
  counts only for a task that a call's result gave as its `backgroundTaskId` (`background` on the `tool-result` entry), and only
  the text before the summary is read for ids, as a subagent's result can quote any. The same notification can come twice (queued, then
  taken): the first says it, the next is a plain `notified`. One that comes mid-turn follows a call's result, and
  doesn't start the turn's time again. A transcript read from its tail, which never saw the call, says nothing of it.
- **What the chat leaves out, as the TUIs do.** Claude: `isMeta` and sidechain entries, server tools, compact
  summaries, and slash-command and system-reminder text. Codex: `developer` messages, and user messages Codex tags as anything but
  `user.text` (its environment context); `event_msg`s, which repeat `response_item`s, except `turn_aborted`.
- **Live states from the transcript.** Each entry carries `at`, the `timestamp` of its line (both harnesses write one),
  so the chat can time thinking, calls and turns without hooks. Thinking is an entry of its own: a Claude `thinking`
  block (its text, which Claude mostly leaves out: real 2.1.30x transcripts have it empty in about nine blocks in ten)
  or a `redacted_thinking` one, and a Codex `reasoning` item (its summary; the reasoning is encrypted). A compaction is
  a `compacted` entry, from Claude's `system` entry of subtype `compact_boundary` and Codex's `compacted` line; the
  summary after it is left out. Other `system` entries (`stop_hook_summary`, …) are skipped.
- **Timing a turn.** Many lines that start or move a turn make no entry (a background task's queue operations, hook
  progress), so the entry before a thinking block can be the previous turn's reply, hours earlier. Thinking therefore
  carries `since`, the latest timestamp of a line of the conversation before it (a `user`, `assistant` or `system`
  line, or a queued message), entry or not: the latest, as Claude stamps a message queued during a turn with when it
  was queued, earlier than the lines around it. Claude's other records, such as `deferred_tools_record`, are written
  within a millisecond of the thinking, either side of it, so they don't count. Claude writes one thought as several
  thinking blocks in a row; the chat shows them as one, for as long as all of them. A background task's report, which Claude gives the
  model as a `user` entry starting `<task-notification>`, is a `notified` entry, so the chat can time a turn it starts.
  A turn's length is Claude's own `system` entry of subtype `turn_duration` (`durationMs`), a `turn-ended` entry,
  written after its last reply in about nine turns in ten; without it, the chat counts from the prompt or notification
  that started the turn to its last reply.
- **A call turned down.** When the user interrupts a tool call or turns it down, Claude writes its result as an error
  ("The user doesn't want to proceed with this tool use…"), then `[Request interrupted by user for tool use]`, a
  notice with `forToolUse`. The chat reads that pair as the call stopped, not failed. A plain `[Request interrupted by
  user]` after a call that failed leaves it failed.
- **Compacting, live.** Claude now sends `PreCompact` and `PostCompact` too (13 events). Neither moves the state: an
  automatic compaction is mid-turn, and `/compact` ends at `PostCompact`. `Agent.compactingSince` is when the agent's
  own `PreCompact` came, until `PostCompact`, its turn ending (`Stop`, `StopFailure`, Codex's `Interrupt`, an interrupt
  from the board), its next prompt or its session ending; the chat shows "Compacting…" while it is set.
- **Not read yet.** Claude shows its usage limit's reset time, its API retries and a running command's output only on
  its screen, and no transcript entry or hook carries them, so the chat doesn't show them. A turn's cost needs a price
  table, so the chat shows only its time.
- **Subagents.** A Claude subagent's own transcript (`<session>/subagents/agent-<id>.jsonl`) is read when its call is
  opened, and followed until the call has its result, found by the `agentId` on the call's result or the `toolUseId` in its `.meta.json`. Codex records the
  messages between agents (`agent_message`) in the parent's rollout, so they show with the calls around them; the task
  handed on is encrypted, so only its recipient shows.
- **Reading, bounded.** `agent.transcript` returns the entries from `since`, parsing only the bytes appended since the
  last read, a megabyte at a time, up to the last line break. A file over 8 MB is read from its first line (Codex's
  session line) and then from 8 MB before its end. A session keeps its latest 500 entries, the daemon 8 sessions, and
  a read returns at most the latest 200, saying when earlier ones aren't sent (`earlier`); the chat says those are in
  the terminal. Tool output and inputs are clipped to 4,000 characters. A file replaced or cut short starts a new
  `generation`, seeded from the clock so none repeats across daemon restarts.
- **Pushed, not polled.** While the daemon keeps a session's read, it watches the file (`fs.watch`) and, 25 ms after a
  write (writes closer together are one change), tells every client `agent.transcriptChanged`. The chat then reads at
  once, and again whenever the agent's state changes; a file not written yet can't be watched, so it also reads every
  3 s while it shows. A Claude subagent's conversation, open in its call, is still read every 750 ms until the call has
  its result. Any read starts the watch, not only a chat's (the CLI's and MCP's reads too); at most 8 files are watched,
  and a change costs every client one small event, so a reader does not ask for it.
- **A sent message shows at once.** The chat's message box shows what it sent as a bubble straight away, saying how it
  is getting on: sending, queued (it was sent mid-turn: Claude takes it at the turn's next step, Codex once the turn
  ends), waiting for the session to start,
  not sent (with Retry), not delivered (its session never came up), or not seen in the transcript (a turn started and
  ended since, with no copy). Once the daemon has answered, its bubble can be discarded.
  - It goes, in the same render, once the transcript has its copy: a message of the user's written after it whose
    words are its words (spacing, a paste's wrapper and an image don't count), or the words of it and the messages sent
    after it, in order, as two sent in one turn can reach the agent as one message. A copy confirms only the messages
    it is made of, and those still waiting are then placed after it, so the same words sent twice need two copies.
  - A message is placed at the end of the transcript the chat had as it was sent. One sent before the chat's first
    read is placed at the end of that read, and one from before the transcript was read afresh (a new generation) at
    the end of the new one; one sent while there was no transcript, at the start of the first. A copy already in that
    read is then missed, and the message ends up not seen: better than an older copy confirming it early.
  - A command (`/compact`, `!ls`) never comes as a message (the harness keeps it out of the conversation), so its
    bubble goes once the daemon has typed it.
- **A pasted block folds.** Claude Code's wrapper round a pasted block (`<pasted_content id="…">`, closed by the same
  id) shows as a folded "Pasted text (N lines)" block in any user message in the chat, a message from the board or
  another agent's too; the terminal and the transcript keep it as it is.
- **Codex calls.** Codex 0.162 runs shell commands as scripts for its `exec` tool (`custom_tool_call`); a call failed
  when its report says `Script failed`, it was `aborted`, or its `exit_code` wasn't 0. The fake `codex` writes this
  shape, and the fake `claude` a shell's stdout as the result's text, as the real CLIs do.
- **Fixtures.** `fixtures/claude/transcripts/` and `fixtures/codex/rollouts/` are hand-written in the entry shapes of
  real Claude Code 2.1.296 transcripts and codex-cli 0.162.0-alpha.2 rollouts, with no real content: copying real files
  in was not allowed, and they hold prompts, account IDs and system prompts.

**Background commands**, as built (`packages/daemon/src/background-commands.ts`):

- **A second source, for liveness only.** An agent can end its turn while a command it started runs on (a gate, a
  build, a dev server). Hooks name such a command but don't say when it ends: Claude Code reports that by starting a
  turn, if at all, and Codex not at all. So the daemon also reads the process table (`ps`), never terminal output. It
  decides nothing but whether a command still runs; the state machine above is unchanged.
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
- **The npm wrapper.** Codex installed from npm is a node wrapper whose child is the real `codex`, so its shells sit
  one level deeper: the scan steps once through a child named `codex`, and no further.
- **Gaps.** Linux `bwrap --unshare-pid` adds a process level between the sandbox and the shell, which isn't followed,
  so a Codex agent sandboxed that way never shows `on-command`. A command that daemonises (`nohup … &`, `setsid`) leaves the tree and isn't seen. Windows has no `ps`, so
  agents there are never `on-command`.

**The first prompt, typed**, as built (`packages/daemon/src/agent-spawns.ts` `launch`, `deliveries.ts` `firstPrompt`):

- **Off the command line.** An agent's harness, Claude's or Codex's, starts with no task in its argv: `ps` shows its
  binary, flags, session id (or `resume <id>`) and settings, never the prompt. Any `pkill -f <word>` run on the machine matches every process whose
  command line names the word, so a prompt in argv let another agent's `pkill -f vite` end every agent whose task
  mentioned vitest. Every launch goes through `launch`: a spawn, a reviewer, a restart, a retried start and a wake with
  a message alike.
- **Typed once its session is up.** The task is queued in the agent's typing queue (the one delivered messages use) at
  launch. It is typed, as a bracketed paste, on the session's `SessionStart` (Claude fires it at launch; Codex's
  screen stands in for it, below), then
  submitted as any delivery is. Only `SessionStart` says the session is up: any other hook of its own is of a turn the
  user began by hand, which the task would be pasted into, left unsent. Until then nothing else is typed at the agent:
  a message or scheduled run sent meanwhile is **queued** behind the task (`Agent.queuedUntilUp`, and `send` says
  "queued until it's up") and typed after it, in order, as the user's own message is; a pause is refused. A hand-off
  is busy at once, as for an agent at work, so its edge keeps it and tries again, never holding its sender handing off
  for as long as the agent takes to come up. One relaunched before it came up keeps what was queued for its new
  session. Nothing queued is ever dropped unsaid: one never typed (its session ended first, its prompt holds the task
  unsent, a question or permission prompt is up when its turn comes, or the daemon shuts down first) is kept on the
  agent (`Agent.undelivered`, in the database, so a daemon restart shows it again) and flagged to the user, a flag that
  outlives its session, opening it and a restart, until the user resends it (`agent.resendUndelivered`, an ended agent
  started again with the first) or clears it. One another agent sent goes back to that agent instead, as a notice
  typed at its prompt, and the receiver shows nothing for it (as for a message waiting for a turn's end, ADR 0011). A
  flag the agent already had stays: its reason goes on in that one's, and it stands again once that is resent or cleared. An
  **unsent message**'s flag folds in the flag before it the same way, and either of the two may stand in place of the
  other: whichever is over first leaves the other standing in place of what it held, never a copy of itself. A flag
  the agent raised for its orchestrator goes to the user while folded in, as its reason shows on the user's flag.
  A flag the agent raises after them stands in place of both (and of its own earlier one they carried), until it is
  cleared, read away or its session ends: then whichever of the two still holds stands again, never only on the tile.
  Clearing the agent's flag while one of them shows (`needs_you` with clear, or its orchestrator's `send`) takes its
  own reason off that one and leaves the rest standing. Once its session ends, only what was never delivered stands,
  without the agent's own reason, which it can no longer answer.
- **A launch with no task waits too.** A Claude or Codex agent started with no task, or relaunched (woken, resumed,
  restarted) with no new prompt, is held the same way until its session is up: nothing is typed at it, and what is
  sent meanwhile is queued, as above, so a message is never typed into the harness while it loads (its splash, a resumed
  conversation being redrawn, its trust or startup screen), where it would sit at the prompt, unsent. The trust screen and the
  stall below apply as for a task. With no task to paste into a turn begun by hand, any hook of its own but `SessionEnd`
  says its session is up, not only `SessionStart`. A stalled one's flag names no Send, as there is no task to send. One with
  nothing queued can be paused before it is up, as it holds nothing a pause would lose. Codex fires no hook
  before a first prompt, so its composer drawn says its session is up, as for a task (a startup screen over it holds
  what is sent until the user answers it), and a stall flags it. A resumed conversation, which Codex redraws above
  its composer first, is not read as that composer: its past prompts carry the same glyph, so the composer counts
  only with the status line under it at the foot of the screen (followed by the shortcuts hint at most, never a
  reply). Left open is a past prompt drawn last with no reply yet, its last line looking like the status line. A
  hand-off refused as busy
  meanwhile waits for its edge to try again, so a message sent after it, queued here, may land first.
- **Claude's trust screen.** In a folder Claude has never opened it shows a trust screen first ("Quick safety check
  … ❯ No, exit / Yes, I trust this folder" in 2.1.312) and fires no `SessionStart` until it is answered. While the
  task waits, the daemon reads the agent's screen (`startup-screen.ts`) a moment after its output, on the daemon's
  clock. It is the trust screen only with its title or its yes row on it, never a `No, exit` row alone. On the trust
  screen the agent is flagged to the user, never its orchestrator, which can't answer it and shouldn't decide it:
  `Claude is asking whether to trust this folder: <path>` (opening the agent leaves this flag up), and its tile and
  the Needs-you row offer **Trust folder** (`agent.trustFolder`). Only that click, or the zone setting below, answers
  it, through `answerTrustScreen`, which any caller may use: Down, then Enter once the screen shows the pointer on the
  yes row, so Enter never lands on `No, exit`. Claude records the trust itself; the
  board never writes `~/.claude.json`. Nothing is typed there otherwise, Send included.
- **A zone that trusts its folder.** The user can opt a repo or folder zone in (**Trust this zone's folder for new
  agents**, `Zone.trustsFolder`: off by default, offered in Add zone and in the zone's menu, where it is turned off
  again). The daemon then answers the trust screen of an agent in that zone itself, through the same
  `answerTrustScreen`, instead of flagging the user: no click, and the task is typed once Claude is up. It applies only
  to an agent of the zone's repo running in the zone's own folder, or that folder in a worktree the app made for it
  (ADR-0007), read when the screen shows, so turning it off applies to the next agent. Only a zone with a repo has it:
  unbinding, or a clone that fails, turns it off, and a group can't be opted in. After Enter the daemon holds the screen
  as answered until Claude has drawn past it, so a read mid-redraw never flags the user. The decision is logged (`trusted <id>'s folder by its
  zone's setting`) and kept on the agent (`Agent.trustedByZone`) for its tile's "trusted by this zone's setting". If
  the pointer can't be moved to the yes row, it falls back to the user's flag and Trust folder. It answers Claude's own
  screen, as the click does, and never writes `~/.claude.json`.
- **Its prompt, seen.** Once the trust screen has been answered (by Trust folder or in the terminal), or the agent has
  been given up on (below), Claude's prompt on its screen (a pointer line between the rules framing it) types the task
  as `SessionStart` would. The read just after the trust screen goes may catch Claude mid-redraw, so a screen that is
  neither is only flagged if a later read still finds it so. Before then only `SessionStart` does, so a prompt drawn as Claude starts is never typed at
  ahead of its hooks. Whichever comes first types it, once.
- **Never blind.** A session whose `SessionStart` hasn't come and whose screen shows neither (another startup screen,
  hooks turned off or failing) is never typed at, as Enter on a startup screen would answer it. Once it is given up on
  (its `starting` limits, or a minute after a relaunch with no `SessionStart`), the tile shows the task, untyped, with
  Send and, in plain text, to answer its terminal first: the user types it once its terminal is at its prompt
  (`agent.typeFirstPrompt`), the fallback. The agent is flagged too (`Agent.flag`), with the last lines its terminal
  shows, so its orchestrator, else the user, hears of it away from the board, unless it already flags something of its
  own. Like any flag, the flag goes when the user opens the agent, and it also goes once the task is typed or the
  session ends; the tile keeps offering the task until it is typed. A `SessionStart` coming later types it as usual,
  but not one after a compaction (`source: compact`), which can come mid-turn. A session that ends first types
  nothing.
- **State.** Until that prompt's own `UserPromptSubmit`, the agent stays `starting`, its row `idle` (at its prompt), for
  a minute more from its `SessionStart`: its `SessionStart` no longer shows it `running`, and what it prints from then
  on (its prompt) is neither its startup output nor a sign of hooks not arriving. One that exits in between is a failed
  start, as before.
- **Codex: its screen says it is up.** The Codex TUI fires `SessionStart` with its first prompt, not at launch, and
  has no option to read the prompt from a file or stdin, so its task is typed once its screen shows its session up
  (`codex-screen.ts`). Checked against the real `codex-cli 0.162.0-alpha.17.2` started with no prompt, in a throwaway
  `CODEX_HOME` with an unreachable model provider, so no tokens were spent:
  - It draws its composer (`› Ask Codex to do anything`) at once, as it loads. A folder-trust screen ("Folder
    access", in a repo not yet trusted) or a hooks review ("Hooks need review", with the bypass flag off) then takes
    its place, a list whose pointer row (`› 1. Trust and continue`) looks like the composer. So the composer alone
    is not a sign it is up: typing at it then would answer that screen.
  - Once every such screen is through, it draws the composer again with its status line under it: model, reasoning
    effort and folder (`gpt-5.5 high · ~/work/proj`). That pair, the last `›` line on screen not a list's pointer row
    and the status line next under it, is what says it is up (`codexComposerUp`). A slow MCP server doesn't hold it
    back: its warnings come later, on the shortcuts line.
  - The status line is the user's to configure (`[tui] status_line`): another list draws another line
    (`Context 100% left · …`), and an empty one draws none, either of which would never read as up. So `codexLaunch`
    sets it for every agent (`-c tui.status_line=["model-with-reasoning","current-dir"]`), as it sets the hooks.
  - The screen is read once the session's output has gone quiet for 300 ms. When it says the session is up, the
    agent's start is marked up (as Claude's `SessionStart` does) and its task typed as Claude's is. Until then its
    output, however long its start takes, is no sign of hooks not arriving: only the minute-long limits give it up.
  - Codex keeps its composer and status line drawn through a turn, so the screen alone can't tell a turn the user
    began by hand. A draft of the user's at the composer is never typed over: the task waits while they have one.
    Enter on that draft, or a `SessionStart` or `UserPromptSubmit` while the task is untyped, is a turn of theirs:
    the screen is no longer watched, and the tile offers the task with Send at once, never typing it into or after
    their turn. Enter counts as sending a draft only once the composer has been seen up: before then, what the user
    types (a row's number and Enter) answers a startup screen, and the task is typed by itself after it.
  - Never blind: a screen that never looks up (a startup screen waiting for the user, a TUI that changed its
    layout) leaves the task untyped, and the stall above offers it with Send. Once the user answers the startup
    screen, its composer comes up and the task is typed by itself.
  - Rejected: `codex queue --thread <id> --message <text>`, which needs the thread's id, and Codex makes no thread
    before its first prompt. `codex resume` was checked on the fake only (no conversation exists in a throwaway home
    without a turn); it goes through the same check, and the stall is the net if its screen differs.
  - The screens are an alpha build's and may change: re-check them when Codex is upgraded, with the notices it can
    draw after it loads (a new-model notice, an update prompt), which the screen check would have to read as not up.
    The folder-trust screen's second row depends on how Codex is started (`Back to Agent Command Center` with its
    shared daemon, `Quit` without).

**A turn left running**, as built (`packages/daemon/src/claude-state.ts`, `quiet-turns.ts`):

- A Claude `SessionStart` from `compact` or `clear` leaves the state alone, no longer → running. Claude compacts
  mid-turn, and also at its prompt between turns ("Compacted while idle"), and `/clear` restarts the session at its
  prompt. Neither starts a turn, so between turns no `Stop` would follow to take the agent off `running`.
- The transcript and the screen together decide a state once, as a safety net under a lost `Stop` (the exceptions at
  the top).

**Waiting at its prompt**, as built (`packages/daemon/src/hook-states.ts`, `claude-state.ts`, `agents.ts`):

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
  quiet-turn net above times both. After `QUIET_TURN_MS` with no hook or output, its transcript saying its turn ended
  and its screen showing Claude's prompt, it moves to idle. That frees an agent whose `Stop` was lost before such a
  notification, or whose dialog was closed in its terminal with no hook. A question Claude really asks is a tool call
  (its transcript shows the turn under way) and stays. One left waiting is looked at again every `QUIET_TURN_MS`, as a
  dialog closed in its terminal brings no hook, but the log says so once until its next hook: a question may stay up
  for hours.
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

**Prompts asked beside the hold**, as built (`packages/daemon/src/permissions.ts`, `hook-states.ts`):

- **Verified in Claude Code 2.1.316** (read from its bundle, no tokens spent): for the agent's own tool calls, Claude
  draws its permission dialog and runs the PermissionRequest hooks beside it, in the background; whichever answers
  first decides, and a later answer is dropped. Answering in the dialog leaves the hook request running until it
  returns or times out. For some subagents Claude waits on the hooks before it draws the dialog.
- So a 20 s hold only took the inbox's buttons away: once it lapsed, a prompt the user came back to said "open it to
  answer", and only the terminal could. A request Claude asks in its terminal at the same time (Claude, `agent_id`
  absent) is now held until it is settled, marked `asksInTerminal`, with a day as a safety cap
  (`ASKING_PERMISSION_HOLD_MS`), and Claude's hook `timeout` for PermissionRequest is that plus 10 s. A hold costs one
  idle connection and blocks nothing (Claude's dialog is up beside it, and Node doesn't time out a held response), so
  the cap only has to outlast a night or a day away; an hour brought the bug back for a prompt left overnight. An
  answer in the terminal settles it by the rules above, which releases the hook: its `PostToolUse`, its
  `PostToolUseFailure` (now subscribed: a call that ran and failed fires no `PostToolUse`), or the turn ending.
- Codex and Claude subagents keep the short hold (`DEFAULT_PERMISSION_HOLD_MS`, `--permission-hold-ms`), as their
  terminals show nothing until it lapses. Codex no longer does (next section).
- The inbox and the pane show no countdown for such a prompt (the pane says "Its terminal asks too"), and the session
  window's held notice leaves it out, as its terminal is asking.
- External sessions never hold (their hooks only report), so none of their prompts is marked so.
- An agent started before this keeps the `timeout` it was started with, 30 s, so Claude hangs up and the hold lapses
  then, as before, until the agent is restarted.
- Not settled: after an answer in the terminal, the inbox keeps the prompt's buttons until the call's `PostToolUse`
  (a `PreToolUse` settles nothing); a click then is dropped by Claude, and the daemon releases the hook at that
  `PostToolUse`.
- **Requests only a person may allow are not held** (`onlyAPersonAllows`). Read from Claude Code 2.1.329's bundle, no
  tokens spent: when a check of Claude's own wants a person's approval (a removal it can't rule out, an auto-mode
  block), it sends the PermissionRequest with no `permission_suggestions`, ignores a hook's allow (only a deny counts),
  and waits on its hooks *before* it draws a dialog, for at most its tool timeout of 120 s. Held, such a request kept the
  agent flagged as needing permission for those 120 s, with no dialog in its terminal, and then Claude denied the call
  ("denied by a built-in Claude Code safety check… the permission prompt timed out, or none was shown"). So a request
  of the agent's own with no `permission_suggestions` key at all (an empty list is still held), other than a question
  or plan call, is answered at once with no decision, lists no prompt and leaves the agent's state as it was. Claude
  then does what it does with no board: denies the call, or draws its own dialog, whose `permission_prompt`
  notification flags the agent as ever, to be answered in its terminal. The daemon log says each time. The cost: a
  request Claude sends with no suggestions for another reason (a call a mod judged, say) is no longer answerable from
  the inbox, only in the terminal.

**Codex's prompts held until answered**, as built (`permissions.ts`, `hook-states.ts`, `hook-forwarder.ts`,
`codex-reviewer.ts`):

- **Why.** 20 s is too short for a user who is away: the card left Needs you, and only the terminal could answer. Codex's
  terminal can't ask at the same time, so there are two ways out: hold the hook for longer and say so, or let it go and
  press keys in Codex's own approval box from the card. The first is built, as it reads no screen.
- **Codex puts no limit on it.** Read from Codex's source (`openai/codex`, tags `rust-v0.162.0` and `rust-v0.178.0`), no
  CLI run and no tokens spent:
  - `codex-rs/hooks/src/engine/discovery.rs`, `normalize_command_hook`: a hook's `timeout` is in whole seconds, 600 when
    left out, at least 1. Only `SessionEnd` and `Interrupt` are capped, at 3. `PermissionRequest` has no maximum.
  - `codex-rs/hooks/src/engine/command_runner.rs`: past its timeout the hook and its children are killed.
  - `codex-rs/hooks/src/events/permission_request.rs`: a hook that timed out, failed, or printed nothing gives no
    decision. `codex-rs/core/src/tools/approvals.rs` then asks the user in the terminal. None of them allows.
- **The hold.** A Codex agent's request, its subagents' too, is held for `ASKING_PERMISSION_HOLD_MS`, the day Claude's own
  is, and its prompt is marked `untilAnswered`. The hook's timeout is that plus 10 s, so the daemon's cap ends first. The
  forwarder makes its request with `node:http`: `fetch` gives up on an answer after five minutes.
- **The user is told, as the terminal shows nothing.** The tile and the line over the agent's terminal or chat say it waits
  for an answer in Needs you. Both the line and the card have **Answer in the terminal** (Review… on a destructive call),
  which lets go of the hook (`agent.releasePermission`), so Codex asks there. The card has no countdown.
- **Nothing is allowed but by a click on Allow.** Each of these ends the hold with no decision, so Codex asks in its
  terminal: the cap, a daemon that stops or restarts, a lost connection, a reply cut short. A second answer to a card is
  refused. A closed app changes nothing: the daemon keeps the hold, and the card is there when the app opens.
- **Where Codex reviews for itself, the hold stays short.** With `approvals_reviewer` set to `auto_review` (or its older
  name, `guardian_subagent`), a request no hook decides goes to Codex's own reviewer, not to the user. A hold of a day
  would stall an agent that needed nobody, so it keeps 20 s, and then Codex's reviewer decides, as the user set it up to.
  The hook doesn't say who reviews, so the daemon reads it from the latest `turn_context` of the agent's rollout. One
  that can't be read gets the long hold. A reviewer set for one app's tools alone isn't seen.
- **Trust.** The timeout is part of the hook definition Codex's trust covers, so a user who trusts hooks once, without the
  bypass flag, is asked to review them once more.
- An agent started before this keeps its 600 s timeout: Codex then kills the hook, the hold ends, and Codex asks in its
  terminal, until the agent is restarted.

**Reasoning effort**, as built (`packages/daemon/src/agent-spawns.ts` `launch` and `codexLaunch`, `agents.ts`
`setEffort`, `deliveries.ts` `typeCommand`):

- **At launch.** Checked against each CLI's own `--help` and bundle, no tokens spent (Claude Code 2.1.317, codex-cli
  0.162.0-alpha.17.2). Claude takes `--effort low|medium|high|xhigh|max`. Codex has no flag: it takes
  `-c model_reasoning_effort="<level>"`, and its levels depend on the model: `low` to `max` on some, `ultra` too on
  others. The level is the agent's column `effort`, so every launch, a restart or a resume included, passes it again.
- **Which models, and which levels.** Codex keeps the list behind its own model picker in `~/.codex/models_cache.json`
  (`CODEX_HOME` moves it). The daemon reads it (`codex-models.ts`, served as `harness.models`) and the app, the CLI and
  the MCP tools all offer what it says: the models marked `list`, in Codex's order, each with its own levels out of the
  board's `low` to `ultra`. A model typed by name, or none, takes the levels every listed model takes. A level the model
  doesn't take is refused where one is asked for; one that comes from Settings, a prefab or the huddle's
  chat a builder is started for is lowered to the highest the model does take. The file is Codex's, not an interface it promises, so a missing, broken, huge or oddly shaped one
  gives a fixed list (`gpt-5-codex` and `gpt-5`, `low` to `xhigh`) and never an error; one caught half-written leaves
  the list as last read. Claude Code keeps no such list:
  its models and levels are fixed.
- **Live, Claude only.** Claude Code's `/effort <level>` sets it at its prompt. The ⋯ menu's Reasoning types exactly
  that, as the user would, and presses Enter once: only between turns, at a prompt holding nothing (no unsent message,
  nothing the user typed, no question or permission prompt up), after whatever else is being typed at the agent. One
  set mid-turn waits for the turn's end, on the agent's next change. It is a command the harness runs itself, so no
  turn is waited for: the fake models it firing no hook, and the board leans on that, as it does for `/compact`. Not
  settled against the real CLI: whether Claude fires `UserPromptSubmit` for it (were it to, the agent would read as
  working until its next turn ends). Unlike the Simplified composer's commands (ADR-0022), which are typed into the
  field for the user to send because they may be mid-message there, this one is sent: the user finished choosing in a
  menu, and the prompt it lands on holds nothing of theirs.
- **Not live, Codex.** Codex changes it only through its `/model` picker, a menu the board would have to steer: so it
  types nothing, keeps the level for the agent's next start, and says so (`Agent.effortPending` `restart`).
- **Back to the harness's own.** Neither harness has a command for "its own default", so `agent.setEffort` with null
  types nothing for either: the agent's next start passes no level, and until then it says `restart`.
- **Not an orchestrator's.** `send` still types no harness command (ADR-0011); an orchestrator gives the level at
  spawn (`agent-board new --effort`, `new_agent`'s `effort`). `agent.setEffort` is the user's alone.

## Claude's question tool is not a permission

Claude's `AskUserQuestion` call fires `PermissionRequest` too, but its dialog is where the user picks the answers, which come back in the call's input (`answers`). A bare `allow` from the board would run it with none: the agent carries on as if the user had answered nothing. So the board never allows or denies it; it answers it, with the user's own answers.

- **Held for answers, never decided.** For Claude's own agent, `permissions.hold` holds the call as a prompt with its `questions` and a `dialog` (the answers so far, `sentAt`, `keptOpen`), for the long hold, while Claude's dialog asks as usual; whichever answers first decides. `agents.answerQuestion` keeps an answer on the prompt (an option, several for a `multiSelect` question, or the user's words) and `agents.sendAnswers` answers the hook with `allow` and `updatedInput`: the call's `questions` plus `answers` (each question's text mapped to its label, several joined by ", ", or the words). Send refuses while any question is unanswered. `decide` refuses a question prompt, so no click allows or denies it. `release` (Answer in its terminal) answers its hook with no decision, as a lapsed hold does, handing the dialog to the terminal; the prompt stays, read only. An answer to a prompt that is gone or changed is refused, never re-aimed, and one after Send says the answers were already sent.
- **Read only where the hook can't answer.** A subagent's question (Claude's terminal waits on a subagent's hook, so holding it would delay the dialog) and questions whose options can't be read are answered at once with no decision, as before, and shown with Open the agent to answer. Codex has no question tool.
- **Kept open.** Whether the CLI's dialog takes a hook's answers is not yet checked against a real Claude (the Agent SDK's `canUseTool` takes the same `updatedInput`). If the call hasn't run 15 s after Send, `keptOpen` is set and the board says "Claude kept its dialog open. Answer it in its terminal."
- **Run without them.** A Claude that took the allow and not its `updatedInput` would run the call with no answers, and the agent would carry on as if the user had answered nothing. So the prompt keeps the answers it sent, and a `PostToolUse` that settles it with any of them missing (from `tool_input.answers` and `tool_response.answers`) raises a flag for the user: "Claude ran its questions without the answers sent from the board, so it carries on as if you answered nothing: tell it your answers in its terminal". Answers that differ are the user's own, typed in the terminal first, and raise nothing. Messages refused while the dialog is up say "on the board or in its terminal" only while the board can still answer it.
- **Waiting, not needs-permission.** While only question prompts are up the agent is `waiting` (`stateWithPrompts`), and `needsYouKind` lists it as `asks`. Needs you, the tile's chip, the Captain's panel and the Simplified pane show the board's quick ask for it; the composer is blocked, since anything typed would land in the dialog.
- **Settled by its tool.** Its `PostToolUse` carries the answers in `tool_input`, so its input never matches the request's. An agent or subagent has one question dialog up at a time, so a question prompt is settled by any `PostToolUse` or `PostToolUseFailure` of the question tool from the same asker. The turn ending settles it as for any prompt.
- **A permission first.** With a permission prompt up beside it (a subagent's), the agent is `needs-permission`, and every line that names one prompt names the permission (`permissionPrompt`).
- **Plan approval is a permission.** `ExitPlanMode` is held and decided as any permission, and its prompt carries `plan` (its Markdown) so the board shows it in Claude's words. Claude's plan dialog, as its question dialog does, takes an `allow` only with the call's input as `updatedInput`: a bare `allow`, even with a `setMode` update, left the dialog open and nothing approved in the real-Claude check below. The docs say this plainly only for other hooks: the hooks reference's PreToolUse section ("Tools that require user interaction") says "Returning `allow` alone is not sufficient" for `AskUserQuestion` and `ExitPlanMode`, and the permissions page's "Hook approvals in plan mode" is about PreToolUse too. For PermissionRequest the evidence is its field table, which names `updatedInput` for those two tools, and the question dialog, which takes its answers that way (steps 1–4 below); that a plan's `allow` with `updatedInput` works was inferred from these, then confirmed with a real Claude (step 6 below). So the daemon's reply (`planReply`) carries the call's `tool_input` (its `plan` and `planFilePath`, which Claude adds before its hooks run) as `updatedInput`, and always says the mode to go on in, so the agent never stays in plan mode, where it makes no edits: allow for the session is the first yes, in the mode Claude suggested with the request (`permission_suggestions`), "Yes, and use auto mode" (`setMode` `auto`) or, where Claude's account has no auto mode and it suggests accepting edits, "Yes, auto-accept edits" (`setMode` `acceptEdits`), and `auto` where it suggests neither; allow is "Yes, manually approve edits" (`setMode` `default`); deny with what to change is "No, keep planning". These are the words of Claude 2.1.325's own dialog. Both yeses are always offered. Clearing context or bypassing permissions stays in the terminal.
- **A plan's row stays till Claude moves on.** A sent answer is never taken as acted on. `decide` answers a plan prompt's hook but keeps the prompt, with `planSent` (`sentAt`, `keptOpen`), and the agent `needs-permission`. Claude's dialog holds up its asker, so any later hook of the asker but a `Notification` settles it: the call's `PostToolUse` after a yes, the next hook after a no, the turn ending. If none has come 15 s (`DIALOG_TAKE_MS`) after the answer, `keptOpen` is set and the row says "Claude kept its dialog open. Answer it in its terminal.", with Open.
- **Checked with a real Claude (2.1.325, Sonnet, on a scratch repo, 16 Nov 2026).**
  1. One question: pass, 3 of 3. Send from the board picks it in Claude's dialog, which closes within about 0.3 s, and the next message uses the answer.
  2. Two questions, one `multiSelect`: pass. Both answers arrive; several labels arrive joined by ", ".
  3. Other, in the user's own words, from the board: pass.
  4. Answering in the terminal first: pass. The board's row is gone before a board answer is due, so no stale choice is offered.
  5. Esc at the dialog: the row turns read only ("Open the agent to answer"), so nothing is sent into a closed dialog, but it stays, with the agent `waiting`, after Claude is back at its prompt. Not settled here.
  6. Plan approval: (a) and (b), both yeses with a bare `allow` and `setMode`, fail: the row clears but Claude's dialog stays open and nothing is approved. Hence `updatedInput` and `planSent` above; the fake claude now leaves its plan dialog open for a bare `allow`, as 2.1.325 does. (c) No, keep planning with words: pass, it keeps planning and reads them. (d) The same with no words: pass.
     - After the fix (2.1.326, Sonnet, 16 Nov 2026): (a) Yes, manually approve edits: pass. The dialog closes within 1 s, the footer reads "manual mode on", and the first edit asks on the board. (b) Yes, and use auto mode: pass. The dialog closes within 1 s, the footer reads "auto mode on", and edits go unasked. (c) No, keep planning with words: pass. It stays in plan mode, and its revised plan comes back as a new row. Not exercised: the kept-open note (never needed) and the "Yes, auto-accept edits" label for an account without auto mode.

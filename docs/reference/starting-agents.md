# Starting an agent

How the daemon launches a harness, types its first prompt and sets its reasoning effort. The decisions and their reasons are in [ADR-0004](../adr/0004-agent-telemetry.md).

## Codex and its hooks

In `packages/daemon/src/agents.ts` (`codexLaunch`), `codex-config-guard.ts` and `hook-forwarder.ts`. Checked against the real `codex-cli 0.162.0-alpha.2`, run on a local fake Responses API so no tokens were spent: a throwaway `CODEX_HOME` with a custom `model_provider`, and the TUI driven in a PTY.

- **Forwarder.**
  - The shim runs the app's own executable as Node: `agent-board hook codex`.
  - It posts stdin to `$AGENT_BOARD_HOOK_URL` with `$AGENT_BOARD_HOOK_TOKEN` and prints the answer.
  - It gives up half a second before Codex's timeout. Both come from one table, `CODEX_HOOK_TIMEOUTS`; the `T` values
    are in ADR-0004.
- **Mitigation, widened and fail-closed.**
  - The flag is left out when *any* entry named `.codex` exists from the session's start folder up to the worktree
    root, not only hook config. That is where Codex loads project config from, and any config there can add hooks.
  - It is checked with `lstat`: a dangling symlink counts, since its target could appear later.
  - A path that can't be checked counts as present.
  - Deeper `.codex` folders are ignored: Codex doesn't load them for that session.
  - The check runs on every launch, a resume or relaunch too, through `codexLaunch`.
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

## The first prompt

In `packages/daemon/src/agent-spawns.ts` (`launch`) and `deliveries.ts` (`firstPrompt`).

- **Off the command line.** An agent's harness, Claude's or Codex's, starts with no task in its argv: `ps` shows its
  binary, flags, session id (or `resume <id>`) and settings, never the prompt. Any `pkill -f <word>` run on the machine matches every process whose
  command line names the word, so a prompt in argv let another agent's `pkill -f vite` end every agent whose task
  mentioned vitest. Every launch goes through `launch`: a spawn, a reviewer, a restart, a retried start and a wake with
  a message alike.
- **Typed once its session is up.** The task is queued in the agent's typing queue (the one delivered messages use) at
  launch. It is typed, as a bracketed paste, on the session's `SessionStart` (Claude fires it at launch; Codex's
  screen stands in for it, see "Codex: its screen says it is up"), then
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
  sent meanwhile is queued the same way, so a message is never typed into the harness while it loads (its splash, a resumed
  conversation being redrawn, its trust or startup screen), where it would sit at the prompt, unsent. The trust screen and the
  stall ("Never blind") apply as for a task. With no task to paste into a turn begun by hand, any hook of its own but `SessionEnd`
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
  the Needs-you row offer **Trust folder** (`agent.trustFolder`). Only that click, or the zone setting, answers
  it, through `answerTrustScreen`, which any caller may use: Down, then Enter once the screen shows the pointer on the
  yes row, so Enter never lands on `No, exit`. Claude records the trust itself; the
  board never writes `~/.claude.json`. Nothing is typed there otherwise, Send included.
- **A zone that trusts its folder.** The user can opt a repo or folder zone in (**Trust this zone's folder for new
  agents**, `Zone.trustsFolder`: off by default, offered in Add zone and in the zone's menu under Linked to, where it is turned off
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
  been given up on ("Never blind"), Claude's prompt on its screen (a pointer line between the rules framing it) types the task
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
  (`codex-screen.ts`). Checked against the real CLI:
  - The composer alone is no sign it is up. Codex draws it at once, then a folder-trust screen or a hooks review may take
    its place, a list whose pointer row looks like the composer, and typing then would answer that screen. What says it
    is up (`codexComposerUp`) is the last `›` line on screen, not a list's pointer row, with the status line (model,
    reasoning effort and folder) next under it. A slow MCP server doesn't hold it back.
  - The status line is the user's to configure (`[tui] status_line`), and another would never read as up. So
    `codexLaunch` sets it for every agent (`-c tui.status_line=["model-with-reasoning","current-dir"]`), as it sets the
    hooks.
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
    layout) leaves the task untyped, and the stall offers it with Send. Once the user answers the startup
    screen, its composer comes up and the task is typed by itself.
  - Rejected: `codex queue --thread <id> --message <text>`, which needs the thread's id, and Codex makes no thread
    before its first prompt. `codex resume` was checked on the fake only (no conversation exists in a throwaway home
    without a turn); it goes through the same check, and the stall is the net if its screen differs.
  - The screens may change: re-check them when Codex is upgraded, with the notices it can draw after it loads (a
    new-model notice, an update prompt), which the screen check would have to read as not up.

## Reasoning effort

In `packages/daemon/src/agent-spawns.ts` (`launch` and `codexLaunch`), `agents.ts` (`setEffort`) and `deliveries.ts` (`typeCommand`).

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
  working until its next turn ends). It is sent, not typed for the user to send: the user finished choosing in a
  menu, and the prompt it lands on holds nothing of theirs.
- **Not live, Codex.** Codex changes it only through its `/model` picker, a menu the board would have to steer: so it
  types nothing, keeps the level for the agent's next start, and says so (`Agent.effortPending` `restart`).
- **Back to the harness's own.** Neither harness has a command for "its own default", so `agent.setEffort` with null
  types nothing for either: the agent's next start passes no level, and until then it says `restart`.
- **From an orchestrator** it is `orchestrator.setEffort` (`set_effort`, ADR-0011), or the level given at spawn
  (`agent-board new --effort`, `new_agent`'s `effort`). `send` still types no harness command.

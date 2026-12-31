# Permission prompts

How the daemon holds a harness's permission prompt so the board can answer it, and how it types an answer. The decisions and their reasons are in [ADR-0004](../adr/0004-agent-telemetry.md), which also covers Claude's questions and plans.

## The needs-you inbox

In `packages/daemon/src/permissions.ts`.

- **Holding.** The daemon holds the `PermissionRequest` hook's HTTP response open, and the inbox answers with
  `hookSpecificOutput.decision.behavior` `allow` or `deny` (plus `message` for a deny). The hook's `timeout` is the hold
  plus 10 s, so the daemon always answers first. A hold that lapses gets an empty reply, and the harness prompts in its
  terminal. How long each is held is under "Claude's prompts, asked beside the hold" and "Codex's prompts, held until answered".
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
- **Codex too.** Codex agents' hooks go through the same holds: the forwarder prints the daemon's reply, and Codex
  reads the same `hookSpecificOutput.decision.behavior`. A lapse prints nothing, and Codex prompts in its terminal.
  - Codex's `Interrupt` also settles a prompt, since it ends a turn with no `Stop`.
  - Codex honours a blocking hook's decision and shows "Running hook" meanwhile, so its terminal is blocked while a
    prompt is held.
- **Allowing for the session.** A request from Claude carries `permission_suggestions`, the rules its menu's "don't ask
  again" would add. An allow with `scope: 'session'` (`agent.decidePermission`) replies with them as the decision's
  `updatedPermissions`, each with its `destination` set to `session`, so the grant ends with the run and nothing is written
  to a settings file. A prompt shows it only where the suggestion can be put in words (`sessionGrant`: "npm run:*", "all edits"), and the
  button names it; the daemon refuses it otherwise. `agent.releasePermission` lets the harness ask in its terminal at once, as a
  lapse does, for the pane's Review…. Codex's hook reply takes only `allow` or `deny`, so its session choice is picked another way (next item).
- **Allowing a Codex edit's files for the session.** Codex's own prompt always offers it over an edit (`apply_patch`): "Yes, and
  don't ask again for these files", whose key, `a` unless the user bound another, takes effect at once. Its prompt over a
  command offers none, so neither does the board. While its hook is held Codex draws no prompt, so on the user's click the daemon
  lets the hook go with no decision, reads the screen until Codex asks, and types that key. This is an exception to not reading
  the screen for an agent's state, and it never types blind: the prompt must be the last thing on the screen, the agent's own (a
  subagent's is headed `Thread:`), with its three choices, give no reason, and list exactly the files of the edit the user was shown
  (`codexSessionKey`, `codexPatch`). With a reason, as to try an edit again with no sandbox, Codex keeps no grant,
  whatever is picked. Not seen within 10 seconds, or the user pressed a key in that terminal lately or since, which may have
  answered it, nothing is typed, the call fails saying so, and the terminal has the prompt. While a subagent is at work,
  from the first hook with its `agent_id` to its `SubagentStop`, waiting on a permission included, the choice is withheld, and
  nothing is typed if one starts meanwhile: Codex doesn't head a subagent's prompt while its thread is the one open.
  Nothing is typed but on a click.
  Codex runs the hook before it looks at which files it was told not to ask about, so later edits of them still send the
  request. The daemon answers those with nothing at once, and Codex applies its own grant: the daemon allows nothing
  itself. Codex can still ask, as to try again an edit its sandbox refused, so the screen is read every second until the edit has run,
  and any prompt over an edit seen there (`codexAsksEdit`) is listed for the terminal to answer. What was granted is kept in
  memory until the agent's process ends or Codex begins another conversation in it (`/new`), as Codex keeps it. A subagent's edits, and network access, whose request Codex marks only by its
  description, have no such button. Read from Codex's source at `rust-v0.162.0-alpha.17.2`.
- **Answering a waiting agent.** The daemon types the text into its PTY and submits it with `\r` 50 ms later. Line
  breaks are flattened to spaces, and answers to one agent are typed one at a time. A line over 512 bytes goes as a
  bracketed paste instead: Claude 2.1.312 kept only the end of a longer line typed as keys (2,691 characters sent, the
  last 695 in its transcript, starting mid-word, a cut that falls on the 1 KiB reads a macOS terminal gives), while
  first prompts of 4 to 6 KB, always pasted, arrived whole.
  A paste of over 800 characters or three line breaks is then folded by Claude to `[Pasted text #1 +3 lines]` and
  wrapped in `<pasted_content>`, so the model reads the user's words as pasted material. So a long message at a Claude
  agent goes as smaller pastes, none over 600 characters or two line breaks, all in one write. A message starting
  with `!` or `/`, one with an image, one over 30,000 characters and one of over 199 pieces go as one paste, which
  reaches the model as pasted, though the chat shows it in full.
  Measured by hand at the real prompt of Claude 2.1.318 and 2.1.322: pieces written together arrive exactly, unwrapped,
  up to these limits; a very short terminal folds a smaller paste; a small first piece starting with `!` puts the prompt
  in bash mode, where one whole paste starting with `!` or `/` does not run as a command; and Ctrl-U clears one wrapped
  row, so clearing a message takes one for each.
  Not measured: a long message at a Claude agent mid-turn, one ending in a suggestion Enter could pick, and any of this
  under Codex, which takes one paste on recollection that it expands one as it submits it, with no wrapper.
- **Last message.** The agent keeps what it last said to the user, in memory, as the inbox's context: its own `Stop`'s
  `last_assistant_message`, or the `message` of an `agent_needs_input` notification. A `UserPromptSubmit` clears it.

## Claude's prompts, asked beside the hold

In `packages/daemon/src/permissions.ts` and `hook-states.ts`.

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
  answer in the terminal settles it by the rules under "Several prompts at once", which releases the hook: its `PostToolUse`, its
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

## Codex's prompts, held until answered

In `packages/daemon/src/permissions.ts`, `hook-states.ts`, `hook-forwarder.ts` and `codex-reviewer.ts`.

- **Why.** 20 s is too short for a user who is away: the card left Needs you, and only the terminal could answer. Codex's
  terminal can't ask at the same time, so there are two ways out: hold the hook for longer and say so, or let it go and
  press keys in Codex's own approval box from the card. The first is built, as it reads no screen.
- **Codex puts no limit on it.** By its source, a `PermissionRequest` hook's `timeout` has no maximum (600 s when left
  out), and a hook that timed out, failed or printed nothing gives no decision, so Codex asks the user in the terminal:
  none of them allows.
- **The hold.** A Codex agent's request, its subagents' too, is held for `ASKING_PERMISSION_HOLD_MS`, the day Claude's own
  is, and its prompt is marked `untilAnswered`. The hook's timeout is that plus 10 s, so the daemon's cap ends first. The
  forwarder makes its request with `node:http`: `fetch` gives up on an answer after five minutes.
- **The user is told, as the terminal shows nothing.** The tile and the line over the agent's terminal or chat say it waits
  for an answer in Needs you. Both the line and the card have **Answer in the terminal** (Review… on a destructive call),
  which lets go of the hook (`agent.releasePermission`), so Codex asks there. The card has no countdown.
- **A press only answers the question it was meant for.** Every Allow and Deny is in an `AnswerGroup` (`inbox/AnswerGroup.tsx`):
  a press that began before the question had been up for half a second does nothing, nor does a later press of a quick run whose
  first was on something else, by mouse, key or a card's key. A new place that offers Allow uses it too.
  So are the other buttons that decide something and can come up under the pointer: a board plan's Approve, Request changes
  and Reject, a question's options, Send and Skip, Accept changes and its Undo, Continue on credits in Needs you,
  Trust folder, I've done it, a to-do's Done, a steps card's Send in Needs you and an agent's window, and Wake anyway. A key that answers presses
  the button, so it is guarded too, and one held down never answers. Wake itself decides nothing, so it has no guard.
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

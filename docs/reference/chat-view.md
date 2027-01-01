# The chat view

How the daemon reads a harness's transcript into the chat, in `packages/daemon/src/transcript-adapters.ts` and `transcripts.ts`. The decisions and their reasons are in [ADR-0004](../adr/0004-agent-telemetry.md).

- **Where the transcript is.** The daemon keeps the `transcript_path` the agent's own hooks name (not a subagent's: a
  Codex `SubagentStart` names the child's rollout) on its row. Until its first hook the chat shows "No conversation
  yet".
- **"Degrades to TUI only on unknown entries" is per transcript, not per entry**. Real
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
  `user` entry but as an `attachment` of type `queued_command` (`commandMode: "prompt"`, its text in `prompt`), at the
  step of that turn where it handed it to the model, after a tool call. The chat reads it there as the user's message.
  `prompt` is a list of blocks for a message with an image, and now and then for one without (seen in 2.1.332 to
  2.1.357): its text blocks are the message. No `user` entry repeats it, so it shows once, and no line says where its
  image came from. A subagent's report (`isMeta`) is left out, as its `user` form is. A background task's notification
  (`commandMode: "task-notification"`) is a `notified` entry, as its `user` form is.
- **How a shell left running ended.** Claude gives the exit code of a background command only in its
  `<task-notification>`: `completed` (finished), `failed`, or `killed` and `stopped` (stopped; `stopped` after a restart,
  one notification for several tasks). The `notified` entry carries it as `shell`, with the call that started the
  command; one that lists several shells is an entry for each. Subagents and monitors report with the same tag, so it
  counts only for a task that a call's result gave as its `backgroundTaskId` (`background` on the `tool-result` entry), and only
  the text before the summary is read for ids, as a subagent's result can quote any. The same notification can come twice (queued, then
  taken): the first says it, the next is a plain `notified`. One that comes mid-turn follows a call's result, and
  doesn't start the turn's time again. A transcript read from its tail, which never saw the call, says nothing of it.
- **How a workflow ended.** Claude's `Workflow` tool returns at once and its agents work on in the background. The
  result's `workflow` field on the `tool-result` entry gives its task and name, and its end comes in the same
  notification as a shell's, as `workflow` on the `notified` entry: `finished`, `failed`, `stopped`, or `ended` for a
  status the daemon doesn't know. How many agents it had, how many failed, the tokens and the time are read only from the
  `<usage>` block that closes the notification, as the result before it is an agent's own text. They are known only then.
- **Where a message's images came from.** Claude writes `[Image #1]` in the text of a message whose image it took from
  a path, and just after it an `isMeta` line with `[Image: source: <path>]` for each image (seen in 2.1.322 to 2.1.358).
  That line is an `image-sources` entry, which the chat doesn't draw: it compares the paths with those the message box
  sent, so a message shows its own pictures even when an earlier one with the same words never came, and an image
  pasted in the terminal is not taken for one the box sent. Without it (Codex; a chat that hasn't read the line yet), a
  placeholder is matched only when a single message sent could be it, else it stays as text.
- **What the chat leaves out, as the TUIs do.** Claude: other `isMeta` and sidechain entries, server tools, compact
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
  handed on is encrypted, so only its recipient shows. A press of a subagent's robot on the message box opens the same
  transcript in a box, found by its `agent_id`. While that box is open, what the subagent asks is answered in it, by the
  chat's own prompt, and the end of the chat leaves it out.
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
  its result; in a robot's open box, until 2 s after it has ended, and not while the window is hidden. Any read starts the watch, not only a chat's (the CLI's and MCP's reads too); at most 8 files are watched,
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

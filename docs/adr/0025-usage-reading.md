---
status: accepted
---
# Usage reading: each harness's plan usage, from Claude's status line and Codex's rollouts, shown and readable, never acted on by the app

A plan's allowances run out (Claude's are a 5-hour and a weekly one), and when one does every agent on that plan stops at once. The user and the agents can see what is left; the app only shows it. Fitting work to it is left to the user and to their agents, as the no-more-than-the-harness rule (ADR-0019) has it. The decision is where the reading comes from and who may read it.

## The reading

- **From Claude's status line, never by asking.** Claude Code passes its status line command `rate_limits.five_hour` and `seven_day` (each a used percentage and a reset time) on stdin. The `--settings` agent-board gives each Claude agent adds a status line command that posts that input to the daemon's hook listener at `/usage`, with the agent's hook token, as its `SessionStart` command posts. Nothing polls a private endpoint, and nothing spends a token to read it.
- **The user's own status line still runs.** A status line in `--settings` replaces the one the user set, so the command runs the user's own (from their settings) after posting, on the same input: its line, and anything else it does, stay as they were.
- **A project's status line is left to Claude.** A repo's `.claude/settings{,.local}.json` status line is gated by Claude's workspace trust; copied into `--settings` it would run from trusted settings, before or without that trust. So an agent whose project (the folder it starts in, or its worktree's root) sets one gets no status line of ours: Claude runs the project's as it would, and that agent posts no reading. Another Claude agent's will.
- **Codex's from its rollouts.** Codex runs no status line command and no hook of its says what is left, but each reply adds a `token_count` event to the agent's rollout with the plan's `rate_limits`: up to two windows (`primary`, `secondary`), each with its used percentage, length and reset time. The daemon reads the end of a Codex agent's rollout after each of its hooks and, at most every 2 seconds, after it prints. The reading is as old as its line says, not as when it was read, and the newest of all the agents' is the one kept. A line that is malformed, has no time, or gives a window no percentage or length is passed over for an older one: what isn't known is never shown as 0%. A limit of one model's own (another `limit_id`) is not the plan's, and is left out.
- **One newest reading per harness.** The daemon keeps each harness's newest in its database, a row per harness, so a restart shows the last one, stale by then. A reading older than 15 minutes, or one with a window that has reset since, is stale, each harness's by itself, and the daemon tells clients when it goes stale. A window read at 100% still shows as full until its own reset, however old the reading: agents at their limit send no newer one. The same reading again is written and told at most once a minute. Neither source names the account, so there is one reading per harness for now; one per account would add the account to the row's key and to each entry of `harnesses`.
- **A window is named by its length.** Claude's two are always 5 hours and 7 days. Codex's are whatever its plan has, 30 days on some, so a reading is a list of windows with their lengths, and no screen assumes which there are.
- **Read by** `agent-board usage` and the MCP `usage` tool (a read any agent may make), and shown on the board as a pill in the zoom controls: a small meter per window, when each resets and how old the reading is on hover, hatched when stale. With a reading from both harnesses, Codex's sits beside Claude's in the same form, each under its name; one by itself has no name. Nothing shows before the first reading, and a harness with no agent on any board is left out while the other has some.
- **What is held by usage goes by Claude's.** The weekly level at which intake and a crew's queue wait is read from Claude's 7-day window alone, as before. Codex's plan may have no weekly window.

## A Codex agent at its limit

Codex fires no hook when a limit ends a turn: no `Stop`, and no event like Claude's `StopFailure`. The same `token_count` line says it, in `rate_limit_reached_type`. The daemon takes the newest line's word and shows the agent as `rate-limited`, but only once the turn is over, as missing a limit is better than marking an agent that is working:

- Once the rollout also has an event that ends the turn (`task_complete`, `turn_aborted` or `error`) and no `Stop` has come, the limit ended the turn, and it ends on the board as a rate-limited Claude turn does. The usage line alone is not enough: Codex writes a reply's usage after the result of the tool that reply called, so a limit there may be one the turn carries on past.
- When the turn ends with its `Stop`, the agent goes to its prompt, and shows as `rate-limited` if the newest line still names a limit. Not if the line says the account has credits, which pay for its next turn.
- It says nothing once the turn has gone on, or another turn or prompt has come.

The agent's next prompt lifts the state, and so does the reset of the window that was filled: the daemon reads the rollout again then, so a scheduled agent's runs go on without anyone messaging it. The wait is kept if later lines no longer say whether the limit is on, and the limit is taken as over at that time. A limit with no reset time is not shown, as nothing would say when it is over. An agent resumed after a daemon restart has its rollout read again, so its reset is waited for again.

Only the agent's own rollout lifts it. If a limit ends early (credits bought, or the window reset by OpenAI), another Codex agent's newer reading shows in the meter, but this agent stays `rate-limited` until its next prompt or the reset it was given. Readings aren't yet tied to an account, so one agent's can't be taken as another's.

Codex gets no **Continue on credits**: what its own screen offers at a limit hasn't been recorded. No real rollout with a limit reached has been seen either, so this follows the field's name and Codex's order of events, and may need correcting against one.

## Considered options

- **Polling the plan's usage endpoint.** Rejected: it is private, and asking it from the app is more than the harness does.
- **Reading the master's own status line file.** Rejected: one session's file, outside the app; every Claude agent the app starts can post its own.
- **Pacing work by the reading.** Built (zone priorities, thresholds, a budget hold the Captain could place, a pause for usage) and then removed: it was more than the app needs, and each agent can pace itself.

# Troubleshooting

**The Connect step says `claude` isn't found.** The daemon looks on your login shell's `PATH`. Check that `which claude` works in a fresh terminal, fix your shell profile if not, then click **Re-check**. `~/Library/Application Support/agent-board/daemon.log` says which `PATH` it adopted.

**An agent starts and then fails straight away.** Run `claude` in a terminal first: it must be logged in, and it may be waiting for you to trust the folder or accept its terms.

**An agent got a message later than it was sent.** `daemon.log` has a timed line for each step of every message sent to an agent, by an agent or from the app: `send <id> to <session> (<n> chars): …`. It says when the message was queued (until the agent's turn ended, or until its session was up), typed at its prompt, taken up by a turn, or left there as a draft, and why. What became of a draft follows as `send draft at <session>: …` (sent on, or cleared). Read these lines: other lines may tell of the same steps, without the id. It never logs what a message says, only its length.

**An expanded tile collapsed, or the board moved, on its own.** `expanded-tiles.log`, beside `daemon.log`, has a timed line for each collapse of an expanded tile and each time the board moved the view rather than you panning or zooming. Each line names the code path (`path=`), what set it off (`trigger=`: the event, such as `keydown Escape` or `click`, a cause of the board's own, or `none`) and where the keyboard was (`focus=`), plus the tiles and the view before and after. A move on a huddle's own board has a path starting `huddleBoard.`. Zoom buttons and their keys, the fit as the board opens, and the Ask Claude capture each log under their own path, so `path=unexplained` is a collapse or a move with no known cause. A collapse of more than 20 tiles names the first 20 and counts the rest. The file starts again past 1 MB, keeping the one before as `expanded-tiles.log.1`. It never logs a character you typed or anything a terminal shows.

**Codex asks me to review hooks.** If a repo has Codex config of its own, agent-board explains it before it starts an agent there. This is Codex's hook trust, and it is expected.

**GitHub says it needs a login.** Run `gh auth status` and, if needed, `gh auth login`, then reopen Add zone.

**Linear rejects my key.** Make a new personal API key, with access to the teams you want, and paste it again. To remove a stored key: `security delete-generic-password -s agent-board -a linear`.

**macOS keeps asking to access Downloads, Desktop, Photos or other apps' data.** Agents run as part of agent-board, so macOS asks on its behalf. Run `pnpm signing:setup` once, and macOS keeps your answers across updates; Don't Allow is a fine answer. [Why macOS asks for folders](macos-folder-prompts.md) explains it, and Full Disk Access as your own choice.

**A banner says the daemon is from an older build.** The daemon outlives the app by design, so after an upgrade it can be the old one. Click **Restart daemon**; it warns first if sessions are running, because restarting ends them.

**An older build says the database is newer than it knows.** A newer build migrated the board. The daemon backs the database up before each migration, and the message names the backup and the command that restores it. See [Rolling back](rolling-back.md).

**"Delete agent" stops short.** The agent's worktree has uncommitted changes, or its branch has commits no other branch has. Push or merge them, or confirm that you want them gone.

**Start over.** This deletes your boards and settings for good, and ends every running session. Quit the app and stop the daemon, whose process id is in `daemon.lock` in the data folder. Then delete that folder: on macOS, `rm -rf ~/Library/Application\ Support/agent-board`; on Linux, `rm -rf ~/.config/agent-board`, or `$XDG_CONFIG_HOME/agent-board` if you set that. Agent worktrees stay under `~/.agent-board/worktrees/` because they may hold unpushed work.

Anything else: search the [issues](https://github.com/GarethCa/agent-board/issues), and when you open one, include the build from the window title.

<h1 align="center">
  <img src="brand/png/github/readme-hero.png" width="800" alt="agent-board">
</h1>

<p align="center">
  Every Claude Code and Codex session you run, as a tile on one infinite board.<br>
  See which agent is waiting, which wants permission and which is done, and answer it without hunting for its terminal.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-blue" alt="Licence: MIT"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey" alt="Platform: macOS | Linux">
  <img src="https://img.shields.io/badge/status-alpha-yellow" alt="Status: alpha">
</p>

<p align="center">
  <picture>
    <source srcset="docs/assets/screenshots/needs-you.gif" media="(prefers-reduced-motion: no-preference)">
    <img src="docs/assets/screenshots/needs-you.png" alt="Agents at work on a board: one asks to run a command, the Needs you popover lists what is waiting, and the command is allowed from it, so its agent carries on" width="880">
  </picture>
</p>

<p align="center">
  <a href="#tour">Tour</a> ·
  <a href="#install">Install</a> ·
  <a href="#update">Update</a> ·
  <a href="#privacy-and-data">Privacy</a> ·
  <a href="#more">More</a>
</p>

> [!NOTE]
> **Alpha.** agent-board is built for one person on macOS, and it changes fast. Expect rough edges, and please [report them](https://github.com/GarethCa/agent-board/issues).

## Tour

<p align="center">
  <img src="docs/assets/screenshots/board.png" alt="A board called Launch week with three zones, web-app, api-service and docs-site: agents working, idle, asking a question and asking for permission, subagent robots perched on their tiles, a hand-off line, a queue of jobs, sticky notes and a shape" width="880">
</p>

**Answer agents without hunting for their terminals.** The **Needs you** pill counts agents that are waiting or want permission. Answer a question, or allow or deny a command, from its popover. When you're away from the screen, it can notify you through ntfy, Slack, Discord or a webhook.

**Zones for your repos, a worktree for every agent.** A zone is a git repo, a folder, a GitHub repo it clones for you, or a Linear team. Each agent gets its own branch and worktree.

**A huddle for every piece of work.** An agent, its chat and the helpers it starts share one tile. When its pull request is open and the checks pass, the tile says **Ready to merge**.

<p align="center">
  <picture>
    <source srcset="docs/assets/screenshots/huddle-ready.gif" media="(prefers-reduced-motion: no-preference)">
    <img src="docs/assets/screenshots/huddle-ready.png" alt="The Gift cards huddle works on its task, finishes, and its tile turns Ready to merge with a Merge button" width="880">
  </picture>
</p>

**Terminal or chat, whichever you like to read.** Open a tile for its live terminal, or a chat view in one of six looks. The chat also shows the shells and workflows the agent has running. Shells, the pull request and your dev server open as tabs beside it, and ⌘⇧T reopens one you closed.

<p align="center">
  <img src="docs/assets/screenshots/chat-view.png" alt="A chat in the Folded look: each turn's steps are one row, the last one opened to show the files read, the edit and the tests run" width="760">
</p>

**Agents hand work to agents.** Draw an edge and one agent's final message or `handover.md` goes to the next when it finishes, held until checks or a gate pass if you like.

<p align="center">
  <img src="docs/assets/screenshots/flow-edges.png" alt="Three agent tiles joined by two automatic edges, one carrying plan.md and one carrying handover.md, held until CI is green, beside the Edge rules panel" width="880">
</p>

**A review loop built in.** **Review its work** starts a reviewer on the agent's branch. Its findings come back by severity: send them on, start another round, or approve and merge.

<p align="center">
  <img src="docs/assets/screenshots/review-doc.png" alt="The Review tab: round 1, a Changes requested verdict, blocker, major and minor findings with file and line chips, and the actions Send to implementer, Start round 2 and Approve and merge" width="760">
</p>

**Crews.** Any agent can start and lead others through the `agent-board` command line or its MCP server. Or save a crew's shape, its rounds and where it waits for your approval, and start it from the Crew library.

<p align="center">
  <img src="docs/assets/screenshots/orchestrator-crew.png" alt="An agent's tile with a badge counting its two workers, which sit beside it, above a queue, a note and a release shape" width="880">
</p>

**Queues and to-dos.** Put jobs on a queue for agents to take one at a time. Agents leave what only you can do on a to-do list.

<p align="center">
  <img src="docs/assets/screenshots/queues-todos.png" alt="A billing-api zone with three agents, a Billing backlog queue of five jobs, a To do list with two lines ticked, and a note" width="880">
</p>

**Whiteboards you share with agents.** You and an agent draw on the same sheet: shapes, notes, diagrams and code. Any change can be undone without losing anyone else's.

<p align="center">
  <img src="docs/assets/screenshots/whiteboard.png" alt="A whiteboard titled Discount codes at checkout: a flow from the cart through a code check to tax, a database, sticky notes, a code block and the agent's chip" width="880">
</p>

**Flow boards.** Sort GitHub issues, Linear tickets, incidents or webhooks as they come in: to a queue, to a new agent, or to you for your approval.

<p align="center">
  <img src="docs/assets/screenshots/flow-board.png" alt="A flow board with two flows: GitHub issues sorted into a bugs queue, an agent that builds them or your approval, and incidents that start an agent, two at a time" width="880">
</p>

**An iPhone simulator on the board.** Watch the app beside the agent building it, and tap and type in it. It needs a Mac with Xcode.

<p align="center">
  <img src="docs/assets/screenshots/simulator.png" alt="An iPhone simulator live on the board, showing a storefront app's cart, beside a zone with two agents, a queue and a note" width="880">
</p>

Several boards, light and dark themes, a first-run setup that checks your tools, and much more: see the [full tour](docs/tour.md).

## Install

agent-board installs from source, on macOS (Apple silicon or Intel) or Linux (x86-64). Windows isn't supported yet. You need:

- [Node.js](https://nodejs.org) 24 or later, and pnpm 11: `npm install -g pnpm@11`.
- `git`.
- The [`claude`](https://code.claude.com/docs) CLI, installed and logged in. The [`codex`](https://github.com/openai/codex) CLI is optional.
- Optional, for GitHub zones, issues and pull requests on tiles: the [`gh`](https://cli.github.com) CLI, logged in.

The CLIs must be on your login shell's `PATH`: agent-board reads it when it starts, because an app opened from the Dock gets a bare one.

```sh
git clone https://github.com/GarethCa/agent-board.git
cd agent-board
pnpm install
pnpm package
```

`pnpm package` builds an unsigned macOS app and installs it as `~/Applications/agent-board.app`, replacing any earlier copy. If agent-board is running, it quits it first and asks whether to reopen it; your sessions keep running in the daemon. A failed build never removes the app you have. `pnpm package --no-install` only builds.

On Linux, `pnpm package` builds a `.deb` and a `.tar.gz`, and on Debian or Ubuntu installs the `.deb` with `sudo apt-get`, in `/opt/agent-board` with `agent-board` on your `PATH`. Elsewhere, unpack the tar.gz and run `agent-board` in it. Linux is newer than macOS: [Linux](docs/install.md#linux) says what doesn't work there yet.

Then open it: a short first-run flow checks your tools and tours the board. The [quick start](docs/quick-start.md) walks you through your first zone and agent.

## Update

```sh
pnpm update:app
```

Run it in your clone whenever you want the latest release (if the command is missing, `git pull` once first). It is macOS only for now: on Linux, run `git pull`, `pnpm install` and `pnpm package`. It fast-forwards the clone, rebuilds and reinstalls the app, and prints the old and new versions. It never runs by itself.

- It refuses, and changes nothing, if the clone has uncommitted changes or has diverged from `origin`.
- If the build fails, the app you have stays installed.
- Sessions keep running in the daemon. If the daemon is older than the new app, a **Restart daemon** banner lets you choose when, since restarting ends running sessions.

Flags such as `--no-launch` and `--install-dir` are in [docs/install.md](docs/install.md#update).

## Privacy and data

- **No keys, no tokens of its own.** It starts your own `claude` and `codex` through your login shell, with their own logins, settings and models. It never sees an Anthropic or OpenAI key, and there is no proxy between you and the CLIs.
- **No terminal scraping.** Each session reports its state through the CLIs' own hooks, to a daemon on your machine. Nothing leaves your machine except what your CLIs and `gh` already send, and what goes to services you connect yourself, such as Linear or a notification channel.
- **Nothing approved for you.** Permission prompts wait for you. An edge condition's command only starts after you approve that exact command.
- **Where things live.** Your data is in `~/Library/Application Support/agent-board` (`~/.config/agent-board` on Linux), and each agent's worktree is under `~/.agent-board/worktrees/`. Linear keys and notification channels' secrets are kept in the macOS Keychain (on Linux, your desktop's keyring).

## More

- [Quick start](docs/quick-start.md): your first zone and agent, trackers, and picking up sessions started elsewhere.
- [Tour](docs/tour.md): every feature, with screenshots.
- [FAQ](docs/faq.md): sessions after quitting or a reboot, Linux and Windows, and more.
- [Troubleshooting](docs/troubleshooting.md): `claude` not found, GitHub and Linear logins, the daemon banner, starting over.
- [How it works](docs/how-it-works.md): the daemon, hooks, SQLite and worktrees, with a diagram.
- [Architecture decisions](docs/adr): why it is built the way it is.
- [CONTEXT.md](CONTEXT.md): the words agent-board uses: zone, tile, session, harness, edge.
- [CHANGELOG.md](CHANGELOG.md): what each release changed.
- [CONTRIBUTING.md](CONTRIBUTING.md): development setup, tests (which never spend tokens) and the repo layout.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, conventions and how we test, and follow the [Code of Conduct](CODE_OF_CONDUCT.md). Please don't report vulnerabilities in public issues: [SECURITY.md](SECURITY.md) says how to report one privately.

## Licence

agent-board is under the [MIT Licence](LICENSE).

Claude and Claude Code are trademarks of Anthropic, PBC. Codex is a trademark of OpenAI. agent-board is an independent project, not affiliated with or endorsed by either company; their names and brand assets are used only to identify the tools agent-board works with, following each owner's brand guidelines.

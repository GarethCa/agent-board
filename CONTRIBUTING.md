# Contributing to agent-board

Thanks for helping. agent-board is alpha and changes fast, so open an issue to talk about anything bigger than a small fix before you start on it.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

Install the prerequisites in the README's [Install](README.md#install), then:

```sh
git clone https://github.com/GarethCa/agent-board.git
cd agent-board
pnpm build
```

`pnpm build` installs dependencies first. `pnpm --filter @agent-board/desktop dev` runs the app with hot reload. You don't need `claude` or `codex` installed to develop or test: the test suite uses fakes (see [Tests](#tests)).

Before you change anything, read:

- [`CONTEXT.md`](CONTEXT.md): the domain glossary. Use its words (zone, tile, session, harness, edge) in code, tests, issues and PRs, and avoid the synonyms it lists.
- [`docs/adr/`](docs/adr): the decisions already made. If your change goes against one, say so in the PR and update the ADR in the same PR.

## Repo layout

```text
apps/desktop/          Electron app: main process, preload, React renderer, Playwright e2e and visual tests
packages/daemon/       agent-board daemon: JSON-RPC over a local socket, hook ingress, SQLite migrations
packages/fake-harness/ Fake claude/codex CLIs and the guard that keeps tests off the real ones
packages/tracker/      Issue trackers (Linear, GitHub) behind one interface, recorded-HTTP fixtures, keychain credentials
fixtures/              Real Codex hook payloads captured for tests
docs/                  The tour, quick start, install, FAQ, troubleshooting and how it works
docs/adr/              Architecture decision records
docs/assets/           Logo and the README's screenshots
scripts/               Dev scripts: update-app updates a checkout and installs its app; readme-screenshots redraws the README's screenshots; visual and check-local run the merge gate; codex-capture records real Codex hook payloads into fixtures/
CONTEXT.md             Domain glossary
```

How the pieces fit together is in [How it works](docs/how-it-works.md).

## Issues, branches and pull requests

- **Issues** are on GitHub. For a bug, include the build from the app's window title and the steps to reproduce it. For a feature, say what you are trying to do; the maintainer may already have it planned.
- **Branch** from `main`, named after the change in lowercase: `fix-tile-overlap`, `chat-view-search`.
- **PR title** says what the change does: `Keep expanded tiles apart`. **Commits** are written the same way. Don't put tracker IDs in branch names, commit messages or titles.
- Keep a PR to one change. Fill in the PR template: its first line is `Fixes #<n>` when it closes a GitHub issue, then, for a reader who hasn't seen the issue, what the **problem** is, what the **change** does about it, and **how it's implemented**, then how a reviewer can check it. Keep those sections true to the head commit: update them when a later push changes the approach.
- Never push to `main` or force-push. Every change lands through a reviewed PR that is squash-merged once its checks are green.

## Tests

**Write the test first.** Each change starts with a failing test that describes the behaviour, then the code that makes it pass. Test behaviour through public interfaces (the daemon's JSON-RPC API, the app's UI), not private functions.

**Tests never spend tokens.** Never call the real `claude` or `codex` from a test. Use the fake binaries in [`packages/fake-harness`](packages/fake-harness/README.md): they replay scripted scenarios and make the same hook calls and transcript writes as the real CLIs. A guard fails the run if a test reaches a real one. If you need a scenario the fakes don't have, add it to the fakes.

| Command              | What it runs                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| `pnpm lint`          | ESLint over the repo, then `pnpm cycles`                                                               |
| `pnpm cycles`        | madge: fails on a runtime import cycle (`import type` doesn't count), as `.madgerc` sets out           |
| `pnpm typecheck`     | `tsc --noEmit` in every package                                                                        |
| `pnpm test`          | Vitest unit and integration tests                                                                      |
| `pnpm test:e2e`      | Playwright drives the built app (run `pnpm build` first)                                               |
| `pnpm visual:check`  | The visual spec natively, against this machine's baselines                                             |
| `pnpm visual:update` | Regenerates this machine's baselines (see [Visual baselines](#visual-baselines))                       |
| `pnpm knip`          | knip: unused files, exports and dependencies, as `knip.json` sets out                                  |
| `pnpm check:pr`      | The per-PR gate: only the checks the diff needs (see below), with a result table to paste into the PR  |
| `pnpm check:local`   | The full gate: all of the above plus the Markdown lint and knip, in parallel, with a result table      |
| `pnpm check`         | Lint through e2e and the visual checks, then packages the macOS `.app` and smoke-tests it (macOS only) |

**E2E leaves nothing running.** Specs import `test` from `e2e/launch.ts`, whose teardown after every test closes the apps it launched, stops their daemons and deletes their data dirs, and the run fails if a daemon still serves one. A daemon whose data dir is gone exits on its own as well (ADR-0002). To check by hand that a run left nothing: `ps -axo pid=,command= | grep ab-e2e | grep -v grep` prints nothing.

**E2E never steals focus.** Every e2e launch sets `AGENT_BOARD_E2E_BACKGROUND=1` (`e2e/launch.ts`, and the packaged smoke test). In that mode `src/main/background.ts` makes the app an accessory app on macOS (no Dock icon, never activated), so a test run never takes focus or switches Spaces. Playwright drives input over CDP, which needs no OS focus; a test that needs real focus must force it in the page. Without the variable the app activates and focuses normally.

**E2E draws nothing on screen.** Every e2e launch also sets `AGENT_BOARD_HEADLESS=1`. Its windows, the board and popped-out ones alike, are then created hidden and never shown, and paint offscreen (Electron's offscreen rendering): the page renders, animates, takes Playwright's input and gives its screenshots, including the visual baselines, but WindowServer has nothing to composite. Offscreen paint is in software at one device pixel per CSS pixel (`devicePixelRatio` is 1) whatever the display, unless a spec sets `AGENT_BOARD_TEST_DEVICE_SCALE`, which paints the board at that real ratio. To watch a run, or to check something on a HiDPI display at its own scale, set `AGENT_BOARD_HEADED=1`: the windows then show without taking focus.

**A packaged build needs `AGENT_BOARD_TEST=1` for these.** A packaged app, and the daemon it runs, ignore the test-only variables (headless and background mode, the fake notifier, the pinned theme, the daemon's fakes and timings) unless `AGENT_BOARD_TEST=1`, so nothing in a user's environment can change what the app trusts. Every e2e launch sets it (`BACKGROUND_ENV` in `e2e/launch.ts`). To launch a packaged build by hand off screen, set it beside `AGENT_BOARD_HEADLESS=1`, or the window shows and takes focus.

```sh
AGENT_BOARD_HEADED=1 pnpm --filter @agent-board/desktop exec playwright test e2e/tiles.spec.ts
```

**E2E runs four tests at once on a quiet machine.** Each test launches an Electron app and its daemon, so `playwright.config.ts` caps the workers at four, three once the one-minute load average passes three quarters of the cores, and two above one per core (the screenshots stay at three) rather than Playwright's half of the cores: the load average, not WindowServer, is what stalls the Mac when two gates overlap. Set `AGENT_BOARD_E2E_WORKERS` (a count, or a share of the cores such as `50%`) to run more or fewer.

**One Electron run at a time across the machine.** Gates in several worktrees at once pushed the load average past 30, so the `e2e` and `visual` steps of `pnpm check:pr` and `pnpm check:local` hold a lock (`scripts/e2e-lock`): the file `~/.cache/agent-board-gate/e2e.lock` (override: `AGENT_BOARD_E2E_LOCK`) holds the holder's PID, its start time, its worktree and its step. A gate that finds it held prints who holds it (`e2e lock: queued behind e2e in /path (pid 123, since …)`) and polls. A lock whose holder is dead, or whose PID now belongs to another process, is stale and is taken over, so a crash or `kill -9` never blocks the others. A wait never lasts for ever: after 150 minutes, longer than a gate may hold the lock (`AGENT_BOARD_E2E_LOCK_WAIT_MIN`) the step fails and names the holder, the file and how to clear it. Both gates also reap, before the step starts and when it ends, test processes this worktree left behind: the Electron app, its helpers and daemons whose executable is in this worktree's own `node_modules` and that are either orphans (parent `launchd`) or descendants of the gate. Another worktree's run and the installed app are never touched; a bare `pnpm test:e2e` running in the same worktree at the same moment loses its daemons to the reap, so don't start one while a gate there is starting. A signal (`kill`, Ctrl-C) to a gate stops its steps and what they started before it releases the lock; a `kill -9` of the gate cannot, so the lock goes stale while its run may still be going, and the next gate can overlap it until that run ends (its start-of-step reap finds only orphans). `pnpm test:e2e` and a bare `playwright test` do not take the lock; to queue a manual run, `node scripts/e2e-lock/main.ts e2e -- pnpm test:e2e`.

**A stuck test never spins for ever.** Vitest's `testTimeout` is a timer on the test's own thread, so a test stuck in a synchronous loop never times out. A watchdog thread in each Vitest fork (off under `--inspect`) kills it once a test runs past three times its timeout (at least a minute) and names the file and test; a run stops, with its forks, once the shell that started it is gone; each run first kills the orphaned Vitest processes that an earlier, registered run in the same worktree left (macOS: orphans are found by parent pid 1); and each `check:pr` and `check:local` step runs under its stage's wall-clock limit (`scripts/deadline`).

**A gate keeps the Mac awake.** A Mac left alone on battery idle-sleeps, and every quarter hour or so it wakes for under a minute and sleeps again. The gate's processes freeze with it, so a 20-second test that spans a sleep reads as running for 1 000 s and fails on its timeout, though nothing in it blocked. So `pnpm check:pr` and `pnpm check:local` hold `caffeinate -i -s` until they exit (`scripts/machine-sleep`). That stops idle sleep, and all sleep while on AC power, but not the sleep of a closed lid on battery or of a battery about to run out. When the machine slept anyway, the gate prints a note under its table with when it slept and for how long (read from `pmset -g log`, and only when `kern.sleeptime` says it slept during the run, since the log takes ten seconds or more to read): re-run on AC power rather than hunting for a hang. On battery, the gate warns at its start, and under its table if it is still on battery then (`On battery at N%: plug in, …`), since the assertion can't stop those sleeps. In the Vitest tests (not the Playwright specs), every sync launch (`execFileSync`, `spawnSync`, `execSync`) with no timeout of its own gets one, 120 s with SIGKILL (`boundSync` in `packages/fake-harness/src/guard.ts`), because nothing else in the worker runs while one waits, not even the test's own timeout.

To check that the process tests hold up under load, run them beside eight busy loops; each run should still pass in about 20 s:
`pids=; for i in 1 2 3 4 5 6 7 8; do yes > /dev/null & pids="$pids $!"; done; AGENT_BOARD_VITEST_WORKERS=2 pnpm exec vitest run --project processes packages/daemon/test/session-host.test.ts packages/daemon/test/board-mcp.test.ts packages/daemon/test/zoneless-agents.test.ts; kill $pids`.
To try one test 20 times that way, give its `it` the option `{ repeats: 20 }` for the run, name it with `-t`, and take the option out again after.
To check that an e2e spec holds up under the load of overlapping gates (a load average of 13 to 17 on a 10-core Mac), run it 20 times, one test at a time, beside the same eight busy loops; every run should pass. Do it only with no gate running, and build first (`pnpm build`):
`pids=; for i in 1 2 3 4 5 6 7 8; do yes > /dev/null & pids="$pids $!"; done; pnpm --filter @agent-board/desktop exec playwright test e2e/rotate.spec.ts --project app --repeat-each 20 --workers 1; kill $pids`.
A spec that fails only like this is waiting on time rather than on the state it needs: wait on that state instead, with `expect(…).toHave…` or `expect.poll`, and read what the user would see (the page) before acting on it, not just what the daemon has stored.
To see what sleep does instead, start that run on a Mac with nothing else running, `pmset sleepnow`, wake it a minute later: the running test reports the sleep as its own duration, and `node scripts/machine-sleep/main.ts note <start, epoch seconds>` names the sleep.

### Visual baselines

The specs in `e2e/visual/` (one file per surface, so they run on several workers) compare screenshots with PNGs committed in `e2e/visual.spec.ts-snapshots/`, for macOS (`-darwin`). A spec never skips: a missing baseline for the platform it runs on is a failure. A UI change that moves pixels fails it until you regenerate the baselines:

```sh
pnpm build
pnpm visual:update   # this machine's (native) baselines only
```

Look at each PNG that changed (`git diff --stat` lists them), then commit them with the change.

**The gate is native macOS only, and runs on your machine.** There is no CI, so `pnpm check:pr` and `pnpm check:local` run here. The `-darwin` baselines are painted offscreen (see [E2E draws nothing on screen](#tests)), so the display's scale and colour profile don't reach them; they are still tied to the macOS and Electron versions that made them: if another Mac disagrees, regenerate them there and say so in the PR. The spec fixes how the app draws (software rendering, one device pixel per CSS pixel, no font hinting or LCD text, motion off, fonts loaded and a settled frame before each shot, UTC and `en-US`), so every run on a platform gives identical PNGs; its own fonts are the files in `e2e/fonts`.

Run `pnpm check:pr` before you open a PR, and paste its table into the PR. It diffs your branch against `origin/main`, prints what it chose and why, and runs lint, typecheck and the Markdown lint in parallel with: `vitest related` on the changed files; the e2e specs that `E2E_MAP` in `scripts/check-pr/select.ts` maps the changed files to (an app file in no entry runs the smoke set: `acceptance`, `app`, `tiles` and `session`); and the visual tests when renderer CSS/TSX or baselines changed. Some changes, such as one to the gate, the shared config or the fake CLIs, run the full `pnpm check:local` instead; the header of `scripts/check-pr/select.ts` has the rules. Add a source-to-spec line to `E2E_MAP` when you add a spec. The full suite also runs on `main` after merges. Test runs (Vitest and Playwright) strip `GIT_DIR`, `GIT_WORK_TREE` and the like from their environment, refuse to start `git` with one, and fail if this checkout's `core.*` git config changed during the run (a leaked `GIT_DIR` plus `git init --bare` once turned the main checkout bare): run git in a test helper with `scrubGitEnv()` from `@agent-board/fake-harness` if you build its env yourself.

`pnpm check:local` is the full gate, with its steps running at the same time (the build, lint, typecheck, Markdown lint and knip together, then the unit tests, then the e2e and visual runs once the build passes). knip fails on an unused file, export or dependency: delete it, or, if it is used where knip can't see (electron-builder packages `node-pty` and the xterm addons from the app's own dependencies), say so in `knip.json`. An entry that ends in `!` (`@xterm/headless!`) is ignored only by `pnpm knip --production`: an app test imports that package, but the app needs it as a dependency for the daemon it bundles. `check:local` also runs the Markdown lint (`markdownlint-cli2@0.23.2`). On Linux with no display it runs the end-to-end tests on a virtual display with `scripts/e2e-headless.sh`; install `xvfb`, `openbox` (window tests need a window manager) and Electron's libraries first. From a VS Code terminal, run them with `env -u ELECTRON_RUN_AS_NODE`: VS Code sets it, and with it the app launches as plain Node. A few journeys are macOS-only (the keychain, and the app staying open with no windows) and skip elsewhere.

**On Linux.** You can build, run and test on Linux (x86-64), as above, and `pnpm package` builds a `.deb` and a `.tar.gz` and installs the `.deb` on Debian and Ubuntu ([Linux](docs/install.md#linux)). The packaging lives in `apps/desktop/electron-builder.yml` (its `linux` and `deb` settings) and the install step in `scripts/app-install/linux-install.ts`. The visual baselines are macOS only, so on Linux the visual specs fail for want of them; `pnpm check:local`'s other steps run. `pnpm update:app` is macOS only.

The gate is the `pnpm check:pr` table on the PR, run on the PR's head commit, and a `pnpm check:local` run on `main` after merging.

## Docs

- The README and the pages in `docs/` describe the latest release. If your PR changes a command they or this guide show, update it in the same PR. `pnpm readme:screenshots` redraws its screenshots from a seeded demo board.
- New architectural decisions get an ADR in `docs/adr/`. New domain terms go in `CONTEXT.md`.

## Licence

agent-board is under the [MIT Licence](LICENSE).

Before a contribution can be merged, you need to agree to the [Contributor Licence Agreement](CLA.md). You keep the
copyright in your work; the agreement lets the project use it and offer it under any licence, including a commercial
one, so the project can change its licence or offer paid editions without asking every past contributor. Agree to it
by ticking its box in the PR template, or by commenting "I have read the CLA and I agree to it" on your PR. You only
need to do it once.

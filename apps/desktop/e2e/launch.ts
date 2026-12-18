import { _electron as electron, expect, test as base, type ElectronApplication, type Page } from '@playwright/test';
import { connectDaemon } from '@agent-board/daemon/client';
import { daemonPaths } from '@agent-board/daemon/paths';
import { isProcessAlive } from '@agent-board/daemon/pid';
import { scrubBoardSessionEnv } from '@agent-board/fake-harness';
import { execFileSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { Design } from '../src/shared/design.ts';
import type { DockMode } from '../src/shared/dock.ts';

const appEntry = fileURLToPath(new URL('../out/main/index.js', import.meta.url));
/** `agent-board daemon`'s entry, which the app runs with its own executable as Node. */
export const daemonEntry = fileURLToPath(new URL('../out/main/daemon.js', import.meta.url));

/**
 * Keeps the app from activating itself, taking focus or switching Spaces while a developer works, and its windows off
 * the screen: they paint offscreen, so WindowServer does no work for them. `AGENT_BOARD_HEADED=1` in the environment of
 * the run shows them, to watch it (see CONTRIBUTING.md). `AGENT_BOARD_TEST=1` has a packaged app, and its daemon, honour
 * these and the other test overrides, which it otherwise ignores.
 */
export const BACKGROUND_ENV = { AGENT_BOARD_E2E_BACKGROUND: '1', AGENT_BOARD_HEADLESS: '1', AGENT_BOARD_TEST: '1' };

/** Data dirs and apps the current test made, which the `test` fixture below reaps when it ends. */
const dataDirs = new Set<string>();
const apps = new Set<ElectronApplication>();
/** The daemon logs of the current test's data dirs, read as each dir is removed, for a failing test to attach. */
const daemonLogs = new Map<string, string>();
/** Data dirs of earlier tests in this worker that were reaped, for the spec that checks nothing was left behind. */
export const reapedDataDirs: string[] = [];

/** Where each worker lists the data dirs it makes, so the global teardown can check none of their daemons survived. */
function dataDirRegistry(): string | undefined {
  const runDir = process.env.AGENT_BOARD_DATA_DIR;
  return runDir === undefined ? undefined : join(runDir, 'e2e-data-dirs.txt');
}

/** Has the end of the test reap `dir` and any daemon serving it, and records it for the global teardown's check. */
function track(dir: string): void {
  if (dataDirs.has(dir)) return;
  dataDirs.add(dir);
  const registry = dataDirRegistry();
  if (registry !== undefined) appendFileSync(registry, `${dir}\n`);
}

/** Has the end of the test close `app`, for a spec that launches an app itself rather than through `launchApp`. */
export function trackApp(launched: Promise<ElectronApplication>): Promise<ElectronApplication> {
  void launched.then((app) => apps.add(app), () => {});
  return launched;
}

export function tempDataDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ab-e2e-')));
  track(dir);
  return dir;
}

/** The data dirs the workers of this run made, as recorded by `tempDataDir`. */
export function registeredDataDirs(runDir: string): string[] {
  try {
    return readFileSync(join(runDir, 'e2e-data-dirs.txt'), 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/** The pids of daemon processes still serving any of `dirs` (by the `--data-dir` on their command line). */
export function daemonsServing(dirs: readonly string[]): number[] {
  if (dirs.length === 0 || process.platform === 'win32') return [];
  const listing = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
  const pids: number[] = [];
  for (const line of listing.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (match === null || !/\bdaemon\b/.test(match[2]!)) continue;
    if (dirs.some((dir) => `${match[2]!} `.includes(`--data-dir ${dir} `))) pids.push(Number(match[1]));
  }
  return pids;
}

/** SIGTERM, so a daemon ends its sessions' processes as it shuts down; SIGKILL only for one that ignores it. */
export async function terminate(pids: readonly number[]): Promise<void> {
  for (const pid of pids) process.kill(pid, 'SIGTERM');
  for (let waited = 0; pids.some(isProcessAlive) && waited < 5_000; waited += 50) await sleep(50);
  for (const pid of pids) if (isProcessAlive(pid)) process.kill(pid, 'SIGKILL');
}

/**
 * Closes the apps and stops the daemons of the test that just ended, deletes its data dirs, and throws if a daemon
 * still serves one of them. The daemon outlives its app by design (ADR-0002), so without this each test leaves one
 * running until the idle timeout, or for ever when it still holds a session.
 */
async function reapTest(): Promise<void> {
  for (const app of apps) await app.close().catch(() => {});
  apps.clear();
  const dirs = [...dataDirs];
  dataDirs.clear();
  for (const dir of dirs) await removeDataDir(dir);
  reapedDataDirs.push(...dirs);
  const left = daemonsServing(dirs);
  await terminate(left);
  if (left.length > 0) throw new Error(`daemon ${left.join(', ')} still ran after its test ended`);
}

/** Playwright's `test`, plus a teardown after every test that reaps what it launched (see `reapTest`). */
export const test = base.extend<{ reap: void }>({
  reap: [
    // eslint-disable-next-line no-empty-pattern -- Playwright reads a fixture's dependencies from this pattern.
    async ({}, use, testInfo) => {
      await use();
      // A reap that throws (a daemon left running) fails the test only after this fixture ends, so it counts here too.
      let failed = testInfo.status !== testInfo.expectedStatus;
      try {
        await reapTest();
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        // Why a session ended, or what the daemon was doing, is in its log, which goes with its data dir.
        if (failed) {
          for (const [dir, log] of daemonLogs) await testInfo.attach(`daemon.log ${dir}`, { body: log, contentType: 'text/plain' });
        }
        daemonLogs.clear();
      }
    },
    { auto: true },
  ],
});

/** How the app opens, beyond its environment. */
export interface LaunchOptions {
  /** The Simplified design setting to open in: written into the data dir first, as a pick in Settings keeps it. */
  design?: Design;
  /** The Show technical details switch to open with, written as the design is. */
  technical?: boolean;
  /** The Dock setting to open with, written as the design is. */
  dock?: DockMode;
}

/**
 * The design a run opens every app in when a test doesn't pick one: `E2E_DESIGN=simplified` runs specs written for
 * Classic under the Simplified design, to check what they drive still works there.
 */
export const runDesign = (): Design | undefined => (process.env.E2E_DESIGN === 'simplified' ? 'simplified' : undefined);

/**
 * A tab's name as the strip shows it in this run: under the Simplified design the agent's own tab is worded (`claude` is
 * Chat) and a pull request's spelled out (`PR #41` is Pull request #41); every other name is the same in both.
 */
export function tabText(name: string): string {
  if (runDesign() !== 'simplified') return name;
  return name === 'claude' ? 'Chat' : name.replace(/^PR #/, 'Pull request #');
}

/** One agent's own tab beside its shells or views, which its row names for the view it shows, in either design. */
export const OWN_TAB = /^(Terminal|Chat)$/;

/** Skips a test about Classic's own look in a run under the Simplified design (`E2E_DESIGN`). */
export function classicOnly(): void {
  test.skip(runDesign() === 'simplified', "about Classic's own look");
}

/**
 * Launches the built app on `dataDir`, so it never touches the real app-data dir, a real daemon or the real Codex hook
 * shim, and never raises a real OS notification. `args` are extra Electron/Chromium switches, placed before the app.
 */
export function launchApp(dataDir: string, env: Record<string, string> = {}, args: string[] = [], { design = runDesign(), technical, dock }: LaunchOptions = {}): Promise<ElectronApplication> {
  track(dataDir);
  if (design !== undefined) writeFileSync(join(dataDir, 'design.json'), JSON.stringify({ design }));
  if (technical !== undefined) writeFileSync(join(dataDir, 'technical.json'), JSON.stringify({ technical }));
  if (dock !== undefined) writeFileSync(join(dataDir, 'dock.json'), JSON.stringify({ dock }));
  // global-setup.ts scrubbed the run's env; this keeps a board's session variables out even if a spec set them.
  const base = scrubBoardSessionEnv({ ...process.env });
  // A developer's own `FORCE_HYPERLINK` would lock the clickable links setting; a spec that wants one passes it in `env`.
  delete base.FORCE_HYPERLINK;
  const launched = electron.launch({
    // Linux test machines draw with no GPU: Chromium gives WebGL its software renderer only when asked.
    args: [...(process.platform === 'linux' ? ['--enable-unsafe-swiftshader'] : []), ...args, appEntry],
    env: {
      ...base,
      AGENT_BOARD_DATA_DIR: dataDir,
      AGENT_BOARD_HOOK_SHIM: join(dataDir, 'bin', 'agent-board-hook'),
      // Notifications are recorded in the main process (see notifications.spec.ts), never shown by the OS.
      AGENT_BOARD_FAKE_NOTIFICATIONS: '1',
      // Light unless a test picks otherwise: the developer's macOS may be in dark mode (main/appearance.ts).
      AGENT_BOARD_APPEARANCE: 'light',
      // Specs read a terminal's text from the DOM renderer's rows, which the WebGL renderer doesn't draw: the GPU
      // terminals spec and the benchmarks ask for it with `AGENT_BOARD_TERMINAL_RENDERER: 'auto'`.
      AGENT_BOARD_TERMINAL_RENDERER: 'dom',
      // A double-click opens the session window, as the specs written before the pop-up expect, until one is picked.
      // A spec about the pop-up passes `AGENT_BOARD_CLICK_OPENS: ''` for the app's own default.
      AGENT_BOARD_CLICK_OPENS: 'window',
      // Agents' tiles draw today's design, as the specs and baselines written before Porthole was the default expect,
      // until one is picked. A spec about the default passes `AGENT_BOARD_TILE_DESIGN: ''` for the app's own.
      AGENT_BOARD_TILE_DESIGN: 'current',
      // Chats draw Column, as the specs and baselines written before Folded was the default expect, until a look is
      // picked. A spec about the default passes `AGENT_BOARD_CHAT_LOOK: ''` for the app's own.
      AGENT_BOARD_CHAT_LOOK: 'column',
      // What a restart stopped stays stopped, as the specs of the restart banner, Wake and Wake all expect: a spec of
      // the daemon's start bringing it back passes `AGENT_BOARD_RESUME_AFTER_RESTART: '1'`.
      AGENT_BOARD_RESUME_AFTER_RESTART: '0',
      ...BACKGROUND_ENV,
      ...env,
    },
  });
  return trackApp(launched);
}

/** Waits until the window shows a connected daemon, and returns that daemon's pid. */
export async function connectedDaemonPid(window: Page): Promise<number> {
  const status = window.getByTestId('daemon-status');
  await expect(status).toHaveAttribute('data-state', 'connected');
  return Number(await status.getAttribute('data-pid'));
}

/** Kills the app and its daemon at once, with no chance to tidy up, as a power cut or a crash would. */
export async function killHard(app: ElectronApplication, daemonPid: number): Promise<void> {
  const appPid = app.process().pid!;
  process.kill(daemonPid, 'SIGKILL');
  process.kill(appPid, 'SIGKILL');
  for (let waited = 0; (isProcessAlive(daemonPid) || isProcessAlive(appPid)) && waited < 5_000; waited += 50) await sleep(50);
}

/**
 * Stops the daemon the app left running in `dataDir` (it outlives the app by design) and waits for it to exit.
 * Returns its pid, or undefined if none was answering. The pid comes from the daemon itself over its socket, never
 * from the lock file, so a stale lock can't make us signal an unrelated process. Call it only after the app reported
 * a connected daemon, so no daemon is still booting.
 */
export async function stopDaemon(dataDir: string): Promise<number | undefined> {
  const { socket } = daemonPaths(dataDir);
  if (!existsSync(socket)) return undefined;
  let pid: number;
  try {
    const client = await connectDaemon(socket);
    pid = (await client.call('daemon.health')).pid;
    client.close();
  } catch {
    return undefined; // not answering: nothing running to stop
  }
  process.kill(pid, 'SIGTERM');
  for (let waited = 0; isProcessAlive(pid) && waited < 5_000; waited += 50) await sleep(50);
  if (isProcessAlive(pid)) throw new Error(`daemon ${pid} did not exit after SIGTERM`);
  return pid;
}

/** Stops any daemon left in `dataDir`, then deletes the dir. */
export async function removeDataDir(dataDir: string): Promise<void> {
  await stopDaemon(dataDir).catch(() => {});
  const { log } = daemonPaths(dataDir);
  if (existsSync(log)) daemonLogs.set(dataDir, logTail(log));
  rmSync(dataDir, { recursive: true, force: true });
}

/**
 * Adds a zone for the folder `pickFolderNext` set, through Add zone's File browser tab: opened from the board menu, so the
 * zone lands in the middle of the view, clear of the others. Resolves once the popover has closed.
 */
export async function browseForZone(page: Page): Promise<void> {
  const popover = await openAddZone(page, 'File browser');
  await popover.getByRole('button', { name: 'Choose a folder…' }).click();
  await popover.getByRole('button', { name: /^Add zone/ }).click();
  await expect(popover).toBeHidden();
}

/** Opens Add zone from the board menu, on the tab named `tab`; resolves with the popover. */
export async function openAddZone(page: Page, tab: 'Group' | 'GitHub' | 'Linear' | 'Recent' | 'File browser') {
  await page.getByRole('button', { name: 'Board menu' }).click();
  await page.getByRole('button', { name: 'Add a zone' }).click();
  const popover = page.getByRole('dialog', { name: 'Add zone' });
  await popover.getByRole('tab', { name: tab }).click();
  return popover;
}

/** Adds a group (an unbound zone) called `name` through Add zone's Group tab, in the colour named `color` if given. */
export async function addEmptyZone(page: Page, name: string, color?: string): Promise<void> {
  const popover = await openAddZone(page, 'Group');
  await popover.getByRole('textbox', { name: 'Zone name' }).fill(name);
  if (color !== undefined) await popover.getByRole('radio', { name: color }).check();
  await popover.getByRole('button', { name: /^Add zone/ }).click();
  await expect(popover).toBeHidden();
}

/**
 * Puts a new agent or shell on the board with the toolbar's tool: arms it, then clicks the board at
 * `at` (relative to the board), near its top left by default. Under the Simplified design the shell's tool is New
 * terminal, in the New agent button's More to start menu.
 */
export async function placeWithTool(page: Page, tool: 'New agent' | 'New shell', at?: { x: number; y: number }): Promise<void> {
  if (tool === 'New shell' && (await page.locator('html').getAttribute('data-design')) === 'simplified') {
    await page.getByRole('button', { name: 'More to start' }).click();
    await page.getByRole('menuitem', { name: 'New terminal' }).click();
  } else await page.getByRole('button', { name: tool, exact: true }).click();
  // Clear of the islands at the board's corners, and of the empty board's welcome in its middle.
  await page.getByTestId('board-tool').click({ position: at ?? { x: 240, y: 240 } });
}

/** Puts a new shell loose in the middle of the board with the Shell tool. */
export async function newShell(page: Page): Promise<void> {
  await placeWithTool(page, 'New shell');
}

/**
 * Makes a shell tile in the board's one zone, and opens its window: Classic's zone button, or under the Simplified design
 * the project's right-click menu, as a project has no button for it.
 */
export async function newShellInZone(page: Page): Promise<void> {
  const zone = page.getByTestId('zone');
  if (runDesign() !== 'simplified') {
    await zone.getByRole('button', { name: 'New shell in zone' }).click();
    return;
  }
  const box = (await zone.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 24, { button: 'right' });
  await expect(page.getByRole('menu')).toBeVisible();
  await page.getByRole('menu', { name: /project$/ }).getByRole('menuitem', { name: /^New terminal here/ }).click();
}

/** Makes the next folder picker in the app's main process return `path`, as if the user had picked it. */
export async function pickFolderNext(app: ElectronApplication, path: string): Promise<void> {
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [picked] })) as typeof dialog.showOpenDialog;
  }, path);
}

/** The last `LOG_TAIL_BYTES` of a daemon's log: the end is what explains a failure, and a chatty daemon's whole log would sit in the worker. */
function logTail(path: string): string {
  const size = statSync(path).size;
  const fd = openSync(path, 'r');
  try {
    const length = Math.min(size, LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

const LOG_TAIL_BYTES = 256 * 1024;

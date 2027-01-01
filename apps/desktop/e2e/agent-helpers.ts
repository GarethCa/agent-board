import { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import type { Agent, AgentState, SessionInfo, Zone } from '@agent-board/daemon/protocol';
import { fakeHarnessEnv } from '@agent-board/fake-harness';
import { LINEAR_API_URL, type TrackerIssue } from '@agent-board/tracker';
import { RECORDED_LINEAR_FIXTURES, serveFixtures, type HttpInteraction } from '@agent-board/tracker/testing';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { drag, dragBy } from './board-helpers.ts';
import { browseForZone, connectedDaemonPid, launchApp, newShellInZone, pickFolderNext, removeDataDir, stopDaemon, tempDataDir, type LaunchOptions } from './launch.ts';
import { scratch, type Scratch } from './scratch.ts';
import { isSettingsWindow, openSettings } from './settings-helpers.ts';
import { TEST_SHELL } from './test-shell.ts';

/** Launches the app on `dataDir` with `env` and extra switches `args`, and waits for it to reach its daemon. */
export async function launch(dataDir: string, env: Record<string, string>, args: string[] = [], options: LaunchOptions = {}): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await launchApp(dataDir, env, args, options);
  const window = await app.firstWindow();
  await connectedDaemonPid(window);
  return { app, window };
}

/**
 * Runs `body` with the app open on a fresh repo zone whose agents run the fake claude's `ask-plan` scenario, or on
 * `setup`, with `env` added. `before` runs on the new window, before the zone is added.
 */
export async function withApp(
  body: (window: Page, app: ElectronApplication, dataDir: string) => Promise<void>,
  { setup = scratch('ask-plan'), env = {}, before }: { setup?: Scratch; env?: Record<string, string>; before?: (window: Page) => Promise<void> } = {},
): Promise<void> {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...setup.env, ...env });
  try {
    await before?.(window);
    await pickFolderNext(app, setup.repo);
    await browseForZone(window);
    await body(window, app, dataDir);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(setup.dir, { recursive: true, force: true });
  }
}

/** Quits the app and its daemon, and launches it again on the same `dataDir`. */
export async function restartApp(app: ElectronApplication, window: Page, dataDir: string, env: Record<string, string>): Promise<{ app: ElectronApplication; window: Page }> {
  const firstDaemon = await connectedDaemonPid(window);
  await app.close();
  // Stopped here, unless a slow quit (Linux) already let it idle out on its own.
  expect([firstDaemon, undefined]).toContain(await stopDaemon(dataDir));
  return launch(dataDir, env);
}

/** The one transcript a fake harness wrote under `home`: Claude's under `.claude/projects`, Codex's rollout under `.codex/sessions`. */
export function transcriptIn(home: string, harness: 'Claude' | 'Codex'): string {
  const root = join(home, harness === 'Claude' ? '.claude/projects' : '.codex/sessions');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((path) => path.endsWith('.jsonl') && !path.includes('subagents'));
  expect(files).toHaveLength(1);
  return join(root, files[0]!);
}

/** What Claude puts on every transcript line, so a line written by hand reads as its own. */
export const ENVELOPE = { isSidechain: false, userType: 'external', version: '2.1.0' };

/**
 * Lists every finished turn in Needs you, not only explicit requests: for tests of an agent waiting at its prompt,
 * which the inbox, the pill and notifications leave out by default.
 */
export async function listFinishedTurns(page: Page): Promise<void> {
  await page.evaluate(() => window.agentBoard.flowEdges.setSettings({ needsYouShows: 'turns' }));
}

/** The key that opens the Captain's panel. */
export const MASTER_KEY = process.platform === 'darwin' ? 'Meta+Shift+m' : 'Control+Shift+m';

// A plain, non-login sh: never the developer's own shell, rc files or profile.
export const SHELL_ENV = { SHELL: TEST_SHELL, AGENT_BOARD_LOGIN_SHELL: '0' };

/** The key typed into the app's Linear prompts; the fixture server takes any. */
export const LINEAR_API_KEY = 'lin_api_e2e0123456789';

/**
 * The recorded Linear fixtures, served as the Linear API: what they were recorded against (`subject`), every request
 * and response (`interactions`, which `edit` may change before they are served), and the `server` the app's `AGENT_BOARD_LINEAR_API_URL` should point at.
 */
export async function serveLinearFixtures(edit?: (interactions: HttpInteraction[]) => void) {
  const { subject, interactions } = JSON.parse(readFileSync(RECORDED_LINEAR_FIXTURES, 'utf8')) as {
    subject: { scope: string; knownIssue: TrackerIssue; searchTerm: string; project: string };
    interactions: HttpInteraction[];
  };
  edit?.(interactions);
  // Fixtures match requests without headers, so Linear's recorded refusal of a revoked key would shadow `teams`.
  const server = await serveFixtures(
    interactions.filter((i) => i.response.status === 200),
    LINEAR_API_URL,
  );
  return { subject, interactions, server };
}

export const agents = (page: Page): Promise<Agent[]> => page.evaluate(() => window.agentBoard.agents.list());
export const zones = (page: Page): Promise<Zone[]> => page.evaluate(() => window.agentBoard.zones.list());
export const liveSessions = (page: Page): Promise<SessionInfo[]> => page.evaluate(() => window.agentBoard.sessions.list());

/** The agent as the daemon has it now. */
export const latestAgent = async (page: Page, agent: Agent): Promise<Agent> => (await agents(page)).find((each) => each.sessionId === agent.sessionId)!;

/** Picks a row of the ⋯ menu in the header of the session window or pop-up in `scope`. */
async function pickInMore(scope: Locator, name: RegExp): Promise<void> {
  await scope.getByRole('button', { name: 'More', exact: true }).click();
  await scope.page().getByRole('menuitem', { name }).click();
}

/** Pops the session window in `scope` out into a window of its own, from its ⋯ menu. */
export const clickPopOut = (scope: Locator): Promise<void> => pickInMore(scope, /^Pop out/);

/** Minimises the page's session window to the dock, from its ⋯ menu. */
export const minimiseWindow = (page: Page): Promise<void> => pickInMore(sessionWindow(page), /^Minimise/);

/** Opens Needs you from the menu bar's Window menu: its pill fades while a window is over the board. */
export const openNeedsYou = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find((item) => item.label === 'Window')!.submenu!.items.find((item) => item.label === 'Needs You')!.click());

/** Restores the window and drags its bottom-right corner in, leaving the board's right and bottom showing. */
export async function shrinkWindow(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Restore session window' }).click();
  await dragBy(page, sessionWindow(page).locator('[data-edge="se"]'), -300, -300, 12);
}

/**
 * The count of shells an agent's tile holds, read from the daemon. A tab dragged onto the tile joins them.
 */
export async function expectShellsHeldBy(page: Page, sessionId: string, count: number): Promise<void> {
  await expect.poll(async () => (await page.evaluate(() => window.agentBoard.shells.list())).filter((shell) => shell.owner?.id === sessionId).length).toBe(count);
}

export const sessionWindow = (page: Page) => page.getByTestId('session-window');
export const expandedTile = (page: Page) => page.getByTestId('expanded-tile');

/** The tab named `name` of the window or tile `scope`. */
export const tabNamedIn = (scope: Locator, name: string | RegExp) =>
  scope.getByTestId('session-tab').filter({ has: scope.page().getByRole('tab', { name, exact: true }) });
/** The tab named `name` of the session window. */
export const tabNamed = (page: Page, name: string | RegExp) => tabNamedIn(sessionWindow(page), name);

/** Makes `count` shells in the board's one zone, empty until now, closing each one's session window. */
export async function shellsInZone(page: Page, count: number): Promise<void> {
  for (let made = 1; made <= count; made++) {
    await newShellInZone(page);
    await expect(sessionWindow(page)).toHaveAttribute('data-state', 'attached');
    await page.getByTestId('session-window').getByRole('button', { name: 'Back to its tile' }).click();
    await expect(page.getByTestId('shell-tile')).toHaveCount(made);
  }
}

/** Opens View over the chat in `scope` (a session window, the Captain's panel), and returns its menu. The button closes it again. */
export async function openChatView(scope: Locator): Promise<Locator> {
  await scope.getByRole('button', { name: 'View', exact: true }).click();
  const menu = scope.page().getByRole('dialog', { name: 'View', exact: true });
  await expect(menu).toBeVisible();
  return menu;
}

/** Opens the session window of the agent whose tile is `opened` on its chat, and returns the chat's frame. */
export async function openChat(window: Page, opened = tile(window)): Promise<Locator> {
  await opened.dblclick();
  await sessionWindow(window).getByRole('group', { name: 'View' }).getByRole('button', { name: 'Chat' }).click();
  return sessionWindow(window).getByTestId('chat-frame');
}

/** Closes the View menu `openChatView` opened. */
export async function closeChatView(menu: Locator): Promise<void> {
  await menu.press('Escape');
  await expect(menu).toHaveCount(0);
}

/** The chat's looks by name, in the order View and Settings offer them. */
export const CHAT_LOOKS = ['Thread', 'Hover', 'Chips', 'Folded', 'Cards', 'Column'] as const;

/** Picks the look of every chat from View over the chat in `scope`, and closes the menu. */
export async function pickChatLook(scope: Locator, look: (typeof CHAT_LOOKS)[number]): Promise<void> {
  const menu = await openChatView(scope);
  await menu.getByText(look, { exact: true }).click();
  await expect(menu.getByRole('radio', { name: look })).toBeChecked();
  await closeChatView(menu);
}

/** Opens the details strip of a session window or expanded tile, which start collapsed to the icon rail. */
export async function showDetails(scope: Locator): Promise<void> {
  await scope.getByRole('button', { name: 'Show details' }).click();
  await expect(scope.getByRole('complementary', { name: 'Session details' })).toBeVisible();
}

/** The zone whose tab is named `name`. */
export const zoneNamed = (window: Page, name: string): Locator =>
  window.getByTestId('zone').filter({ has: window.getByTestId('zone-tab').getByText(name, { exact: true }) });

/**
 * Starts an agent with `prompt` from the zone named `zoneName`'s New agent button: a Claude one unless `harness` says
 * Codex (past Codex's one-time hooks notice), working on the zone tracker's issue `issue` if given. It starts a plain
 * agent tile, picking Plain agent, unless `huddle` asks for a huddle: then it leaves the sheet as it opens, on Huddle
 * (it always does, unless Crew was the last start). It waits until the agent has started, unless `started` is false.
 */
export async function spawnAgent(
  window: Page,
  zoneName: string,
  prompt: string,
  { harness = 'Claude', issue, name, started = true, huddle = false }: { harness?: 'Claude' | 'Codex'; issue?: string; name?: string; started?: boolean; huddle?: boolean } = {},
): Promise<void> {
  await zoneNamed(window, zoneName).getByRole('button', { name: 'New agent' }).click();
  const form = window.getByRole('dialog', { name: 'New agent' });
  await pickInChip(form, 'Harness', harness);
  // The sheet opens on Huddle: a plain agent tile unless the test asks for a huddle.
  const kind = form.getByRole('group', { name: 'Start' });
  if (huddle) await expect(kind.getByRole('button', { name: 'Huddle' })).toHaveAttribute('aria-pressed', 'true');
  else await kind.getByRole('button', { name: 'Plain agent' }).click();
  if (issue !== undefined) {
    const card = await openIssues(form);
    await card.getByRole('listbox', { name: 'Issues' }).getByRole('option').filter({ hasText: issue }).click();
    await expect(card).toBeHidden();
  }
  await form.getByLabel('Task').fill(prompt);
  if (name !== undefined) await form.getByRole('textbox', { name: /^Name/ }).fill(name);
  await form.getByRole('button', { name: 'Start' }).click();
  // The form gives way either to the agent starting or, the first time, to Codex's notice in the same dialog.
  await expect(form).toBeHidden();
  const notice = window.getByRole('dialog', { name: 'About Codex hooks' });
  if (await notice.isVisible()) {
    await notice.getByRole('button', { name: 'Start' }).click();
    await expect(notice).toBeHidden();
  }
  if (started) await untilStarted(window);
}

/** Starts an agent with `prompt` in the zone of `scratch`'s repo, as `spawnAgent` does, and returns it. */
export async function spawnNew(page: Page, prompt: string, options: { name?: string } = {}): Promise<Agent> {
  const before = await agents(page);
  await spawnAgent(page, 'monorepo', prompt, options);
  return (await agents(page)).find((agent) => !before.some((known) => known.sessionId === agent.sessionId))!;
}

/** Starts an agent straight through the window's API, with no New agent dialog, and gives the agent. */
export const spawnAt = (page: Page, params: Omit<Parameters<typeof window.agentBoard.agents.spawn>[0], 'cols' | 'rows'>): Promise<Agent> =>
  page.evaluate(
    async (params) => {
      const result = await window.agentBoard.agents.spawn(params);
      if (result.status !== 'started') throw new Error(result.message);
      return result.agent;
    },
    { ...params, cols: 100, rows: 30 },
  );

/**
 * How long a start may take: it adds a worktree, runs the zone's setup and launches the harness, about a second on a
 * quiet machine and many more on a loaded one, where five seconds (the default) ran out before it ended.
 */
const START_TIMEOUT = 30_000;

/** The New agent dialog closes as soon as the start's tile is on the board: waits until every start is an agent, or failed. */
export async function untilStarted(window: Page): Promise<void> {
  await expect
    .poll(() => window.evaluate(async () => (await self.agentBoard.agents.starts()).filter((start) => start.error === null).map((start) => start.name)), {
      message: 'every start has become an agent',
      // Every 100 ms: the default backoff checks at 0.85 s and then 1.85 s, so a start of about a second waited twice as long.
      intervals: [100],
      timeout: START_TIMEOUT,
    })
    .toEqual([]);
}

/** Picks `zone` in the Zone chip of `box`, the box a crew starts from. */
export async function pickZone(box: Locator, zone: string): Promise<void> {
  await box.getByRole('button', { name: /^Zone:/ }).click();
  await box.page().getByRole('menuitem', { name: zone, exact: true }).click();
  await expect(box.getByRole('button', { name: `Zone: ${zone}`, exact: true })).toBeVisible();
}

/**
 * Picks `choice` from one of the pickers in a New agent form's task box. The agent and its model share one: `Harness`
 * picks the agent on its default model, and `Model` one of the models of the agent it is on.
 */
export async function pickInChip(form: Locator, chip: 'Harness' | 'Model' | 'Reasoning' | 'Role', choice: string): Promise<void> {
  const button = form.getByRole('button', { name: chip === 'Harness' || chip === 'Model' ? /^Agent( and model)?:/ : new RegExp(`^${chip}:`) });
  const reads = (await button.getAttribute('aria-label')) ?? '';
  await button.click();
  // With the models listed, every agent has a Default and an Other… of its own, Claude's first.
  const perAgent = reads.startsWith('Agent and model:') && (chip === 'Harness' || choice === 'Default' || choice === 'Other…');
  const codex = chip === 'Harness' ? choice === 'Codex' : reads.includes('Codex');
  const named = form.page().getByRole('menuitem', { name: perAgent && chip === 'Harness' ? 'Default' : choice, exact: true });
  const item = perAgent ? named.nth(codex ? 1 : 0) : named;
  await item.click();
  // The chip shows the choice before its menu has closed: a screenshot taken in between catches the menu over the form.
  await expect(item).toBeHidden();
}

/** Opens a New agent form's + Issue: the card with the zone's issues, which closes when one is picked. */
export async function openIssues(form: Locator): Promise<Locator> {
  await form.getByRole('button', { name: 'Issue', exact: true }).click();
  return form.page().getByRole('dialog', { name: 'Issue', exact: true });
}

/** Picks where an orchestrator works from a New agent form's checkout chip, in a zone with a repo of its own. */
export async function pickCheckout(form: Locator, choice: 'In the main checkout' | 'In a new worktree'): Promise<void> {
  await checkoutChip(form).click();
  const item = form.page().getByRole('menuitem', { name: choice });
  await item.click();
  await expect(item).toBeHidden();
}

/** A New agent form's checkout chip, which reads where an orchestrator works. */
export const checkoutChip = (form: Locator): Locator => form.getByRole('button', { name: /^In (the main checkout|a new worktree)/ });

/** Sets the zone named `zoneName`'s tracker from its tab: `connect` fills the dialog in, and the tab then shows `shown`. */
export async function setZoneTracker(page: Page, zoneName: string, connect: (dialog: Locator) => Promise<void>, shown: string): Promise<void> {
  const tracker = zoneNamed(page, zoneName).getByTestId('zone-tab').getByRole('button', { name: 'Zone tracker' });
  await tracker.click();
  const dialog = page.getByRole('dialog', { name: 'Zone tracker' });
  await connect(dialog);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(tracker).toHaveText(shown);
}

/** A session window's own shortcut: ⌘ on macOS, Ctrl+Shift elsewhere, where Ctrl's keys are the terminal's. */
export const windowKey = (key: string) => `${process.platform === 'darwin' ? 'Meta' : 'Control+Shift'}+${key}`;

/** The next press of a quick run, where the pointer is: the second of a double, whatever has come up under it since. */
export async function pressAgain(page: Page): Promise<void> {
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  // Long enough for what it did, if anything, to show.
  await page.waitForTimeout(1_000);
}

/** Waits until the answers in `scope` take a press: none does for the half second after its question comes up. */
export async function answersReady(scope: Locator): Promise<void> {
  await expect(scope.locator('[role="group"]').first()).toBeVisible();
  await expect(scope.locator('[role="group"][aria-disabled="true"]')).toHaveCount(0);
}

/** Presses `first`, then `next` as the second press of the same run, as when `next` comes up under the pointer. */
export async function pressThen(window: Page, first: Locator, next: Locator): Promise<void> {
  await expect(next).toBeEnabled({ timeout: TURN_MS });
  await first.click();
  const { x, y, width, height } = (await next.boundingBox())!;
  await window.mouse.move(x + width / 2, y + height / 2);
  await pressAgain(window);
}

export const tile = (window: Page) => window.getByTestId('agent-tile');
/**
 * The hint on the terminal in `pane` (`session-terminal`) for the link under the pointer, '' with none. It is on the
 * element the terminal draws into: the pane's own, or, for a terminal kept while off screen, the one inside it.
 */
export const linkHintIn = (pane: Locator): Promise<string> =>
  pane.evaluate((element) => [element, ...element.querySelectorAll<HTMLElement>('.terminal-host')].map((each) => (each as HTMLElement).title).join(''));

export const screen = (window: Page) => window.getByTestId('session-terminal').locator('.xterm-rows');

/** Opens the board menu if it is closed, and returns it. */
async function openBoardMenu(window: Page): Promise<Locator> {
  const panel = window.getByRole('dialog', { name: 'Board menu' });
  // Dispatched, not clicked, and looked for though hidden: the island fades while a window is over the board (⌘\\ reaches it from the keyboard).
  if (!(await panel.isVisible())) await window.getByRole('button', { name: 'Board menu', includeHidden: true }).dispatchEvent('click');
  return panel;
}

/**
 * Sets what a double-click on a tile opens, in the Settings window's Board › Opening tiles, and closes the window again
 * if it opened it, so the app is left with the windows it had.
 */
export async function setClickOpens(window: Page, opens: 'Pop-up' | 'Session window' | 'Maximised session window' | 'Expand in place'): Promise<void> {
  const wasOpen = window.context().pages().some(isSettingsWindow);
  const settings = await openSettings(window, 'board.opening');
  const choice = settings.getByRole('radiogroup', { name: 'Double-clicking a tile opens' }).getByRole('radio', { name: new RegExp(`^${opens}`) });
  await choice.check();
  await expect(choice).toBeChecked();
  // The board hears of the change from the Settings window a moment later: a double-click before then opens the old way.
  const opensAs = { 'Pop-up': 'popup', 'Session window': 'window', 'Maximised session window': 'maximised', 'Expand in place': 'expand' }[opens];
  await expect(window.locator('.board[data-click-opens]')).toHaveAttribute('data-click-opens', opensAs);
  if (!wasOpen) await settings.close();
}

/** Opens the board menu's section headed `name` (Help, Quick settings…) if it is folded: only Zones starts open. */
export async function unfoldMenuSection(window: Page, name: string | RegExp): Promise<void> {
  const fold = window.getByRole('dialog', { name: 'Board menu' }).getByRole('button', { name });
  if ((await fold.getAttribute('aria-expanded')) === 'false') await fold.click();
}

/** The board menu's running sessions, opening the menu first if it is closed, and its Agents and shells list if that is. */
export async function sessionItems(window: Page): Promise<Locator> {
  const menu = await openBoardMenu(window);
  const fold = menu.getByRole('button', { name: /^Agents and shells/ });
  if ((await fold.getAttribute('aria-expanded')) === 'false') await fold.click();
  return menu.getByTestId('session-item');
}

/**
 * Picks the row whose name starts with `action` from a tile's More menu, inside the group `within` names where an agent's menu puts it there: Delete
 * agent and Rename at the top; Run gate and End session in Run; Schedule…, Link issue…, Mute notifications or Review its
 * work in Agent; Fold in Board. A shell's menu has no groups.
 */
export async function tileAction(tile: Locator, action: string, within?: string): Promise<void> {
  await tile.getByRole('button', { name: 'More', exact: true }).click();
  if (within !== undefined) await openSubmenu(tile.page(), within);
  await (await menuRow(tile.page(), action)).click();
}

/**
 * The open menu's row named `action`: the one whose label is `action` (or `action…`) when there is one, so Wake
 * never finds Wake in a new conversation too, else the one whose name starts with it.
 */
async function menuRow(page: Page, action: string): Promise<Locator> {
  const rows = page.getByRole('menuitem', { name: startsWith(action) });
  await rows.first().waitFor();
  const label = new RegExp(`${startsWith(action).source}…?$`);
  const exact = rows.filter({ has: page.locator('.ui-menu-text', { hasText: label }) });
  return (await exact.count()) > 0 ? exact : rows;
}

const startsWith = (name: string) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

/**
 * The row `name` of the agent's menu open, one of what runs or stops it: Pause leads an idle agent's menu, and is in
 * Run otherwise, as End session always is. Opens Run when the row is not in the first ones.
 */
export async function runRow(page: Page, name: string): Promise<Locator> {
  const row = page.getByRole('menuitem', { name: startsWith(name) });
  await page.getByRole('menuitem', { name: 'Delete agent' }).waitFor();
  if ((await row.count()) === 0) await openSubmenu(page, 'Run');
  return row;
}

/**
 * Opens the group `name` of the menu open, as a click on its row does, and waits for its rows to be placed in the
 * window. Until it is placed, a group's menu is drawn out of sight above the window, and a click aimed at a row there
 * lands on the page, which closes the group. Returns the group's own menu, named by its row: a row is picked there,
 * never from the menu under it, which may hold a row of the same name.
 */
export async function openSubmenu(page: Page, name: string): Promise<Locator> {
  // A group's own row, not one inside it whose name starts the same: Run has Run gate.
  const row = page.getByRole('menuitem', { name: startsWith(name) }).and(page.locator('[aria-haspopup="menu"]'));
  await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  const menu = page.getByRole('menu', { name: startsWith(name) });
  await expect(menu).toBeInViewport();
  // Radix keeps a menu that opened to the left open only while the pointer heads left, and Playwright jumps straight to
  // the next row: move that way first, as a hand does.
  const [from, to] = [(await row.boundingBox())!, (await menu.boundingBox())!];
  if (to.x < from.x) await page.mouse.move(from.x + from.width / 2 - 8, from.y + from.height / 2);
  return menu;
}

/**
 * How long starting an agent (a worktree, then its harness) or a whole turn of the fake harness may take: a few seconds
 * alone, as git and each hook run processes of their own, and several times that on a loaded machine. For the
 * waits on one of those; everything else keeps Playwright's 5 s.
 */
export const TURN_MS = 20_000;

/** Starts recording every state the window hears its agents move through, into `window.agentStates`. */
export async function recordStates(page: Page): Promise<void> {
  await page.evaluate(() => {
    const states: string[] = [];
    (window as unknown as { agentStates: string[] }).agentStates = states;
    window.agentBoard.agents.onChanged((change) => {
      if (change.type === 'agent.updated' && states.at(-1) !== change.agent.state) states.push(change.agent.state);
    });
  });
}

export const recordedStates = (page: Page): Promise<AgentState[]> =>
  page.evaluate(() => (window as unknown as { agentStates: AgentState[] }).agentStates);

/**
 * Starts recording each character drawn in the window, as `pose/body`, into `window.characters`; with `onTile`, as
 * `pose/body@harness`, the harness of the tile it is drawn on.
 */
export async function recordCharacters(page: Page, { onTile = false } = {}): Promise<void> {
  await page.evaluate((onTile) => {
    const seen: string[] = [];
    (window as unknown as { characters: string[] }).characters = seen;
    const record = (node: Node) => {
      if (!(node instanceof Element)) return;
      for (const character of node.querySelectorAll('[data-testid="character"]')) {
        let drawn = `${character.getAttribute('data-pose')}/${character.getAttribute('data-body')}`;
        if (onTile) drawn += `@${character.closest('[data-testid="agent-tile"]')?.getAttribute('data-harness')}`;
        if (seen.at(-1) !== drawn) seen.push(drawn);
      }
    };
    new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        mutation.addedNodes.forEach(record);
        if (mutation.type === 'attributes') record(mutation.target.parentNode as Node);
      }
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-pose'] });
  }, onTile);
}

export const recordedCharacters = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as { characters: string[] }).characters);

/** Starts the fake claude as if typed into another terminal: not through the app, with `home` as `~`. */
export function claudeInTerminal(cwd: string, home: string, args: string[], scenario: 'waiting' | 'output' | 'permission') {
  const session = spawn('claude', args, {
    cwd,
    env: fakeHarnessEnv({ scenario, home, stepDelayMs: 100, idleNotifyMs: 300 }),
  }) as ChildProcessWithoutNullStreams;
  // Read, so that a full pipe never holds the session up.
  session.stdout.resume();
  session.stderr.resume();
  return session;
}

/**
 * Expects an issue card for `issueId` beside the agent's tile, not over it: their boxes don't intersect, the tile
 * would take a click, and the "issue brief" edge joins them. The board's edges aren't told apart by issue, so
 * `briefEdges` is how many it should draw in all.
 */
export async function expectCardBesideTile(window: Page, issueId: string, agentTile: Locator, briefEdges = 1): Promise<void> {
  const card = window.getByTestId('issue-card').filter({ hasText: issueId });
  await expect(card).toHaveCount(1);
  await expect(agentTile).toBeVisible();
  await expect(window.getByTestId('brief-edge')).toHaveCount(briefEdges);
  const [cardBox, tileBox] = [await card.boundingBox(), await agentTile.boundingBox()];
  expect(cardBox).not.toBeNull();
  expect(tileBox).not.toBeNull();
  const apart =
    cardBox!.x + cardBox!.width <= tileBox!.x ||
    tileBox!.x + tileBox!.width <= cardBox!.x ||
    cardBox!.y + cardBox!.height <= tileBox!.y ||
    tileBox!.y + tileBox!.height <= cardBox!.y;
  expect(apart, `card ${JSON.stringify(cardBox)} and tile ${JSON.stringify(tileBox)} overlap`).toBe(true);
  // Nothing covers the tile: a trial click checks what is under the pointer without clicking.
  await agentTile.click({ trial: true });
}

/** A model id of the length a typed one can have ("Other…"). */
export const LONG_MODEL = 'claude-opus-5-5-20261001-experimental';

/** Starts a plain agent, the board's only one, in the zone `monorepo` on the typed model id `model` and as `role`. */
async function startPlainAgent(page: Page, model: string, role: string): Promise<void> {
  await zoneNamed(page, 'monorepo').getByRole('button', { name: 'New agent' }).click();
  const form = page.getByRole('dialog', { name: 'New agent' });
  await form.getByRole('group', { name: 'Start' }).getByRole('button', { name: 'Plain agent' }).click();
  await pickInChip(form, 'Model', 'Other…');
  await form.getByRole('textbox', { name: 'Model id' }).fill(model);
  await pickInChip(form, 'Role', role);
  await form.getByLabel('Task').fill('Build it');
  await form.getByRole('button', { name: 'Start' }).click();
  await expect(form).toBeHidden();
  await expect(tile(page)).toHaveCount(1);
}

/**
 * Starts a plain agent in the zone `monorepo` on `LONG_MODEL` and as a follow-up reviewer, then mutes it and gives it a
 * schedule: its tile's footer has a model badge, a role badge, a clock and a bell, as crowded as the app lets a test make it.
 */
export async function startCrowdedAgent(page: Page): Promise<void> {
  await startPlainAgent(page, LONG_MODEL, 'Follow-up reviewer');
  const [agent] = await agents(page);
  await page.evaluate(async (sessionId) => {
    await window.agentBoard.agents.setMuted(sessionId, true);
    await window.agentBoard.agents.setSchedule(sessionId, { cron: '0 9 * * 2', prompt: 'Go' });
  }, agent!.sessionId);
}

/** Starts a plain agent in the zone `monorepo` on a short model id and as an implementer: a tile whose footer has room for its badges and little more. */
export async function startBadgedAgent(page: Page): Promise<void> {
  await startPlainAgent(page, 'claude-opus-5-5', 'Implementer');
}

/** Selects the tile `of` with a click on its body and drags its right edge by `dx` screen pixels (negative narrows it), and its bottom by `dy`. */
export async function narrowBy(page: Page, of: Locator, dx: number, dy = 0): Promise<void> {
  const box = await of.boundingBox();
  await page.mouse.click(box!.x + box!.width - 12, box!.y + box!.height / 2);
  const handle = (await page.locator('.item-handles .tile-resize.bottom.right').boundingBox())!;
  const [x, y] = [handle.x + handle.width / 2, handle.y + handle.height / 2];
  await drag(page, { x, y }, { x: x + dx, y: y + dy });
}

/**
 * Ends the agent and closes the shell its pane drops into, so it is closed in the board's sense (a folded chip): an agent
 * that has only ended keeps its tile and its Restart while that shell runs.
 */
export async function closeAgent(page: Page, sessionId: string): Promise<void> {
  await page.evaluate(async (id) => {
    const { agents, sessions } = globalThis.window.agentBoard;
    await agents.stop(id);
    for (let tries = 0; tries < 100; tries++) {
      const shell = (await agents.list()).find((agent) => agent.sessionId === id)?.shellSessionId;
      if (shell) return void (await sessions.kill(shell));
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }, sessionId);
}

/**
 * Makes the zones added from now on normal spacing, the gaps a test written in px for a zone's slots and padding uses
 * (a new zone is roomy otherwise).
 */
export async function normalNewZones(page: Page): Promise<void> {
  await page.evaluate(() => window.agentBoard.flowEdges.setSettings({ arrangeSpacing: 'normal' }));
}

/**
 * Stops every animation event before anything on the page hears it, as on a busy machine where an overlay closes
 * before the page has told it its fade started.
 */
export async function stopAnimationEvents(window: Page): Promise<void> {
  await window.evaluate(() => {
    for (const type of ['animationstart', 'animationend', 'animationcancel']) document.addEventListener(type, (event) => event.stopImmediatePropagation(), true);
  });
}

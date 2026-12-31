import { expect, type Page } from '@playwright/test';
import { connectDaemon } from '@agent-board/daemon/client';
import { daemonPaths } from '@agent-board/daemon/paths';
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { run, withDaemon } from './board-helpers.ts';
import { agents, launch, sessionWindow, setClickOpens, SHELL_ENV, spawnAgent, tile, TURN_MS, zones } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

const shellTiles = (page: Page) => page.getByTestId('shell-tile');
const stickies = (page: Page) => page.getByTestId('sticky');

/** Whether the shell `pid` has a command in its terminal's foreground, rather than sitting at its prompt. */
const runsCommand = (pid: number) => Number(execFileSync('ps', ['-o', 'tpgid=', '-p', String(pid)], { encoding: 'utf8' })) !== pid;

/** With `AGENT_BOARD_E2E_SHOTS` set to a folder, saves the window there in light and in dark. */
async function shot(window: Page, name: string) {
  const folder = process.env.AGENT_BOARD_E2E_SHOTS;
  if (folder === undefined) return;
  for (const theme of ['dark', 'light']) {
    await window.evaluate((shown) => void (document.documentElement.dataset.theme = shown), theme);
    await window.screenshot({ path: `${folder}/${name}-${theme}.png`, animations: 'disabled' });
  }
}

test('an ended agent is deleted from the right-click menu, keeping its worktree when asked', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await setClickOpens(window, 'Expand in place');
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await expect(tile(window)).toHaveAttribute('data-state', 'waiting');

    // Quit claude at its prompt: the agent has ended.
    await tile(window).dblclick();
    const expanded = window.getByTestId('expanded-tile');
    await expanded.getByTestId('session-terminal').click();
    await window.keyboard.press('Control+D');
    await expect(expanded.getByTestId('agent-exit-banner')).toContainText('Done. Wake carries on this conversation.');
    await expanded.locator('.session-window-head-fill').click();
    await window.keyboard.press('Escape');
    await expect(expanded).toHaveCount(0);
    await expect.poll(async () => (await agents(window))[0]?.endedAt).not.toBeNull();

    // With a sticky selected too, a right-click on the agent opens the selection's menu; on the agent alone, its own.
    await withDaemon(dataDir, (daemon) =>
      daemon.call('item.create', { kind: 'sticky', zoneId: null, x: 700, y: 420, width: 160, height: 160, data: { text: 'note', color: '#fff3a3' } }),
    );
    await expect(stickies(window)).toHaveCount(1);
    await stickies(window).click({ position: { x: 12, y: 12 } });
    await tile(window).click({ modifiers: ['Shift'] });
    await tile(window).click({ button: 'right' });
    await expect(window.getByRole('menu', { name: 'Selection' })).toBeVisible();
    await expect(window.getByRole('menuitem', { name: /^Agent/ })).toHaveCount(0);
    await window.keyboard.press('Escape');
    await expect(window.getByRole('menu')).toHaveCount(0);

    await tile(window).click();
    await tile(window).click({ button: 'right' });
    await expect(window.getByRole('menuitem', { name: /^Agent/ })).toBeVisible();
    await window.getByRole('menuitem', { name: /^Delete/ }).click();
    // Even ended, an agent with a worktree of its own asks whether to remove it with its branch or keep them.
    const confirm = window.getByRole('alertdialog', { name: 'Delete agent?' });
    await expect(confirm).toContainText('worktree and branch are removed');
    const [ended] = await agents(window);
    await confirm.getByRole('button', { name: 'Keep worktree and branch' }).click();
    await expect(tile(window)).toHaveCount(0);
    expect(await agents(window)).toEqual([]);
    expect(existsSync(ended!.worktree)).toBe(true);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an exited shell is deleted with Backspace; a sticky and a live shell are deleted together behind one question', async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    const newShell = window.getByTestId('zone').getByRole('button', { name: 'New shell in zone' });

    // A shell whose process has exited goes straight away, with an Undo that puts it back where it was.
    await newShell.click();
    await expect(sessionWindow(window)).toBeVisible();
    await run(window, 'exit');
    await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();
    await expect(sessionWindow(window)).toBeHidden();
    await expect(shellTiles(window)).toHaveCount(1);
    await expect(shellTiles(window)).toContainText('1 pane');
    const place = await shellTiles(window).boundingBox();
    await shellTiles(window).click();
    await window.keyboard.press('Backspace');
    await expect(shellTiles(window)).toHaveCount(0);
    await expect(window.getByRole('alertdialog')).toHaveCount(0);
    const toast = window.getByRole('list', { name: 'Notifications' }).getByRole('listitem').last();
    await expect(toast.getByText('Deleted Shell 1', { exact: true })).toBeVisible();
    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(toast.getByText('Put back Shell 1', { exact: true })).toBeVisible();
    await expect(shellTiles(window)).toHaveCount(1);
    expect(await shellTiles(window).boundingBox()).toEqual(place);
    await shellTiles(window).click();
    await window.keyboard.press('Backspace');
    await expect(shellTiles(window)).toHaveCount(0);

    // A sticky and a live shell: one combined question, which says what happens to each.
    await newShell.click();
    await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();
    await expect(shellTiles(window)).toHaveCount(1);
    const daemon = await connectDaemon(daemonPaths(dataDir).socket);
    await daemon.call('item.create', { kind: 'sticky', zoneId: null, x: 700, y: 420, width: 160, height: 160, data: { text: 'note', color: '#fff3a3' } });
    daemon.close();
    await expect(stickies(window)).toHaveCount(1);
    await stickies(window).click({ position: { x: 12, y: 12 } });
    await shellTiles(window).click({ modifiers: ['Shift'] });
    await window.keyboard.press('Backspace');
    const confirm = window.getByRole('alertdialog', { name: 'Delete selection?' });
    await expect(confirm).toContainText('1 board item');
    await expect(confirm).toContainText('still has running shells');
    await expect(confirm).toContainText("can't be undone");
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(shellTiles(window)).toHaveCount(1);
    await expect(stickies(window)).toHaveCount(1);

    // A ⌫ typed while the question is open is the question's: it asks nothing more, and deletes nothing.
    await window.keyboard.press('Backspace');
    await expect(confirm).toBeVisible();
    await window.keyboard.press('Backspace');
    await window.keyboard.press('Escape');
    await expect(window.getByRole('alertdialog')).toHaveCount(0);
    await expect(shellTiles(window)).toHaveCount(1);

    await window.keyboard.press('Backspace');
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(shellTiles(window)).toHaveCount(0);
    await expect(stickies(window)).toHaveCount(0);

    // Undo brings the sticky back; the shell, a session, is not undoable.
    await window.keyboard.press('ControlOrMeta+z');
    await expect(stickies(window)).toHaveCount(1);
    await expect(shellTiles(window)).toHaveCount(0);
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('⌫ inside a session window never deletes its session, even with focus in its terminal; the window Delete button and the tile menu ask as ⌫ does', async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await window.getByTestId('zone').getByRole('button', { name: 'New shell in zone' }).click();
    await expect(sessionWindow(window)).toBeVisible();
    await run(window, 'exit');
    await expect(shellTiles(window)).toHaveCount(1);

    // With focus in the window's terminal, ⌫ is the terminal's.
    await sessionWindow(window).getByTestId('session-terminal').click();
    await window.keyboard.press('Backspace');
    await expect(sessionWindow(window)).toBeVisible();
    await expect(shellTiles(window)).toHaveCount(1);
    await expect(window.getByRole('alertdialog')).toHaveCount(0);

    // The tile stays selected behind its window: a ⌫ pressed after clicking the window's header is not for the tile.
    await sessionWindow(window).locator('.session-window-head-fill').click();
    await window.keyboard.press('Backspace');
    await expect(sessionWindow(window)).toBeVisible();
    await expect(shellTiles(window)).toHaveCount(1);

    // The window's own Delete, in its ⋯: an exited shell goes with no question.
    await sessionWindow(window).locator('.session-window-head').getByRole('button', { name: 'More', exact: true }).click();
    await window.getByRole('menuitem', { name: 'Delete shell' }).click();
    await expect(shellTiles(window)).toHaveCount(0);
    await expect(sessionWindow(window)).toBeHidden();

    // The tile's hover corner is Expand and ⋯; Pop out and Delete are in ⋯, and Delete asks first while a pane runs.
    await window.getByTestId('zone').getByRole('button', { name: 'New shell in zone' }).click();
    await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();
    await shellTiles(window).hover();
    await expect(shellTiles(window).getByRole('button', { name: 'Expand' })).toBeVisible();
    await expect(shellTiles(window).getByRole('button', { name: 'Pop out' })).toHaveCount(0);
    await expect(shellTiles(window).getByRole('button', { name: /^Delete/ })).toHaveCount(0);
    await shellTiles(window).getByRole('button', { name: 'More', exact: true }).click();
    await expect(window.getByRole('menuitem', { name: 'Pop out' })).toBeVisible();
    await window.getByRole('menuitem', { name: 'Delete shell' }).click();
    const confirm = window.getByRole('alertdialog', { name: 'Delete shell?' });
    await expect(confirm).toContainText('still has running shells');
    await expect(confirm).toContainText("can't be undone");
    await confirm.getByRole('button', { name: 'Delete anyway' }).click();
    await expect(shellTiles(window)).toHaveCount(0);
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a plain click selects an agent tile and ⌫ asks to delete it; the hover corner is Expand and ⋯, and Pop out and Delete are in ⋯', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Pick a database');
    await expect(tile(window)).toHaveAttribute('data-state', 'waiting');

    await tile(window).hover();
    await expect(tile(window).getByRole('button', { name: 'Expand' })).toBeVisible();
    await expect(tile(window).getByRole('button', { name: 'Pop out' })).toHaveCount(0);
    await expect(tile(window).getByRole('button', { name: /^Delete/ })).toHaveCount(0);
    await tile(window).getByRole('button', { name: 'More', exact: true }).click();
    await expect(window.getByRole('menuitem', { name: 'Delete agent' })).toBeVisible();
    await expect(window.getByRole('menuitem', { name: 'Pop out' })).toBeVisible();
    await window.keyboard.press('Escape');

    // One plain click, then ⌫: the confirmation shows.
    await tile(window).click();
    await window.keyboard.press('Backspace');
    const confirm = window.getByRole('alertdialog', { name: 'Delete agent?' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(tile(window)).toHaveCount(1);
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('⌫ on an ended chat asks while its helper still runs, naming it; once the helper has ended too, both go at once and Undo puts them back', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    const [zone] = await zones(window);
    const [chat, helper] = await withDaemon(dataDir, async (daemon) => {
      const base = { zoneId: zone!.id, checkout: 'main', cols: 100, rows: 30 } as const;
      const lead = await daemon.call('agent.spawn', { ...base, name: 'Lead', prompt: 'Lead the work', huddleChat: true });
      return [lead, await daemon.call('agent.spawn', { ...base, name: 'Builder', prompt: 'Build it', huddle: lead.sessionId })];
    });
    await expect.poll(async () => (await agents(window)).map((agent) => agent.state), { timeout: 2 * TURN_MS }).toEqual(['waiting', 'waiting']);
    const stop = async (sessionId: string) => {
      await window.evaluate((id) => globalThis.window.agentBoard.agents.stop(id), sessionId);
      await expect.poll(async () => (await agents(window)).find((agent) => agent.sessionId === sessionId)?.endedAt ?? null).not.toBeNull();
    };
    await stop(chat.sessionId);
    const card = window.locator(`.react-flow__node[data-id="agent:${chat.sessionId}"]`);
    await expect(card).toBeVisible();

    await card.click({ position: { x: 20, y: 12 } });
    await window.keyboard.press('Backspace');
    const confirm = window.getByRole('alertdialog', { name: 'Delete agent?' });
    await expect(confirm).toContainText('Builder is still running. It is ended too.');
    await expect(confirm.getByRole('button', { name: 'Delete anyway' })).toBeVisible();
    await shot(window, 'delete-asks-for-helper');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    expect(await agents(window)).toHaveLength(2);

    await stop(helper.sessionId);
    await card.click({ position: { x: 20, y: 12 } });
    await window.keyboard.press('Backspace');
    await expect(card).toHaveCount(0);
    await expect(window.getByRole('alertdialog')).toHaveCount(0);
    expect(await agents(window)).toEqual([]);
    await window.getByRole('list', { name: 'Notifications' }).getByRole('button', { name: 'Undo' }).click();
    await expect(card).toBeVisible();
    expect(await agents(window)).toHaveLength(2);
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('⌫ on an ended agent asks while its terminal runs a command, naming it, and ends both when told; one at its prompt goes at once, with Undo', async () => {
  const { dir, repo, env } = scratch('waiting');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    const [zone] = await zones(window);
    const agent = await withDaemon(dataDir, (daemon) =>
      daemon.call('agent.spawn', { zoneId: zone!.id, checkout: 'main', cols: 100, rows: 30, name: 'Builder', prompt: 'Build it' }),
    );
    await expect.poll(async () => (await agents(window)).map((each) => each.state), { timeout: 2 * TURN_MS }).toEqual(['waiting']);
    await window.evaluate((id) => globalThis.window.agentBoard.agents.stop(id), agent.sessionId);
    await expect.poll(async () => (await agents(window))[0]?.shellSessionId ?? null).not.toBeNull();
    const shell = (await agents(window))[0]!.shellSessionId!;
    const card = window.locator(`.react-flow__node[data-id="agent:${agent.sessionId}"]`);

    // At its prompt: gone at once, and back with Undo.
    await card.click({ position: { x: 20, y: 12 } });
    await window.keyboard.press('Backspace');
    await expect(card).toHaveCount(0);
    await expect(window.getByRole('alertdialog')).toHaveCount(0);
    await window.getByRole('list', { name: 'Notifications' }).getByRole('button', { name: 'Undo' }).click();
    await expect(card).toBeVisible();

    const pid = await withDaemon(dataDir, async (daemon) => {
      await daemon.call('session.write', { sessionId: shell, data: 'sleep 300\r' });
      return (await daemon.call('session.list')).find((session) => session.id === shell)!.pid;
    });
    await expect.poll(() => runsCommand(pid)).toBe(true);
    await card.click({ position: { x: 20, y: 12 } });
    await window.keyboard.press('Backspace');
    const confirm = window.getByRole('alertdialog', { name: 'Delete agent?' });
    await expect(confirm).toContainText("Builder's terminal is running sleep. Deleting the agent stops that.");
    await shot(window, 'delete-asks-for-command');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(card).toBeVisible();
    expect(runsCommand(pid)).toBe(true);

    await window.keyboard.press('Backspace');
    await confirm.getByRole('button', { name: 'Delete anyway' }).click();
    await expect(card).toHaveCount(0);
    expect(await agents(window)).toEqual([]);
    await expect(window.getByRole('alertdialog')).toHaveCount(0);
  } finally {
    await app.close().catch(() => {});
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

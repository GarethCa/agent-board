import { expect, type Locator, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { launch, SHELL_ENV, tile, zoneNamed } from './agent-helpers.ts';
import { test, pickFolderNext, removeDataDir, tempDataDir } from './launch.ts';
import { scratch } from './scratch.ts';

/** Whether `box` covers the point the board was right-clicked at. */
const covers = async (node: Locator, at: { x: number; y: number }): Promise<boolean> => {
  const box = await node.boundingBox();
  return box !== null && box.x <= at.x && at.x <= box.x + box.width && box.y <= at.y && at.y <= box.y + box.height;
};

/** Right-clicks the board at `at` and picks the row `name`, whose accessible name ends in its shortcut ("New note N"). */
async function pick(window: Page, at: { x: number; y: number }, name: string): Promise<void> {
  await window.mouse.click(at.x, at.y, { button: 'right' });
  await window.getByRole('menuitem', { name: new RegExp(`^${name}`) }).click();
}

test('a right-click on empty board makes a note, a shell and an agent where the pointer is, and pastes there', async () => {
  const dataDir = tempDataDir();
  const { dir, repo, env } = scratch('waiting');
  const { app, window } = await launch(dataDir, env);
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
  try {
    const pane = (await window.locator('.react-flow__pane').boundingBox())!;
    const noteAt = { x: pane.x + 260, y: pane.y + 260 };
    await pick(window, noteAt, 'New note');
    const notes = window.getByTestId('sticky');
    await expect(notes).toHaveCount(1);
    await expect.poll(() => covers(notes.first(), noteAt)).toBe(true);
    await window.keyboard.press('Escape');

    // Pasted by the menu itself, with no field in focus, so the diagram lands on the board round where the menu was opened.
    const pasteAt = { x: pane.x + pane.width - 300, y: pane.y + 260 };
    await app.evaluate(({ clipboard }) => clipboard.writeText('flowchart LR\n  a[Build it] --> b[Ship it on Friday] --> c[Rest]'));
    await pick(window, pasteAt, 'Paste');
    const pasted = window.locator('.react-flow__node').filter({ hasText: 'Ship it on Friday' });
    await expect(pasted).toHaveCount(1);
    await expect.poll(() => covers(pasted, pasteAt)).toBe(true);
    await window.keyboard.press('Escape');

    const shellAt = { x: pane.x + pane.width - 300, y: pane.y + pane.height - 220 };
    await pick(window, shellAt, 'New shell');
    const shellWindow = window.getByTestId('session-window');
    await expect(shellWindow).toHaveAttribute('data-state', 'attached');
    await shellWindow.getByRole('button', { name: 'Back to its tile' }).click();
    await expect.poll(() => covers(window.getByTestId('shell-tile'), shellAt)).toBe(true);

    const agentAt = { x: pane.x + 260, y: pane.y + pane.height - 220 };
    await pick(window, agentAt, 'New agent');
    // Outside a repo's zone it is asked for in the New agent dialog, which keeps the place.
    const form = window.getByRole('dialog', { name: 'New agent' });
    await expect(form).toBeVisible();
    await pickFolderNext(app, repo);
    await form.getByRole('button', { name: /^Repo:/ }).click();
    await window.getByRole('menuitem', { name: /^Browse…/ }).click();
    await expect(form.getByRole('button', { name: /^Repo:/ })).toContainText('monorepo');
    await form.getByRole('button', { name: /^Start/ }).click();
    await expect(form).toHaveCount(0);
    await expect(tile(window)).toHaveCount(1);
    await expect.poll(() => covers(tile(window), agentAt)).toBe(true);
  } finally {
    await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), copied);
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('New zone in a right-click on empty board makes a zone with no repo round the pointer, and a repo is linked to it after', async () => {
  const dataDir = tempDataDir();
  const { dir, repo, env } = scratch('waiting');
  const { app, window } = await launch(dataDir, env);
  try {
    const pane = (await window.locator('.react-flow__pane').boundingBox())!;
    // Clear of the empty board's welcome in the middle, with room for the zone's tab.
    const zoneAt = { x: pane.x + 380, y: pane.y + pane.height - 200 };
    await pick(window, zoneAt, 'New zone');
    const popover = window.getByRole('dialog', { name: 'Add zone' });
    await expect(popover.getByRole('tab', { name: 'Zone' })).toHaveAttribute('aria-selected', 'true');
    await popover.getByRole('textbox', { name: 'Zone name' }).fill('Ideas');
    await popover.getByRole('button', { name: /^Add zone/ }).click();
    const zone = zoneNamed(window, 'Ideas');
    await expect.poll(() => covers(zone, zoneAt)).toBe(true);

    // A repo is linked to the new, empty zone in two clicks and the folder picker.
    await pickFolderNext(app, repo);
    await zone.getByRole('button', { name: 'Bind zone' }).click();
    await window.getByRole('menuitem', { name: 'Open as repo…' }).click();
    await expect(zone).toHaveAttribute('data-kind', 'repo');
    await expect(zone.getByTestId('zone-tab')).toHaveAttribute('title', /monorepo/);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the empty board offers New agent and Zone, and each does what it says', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, SHELL_ENV);
  try {
    const board = window.getByTestId('empty-board');
    await expect(board.getByRole('button')).toHaveText([/^New agent/, /^Zone/]);

    // Zone opens Add zone on its Zone tab.
    await board.getByRole('button', { name: /^Zone/ }).click();
    const popover = window.getByRole('dialog', { name: 'Add zone' });
    await expect(popover.getByRole('tab', { name: 'Zone' })).toHaveAttribute('aria-selected', 'true');
    await window.keyboard.press('Escape');
    await expect(popover).toBeHidden();

    // New agent arms the toolbar's Agent tool, as its own button does.
    const agentTool = window.getByRole('toolbar', { name: 'Create' }).getByRole('button', { name: 'New agent' });
    await expect(agentTool).toHaveAttribute('aria-pressed', 'false');
    await board.getByRole('button', { name: /New agent/ }).click();
    await expect(agentTool).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

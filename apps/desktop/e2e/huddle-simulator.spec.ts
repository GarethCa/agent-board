import { expect } from '@playwright/test';
import { launch, openSubmenu } from './agent-helpers.ts';
import { centreOf } from './board-helpers.ts';
import { fakePhone, IPHONE } from './fake-phone.ts';
import { removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

// A huddle's simulator is a tab of its pop-up, over the daemon tests' fake simctl and fake serve-sim: no Simulator runs.

test("Add simulator puts the phone in a huddle's pop-up as a tab that takes taps, Split shows it beside the chat, and the split is there when the pop-up opens again", async () => {
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const phone = fakePhone(dataDir);
  const { app, window } = await launch(dataDir, { ...env, ...phone.env, AGENT_BOARD_CLICK_OPENS: '' });
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    const chat = await window.evaluate(async (path) => {
      const { zones, agents } = globalThis.window.agentBoard;
      const added = await zones.addFolder(path, { x: 0, y: 0, width: 1600, height: 900, color: '#4c6ef5' });
      if (added.status !== 'added') throw new Error(added.message);
      const started = await agents.spawn({ zoneId: added.zone.id, prompt: 'Watch settings for a zone', huddleChat: true, cols: 100, rows: 30 });
      if (started.status !== 'started') throw new Error(started.message);
      return started.agent;
    }, repo);
    const tile = window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    await tile.dblclick({ timeout: 30_000 });
    const popup = window.getByTestId('agent-popup');
    const tabs = popup.getByTestId('agent-popup-tabs');
    await popup.getByRole('button', { name: 'More', exact: true }).click();
    const devices = await openSubmenu(window, 'Add simulator');
    // Then to the phone as a hand goes, in steps: Radix keeps a submenu open only for a pointer it has seen heading its way.
    const iphone = devices.getByRole('menuitem', { name: /iPhone 17 Pro/ });
    const centre = centreOf((await iphone.boundingBox())!);
    await window.mouse.move(centre.x, centre.y, { steps: 8 });
    await iphone.click();

    const tab = tabs.locator(`[data-tab="simulator:${IPHONE}"]`);
    await expect(tab).toHaveAttribute('data-active', 'true');
    const pane = popup.locator('.simulator-tab');
    const screen = pane.locator('.simulator-screen');
    await expect.poll(() => screen.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(120);
    await expect(popup.getByTestId('session-terminal')).toBeHidden();
    await screen.click();
    await expect(pane).toHaveAttribute('data-using', 'true');
    await screen.click();
    await expect.poll(() => phone.frames().map((frame) => frame.body.type)).toEqual(['begin', 'end']);

    await pane.getByRole('button', { name: 'Split', exact: true }).click();
    await expect(popup.getByTestId('session-terminal')).toBeVisible();
    await expect(screen).toBeVisible();
    await expect(tab).toHaveCount(1);

    await popup.getByRole('button', { name: 'Back to its tile', exact: true }).click();
    await expect(popup).toBeHidden();
    await tile.dblclick();
    await expect(popup.getByTestId('session-terminal')).toBeVisible();
    await expect(pane.getByRole('button', { name: 'Unsplit' })).toBeVisible();
    await pane.getByRole('button', { name: 'Unsplit' }).click();
    await expect(popup.getByTestId('session-terminal')).toBeHidden();
    await expect(screen).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

test("Its tab dragged out of the pop-up puts the phone on the board beside the huddle, and Bring back, or dropping its tile on the huddle, docks it again", async () => {
  const { repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const phone = fakePhone(dataDir);
  const { app, window } = await launch(dataDir, { ...env, ...phone.env, AGENT_BOARD_CLICK_OPENS: '' });
  try {
    await window.emulateMedia({ reducedMotion: 'reduce' });
    const chat = await window.evaluate(async (path) => {
      const { zones, agents } = globalThis.window.agentBoard;
      const added = await zones.addFolder(path, { x: 0, y: 0, width: 1600, height: 900, color: '#4c6ef5' });
      if (added.status !== 'added') throw new Error(added.message);
      const started = await agents.spawn({ zoneId: added.zone.id, prompt: 'Watch settings for a zone', huddleChat: true, cols: 100, rows: 30 });
      if (started.status !== 'started') throw new Error(started.message);
      return started.agent;
    }, repo);
    const tile = window.locator(`[data-huddle][data-session-id="${chat.sessionId}"]`);
    await tile.dblclick({ timeout: 30_000 });
    const popup = window.getByTestId('agent-popup');
    await popup.getByRole('button', { name: 'More', exact: true }).click();
    const devices = await openSubmenu(window, 'Add simulator');
    const iphone = devices.getByRole('menuitem', { name: /iPhone 17 Pro/ });
    const row = centreOf((await iphone.boundingBox())!);
    await window.mouse.move(row.x, row.y, { steps: 8 });
    await iphone.click();
    const tab = popup.locator(`.session-tab[data-tab="simulator:${IPHONE}"]`);
    await expect(popup.locator('.simulator-tab .simulator-screen')).toBeVisible();

    // Let go over the pop-up, it stays a tab.
    const onBoard = window.locator('.react-flow__node').getByTestId('simulator-card');
    const from = centreOf((await tab.boundingBox())!);
    const scrim = window.getByTestId('agent-popup-scrim');
    const drag = async (to: () => Promise<{ x: number; y: number }>) => {
      await window.mouse.move(from.x, from.y);
      await window.mouse.down();
      await window.mouse.move(from.x + 12, from.y + 12, { steps: 4 });
      await expect(scrim).toHaveAttribute('data-gives-way', 'true');
      await expect(popup.getByTestId('simulator-waiting')).toBeVisible();
      const end = await to();
      await window.mouse.move(end.x, end.y, { steps: 6 });
      await window.mouse.up();
      await expect(scrim).not.toHaveAttribute('data-gives-way', 'true');
    };
    await drag(async () => centreOf((await popup.boundingBox())!));
    await expect(popup.locator('.simulator-tab .simulator-screen')).toBeVisible();
    await expect(onBoard).toHaveCount(0);

    // Let go on the board, it is a tile right of its huddle, and its tab says so.
    const bare = async () => {
      const [frame, board] = [(await popup.boundingBox())!, (await scrim.boundingBox())!];
      return { x: board.x + board.width / 2, y: (frame.y + frame.height + board.y + board.height) / 2 };
    };
    await drag(bare);
    await expect(onBoard).toHaveCount(1);
    await expect(tab).toHaveAttribute('data-away', 'true');
    await expect(popup.getByText('iPhone 17 Pro is on the board')).toBeVisible();
    await popup.getByRole('button', { name: 'Show it' }).click();
    await expect(popup).toBeHidden();
    await expect(onBoard).toContainText(`From ${chat.name}`);
    await expect(tile.getByTestId('tile-simulator')).toBeVisible();
    const [huddle, placed] = [(await tile.boundingBox())!, (await onBoard.boundingBox())!];
    expect(placed.x).toBeGreaterThanOrEqual(huddle.x + huddle.width);

    // Dropped on its huddle's tile, it is a tab again.
    await window.mouse.move(placed.x + placed.width / 2, placed.y + 12);
    await window.mouse.down();
    const home = centreOf(huddle);
    await window.mouse.move(home.x, home.y, { steps: 12 });
    await window.mouse.up();
    await expect(onBoard).toHaveCount(0);
    await tile.dblclick();
    await expect(popup.locator('.simulator-tab .simulator-screen')).toBeVisible();

    // From its ⋯ menu, for the keyboard, and back with Bring back.
    await popup.getByRole('button', { name: 'More for iPhone 17 Pro' }).click();
    await window.getByRole('menuitem', { name: 'Put on the board' }).click();
    await expect(onBoard).toHaveCount(1);
    await popup.getByRole('button', { name: 'Bring back' }).click();
    await expect(onBoard).toHaveCount(0);
    await expect(popup.locator('.simulator-tab .simulator-screen')).toBeVisible();
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

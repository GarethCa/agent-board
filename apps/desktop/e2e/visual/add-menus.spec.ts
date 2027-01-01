import { rmSync } from 'node:fs';
import { launch } from '../agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from '../launch.ts';
import { RENDER_ARGS, RENDER_ENV, VIEWPORT, ignorePointer, pinFonts, settle } from '../render.ts';
import { scratch } from '../scratch.ts';
import { SHOT, THEMES, needsBaselines } from './shared.ts';
import { expect } from '@playwright/test';

test.use({ viewport: null });

// The creation toolbar's More to add menu (Steps, Queue), open, at the usual width, and at the narrowest width where its
// toolbar still shows every tool (narrower, its drawing tools fold into Draw: the shots below).
for (const { width, suffix } of [
  { width: VIEWPORT.width, suffix: '' },
  { width: 1270, suffix: '-narrow' },
]) {
  test(`the add menu open, ${width} px wide`, async () => {
    needsBaselines(`add-menu-classic${suffix}`);
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, { ...RENDER_ENV, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
    try {
      await window.setViewportSize({ width, height: VIEWPORT.height });
      await pinFonts(window);
      await window.getByRole('toolbar', { name: 'Create' }).getByRole('button', { name: 'More to add' }).click();
      await expect(window.getByRole('menuitem', { name: 'Queue' })).toBeVisible();
      const restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window).toHaveScreenshot(`add-menu-classic${suffix}.png`, { ...SHOT, clip: { x: 0, y: 0, width, height: 300 } });
      await restorePointer();
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// A tool's tooltip, reached from the keyboard: the only place on the toolbar that shows the tool's key.
for (const { theme, suffix } of THEMES) {
  test(`a tool's tooltip names it and its key, ${theme}`, async () => {
    const shot = `tool-tooltip-classic${suffix}`;
    needsBaselines(shot);
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, { ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await pinFonts(window);
      await ignorePointer(window);
      const toolbar = window.getByRole('toolbar', { name: 'Create' });
      await toolbar.getByRole('button', { name: 'Box select' }).focus();
      await window.keyboard.press('Tab');
      await expect(toolbar.getByRole('button', { name: 'Hand' })).toBeFocused();
      await expect(window.getByRole('tooltip')).toContainText('Hand');
      await settle(window);
      await expect.soft(window).toHaveScreenshot(`${shot}.png`, { ...SHOT, clip: { x: 0, y: 0, width: VIEWPORT.width, height: 160 } });
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

// A new agent's tile before it is put down, held by the keyboard: what it says, the zone it lights, and the button that cancels.
for (const { theme, suffix } of THEMES) {
  test(`a new agent's tile in hand over a zone, ${theme}`, async () => {
    const shot = `placing-agent${suffix}`;
    needsBaselines(shot);
    const { dir, repo, env } = scratch('waiting');
    const dataDir = tempDataDir();
    const { app, window } = await launch(dataDir, { ...env, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
    try {
      await window.setViewportSize(VIEWPORT);
      await window.emulateMedia({ colorScheme: theme });
      await pinFonts(window);
      await pickFolderNext(app, repo);
      await browseForZone(window);
      await ignorePointer(window);
      await window.getByRole('toolbar', { name: 'Create' }).getByRole('button', { name: 'New agent', exact: true }).focus();
      await window.keyboard.press('Enter');
      await expect(window.getByTestId('tool-ghost')).toContainText('↵ to start it here');
      await window.locator('.board').evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await expect(window.getByRole('tooltip')).toHaveCount(0);
      await settle(window);
      await expect.soft(window).toHaveScreenshot(`${shot}.png`, SHOT);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// Narrower, the toolbar can't keep clear of the islands either side: the board menu's island gives way first, then
// the drawing tools fold into one Draw menu rather than the islands meeting, and then words give way: every tool is
// still a click or a Tab away. At 1100 px, where the island's folds may leave the tools room, at 900 px with Draw open,
// and at 640 px, the narrowest the window goes.
test('the toolbar folded into Draw, 1100, 900 and 640 px wide', async () => {
  needsBaselines('toolbar-classic-1100', 'toolbar-classic-900', 'toolbar-classic-640');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...RENDER_ENV, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0' }, RENDER_ARGS);
  try {
    await pinFonts(window);
    const toolbar = window.getByRole('toolbar', { name: 'Create' });
    const draw = toolbar.getByRole('button', { name: 'Draw' });
    /** The room between the toolbar and the island either side of it, in px. */
    const gaps = () =>
      window.evaluate(() => {
        const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        return [rect('.create-toolbar').left - rect('.island-top-left').right, rect('.island-top-right').left - rect('.create-toolbar').right];
      });
    for (const width of [1100, 900, 640]) {
      await window.setViewportSize({ width, height: VIEWPORT.height });
      if (width < 1100) {
        await expect(draw).toBeVisible();
        await expect(toolbar.getByRole('button', { name: 'Sticky note' })).toBeHidden();
      }
      await expect.poll(async () => Math.min(...(await gaps())), { message: `the islands' room at ${width} px` }).toBeGreaterThanOrEqual(14);
      if (width === 900) {
        await draw.focus();
        await window.keyboard.press('Enter');
        await expect(window.getByRole('menuitem', { name: 'Zone' })).toBeVisible();
      }
      const restorePointer = await ignorePointer(window);
      await settle(window);
      await expect.soft(window).toHaveScreenshot(`toolbar-classic-${width}.png`, { ...SHOT, clip: { x: 0, y: 0, width, height: width === 900 ? 360 : 80 } });
      await restorePointer();
      if (width === 900) await window.keyboard.press('Escape');
    }
    // S opens the shape picker under Draw, as the Shape tool it folded away would under itself.
    await window.keyboard.press('s');
    const picker = window.getByRole('dialog', { name: 'Shapes' });
    await expect(picker).toBeVisible();
    const [under, button] = [(await picker.boundingBox())!, (await draw.boundingBox())!];
    expect(under.y).toBeGreaterThanOrEqual(button.y + button.height);
    expect(under.x).toBeLessThan(button.x + button.width);
    expect(under.x + under.width).toBeGreaterThan(button.x);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

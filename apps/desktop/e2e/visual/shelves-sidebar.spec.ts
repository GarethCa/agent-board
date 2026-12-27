import { expect } from '@playwright/test';
import { rmSync } from 'node:fs';
import { launch, sessionWindow, spawnAgent, tile, TURN_MS } from '../agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from '../launch.ts';
import { RENDER_ARGS, RENDER_ENV, VIEWPORT, ignorePointer, pinFonts, pinRandomText, settle } from '../render.ts';
import { scratch } from '../scratch.ts';
import { SHOT, needsBaselines, THEMES, launchGallery, shootAtRest } from './shared.ts';

test.use({ viewport: null });

/**
 * An agent's sidebar from the gallery (session/ShelvesGallery.tsx): a busy agent and a quiet one with the shelves open on
 * the page, the page styled by the agent, the page at 200px, a page of links and a note with a failing pull request, and
 * Made, Crew and Setup, and a pop-up's views in the sidebar and on the rail with Activity as a view. Light and dark.
 */
const ROWS = ['open', 'rail', 'views', 'shelves'] as const;

for (const { theme, suffix } of THEMES) {
  const shots = ROWS.map((row) => `agent-shelves-${row}${suffix}`);
  test(`an agent's sidebar: its shelves open on its page, ${theme}`, async () => {
    needsBaselines(...shots);
    const dataDir = tempDataDir();
    // Its own page of the gallery, so the other galleries never move it, nor it them.
    const { app, window } = await launchGallery(dataDir, theme, undefined, '#gallery-agent-sidebar');
    try {
      const gallery = window.getByTestId('shelves-gallery');
      await expect(gallery).toBeVisible();
      await expect(gallery.getByTestId('agent-shelves')).toHaveCount(16);
      await expect(gallery.getByTestId('agent-shelves-peek')).toHaveCount(5);
      await pinFonts(window);
      await ignorePointer(window);
      await settle(window);
      for (const [index, row] of ROWS.entries()) {
        await expect.soft(window.getByTestId(`shelves-gallery-${row}`)).toHaveScreenshot(`${shots[index]}.png`, SHOT);
      }
    } finally {
      await app.close();
      await removeDataDir(dataDir);
    }
  });
}

test("hovering a crew row's record shows its x beside its status, never over it", async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launchGallery(dataDir, 'light', undefined, '#gallery-agent-sidebar');
  try {
    for (const frame of ['shelves-crew', 'shelves-crew-narrow']) {
      const row = window.getByTestId(frame).getByTestId('details-record').first();
      await row.hover();
      const remove = row.getByRole('button', { name: 'Delete record' });
      await expect(remove).toHaveCSS('opacity', '1');
      const status = (await row.locator('.agent-shelves-pill, .agent-shelves-dot').boundingBox())!;
      expect(status.x + status.width).toBeLessThanOrEqual((await remove.boundingBox())!.x + 1);
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
  }
});

// An agent's sidebar in the app, open on the board's Now as it waits.
for (const { theme, suffix } of THEMES) {
  const shot = `agent-shelves-live${suffix}`;
  test(`an agent's shelves beside its session, open on Now, ${theme}`, async () => {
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
      await spawnAgent(window, 'monorepo', 'Pick a database');
      await expect(tile(window)).toHaveAttribute('data-state', 'waiting', { timeout: TURN_MS });
      await tile(window).dblclick();
      const shelves = sessionWindow(window).getByTestId('agent-shelves');
      await expect(shelves.getByTestId('page-now')).toContainText('Postgres or SQLite');
      await expect(shelves.getByRole('tab', { name: 'Setup' })).toBeVisible();
      await pinRandomText(window);
      await shootAtRest(window, shelves, `${shot}.png`);
    } finally {
      await app.close();
      await removeDataDir(dataDir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

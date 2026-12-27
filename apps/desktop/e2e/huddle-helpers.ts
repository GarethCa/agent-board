import { expect, type Page } from '@playwright/test';
import { openSettings } from './settings-helpers.ts';

/** Adds `repo` as a zone at the main board's origin, wide enough for a huddle and what is beside it. */
export const addRepoZone = (window: Page, repo: string) =>
  window.evaluate(async (path) => {
    const result = await globalThis.window.agentBoard.zones.addFolder(path, { x: 0, y: 0, width: 1600, height: 900, color: '#4c6ef5' });
    if (result.status !== 'added') throw new Error(result.message);
    return result.zone;
  }, repo);

type Start = { zoneId: string; prompt: string; name?: string; harness?: 'claude' | 'codex'; position?: { x: number; y: number }; huddleChat?: boolean; huddle?: string; role?: string };

/** Starts an agent in `zoneId` through the daemon: a huddle's chat, or one of its helpers. */
export const startAgent = (window: Page, params: Start) =>
  window.evaluate(async (asked) => {
    const result = await globalThis.window.agentBoard.agents.spawn({ ...asked, cols: 100, rows: 30 });
    if (result.status !== 'started') throw new Error(result.message);
    return result.agent;
  }, params);

/** Picks what huddles open as in Settings › Board › Agent tiles. */
export async function huddlesOpenAs(window: Page, choice: 'Terminal' | 'Card' | 'Board'): Promise<void> {
  const settings = await openSettings(window, 'board.tiles');
  const button = settings.getByRole('group', { name: 'Huddles open as' }).getByRole('button', { name: choice });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await settings.close();
}

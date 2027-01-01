import { expect } from '@playwright/test';
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { agents, launch, sessionWindow, spawnAgent, tabNamed } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

/** The fake gate command (fixtures/gate), never a repo's real checks. */
const FAKE_GATE = fileURLToPath(new URL('../../../fixtures/gate/fake-gate.sh', import.meta.url));

test("a window's To-do, Gate and web tabs are light in the app's light theme and dark in its dark one", async () => {
  const { dir, repo, env } = scratch('ask-plan');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, TMPDIR: dir });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await spawnAgent(window, 'monorepo', 'Remind: Send #214 off for approval ;; Restart the app');
    await expect(window.getByTestId('todo-card').getByTestId('todo-line')).toHaveCount(2);
    const [agent] = await agents(window);
    await window.evaluate(([zoneId, gateCommand]) => globalThis.window.agentBoard.zones.configure(zoneId, { gateCommand }), [agent!.zoneId!, `sh '${FAKE_GATE}' fail`] as const);

    // Its list, then its gate, then a web tab with no page, each a tab of its window.
    const session = sessionWindow(window);
    await window.getByTestId('todo-card').locator('.todo-head').click({ button: 'right' });
    await window.getByRole('menuitem', { name: 'Open in its window' }).click();
    await expect(session.getByTestId('todo-tab').getByTestId('todo-line')).toHaveCount(2);
    await window.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+KeyG' : 'Control+Shift+KeyG');
    await expect(session.getByTestId('gate-headline')).toContainText('Failed: 2 of 3 passed');
    await session.getByRole('button', { name: 'New tab' }).click();
    await window.getByRole('menuitem', { name: /^Web page…/ }).click();
    await expect(session.getByTestId('web-blank')).toBeVisible();

    // The app's own setting decides, not the light mode Playwright pins.
    await window.emulateMedia({ colorScheme: null });
    for (const theme of ['light', 'dark'] as const) {
      await window.evaluate((mode) => globalThis.window.agentBoard.appearance.set({ mode, theme: 'agent-board' }), theme);
      await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      const app = await window.evaluate(() => {
        const probe = document.body.appendChild(document.createElement('i'));
        const drawn = (name: string) => {
          probe.style.background = `var(${name})`;
          return getComputedStyle(probe).backgroundColor;
        };
        const colours = { raised: drawn('--raised'), surface: drawn('--surface'), text: drawn('--text') };
        probe.remove();
        return colours;
      });
      for (const { tab, id, ground } of [
        { tab: 'To do', id: 'todo-tab', ground: app.surface },
        { tab: 'Gate', id: 'gate-view', ground: app.raised },
        { tab: 'New tab', id: 'web-view', ground: app.raised },
      ]) {
        await tabNamed(window, tab).first().click();
        const view = session.getByTestId(id);
        await expect(view).toBeVisible();
        const drawn = await view.evaluate((element) => ({ ground: getComputedStyle(element).backgroundColor, ink: getComputedStyle(element).color, scheme: getComputedStyle(element).colorScheme }));
        expect(drawn, `${id}, ${theme}`).toEqual({ ground, ink: app.text, scheme: theme });
        // It fills its pane: no dark window beside it.
        expect(await view.evaluate((element) => element.parentElement!.clientWidth - element.clientWidth), `${id}, ${theme}: room beside it`).toBeLessThanOrEqual(1);
        const path = test.info().outputPath(`${id}-${theme}.png`);
        await window.screenshot({ path });
        await test.info().attach(`${id}-${theme}`, { path });
      }
    }
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

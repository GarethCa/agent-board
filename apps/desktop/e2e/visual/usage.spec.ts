import { expect, type Page } from '@playwright/test';
import { rmSync } from 'node:fs';
import { launch, listFinishedTurns, spawnAgent, tile, TURN_MS } from '../agent-helpers.ts';
import { untilStill } from '../board-helpers.ts';
import { intersecting, topRowMeets } from '../master-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test } from '../launch.ts';
import { ignorePointer, pinFonts, RENDER_ARGS, RENDER_ENV, settle, VIEWPORT } from '../render.ts';
import { scratch } from '../scratch.ts';
import { settingsSection } from '../settings-helpers.ts';
import { needsBaselines, openSettingsForShot, SHOT, THEMES, viewSettled } from './shared.ts';

// The plan usage meter with Claude and Codex side by side, with Codex at its limit beside Claude, and with Codex alone
// at its limit: on the board in each design, with the figures a hover (or, in the Simplified design, a click) opens, and in Settings › Usage.

test.use({ viewport: null });

/** The narrowest window that shows both harnesses' usage: any narrower, and only a nearly full window's figure is left. */
const NARROW = { classic: 960, simplified: 1240 };
/** A window with room for that figure alone. */
const NARROWEST = { classic: 640, simplified: 960 };
/** The longest a full window's reset time gets: a date past the week, in the longest short month, on a 12-hour clock. */
const LONGEST_RESET = '19 Sept 02:00 PM';
const ROW_HEIGHT = 72;

const HOUR = 3600;
const DAY = 24 * HOUR;

/** Pins when each window resets and how old a reading is, which move with the clock: a time for 5 hours, a weekday for a week, a date past that. */
async function pinUsageTimes(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const element of document.querySelectorAll('.usage-detail-foot > :last-child, .usage-allowance-refills')) {
      const window = element.closest('.usage-detail-window, .usage-allowance-window')!.textContent;
      const at = window.startsWith('5-hour') ? '17:52' : window.startsWith('30-day') ? '19 Nov 14:00' : 'Fri 14:00';
      const text = element.firstChild as Text;
      text.data = text.data.replace(/^(resets|refills) .*/, `$1 ${at}`);
    }
    for (const element of document.querySelectorAll('.usage-full-until')) {
      // ` · ` and the time are two texts, so React still finds its own.
      (element.lastChild as Text).data = '17:52';
    }
    for (const element of document.querySelectorAll('.usage-detail-fresh, .usage-allowance-fresh')) {
      const text = element.firstChild as Text;
      text.data = text.data.replace(/^Read \d+ min ago$/, 'Read 2 min ago');
    }
  });
}

for (const design of ['classic', 'simplified'] as const) {
  for (const { theme, suffix } of THEMES) {
    const shot = (name: string) => `usage-${name}-${design}${suffix}`;

    /** Runs `agents` with the plan usage each harness's fake gives, shows usage on the board, and shoots the meter and the figures it opens. */
    const shootMeter = async (
      name: string,
      { scenario, agents, env, label, shots, then }: { scenario: 'output' | 'rate-limit'; agents: readonly ('Claude' | 'Codex')[]; env: Record<string, string>; label: string | RegExp; shots?: false; then?: (window: Page) => Promise<void> },
    ) => {
      const { dir, repo, env: fakes } = scratch(scenario);
      const dataDir = tempDataDir();
      const { app, window } = await launch(dataDir, { ...fakes, ...RENDER_ENV, AGENT_BOARD_APPEARANCE: theme, SHELL: '/bin/sh', AGENT_BOARD_LOGIN_SHELL: '0', ...env }, RENDER_ARGS, { design });
      try {
        await listFinishedTurns(window);
        await window.setViewportSize(VIEWPORT);
        await window.emulateMedia({ colorScheme: theme });
        await expect.poll(() => window.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
        await pickFolderNext(app, repo);
        await browseForZone(window);
        for (const harness of agents) {
          await spawnAgent(window, 'monorepo', `Write the code with ${harness}`, { harness });
          const own = tile(window).and(window.locator(`[data-harness="${harness.toLowerCase()}"]`));
          await expect(own).toHaveAttribute('data-state', scenario === 'rate-limit' ? 'rate-limited' : /waiting|idle/, { timeout: TURN_MS });
        }
        await window.evaluate(() => globalThis.window.agentBoard.view.set('usageOnBoard', true));
        // A window reads the setting again when it comes to the front.
        await window.evaluate(() => globalThis.dispatchEvent(new Event('focus')));
        const meter = window.getByTestId(design === 'simplified' ? 'usage-island' : 'usage-pill');
        // Every harness's reading is in before the shots, not only the first's.
        await expect(meter).toHaveText(label);
        await pinFonts(window);
        if (shots === false) return void (await then?.(window));
        await pinUsageTimes(window);
        await viewSettled(window);
        const restorePointer = await ignorePointer(window);
        await settle(window);
        const island = design === 'simplified' ? window.locator('.island-top-right') : window.getByRole('group', { name: 'Zoom' });
        await expect.soft(island).toHaveScreenshot(`${shot(name)}.png`, SHOT);
        if (name === 'both') {
          // Nothing is near its limit, so it all gives way.
          await window.setViewportSize({ width: NARROW[design] - 1, height: VIEWPORT.height });
          await expect(meter).toBeHidden();
          await window.setViewportSize(VIEWPORT);
          await viewSettled(window);
          await settle(window);
        }
        if (name === 'both-limit') {
          // The whole row it sits in, in a narrow window: nothing runs into it.
          for (const [narrow, width] of [['both-narrow', NARROW[design]], ['both-narrowest', NARROWEST[design]]] as const) {
            await window.setViewportSize({ width, height: VIEWPORT.height });
            await viewSettled(window);
            await settle(window);
            await expect(meter).toBeVisible();
            const y = design === 'simplified' ? 0 : VIEWPORT.height - ROW_HEIGHT;
            await expect.soft(window).toHaveScreenshot(`${shot(narrow)}.png`, { ...SHOT, clip: { x: 0, y, width, height: ROW_HEIGHT } });
          }
          await window.setViewportSize(VIEWPORT);
          await viewSettled(window);
          await settle(window);
        }
        await restorePointer();

        // The figures: a tooltip on hover, or the popover a click opens in the Simplified design.
        if (design === 'simplified') await meter.click();
        else await meter.hover();
        const figures = design === 'simplified' ? window.getByTestId('usage-popover') : window.locator('.ui-tooltip');
        await expect(figures).toBeVisible();
        await settle(window);
        await pinUsageTimes(window);
        await expect.soft(figures).toHaveScreenshot(`${shot(`${name}-figures`)}.png`, SHOT);
        await then?.(window);
      } finally {
        await app.close().catch(() => {});
        await removeDataDir(dataDir);
        rmSync(dir, { recursive: true, force: true });
      }
    };

    test(`Claude's and Codex's usage side by side, ${design}, ${theme}`, async () => {
      needsBaselines(shot('both'), shot('both-figures'), shot('both-settings'));
      const now = Math.round(Date.now() / 1000);
      const claude = { five_hour: { used_percentage: 62, resets_at: now + HOUR }, seven_day: { used_percentage: 41, resets_at: now + 3 * DAY } };
      const codex = { limit_id: 'codex', primary: { used_percent: 23, window_minutes: 43_200, resets_at: now + 20 * DAY }, secondary: null, rate_limit_reached_type: null };
      await shootMeter('both', {
        scenario: 'output',
        agents: ['Claude', 'Codex'],
        env: { FAKE_HARNESS_RATE_LIMITS: JSON.stringify(claude), FAKE_HARNESS_CODEX_RATE_LIMITS: JSON.stringify(codex) },
        label: design === 'simplified' ? 'Claude 5h 62% · wk 41%Codex 30d 23%' : 'Claude5h62%7d41%Codex30d23%',
        async then(window) {
          const settings = await openSettingsForShot(window, 'usage.plan');
          await settings.emulateMedia({ colorScheme: theme });
          await expect.poll(() => settings.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
          const plan = settingsSection(settings, 'Plan usage');
          await expect(plan.locator('.usage-detail')).toHaveCount(2);
          await pinFonts(settings);
          await ignorePointer(settings);
          await settle(settings);
          await pinUsageTimes(settings);
          await expect.soft(plan).toHaveScreenshot(`${shot('both-settings')}.png`, SHOT);
        },
      });
    });

    test(`Codex at its limit beside Claude, ${design}, ${theme}`, async () => {
      needsBaselines(shot('both-limit'), shot('both-narrow'), shot('both-narrowest'), shot('both-limit-figures'));
      const now = Math.round(Date.now() / 1000);
      const claude = { five_hour: { used_percentage: 62, resets_at: now + HOUR }, seven_day: { used_percentage: 41, resets_at: now + 3 * DAY } };
      const codex = { limit_id: 'codex', primary: { used_percent: 100, window_minutes: 300, resets_at: now + HOUR }, secondary: { used_percent: 64, window_minutes: 10_080, resets_at: now + 3 * DAY } };
      await shootMeter('both-limit', {
        scenario: 'output',
        agents: ['Claude', 'Codex'],
        env: { FAKE_HARNESS_RATE_LIMITS: JSON.stringify(claude), FAKE_HARNESS_CODEX_RATE_LIMITS: JSON.stringify(codex) },
        label: design === 'simplified' ? /^Claude 5h 62% · wk 41%Codex 5h full · .+ · wk 64%$/ : /^Claude5h62%7d41%Codex5hfull · .+7d64%$/,
      });
    });

    if (theme === 'light') {
      const weekFull = (now: number) => ({ five_hour: { used_percentage: 100, resets_at: now + HOUR }, seven_day: { used_percentage: 100, resets_at: now + 3 * DAY } });
      const roomLeft = (now: number) => ({ five_hour: { used_percentage: 62, resets_at: now + HOUR }, seven_day: { used_percentage: 41, resets_at: now + 3 * DAY } });
      // Codex's 30 days are full, so its figure has a date with its time: the widest one gets.
      const monthFull = (now: number) => ({ limit_id: 'codex', primary: { used_percent: 100, window_minutes: 43_200, resets_at: now + 20 * DAY }, secondary: null });
      // `roomy`: a window with room for when every full window resets.
      const cases = [
        { name: 'Both harnesses at their limits fit', claude: weekFull, resets: 2, roomy: { classic: 1240, simplified: 1600 }, label: /^Claude.*full · \w{3} .*Codex ?30d ?full · \d+ \w+ .*$/ },
        { name: 'Codex with its 30 days full fits beside Claude', claude: roomLeft, resets: 1, roomy: { classic: 1100, simplified: 1600 }, label: /^Claude.*62%.*41%Codex ?30d ?full · \d+ \w+ .*$/ },
        { name: 'Codex with its 30 days full fits alone', claude: undefined, resets: 1, roomy: { classic: 800, simplified: 1600 }, label: /^30d ?full · \d+ \w+ .*$/ },
      ];
      for (const { name, claude, resets: count, roomy, label } of cases) {
        test(`${name} at every width, ${design}`, async () => {
          const now = Math.round(Date.now() / 1000);
          await shootMeter('full', {
            scenario: 'output',
            agents: claude === undefined ? ['Codex'] : ['Claude', 'Codex'],
            env: { ...(claude === undefined ? {} : { FAKE_HARNESS_RATE_LIMITS: JSON.stringify(claude(now)) }), FAKE_HARNESS_CODEX_RATE_LIMITS: JSON.stringify(monthFull(now)) },
            label,
            shots: false,
            async then(window) {
              // With more long-named zones than it has room for, the zones' island is as wide as it gets.
              for (const [index, name] of ['Payments and billing service', 'Customer notifications', 'Infrastructure and deploys'].entries()) {
                await window.evaluate(({ name, x }) => globalThis.window.agentBoard.zones.addUnbound({ name, x, y: 3000, width: 600, height: 400, color: '#4c6ef5' }), { name, x: index * 800 });
              }
              await expect(window.locator('.zone-jump-zone')).toHaveCount(4);
              await expect.poll(() => window.getByTestId('zone-jump-track').evaluate((track) => track.scrollWidth - track.clientWidth), { message: 'zones past the island\'s room' }).toBeGreaterThan(0);
              const visible = { visible: true };
              const shown = window.locator(design === 'simplified' ? '.usage-island-window' : '.usage-pill-window').filter(visible);
              const resets = window.locator('.usage-full-until').filter(visible);
              // Codex's is the last figure. ` · ` and the time are two texts, so React still finds its own.
              await window.locator('.usage-full-until').last().evaluate((until, longest) => void ((until.lastChild as Text).data = longest), LONGEST_RESET);
              await window.setViewportSize({ width: roomy[design], height: VIEWPORT.height });
              await viewSettled(window);
              await expect.soft(resets).toHaveCount(count);
              await expect.soft(resets.last()).toHaveText(` · ${LONGEST_RESET}`);
              await window.setViewportSize({ width: NARROW[design], height: VIEWPORT.height });
              await viewSettled(window);
              await settle(window);
              if (count === 2) {
                // At the narrowest there is no room for when they reset, but both still say they are full.
                await expect.soft(resets).toHaveCount(0);
                await expect.soft(shown).toHaveText([/^(5h|wk|7d) ?full/, /^30d ?full/]);
              }
              const islands = design === 'simplified' ? ['.island-top-left', '.island-top-centre', '.island-top-right'] : ['.island-bottom-left', '.island-bottom-right'];
              const boxes = await Promise.all(islands.map(async (island) => (await window.locator(island).first().boundingBox())!));
              // One row, none over the next.
              for (const [index, box] of boxes.slice(1).entries()) {
                const before = boxes[index]!;
                expect.soft(box.x, `${islands[index + 1]} clear of ${islands[index]}`).toBeGreaterThanOrEqual(before.x + before.width);
                expect.soft(box.y, `${islands[index + 1]} in the row of ${islands[index]}`).toBeLessThan(before.y + before.height);
              }

              // Any narrower, one figure is left, clear of everything in its row, down to the least window and beside the Captain's pane.
              const meets = async () => {
                const box = async (selector: string) => ((await window.locator(selector).count()) === 0 ? null : window.locator(selector).first().boundingBox());
                // In a narrow window the pane covers the board's right side, its islands too, and pushes nothing.
                const covers = (await window.locator('[data-testid="master-panel"][data-mode="cover"]').count()) > 0;
                const foot = { zones: await box('.island-bottom-left'), zoom: await box('.island-bottom-right'), pane: await box('[data-testid="master-panel"]') };
                const met = [...(await topRowMeets(window)), ...intersecting(foot).map((pair) => `${pair}: ${JSON.stringify(foot)}`)];
                return met.filter((pair) => !covers || !/^\w+ \/ pane:/.test(pair));
              };
              /** Where the board's islands and the pane are, to measure once they hold still. */
              const placed = () =>
                window.evaluate(() =>
                  [...document.querySelectorAll('[class*="island-top-"], [class*="island-bottom-"], [data-testid="master-panel"]')].map((element) => JSON.stringify(element.getBoundingClientRect())).join(),
                );
              // With the pane open, a window this wide has a board 360 px narrower.
              for (const pane of [false, true]) {
                if (pane) {
                  await window.setViewportSize(VIEWPORT);
                  await window.getByTestId('master-button').click();
                  await expect(window.getByTestId('master-panel')).toBeVisible();
                }
                for (const width of [1600, 1460, 1400, 1320, 1240, 1239, 1160, 1100, 1099, 960, 959, 900, 800, 799, 720, 640]) {
                  await window.setViewportSize({ width, height: VIEWPORT.height });
                  await untilStill(placed, { every: 150 });
                  await expect.soft.poll(meets, { message: `what meets at ${width} px${pane ? ' with the pane' : ''}` }).toEqual([]);
                  if (width < NARROW[design]) await expect.soft(shown, `one figure at ${width} px`).toHaveCount(1);
                }
              }
            },
          });
        });
      }
    }

    test(`Codex's usage alone, at its limit, ${design}, ${theme}`, async () => {
      needsBaselines(shot('limit'), shot('limit-figures'));
      const now = Math.round(Date.now() / 1000);
      const codex = { limit_id: 'codex', primary: { used_percent: 100, window_minutes: 300, resets_at: now + HOUR }, secondary: { used_percent: 64, window_minutes: 10_080, resets_at: now + 3 * DAY } };
      await shootMeter('limit', {
        scenario: 'rate-limit',
        agents: ['Codex'],
        env: { FAKE_HARNESS_CODEX_RATE_LIMITS: JSON.stringify(codex) },
        label: design === 'simplified' ? /^5h full · .+ · wk 64%$/ : /^5hfull · .+7d64%$/,
      });
    });
  }
}

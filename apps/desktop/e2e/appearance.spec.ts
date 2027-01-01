import { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, sessionWindow, SHELL_ENV, clickPopOut } from './agent-helpers.ts';
import { newShell, test, tempDataDir } from './launch.ts';
import { openSettings, settingsSection } from './settings-helpers.ts';

const OS = process.platform === 'darwin' ? 'macOS' : 'your system';

// Settings › Appearance: the mode, System, Light or Dark, and a theme family in the Theme popover. Tests launch with
// AGENT_BOARD_APPEARANCE=light, the default when nothing was picked, so the developer's own macOS setting never shows
// through.

const theme = (page: Page) => page.evaluate(() => document.documentElement.dataset.theme);
const desk = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const themeSource = (app: ElectronApplication) => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);

/**
 * Launches on `dataDir` with the window's light or dark mode left to Electron, as Playwright pins it to light by
 * default, so the Appearance setting (nativeTheme.themeSource) reaches the page as it does outside tests.
 */
async function launchUnpinned(dataDir: string, env: Record<string, string> = {}): Promise<{ app: ElectronApplication; window: Page }> {
  const launched = await launch(dataDir, env);
  await launched.window.emulateMedia({ colorScheme: null });
  return launched;
}

/**
 * The colours the terminal on `page` draws with, as xterm resolved them from the theme: its background (the block
 * cursor's text), its text, and two of its ANSI colours, read from spans with xterm's own classes in its rows.
 */
function terminalColours(page: Page) {
  return page.getByTestId('session-terminal').evaluate((pane) => {
    const rows = pane.querySelector('.xterm-rows')!;
    const probe = (className: string, property: 'color' | 'backgroundColor') => {
      const span = document.createElement('span');
      span.className = className;
      rows.append(span);
      const value = getComputedStyle(span)[property];
      span.remove();
      return value;
    };
    return {
      background: probe('xterm-cursor xterm-cursor-block', 'color'),
      text: getComputedStyle(rows).color,
      red: probe('xterm-fg-1', 'color'),
      brightBlack: probe('xterm-fg-8', 'color'),
    };
  });
}

const LIGHT_TERMINAL = { background: 'rgb(27, 26, 24)', text: 'rgb(230, 225, 214)', red: 'rgb(204, 0, 0)', brightBlack: 'rgb(85, 87, 83)' };
const DARK_TERMINAL = { background: 'rgb(18, 17, 16)', text: 'rgb(230, 225, 214)', red: 'rgb(224, 108, 108)', brightBlack: 'rgb(138, 132, 120)' };
/** Catppuccin Latte's: a light pack keeps its dark sibling's (Mocha's) well and palette, its bright black lifted to AA. */
const LATTE_TERMINAL = { background: 'rgb(17, 17, 27)', text: 'rgb(205, 214, 244)', red: 'rgb(243, 139, 168)', brightBlack: 'rgb(121, 124, 141)' };

/** Opens the Settings window at General › Appearance, following the app's light or dark mode as the board's window does. */
async function openAppearance(window: Page): Promise<Page> {
  const settings = await openSettings(window, 'general.appearance');
  await settings.emulateMedia({ colorScheme: null });
  return settings;
}

test('picks Dark, Light or System in Settings, the window follows at once, and the pick outlives a restart', async () => {
  const dataDir = tempDataDir();
  let { app, window } = await launchUnpinned(dataDir);
  try {
    await expect.poll(() => theme(window)).toBe('light');
    expect(await desk(window)).toBe('rgb(246, 244, 239)');

    const settings = await openAppearance(window);
    const mode = settings.getByRole('group', { name: 'Mode' });
    await expect(mode.getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'true');
    await mode.getByRole('button', { name: 'Dark' }).click();
    await expect.poll(() => theme(window)).toBe('dark');
    expect(await desk(window)).toBe('rgb(27, 26, 25)');
    expect(await themeSource(app)).toBe('dark');
    await expect(settings.getByText(`Dark whatever ${OS} is set to.`)).toBeVisible();

    // System follows macOS, live: here the window's own light or dark mode, emulated.
    await mode.getByRole('button', { name: 'System' }).click();
    await expect.poll(() => themeSource(app)).toBe('system');
    await window.emulateMedia({ colorScheme: 'dark' });
    await settings.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(() => theme(window)).toBe('dark');
    await expect(settings.getByText(`System follows ${OS}, which is dark right now.`)).toBeVisible();
    await window.emulateMedia({ colorScheme: 'light' });
    await settings.emulateMedia({ colorScheme: 'light' });
    await expect.poll(() => theme(window)).toBe('light');
    await expect(settings.getByText(`System follows ${OS}, which is light right now.`)).toBeVisible();
    await window.emulateMedia({ colorScheme: null });
    await settings.emulateMedia({ colorScheme: null });

    // Dark, kept: the next launch opens in it, before the daemon has answered anything.
    await mode.getByRole('button', { name: 'Dark' }).click();
    await expect.poll(() => theme(window)).toBe('dark');
    await app.close();
    ({ app, window } = await launchUnpinned(dataDir));
    await expect.poll(() => theme(window)).toBe('dark');
    // The window itself opened on the dark desk, so it never flashed the light one before the page painted.
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBackgroundColor())).toBe('#1B1A19');
    const reopened = await openAppearance(window);
    await expect(reopened.getByRole('group', { name: 'Mode' }).getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => theme(reopened)).toBe('dark');
  } finally {
    await app.close();
  }
});

test('after Restart daemon the board, a session window over it, a popped-out window and Settings keep the theme and the dock picked since they opened', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launchUnpinned(dataDir, SHELL_ENV);
  try {
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    const [popped] = await Promise.all([app.waitForEvent('window'), clickPopOut(sessionWindow(window))]);
    await popped.emulateMedia({ colorScheme: null });
    await newShell(window);
    await expect(sessionWindow(window)).toBeVisible();
    const settings = await openAppearance(window);
    const pages = [window, popped, settings];
    for (const page of pages) await expect.poll(() => theme(page)).toBe('light');
    await settings.getByRole('group', { name: 'Mode' }).getByRole('button', { name: 'Dark' }).click();
    await window.evaluate(() => globalThis.window.agentBoard.dock.set('pinned'));
    const keepsThePicks = async (page: Page) => {
      const root = page.locator('html');
      await expect(root).toHaveAttribute('data-theme', 'dark');
      await expect(root).toHaveAttribute('data-scheme', 'dark');
      await expect(root).toHaveAttribute('data-dock', 'pinned');
    };
    for (const page of pages) {
      await keepsThePicks(page);
      // Its address has them too, so that its first frame when loaded again is right, before main answers.
      await expect.poll(() => new URL(page.url()).searchParams.get('appearance')).toContain('"mode":"dark"');
      expect(new URL(page.url()).searchParams.get('dock')).toBe('pinned');
      await page.evaluate(() => Object.assign(globalThis, { openedBefore: true }));
    }

    await openSettings(window, 'advanced.service');
    const service = settingsSection(settings, 'Background service');
    await service.getByRole('button', { name: 'Restart' }).click();
    await service.getByRole('button', { name: 'Restart anyway' }).click();

    for (const page of pages) {
      // Loaded again: the mark went with the page it was made on.
      await page.waitForFunction(() => !('openedBefore' in globalThis));
      await keepsThePicks(page);
    }
    await expect(sessionWindow(window)).toBeVisible();
    expect(await desk(window)).toBe('rgb(27, 26, 25)');
  } finally {
    await app.close();
  }
});

test('picks a theme family in the Theme popover, by search and by keys, and the mode picks its light or dark theme', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launchUnpinned(dataDir);
  try {
    await expect.poll(() => theme(window)).toBe('light');
    const settings = await openAppearance(window);
    const control = settings.getByRole('button', { name: 'Theme: Agent Board' });
    await control.click();
    const popover = settings.getByRole('dialog', { name: 'Themes' });
    const themes = popover.getByRole('listbox', { name: 'Themes' });
    await expect(themes.getByRole('option', { name: 'Agent Board' })).toHaveAttribute('aria-selected', 'true');
    // Every family's choices are grouped under its name and credit; Catppuccin's extra dark flavours are choices of their own.
    await expect(popover.getByText('Catppuccin · MIT · github.com/catppuccin/catppuccin')).toBeVisible();
    await expect(themes.getByRole('group', { name: 'Catppuccin' }).getByRole('option')).toHaveCount(3);

    // Search narrows the cards, accents and all; a click picks the family, and its light theme shows in Light.
    await popover.getByRole('searchbox', { name: 'Search themes' }).fill('catpp');
    await expect(themes.getByRole('option')).toHaveCount(3);
    await themes.getByRole('option', { name: 'Catppuccin', exact: true }).click();
    await expect.poll(() => theme(window)).toBe('catppuccin-latte');
    expect(await themeSource(app)).toBe('light');
    await expect(themes.getByRole('option', { name: 'Catppuccin', exact: true })).toHaveAttribute('aria-selected', 'true');

    // Esc closes it and gives focus back to the control, which now shows the family.
    await settings.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await expect(settings.getByRole('button', { name: 'Theme: Catppuccin' })).toBeFocused();
    await expect(settingsSection(settings, 'Appearance')).toBeVisible();

    // The mode picks the family's theme: Mocha in Dark, and under System whichever macOS is in.
    const mode = settings.getByRole('group', { name: 'Mode' });
    await mode.getByRole('button', { name: 'Dark' }).click();
    await expect.poll(() => theme(window)).toBe('catppuccin-mocha');
    expect(await desk(window)).toBe('rgb(24, 24, 37)');
    await expect(window.getByTestId('board-menu').getByTestId('brand-mark').locator('.brand-mark-dark')).toBeVisible();
    await mode.getByRole('button', { name: 'System' }).click();
    await window.emulateMedia({ colorScheme: 'light' });
    await settings.emulateMedia({ colorScheme: 'light' });
    await expect.poll(() => theme(window)).toBe('catppuccin-latte');
    await window.emulateMedia({ colorScheme: 'dark' });
    await settings.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(() => theme(window)).toBe('catppuccin-mocha');
    await window.emulateMedia({ colorScheme: null });
    await settings.emulateMedia({ colorScheme: null });

    // By keys: ↓ from the search field reaches the first card, the arrows move between cards, ↵ picks.
    await settings.getByRole('button', { name: 'Theme: Catppuccin' }).click();
    await popover.getByRole('searchbox', { name: 'Search themes' }).fill('nord');
    await settings.keyboard.press('ArrowDown');
    await expect(themes.getByRole('option', { name: 'Nord' })).toBeFocused();
    await settings.keyboard.press('Enter');
    await expect.poll(() => window.evaluate(() => globalThis.window.agentBoard.appearance.get())).toMatchObject({ theme: 'nord' });
    await popover.getByRole('searchbox', { name: 'Search themes' }).fill('');
    await themes.getByRole('option', { name: 'Nord' }).focus();
    await settings.keyboard.press('ArrowRight');
    await expect(themes.getByRole('option', { name: 'Gruvbox' })).toBeFocused();
    await settings.keyboard.press('ArrowLeft');
    await expect(themes.getByRole('option', { name: 'Nord' })).toBeFocused();
    await settings.keyboard.press('Escape');
    await expect(settings.getByRole('button', { name: 'Theme: Nord' })).toBeFocused();

    // A dark-only family shows the app's own light theme in Light, and says so.
    await mode.getByRole('button', { name: 'Light' }).click();
    await expect.poll(() => theme(window)).toBe('light');
    await expect(settings.getByTestId('theme-fallback')).toHaveText("Nord has no light theme, so light mode shows the app's own.");
    await mode.getByRole('button', { name: 'Dark' }).click();
    await expect.poll(() => theme(window)).toBe('nord');
    await expect(settings.getByTestId('theme-fallback')).toBeHidden();
  } finally {
    await app.close();
  }
});

test('a theme saved on its own before themes were picked by family opens as its family, in its own mode', async () => {
  const dataDir = tempDataDir();
  writeFileSync(join(dataDir, 'appearance.json'), JSON.stringify({ appearance: 'gruvbox-light' }));
  const { app, window } = await launchUnpinned(dataDir);
  try {
    await expect.poll(() => theme(window)).toBe('gruvbox-light');
    const settings = await openAppearance(window);
    await expect(settings.getByRole('button', { name: 'Theme: Gruvbox' })).toBeVisible();
    await expect(settings.getByRole('group', { name: 'Mode' }).getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'true');
    await settings.getByRole('group', { name: 'Mode' }).getByRole('button', { name: 'Dark' }).click();
    await expect.poll(() => theme(window)).toBe('gruvbox-dark');
  } finally {
    await app.close();
  }
});

test("the terminal takes the theme's well and palette, live, and a popped-out window follows a pick made on the board", async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launchUnpinned(dataDir, SHELL_ENV);
  const pick = (mode: 'light' | 'dark', family = 'agent-board') =>
    window.evaluate((value) => globalThis.window.agentBoard.appearance.set(value), { mode, theme: family });
  try {
    await newShell(window);
    await expect(sessionWindow(window)).toHaveAttribute('data-state', 'attached');
    await expect.poll(() => terminalColours(window)).toEqual(LIGHT_TERMINAL);

    await pick('dark');
    await expect.poll(() => theme(window)).toBe('dark');
    await expect.poll(() => terminalColours(window)).toEqual(DARK_TERMINAL);

    // A light theme pack's terminal is still dark: its dark sibling's well and palette.
    await pick('light', 'catppuccin');
    await expect.poll(() => terminalColours(window)).toEqual(LATTE_TERMINAL);
    await pick('dark');

    // Popped out, it opens in the theme picked, and follows the next pick, made in the board's window.
    const [popped] = await Promise.all([app.waitForEvent('window'), clickPopOut(sessionWindow(window))]);
    await popped.emulateMedia({ colorScheme: null });
    await expect(sessionWindow(popped)).toHaveAttribute('data-state', 'attached');
    await expect.poll(() => theme(popped)).toBe('dark');
    await expect.poll(() => terminalColours(popped)).toEqual(DARK_TERMINAL);
    await pick('light');
    await expect.poll(() => theme(popped)).toBe('light');
    await expect.poll(() => terminalColours(popped)).toEqual(LIGHT_TERMINAL);
    await expect.poll(() => theme(window)).toBe('light');
  } finally {
    await app.close();
  }
});

test("the board menu shows the app's mark, in the dark colourway in the dark theme, and the empty board its plain mark", async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launchUnpinned(dataDir);
  const pick = (mode: 'light' | 'dark') => window.evaluate((value) => globalThis.window.agentBoard.appearance.set(value), { mode, theme: 'agent-board' });
  /** Whether `img` is shown and its file loaded (the page's CSP refuses anything but the app's own files). */
  const loaded = (img: Locator) => img.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0);
  const mark = window.getByTestId('board-menu').getByTestId('brand-mark');
  try {
    await expect(mark.locator('.brand-mark-light')).toBeVisible();
    await expect(mark.locator('.brand-mark-dark')).toBeHidden();
    await expect.poll(() => loaded(mark.locator('.brand-mark-light'))).toBe(true);
    expect(await mark.boundingBox()).toMatchObject({ width: 30, height: 30 });
    const plain = window.getByTestId('empty-board').locator('img.brand-mark');
    await expect(plain).toBeVisible();
    await expect.poll(() => loaded(plain)).toBe(true);

    await pick('dark');
    await expect(mark.locator('.brand-mark-dark')).toBeVisible();
    await expect(mark.locator('.brand-mark-light')).toBeHidden();
    await expect.poll(() => loaded(mark.locator('.brand-mark-dark'))).toBe(true);
  } finally {
    await app.close();
  }
});

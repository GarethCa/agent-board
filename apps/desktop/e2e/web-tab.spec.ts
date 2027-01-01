import { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { launch, linkHintIn, sessionWindow, SHELL_ENV, tabNamed } from './agent-helpers.ts';
import { browseForZone, pickFolderNext, removeDataDir, tempDataDir, test, newShellInZone } from './launch.ts';
import { scratch } from './scratch.ts';
import { openSettings, settingsSection } from './settings-helpers.ts';
import { serveWebPages } from './web-server.ts';

const tabs = (page: Page) => sessionWindow(page).getByTestId('session-tab');
const webView = (page: Page) => sessionWindow(page).getByTestId('web-view');

/** The web tabs' pages over the app's windows, as the main process lays them out. */
const webViews = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().flatMap((window) =>
      window.contentView.children.map((view) => ({ url: (view as Electron.WebContentsView).webContents.getURL(), bounds: view.getBounds(), visible: view.getVisible() })),
    ),
  );

/** The one web tab's page, as the main process has it. */
async function theWebView(app: ElectronApplication) {
  const views = await webViews(app);
  expect(views).toHaveLength(1);
  return views[0]!;
}

/** The page loaded in a web tab, as Playwright drives it: the app's other page than the board, at `url`. */
async function webPage(app: ElectronApplication, url: string): Promise<Page> {
  await expect.poll(() => app.windows().some((page) => page.url().startsWith(url))).toBe(true);
  return app.windows().find((page) => page.url().startsWith(url))!;
}

/** Waits until the web tab's page is drawn exactly over its area of the window, its address row's part excepted. */
async function expectDrawnOver(app: ElectronApplication, window: Page): Promise<void> {
  await expect
    .poll(async () => {
      const box = (await webView(window).getByTestId('web-page').boundingBox())!;
      const { bounds, visible } = await theWebView(app);
      return visible && [bounds.x - box.x, bounds.y - box.y, bounds.width - box.width, bounds.height - box.height].every((gap) => Math.abs(gap) <= 1);
    })
    .toBe(true);
}

/** The URL the daemon keeps for the shell tile's window's web tab. */
const keptWebUrl = (page: Page, shellId: string) =>
  page.evaluate((id) => window.agentBoard.shells.windowLayout({ kind: 'shell', id }).then((layout) => JSON.stringify(layout).match(/"url":"([^"]*)"/)?.[1]), shellId);

/** Sends every link the app opens in the OS browser to a list instead, read back with `opened`. */
async function stubBrowser(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { opened?: string[] }).opened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
  });
}
const opened = (app: ElectronApplication) => app.evaluate(() => (globalThis as { opened?: string[] }).opened);

/** ⌘⇧-clicks where the pointer already is, without moving it: what opens a link in the OS browser. */
async function commandShiftPress(page: Page): Promise<void> {
  const command = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.down(command);
  await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await page.keyboard.up(command);
}

/** Clicks at `at` with `keys` held, let go in the opposite order. */
async function clickHolding(page: Page, at: { x: number; y: number }, ...keys: string[]): Promise<void> {
  for (const key of keys) await page.keyboard.down(key);
  await page.mouse.click(at.x, at.y);
  for (const key of keys.toReversed()) await page.keyboard.up(key);
}

/** Presses the app's shortcut on `keyCode` (⌘, or Ctrl+Shift) in the one web tab's page as the OS sends it, the page given the keyboard first with `focus`. */
const pressInPage = (app: ElectronApplication, keyCode: string, { focus = false }: { focus?: boolean } = {}) =>
  app.evaluate(({ BrowserWindow }, { keyCode, focus, mac }) => {
    const [view] = BrowserWindow.getAllWindows()[0]!.contentView.children as Electron.WebContentsView[];
    if (focus) view!.webContents.focus();
    view!.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: mac ? ['meta'] : ['control', 'shift'] });
  }, { keyCode, focus, mac: process.platform === 'darwin' });

/** Waits until everything the one web tab's page has logged to its console so far has reached the main process, which hears it in order. */
async function consoleSettled(app: ElectronApplication, page: Page): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const contents = (BrowserWindow.getAllWindows().flatMap((window) => window.contentView.children)[0] as Electron.WebContentsView).webContents;
    (globalThis as { settled?: Promise<void> }).settled = new Promise<void>((resolve) => {
      const heard = (event: { message: string }) => {
        if (event.message !== 'console settled') return;
        contents.off('console-message', heard);
        resolve();
      };
      contents.on('console-message', heard);
    });
  });
  await page.evaluate(() => console.debug('console settled'));
  await app.evaluate(() => (globalThis as { settled?: Promise<void> }).settled);
}

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Types `typed` into the web tab's address row and goes there. */
async function goTo(window: Page, typed: string): Promise<void> {
  const address = webView(window).getByTestId('web-address');
  // The last page's own address, coming in after the typing, would take its place: wait for the tab to have it first.
  await expect(webView(window)).toHaveAttribute('aria-busy', 'false');
  await address.fill(typed);
  await address.press('Enter');
}

test("a web tab from + Web page… shows a local dev server's page, locked down: no file, data or javascript, no redirect away, no window, permission, download or devtools; it follows its pane as it splits, hides behind another tab, is kept across a restart by its URL and goes when closed", async () => {
  const server = await serveWebPages();
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const appEnv = { ...env, ...SHELL_ENV };
  let { app, window } = await launch(dataDir, appEnv);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await newShellInZone(window);
    await expect(tabs(window)).toHaveCount(1);

    // + › Web page… opens a tab at once with no page and its address bar focused, saying how to start a server while none runs;
    // what is typed there is checked with the rule the page is held to.
    await sessionWindow(window).getByRole('button', { name: 'New tab' }).click();
    await window.getByRole('menuitem', { name: /^Web page…/ }).click();
    const address = webView(window).getByTestId('web-address');
    await expect(address).toBeFocused();
    await expect(address).toHaveValue('');
    await expect(webView(window).getByTestId('web-blank')).toContainText('No local servers running');
    await address.fill('file:///etc/passwd');
    await address.press('Enter');
    await expect(webView(window).getByTestId('web-problem')).toContainText('A web tab shows https pages');
    // A shell of the window listening on a port is offered on the blank page; picking it loads it, and clears the rejected address.
    const port = await freePort();
    await tabNamed(window, 'Shell 1').getByRole('tab').click();
    await sessionWindow(window).locator('[data-testid="session-tab-view"]:not([hidden])').getByTestId('session-terminal').click();
    await window.keyboard.type(`node -e "require('http').createServer((q, s) => s.end('<h1>Shell dev</h1>')).listen(${port}, '127.0.0.1')"`);
    await window.keyboard.press('Enter');
    await tabNamed(window, 'New tab').getByRole('tab').click();
    const offered = webView(window).getByTestId('web-server');
    await expect(offered).toHaveCount(1, { timeout: 20_000 });
    await expect(offered).toContainText(`localhost:${port}`);
    await offered.click();
    await expect(webView(window).getByTestId('web-blank')).toHaveCount(0);
    await expect(webView(window).getByTestId('web-problem')).toHaveCount(0);
    await expect(webView(window).getByTestId('web-address')).toHaveValue(`http://localhost:${port}/`);
    await expect((await webPage(app, `http://localhost:${port}/`)).locator('h1')).toHaveText('Shell dev');
    await goTo(window, server.url);

    // A tab named after its host, showing the page over its area of the window.
    const host = new URL(server.url).host;
    await expect(tabNamed(window, host)).toHaveAttribute('data-active', 'true');
    const page = await webPage(app, server.url);
    await expect(page.locator('h1')).toHaveText('Dev home');
    await expect(webView(window).getByTestId('web-address')).toHaveValue(server.url);
    // Its frame of nothing (a dev server's overlay) is no page elsewhere, and loads from its dev server as the page does.
    await expect(webView(window).getByTestId('web-problem')).toHaveCount(0);
    await page.evaluate((url) => {
      const frame = document.createElement('iframe');
      frame.srcdoc = `<script>fetch('${url}srcdoc-own')</script><img src="${url}srcdoc-image">`;
      document.body.append(frame);
    }, server.url);
    await expect.poll(() => server.hits()).toEqual(expect.arrayContaining(['/srcdoc-own', '/srcdoc-image']));
    await expectDrawnOver(app, window);

    // No file, data or javascript page from its address row.
    for (const typed of ['file:///etc/passwd', 'data:text/html,<h1>x</h1>', 'javascript:alert(1)', 'http://example.com/']) {
      await goTo(window, typed);
      await expect(webView(window).getByTestId('web-problem')).toContainText('A web tab shows https pages');
    }
    // Nor from the page itself: Chromium refuses it a local file, and the tab plain http elsewhere, saying so.
    const problem = webView(window).getByTestId('web-problem');
    await page.evaluate(() => void (location.href = 'file:///etc/passwd'));
    await page.evaluate(() => void (location.href = 'http://example.com/'));
    await expect(problem).toContainText('Blocked http://example.com/');
    // Nor by a redirect: each is stopped where it would go, never reaching it.
    await goTo(window, `${server.url}to-http`);
    await expect(problem).toContainText('Blocked http://example.com/');
    for (const to of ['to-file', 'to-data']) {
      await goTo(window, `${server.url}${to}`);
      await expect(problem).toContainText(`${server.url}${to}`);
      expect((await theWebView(app)).url.startsWith(server.url)).toBe(true);
    }
    await goTo(window, server.url);
    await expect(page.locator('h1')).toHaveText('Dev home');
    await expect(problem).toHaveCount(0);
    // Nor a frame inside it, nor a blob of its own making.
    await page.evaluate(() => {
      const frame = document.createElement('iframe');
      frame.src = 'data:text/html,<h1>inside</h1>';
      document.body.append(frame);
    });
    await expect(problem).toContainText('Blocked data:text/html');
    expect(page.frames().some((frame) => frame.url().startsWith('data:'))).toBe(false);
    await page.evaluate(() => void (location.href = URL.createObjectURL(new Blob(['<h1>blob</h1>'], { type: 'text/html' }))));
    await expect(problem).toContainText('Blocked blob:');
    expect((await theWebView(app)).url).toBe(server.url);
    await goTo(window, server.url);
    await expect(page.locator('h1')).toHaveText('Dev home');

    // window.open opens no window, and nothing in the OS browser by itself, however often a page asks (here on a timer):
    // the tab offers the last https page asked for, which opens in the OS browser only once clicked.
    await stubBrowser(app);
    const windowsBefore = app.windows().length;
    await page.evaluate(() => {
      let asked = 0;
      const timer = setInterval(() => {
        globalThis.open(`https://example.com/spam${asked}`);
        if (++asked === 5) clearInterval(timer);
      }, 20);
    });
    const offer = webView(window).getByTestId('web-offer');
    await expect(offer).toContainText('https://example.com/spam4');
    expect(await page.evaluate((url) => globalThis.open(`${url}next`) === null, server.url)).toBe(true);
    expect(await opened(app)).toEqual([]);
    expect(app.windows()).toHaveLength(windowsBefore);
    await offer.getByRole('button', { name: 'Open in browser' }).click();
    await expect.poll(() => opened(app)).toEqual(['https://example.com/spam4']);
    await expect(offer).toHaveCount(0);

    // Where Electron can't serve a passkey (macOS), a page asking for one has its request left pending, and the tab says so as
    // it asks, offering the page in the OS browser; dismissed, it stays away until another request, and a new page starts afresh.
    if (process.platform === 'darwin') {
      // On `localhost`: a page at an IP address has no valid relying party, and is refused with a SecurityError of its own.
      await goTo(window, server.url.replace('127.0.0.1', 'localhost'));
      await expect(page.locator('h1')).toHaveText('Dev home');
      const notice = webView(window).getByTestId('web-passkey');
      const ask = () => void page.evaluate(() => void navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32) } }).catch(() => {}));
      await expect(notice).toHaveCount(0);
      // Autofill, which many sign-in pages ask for as they load, is passive and shows nothing; nor does a cross-origin frame in
      // the page logging the probe's message with a token it guessed, as only the page's own probe has the page's.
      await page.evaluate(() => void navigator.credentials.get({ mediation: 'conditional', publicKey: { challenge: new Uint8Array(32) } }).catch(() => {}));
      const otherOrigin = server.url;
      await page.evaluate((src) => {
        const frame = document.createElement('iframe');
        frame.src = src;
        document.body.append(frame);
      }, `${otherOrigin}next`);
      await expect.poll(() => page.frames().some((each) => each.url() === `${otherOrigin}next`)).toBe(true);
      const frame = page.frames().find((each) => each.url() === `${otherOrigin}next`)!;
      await frame.evaluate(() => console.debug('\u2063agent-board:passkey-asked:guessed'));
      // Messages reach the main process in the order they are logged: once one logged after them has, they have been heard.
      await consoleSettled(app, page);
      await expect(notice).toHaveCount(0);
      ask();
      await expect(notice).toContainText('This page is asking for a passkey');
      await notice.getByRole('button', { name: 'Dismiss' }).click();
      await expect(notice).toHaveCount(0);
      ask();
      await expect(notice).toBeVisible();
      await notice.getByRole('button', { name: 'Open in your browser' }).click();
      await expect.poll(() => opened(app)).toEqual(['https://example.com/spam4', server.url.replace('127.0.0.1', 'localhost')]);
      await expect(notice).toHaveCount(0);
      await goTo(window, `${server.url}next`);
      await expect(notice).toHaveCount(0);
      await goTo(window, server.url);
      await expect(page.locator('h1')).toHaveText('Dev home');
    }

    // A page's alert, confirm or prompt shows no dialog of the app's.
    await app.evaluate(({ dialog }) => {
      const shown: string[] = [];
      (globalThis as { shown?: string[] }).shown = shown;
      dialog.showMessageBox = (async (...args: unknown[]) => {
        shown.push(JSON.stringify(args.at(-1)));
        return { response: 0, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
      dialog.showMessageBoxSync = ((...args: unknown[]) => (shown.push(JSON.stringify(args.at(-1))), 0)) as typeof dialog.showMessageBoxSync;
    });
    await page.evaluate(() => {
      alert('agent-board: session expired');
      confirm('really?');
    });
    expect(await app.evaluate(() => (globalThis as { shown?: string[] }).shown)).toEqual([]);

    // Every permission is denied: notifications, geolocation, the camera.
    expect(await page.evaluate(() => Notification.requestPermission())).toBe('denied');
    expect(await page.evaluate(() => new Promise<number>((resolve) => navigator.geolocation.getCurrentPosition(() => resolve(0), (error) => resolve(error.code))))).toBe(1);
    // With a camera the request is refused; with none (a closed lid) Chromium answers NotFoundError before asking.
    const hasCamera = await page.evaluate(async () => (await navigator.mediaDevices.enumerateDevices()).some((device) => device.kind === 'videoinput'));
    expect(await page.evaluate(() => navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'granted', (error: Error) => error.name))).toBe(hasCamera ? 'NotAllowedError' : 'NotFoundError');

    // A download is cancelled, and devtools never open.
    const devToolsOpened = await app.evaluate(({ BrowserWindow }) => {
      const [view] = BrowserWindow.getAllWindows()[0]!.contentView.children as Electron.WebContentsView[];
      // Heard after the lockdown, which has stopped it by then.
      view!.webContents.session.on('will-download', (event) => ((globalThis as { downloaded?: string }).downloaded = event.defaultPrevented ? 'cancelled' : 'started'));
      view!.webContents.openDevTools();
      return view!.webContents.isDevToolsOpened();
    });
    expect(devToolsOpened).toBe(false);
    await page.evaluate((url) => {
      const link = document.createElement('a');
      link.href = `${url}download`;
      link.click();
    }, server.url);
    await expect.poll(() => app.evaluate(() => (globalThis as { downloaded?: string }).downloaded)).toBe('cancelled');
    await expect(page.locator('h1')).toHaveText('Dev home');

    // A page asking "Leave this page?" never keeps the tab on it.
    await page.evaluate(() => addEventListener('beforeunload', (event) => event.preventDefault()));
    await page.locator('h1').click();
    await goTo(window, `${server.url}next`);
    await expect(page.locator('h1')).toHaveText('Next page');
    await goTo(window, server.url);
    await expect(page.locator('h1')).toHaveText('Dev home');

    // A link in the page goes on, and its address row follows.
    await page.locator('#next').click();
    await expect(page.locator('h1')).toHaveText('Next page');
    await expect(webView(window).getByTestId('web-address')).toHaveValue(`${server.url}next?code=secret#access_token=t`);
    await expect(webView(window).getByTestId('web-problem')).toHaveCount(0);
    await webView(window).getByRole('button', { name: 'Back' }).click();
    await expect(webView(window).getByTestId('web-address')).toHaveValue(server.url);
    await webView(window).getByRole('button', { name: 'Forward' }).click();
    await expect(webView(window).getByTestId('web-address')).toHaveValue(`${server.url}next?code=secret#access_token=t`);

    // A new tab showing hides the page, and it comes back as that tab closes; so does another tab showing.
    await sessionWindow(window).getByRole('button', { name: 'New tab' }).click();
    await window.getByRole('menuitem', { name: /^Web page…/ }).click();
    await expect.poll(async () => (await theWebView(app)).visible).toBe(false);
    await window.getByRole('button', { name: 'Close New tab' }).click();
    await expectDrawnOver(app, window);
    await tabNamed(window, 'Shell 1').getByRole('tab').click();
    await expect.poll(async () => (await theWebView(app)).visible).toBe(false);
    await tabNamed(window, host).getByRole('tab').click();
    await expectDrawnOver(app, window);

    // Dragged onto its pane's right edge it splits the window, and the page follows it into its new pane.
    const before = (await theWebView(app)).bounds;
    const view = sessionWindow(window).locator('[data-testid="session-tab-view"]:not([hidden])');
    const box = (await view.boundingBox())!;
    const from = (await tabNamed(window, host).boundingBox())!;
    await window.mouse.move(from.x + Math.min(20, from.width / 2), from.y + from.height / 2);
    await window.mouse.down();
    await window.mouse.move(box.x + box.width - 12, box.y + box.height / 2, { steps: 16 });
    // Hidden while dragged, so the drag and where it would land stay the window's.
    await expect.poll(async () => (await theWebView(app)).visible).toBe(false);
    await window.mouse.up();
    await expect(sessionWindow(window).getByTestId('window-pane')).toHaveCount(2);
    await expect(sessionWindow(window).getByTestId('window-pane').nth(1).getByTestId('session-tab')).toHaveText([host]);
    await expectDrawnOver(app, window);
    const after = (await theWebView(app)).bounds;
    expect(after.x).toBeGreaterThan(before.x);
    expect(after.width).toBeLessThan(before.width);
    // The same page, not loaded again.
    await expect(page.locator('h1')).toHaveText('Next page');

    // Kept across a restart by where it went, once it has stayed there a moment, but not its sign-in's code or token, and
    // loaded there afresh.
    const shellId = (await sessionWindow(window).getAttribute('data-shell-id'))!;
    await expect.poll(() => keptWebUrl(window, shellId)).toBe(`${server.url}next`);
    await app.close();
    ({ app, window } = await launch(dataDir, appEnv));
    await expect(tabNamed(window, host)).toHaveCount(1);
    const restored = await webPage(app, `${server.url}next`);
    await expect(restored.locator('h1')).toHaveText('Next page');
    await expect(webView(window).getByTestId('web-address')).toHaveValue(`${server.url}next`);
    await expectDrawnOver(app, window);

    // ⌘W in the page closes its tab, as anywhere in the window, never the app's window.
    // Sent as the OS sends a key press: Playwright's reach the page through devtools, which the app never hears.
    await pressInPage(app, 'W');
    await expect(tabNamed(window, host)).toHaveCount(0);
    await expect(sessionWindow(window)).toBeVisible();
    await expect.poll(() => webViews(app)).toEqual([]);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
    await server.close();
  }
});

/** The cookies kept in the session web tabs share: its unpackaged name, as tests run the app unpackaged. */
const sharedCookies = (app: ElectronApplication) => app.evaluate(({ session }) => session.fromPartition('persist:web-plain').cookies.get({}).then((all) => all.map((each) => each.name)));

/**
 * Waits for the one web tab's page, as the main process has it, to be at `url` and say `heading`: read there, as
 * Playwright's list of pages can keep one a window took away and miss the one made in its place.
 */
async function expectHeading(app: ElectronApplication, url: string, heading: string): Promise<void> {
  await expect
    .poll(() =>
      app.evaluate(async ({ BrowserWindow }) => {
        const [view] = BrowserWindow.getAllWindows().flatMap((window) => window.contentView.children) as Electron.WebContentsView[];
        if (view === undefined || view.webContents.isLoading()) return undefined;
        return [view.webContents.getURL(), await view.webContents.executeJavaScript('document.querySelector("h1")?.textContent')];
      }),
    )
    .toEqual([url, heading]);
}

/** Opens a web tab from the + menu's `entry` and goes to `url` in it, waiting for its page to say `heading`. */
async function openWebTab(app: ElectronApplication, window: Page, entry: 'Web page…' | 'Private web page…', url: string, heading: string): Promise<void> {
  await sessionWindow(window).getByRole('button', { name: 'New tab' }).click();
  if (entry === 'Private web page…') await window.getByRole('menuitem', { name: 'More' }).click();
  await window.getByRole('menuitem', { name: new RegExp(`^${entry}`) }).click();
  await goTo(window, url);
  await expect((await webPage(app, url)).locator('h1')).toHaveText(heading);
}

/** Closes the one web tab, at `host`, and waits for its page to go. */
async function closeWebTab(app: ElectronApplication, window: Page, host: string): Promise<void> {
  await tabNamed(window, host).hover();
  await window.getByRole('button', { name: `Close ${host}` }).click();
  await expect(tabNamed(window, host)).toHaveCount(0);
  await expect.poll(() => webViews(app)).toEqual([]);
}

/**
 * With the shell tile's window closed, answers the Settings window's ask (Advanced › Web tabs) before it clears browsing
 * data (Clear browsing data… or the switch turned off), then opens the board's session window again, its web tab loaded afresh.
 */
async function confirmClear(window: Page, action: (webTabs: Locator) => Promise<void>): Promise<void> {
  await window.getByTestId('session-window').getByRole('button', { name: 'Back to its tile' }).click();
  await expect(sessionWindow(window)).toBeHidden();
  const settings = await openSettings(window, 'advanced.webTabs');
  await action(settingsSection(settings, 'Web tabs'));
  await settings.getByTestId('web-data-confirm').click();
  await expect(settings.getByTestId('web-data-cleared')).toBeVisible();
  await window.getByTestId('shell-tile').dblclick();
  await expect(sessionWindow(window)).toBeVisible();
}

test('web tabs keep a login across closing the tab and a restart, as a browser does; Clear browsing data and turning it off (in Settings or from outside) forget it and make open tabs private, and a private tab keeps none', async () => {
  const server = await serveWebPages();
  const host = new URL(server.url).host;
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const appEnv = { ...env, ...SHELL_ENV };
  let { app, window } = await launch(dataDir, appEnv);
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await newShellInZone(window);
    await expect(tabs(window)).toHaveCount(1);

    // A private tab signs in for itself alone, says it is private, and forgets the login as it closes.
    await openWebTab(app, window, 'Private web page…', `${server.url}login`, 'Signed in');
    await expect(webView(window).getByTestId('web-private')).toHaveText('Private');
    const privateId = (await webView(window).getAttribute('data-web-tab'))!;
    const privateCookies = () => app.evaluate(({ session }, id) => session.fromPartition(`web-tab-${id}`).cookies.get({}).then((all) => all.length), privateId);
    await expect.poll(privateCookies).toBe(1);
    expect(await sharedCookies(app)).toEqual([]);
    await closeWebTab(app, window, host);
    await expect.poll(privateCookies).toBe(0);
    await openWebTab(app, window, 'Web page…', `${server.url}account`, 'Signed out');
    await expect(webView(window).getByTestId('web-private')).toHaveCount(0);

    // Signed in in one web tab, another opened after it closed is signed in too.
    await goTo(window, `${server.url}login`);
    await expectHeading(app, `${server.url}login`, 'Signed in');
    await closeWebTab(app, window, host);
    await expect.poll(() => sharedCookies(app)).toEqual(['login']);
    await openWebTab(app, window, 'Web page…', `${server.url}account`, 'Signed in');

    // And after a restart, the tab kept loads signed in.
    const shellId = (await sessionWindow(window).getAttribute('data-shell-id'))!;
    await expect.poll(() => keptWebUrl(window, shellId)).toBe(`${server.url}account`);
    await app.close();
    ({ app, window } = await launch(dataDir, appEnv));
    await expectHeading(app, `${server.url}account`, 'Signed in');

    // Clear browsing data, once confirmed, signs every web tab out.
    await confirmClear(window, (webTabs) => webTabs.getByRole('button', { name: 'Clear browsing data…' }).click());
    // Read from the main process: the page reloaded afresh, and Playwright's list of pages can still hold the old one.
    await expectHeading(app, `${server.url}account`, 'Signed out');
    expect(await sharedCookies(app)).toEqual([]);

    // Turned off in Settings, what was kept goes, and the tab, opened again, is private and says so: signing in there keeps nothing.
    await goTo(window, `${server.url}login`);
    await expect.poll(() => sharedCookies(app)).toEqual(['login']);
    await confirmClear(window, (webTabs) => webTabs.getByRole('switch', { name: 'Keep logins between sessions' }).click());
    expect(await sharedCookies(app)).toEqual([]);
    await expect(webView(window).getByTestId('web-private')).toBeVisible();
    await goTo(window, `${server.url}login`);
    await expectHeading(app, `${server.url}login`, 'Signed in');
    expect(await sharedCookies(app)).toEqual([]);

    // Turned off from outside Settings (the CLI, the daemon's socket), the app does it itself: a tab open in the kept
    // session moves at once to one of its own, at its page, signed out, and what it signs in to there is never kept,
    // past a restart either.
    await window.evaluate(() => self.agentBoard.flowEdges.setSettings({ keepWebLogins: true }));
    await closeWebTab(app, window, host);
    await openWebTab(app, window, 'Web page…', `${server.url}login`, 'Signed in');
    await expect(webView(window).getByTestId('web-private')).toHaveCount(0);
    await goTo(window, `${server.url}account`);
    await expectHeading(app, `${server.url}account`, 'Signed in');
    await expect.poll(() => sharedCookies(app)).toEqual(['login']);
    await window.evaluate(() => self.agentBoard.flowEdges.setSettings({ keepWebLogins: false }));
    await expect.poll(() => sharedCookies(app)).toEqual([]);
    await expect(webView(window).getByTestId('web-private')).toBeVisible();
    await expectHeading(app, `${server.url}account`, 'Signed out');
    await goTo(window, `${server.url}login`);
    await expectHeading(app, `${server.url}login`, 'Signed in');
    await goTo(window, `${server.url}account`);
    await expectHeading(app, `${server.url}account`, 'Signed in');
    expect(await sharedCookies(app)).toEqual([]);
    await expect.poll(() => keptWebUrl(window, shellId)).toBe(`${server.url}account`);
    await app.close();
    ({ app, window } = await launch(dataDir, appEnv));
    await expectHeading(app, `${server.url}account`, 'Signed out');
    await expect(webView(window).getByTestId('web-private')).toBeVisible();
    expect(await sharedCookies(app)).toEqual([]);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
    await server.close();
  }
});

test("a local address in a shell's output opens in a web tab of its window on a ⌘-click", async () => {
  const server = await serveWebPages();
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await newShellInZone(window);
    const terminal = sessionWindow(window).getByTestId('session-terminal');
    await terminal.click();
    // The address alone on a line of output, as a dev server prints it.
    await window.keyboard.type(`printf '%s\\n' ${server.url}`);
    await window.keyboard.press('Enter');
    const line = terminal.locator('.xterm-rows > div').filter({ hasText: /^http:/ });
    await expect(line).toHaveCount(1);
    const box = (await line.boundingBox())!;
    const onLink = { x: box.x + 30, y: box.y + box.height / 2 };

    // A plain click is the terminal's.
    await window.mouse.move(onLink.x, onLink.y);
    await window.mouse.click(onLink.x, onLink.y);
    await expect(tabs(window)).toHaveCount(1);

    // A ⌘-click opens it in a web tab, beside the shell.
    const command = process.platform === 'darwin' ? 'Meta' : 'Control';
    await clickHolding(window, onLink, command);
    const host = new URL(server.url).host;
    await expect(tabNamed(window, host)).toHaveAttribute('data-active', 'true');
    const page = await webPage(app, server.url);
    await expect(page.locator('h1')).toHaveText('Dev home');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
    await server.close();
  }
});

test("an https address in a shell's output, wrapped over rows, opens in the OS browser on a ⌘⇧-click on any of its rows, and a local one does not", async () => {
  const server = await serveWebPages();
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await stubBrowser(app);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await newShellInZone(window);
    const terminal = sessionWindow(window).getByTestId('session-terminal');
    await terminal.click();
    // Longer than a row of the terminal, so the terminal wraps it.
    const url = `https://example.com/${'a'.repeat(400)}`;
    await window.keyboard.type(`printf '%s\\n' ${url} ${server.url}`);
    await window.keyboard.press('Enter');
    const first = terminal.locator('.xterm-rows > div').filter({ hasText: /^https:/ });
    await expect(first).toHaveCount(1);
    const second = first.locator('xpath=following-sibling::div[1]');
    const secondBox = (await second.boundingBox())!;
    const onSecondRow = { x: secondBox.x + 30, y: secondBox.y + secondBox.height / 2 };
    const command = process.platform === 'darwin' ? 'Meta' : 'Control';
    const click = async (at: { x: number; y: number }, ...keys: string[]) => {
      await window.mouse.move(at.x, at.y);
      await clickHolding(window, at, ...keys);
    };

    // A plain click is the terminal's. (A ⌘-click would open a web tab on the page, which this test keeps off the network.)
    await click(onSecondRow);
    expect(await opened(app)).toEqual([]);

    // ⌘⇧-click on the wrapped second row opens the whole address.
    await click(onSecondRow, command, 'Shift');
    await expect.poll(() => opened(app)).toEqual([url]);
    await expect(tabs(window)).toHaveCount(1);

    // ⌘⇧-click on a local address opens nothing: the browser is only for https.
    const local = terminal.locator('.xterm-rows > div').filter({ hasText: new RegExp('^' + server.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) });
    await expect(local).toHaveCount(1);
    const localBox = (await local.boundingBox())!;
    const onLocal = { x: localBox.x + 30, y: localBox.y + localBox.height / 2 };
    // The hover says the address is found and offers a web tab only: no browser for it.
    await window.mouse.move(onLocal.x, onLocal.y);
    await expect.poll(() => linkHintIn(terminal)).toMatch(/to open in a web tab$/);
    await click(onLocal, command, 'Shift');
    await expect(tabs(window)).toHaveCount(1);
    expect(await opened(app)).toEqual([url]);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
    await server.close();
  }
});

/** What Claude Code writes for links (BEL-terminated, a span per row, the label coloured): see fixtures/claude/README.md. */
const CLAUDE_OSC8 = fileURLToPath(new URL('../../../fixtures/claude/osc8/links.bin', import.meta.url));

test("OSC 8 hyperlinks as Claude Code writes them open whole in the OS browser on a ⌘⇧-click on any row, and say where they go on hover; one the terminal may not open says so", async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await stubBrowser(app);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await newShellInZone(window);
    const terminal = sessionWindow(window).getByTestId('session-terminal');
    await terminal.click();
    await window.keyboard.type(`cat '${CLAUDE_OSC8}'`);
    await window.keyboard.press('Enter');
    const row = (text: RegExp) => terminal.locator('.xterm-rows > div').filter({ hasText: text });
    // An address with brackets and an apostrophe in it, hard-wrapped by Claude over two rows; one the terminal may not
    // open (http, and not on this machine); one ending in a full stop.
    const first = row(/^https:\/\/github\.com\/acme\/widget/);
    const second = row(/^s\/issues\?q=label/);
    const refused = row(/^docs/);
    const dotted = row(/^dotted/);
    for (const locator of [first, second, refused, dotted]) await expect(locator).toHaveCount(1);
    const target = "https://github.com/acme/widgets/issues?q=label:[bug]+it's+open";
    // What is opened is the parsed address (an apostrophe in a query is percent-encoded); the hover shows that same parsed address, not the target as written.
    const wrapped = new URL(target).href;
    const command = process.platform === 'darwin' ? 'Meta' : 'Control';
    const hover = async (locator: typeof first) => {
      const box = (await locator.boundingBox())!;
      await window.mouse.move(box.x + 30, box.y + box.height / 2);
      return { x: box.x + 30, y: box.y + box.height / 2 };
    };
    const clickIn = async (locator: typeof first) => {
      const at = await hover(locator);
      await clickHolding(window, at, command, 'Shift');
    };

    // The second row holds no address of its own: the link there is the sequence's, and the hover says where it goes (the parsed address).
    await hover(second);
    await expect.poll(() => linkHintIn(terminal)).toMatch(new RegExp(`^${wrapped.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} — .*for the browser`));
    await clickIn(second);
    await expect.poll(() => opened(app)).toEqual([wrapped]);
    // On the first row the sequence's address wins over the text's own, which is cut short.
    await clickIn(first);
    await expect.poll(() => opened(app)).toEqual([wrapped, wrapped]);

    // A labelled link to an address the terminal may not open shows its target and says it can't be opened, and opens
    // nothing: the click after it, which does open, finds the browser asked for that alone.
    await hover(refused);
    await expect.poll(() => linkHintIn(terminal)).toBe("http://example.com/docs — can't be opened from here: only https, or http on this machine");
    await clickIn(refused);
    await clickIn(dotted);
    await expect.poll(() => opened(app)).toEqual([wrapped, wrapped, 'https://example.com/a.']);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('links still open after the window is closed and opened again', async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await stubBrowser(app);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await newShellInZone(window);
    const terminal = sessionWindow(window).getByTestId('session-terminal');
    await terminal.click();
    await window.keyboard.type(`cat '${CLAUDE_OSC8}'`);
    await window.keyboard.press('Enter');
    // Text that holds no address of its own: only the link behind it says where it goes.
    const second = terminal.locator('.xterm-rows > div').filter({ hasText: /^s\/issues\?q=label/ });
    await expect(second).toHaveCount(1);

    await sessionWindow(window).getByRole('button', { name: 'Back to its tile' }).click();
    await expect(sessionWindow(window)).toHaveCount(0);
    await window.getByTestId('shell-tile').dblclick();
    await expect(second).toHaveCount(1);

    const box = (await second.boundingBox())!;
    await window.mouse.move(box.x + 30, box.y + box.height / 2);
    await commandShiftPress(window);
    await expect.poll(() => opened(app)).toEqual([new URL("https://github.com/acme/widgets/issues?q=label:[bug]+it's+open").href]);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a link a full-screen program draws under the pointer opens on the first ⌘⇧-click, and one drawn over another opens as itself', async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await stubBrowser(app);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await newShellInZone(window);
    const terminal = sessionWindow(window).getByTestId('session-terminal');
    await terminal.click();
    // As Claude Code's full-screen view: the alternate screen, every mouse move reported, rows drawn again in place.
    // Each Enter draws the next.
    const draw = (name: string) => `read _; printf '\\033[5;1H\\033[2K\\033]8;;https://example.com/${name}\\007the ${name} link\\033]8;;\\007'`;
    const program = join(repo, 'full-screen.sh');
    writeFileSync(program, ['stty -echo', "printf '\\033[?1049h\\033[?1003h\\033[?1006h\\033[H\\033[2Jready'", draw('first'), draw('second'), 'read _'].join('\n'));
    await window.keyboard.type(`sh '${program}'`);
    await window.keyboard.press('Enter');
    const rows = terminal.locator('.xterm-rows > div');
    await expect(rows.first()).toHaveText(/^ready/);

    const box = (await rows.nth(4).boundingBox())!;
    const y = box.y + box.height / 2;
    await window.mouse.move(box.x + 20, y);
    await window.mouse.move(box.x + 30, y);
    await window.keyboard.press('Enter');
    await expect(rows.nth(4)).toHaveText(/^the\sfirst\slink/);
    // The pointer hasn't moved since.
    await commandShiftPress(window);
    await expect.poll(() => opened(app)).toEqual(['https://example.com/first']);

    // Drawn again with the pointer further along the row, off the link.
    await window.mouse.move(box.x + 300, y);
    await window.keyboard.press('Enter');
    await expect(rows.nth(4)).toHaveText(/^the\ssecond\slink/);
    await window.mouse.move(box.x + 30, y);
    await commandShiftPress(window);
    await expect.poll(() => opened(app)).toEqual(['https://example.com/first', 'https://example.com/second']);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a link opens on a ⌘-click though the full-screen program it is in blanks its row on the press', async () => {
  const server = await serveWebPages();
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await newShellInZone(window);
    const terminal = sessionWindow(window).getByTestId('session-terminal');
    await terminal.click();
    // It has the mouse, and hears the press: a report has no ⌘ in it, and adds 16 for Ctrl. With ⇧ too, the terminal
    // would keep the press to itself.
    const program = join(repo, 'full-screen.mjs');
    writeFileSync(
      program,
      [
        'process.stdin.setRawMode(true);',
        `process.stdout.write('\\x1b[?1049h\\x1b[?1003h\\x1b[?1006h\\x1b[2J\\x1b[5;1H\\x1b]8;;${server.url}\\x07the page\\x1b]8;;\\x07');`,
        "process.stdin.on('data', (data) => /\\x1b\\[<(0|16);\\d+;\\d+M/.test(String(data)) && process.stdout.write('\\x1b[5;1H\\x1b[2K'));",
      ].join('\n'),
    );
    await window.keyboard.type(`'${process.execPath}' '${program}'`);
    await window.keyboard.press('Enter');
    const row = terminal.locator('.xterm-rows > div').nth(4);
    await expect(row).toHaveText(/^the\spage/);

    const box = (await row.boundingBox())!;
    await window.mouse.move(box.x + 30, box.y + box.height / 2);
    const command = process.platform === 'darwin' ? 'Meta' : 'Control';
    await window.keyboard.down(command);
    await window.mouse.down();
    await expect(row).not.toHaveText(/page/);
    await window.mouse.up();
    await window.keyboard.up(command);
    await expect(tabNamed(window, new URL(server.url).host)).toHaveAttribute('data-active', 'true');
    await expect((await webPage(app, server.url)).locator('h1')).toHaveText('Dev home');
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
    await server.close();
  }
});

test('⌘F in a web tab finds in its page: a count, ↵ and ⇧↵ to step, esc to close', async () => {
  const server = await serveWebPages();
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await newShellInZone(window);
    await openWebTab(app, window, 'Web page…', server.url, 'Dev home');

    await expect(window.getByTestId('find-bar')).toHaveCount(0);
    // ⌘F with the page holding the keyboard, sent as the OS sends a key press (Playwright's reach the page through
    // devtools, which the app never hears): the page hands it to the window, and the field takes the keyboard.
    await pressInPage(app, 'F', { focus: true });
    const field = window.getByTestId('find-field');
    await expect(field).toBeVisible();
    await expect(field).toBeFocused();
    await field.fill('e');
    const count = window.getByTestId('find-count');
    await expect(count).toHaveText(/^1 of [2-9]\d*$/);
    await field.press('Enter');
    await expect(count).toHaveText(/^2 of /);
    await field.press('Shift+Enter');
    await expect(count).toHaveText(/^1 of /);
    await field.fill('zzzz');
    await expect(count).toHaveText('No matches');
    await field.press('Escape');
    await expect(window.getByTestId('find-bar')).toHaveCount(0);
  } finally {
    await app.close();
    await server.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an address typed while a slow page loads is kept as the page finishes and as the row lets go of the keyboard, and Enter goes there; one typed and left goes as Back takes the page elsewhere', async () => {
  const server = await serveWebPages();
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await newShellInZone(window);
    await openWebTab(app, window, 'Web page…', server.url, 'Dev home');

    // Sent to a page that takes a second and a half to answer, then another address typed in the row while it loads.
    const address = webView(window).getByTestId('web-address');
    await address.fill(`${server.url}slow`);
    await address.press('Enter');
    await expect(webView(window)).toHaveAttribute('aria-busy', 'true');
    await address.fill(`${server.url}ne`);
    await expectHeading(app, `${server.url}slow`, 'Slow page');
    await expect(webView(window)).toHaveAttribute('aria-busy', 'false');
    await expect(address).toBeFocused();
    await expect(address).toHaveValue(`${server.url}ne`);

    // The row letting go of the keyboard keeps what was typed in it, and typing goes on where it was.
    await address.evaluate((row) => (row as HTMLInputElement).blur());
    await expect(address).not.toBeFocused();
    await expect(address).toHaveValue(`${server.url}ne`);
    await address.focus();
    await window.keyboard.type('xt');
    await window.keyboard.press('Enter');
    await expectHeading(app, `${server.url}next`, 'Next page');

    // Typed and left, an address goes as Back takes the page elsewhere: the row says where the page is.
    await address.fill(`${server.url}typed-and-left`);
    await webView(window).getByRole('button', { name: 'Back' }).click();
    await expectHeading(app, `${server.url}slow`, 'Slow page');
    await expect(address).toHaveValue(`${server.url}slow`);
  } finally {
    await app.close();
    await server.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("⌘J in a web tab moves the keyboard from its page to its window's header, where Esc minimises the window", async () => {
  const server = await serveWebPages();
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await newShellInZone(window);
    await openWebTab(app, window, 'Web page…', server.url, 'Dev home');

    // Sent as the OS sends it, with the page holding the keyboard: the page hands it to the window.
    await pressInPage(app, 'J', { focus: true });
    await expect(sessionWindow(window).locator('.session-window-head')).toBeFocused();
    await window.keyboard.press('Escape');
    await expect(sessionWindow(window)).toBeHidden();
    await expect(window.getByTestId('dock-item')).toHaveCount(1);
  } finally {
    await app.close();
    await server.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a plain click on a claude.ai link opens the OS browser once, though it trembles, and the full-screen program it is in hears only the clicks that open nothing', async () => {
  const { dir, repo, env } = scratch('output');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, ...SHELL_ENV });
  try {
    await stubBrowser(app);
    await pickFolderNext(app, repo);
    await browseForZone(window);
    await newShellInZone(window);
    const terminal = sessionWindow(window).getByTestId('session-terminal');
    await terminal.click();
    // In ordinary output the terminal has the mouse, and selects a character as the pointer crosses the middle of its
    // cell, here within a click. That click opens the link, and so does the next.
    writeFileSync(join(repo, 'link.txt'), '\x1b]8;;https://claude.ai/public/artifacts/0\x07artifact-link\x1b]8;;\x07\n');
    await window.keyboard.type(`cat '${join(repo, 'link.txt')}'`);
    await window.keyboard.press('Enter');
    const link = terminal.locator('.xterm-rows > div').filter({ hasText: /^artifact-link/ }).locator('span').first();
    await expect(link).toHaveText('artifact-link');
    const word = (await link.boundingBox())!;
    const middle = { x: word.x + (3.5 * word.width) / 'artifact-link'.length, y: word.y + word.height / 2 };
    const selected = terminal.locator('.xterm-selection > div');
    await window.mouse.move(middle.x - 1, middle.y);
    await window.mouse.down();
    await window.mouse.move(middle.x + 1, middle.y);
    await expect(selected).not.toHaveCount(0);
    await window.mouse.up();
    await expect.poll(() => opened(app)).toEqual(['https://claude.ai/public/artifacts/0']);
    await expect(selected).toHaveCount(0);
    await window.mouse.click(middle.x, middle.y);
    const before = ['https://claude.ai/public/artifacts/0', 'https://claude.ai/public/artifacts/0'];
    await expect.poll(() => opened(app)).toEqual(before);

    // This program has the mouse, and writes on row 9 how many presses and releases it has heard. No page is loaded:
    // only the browser, which is stubbed, is asked for any address.
    const program = join(repo, 'full-screen.mjs');
    writeFileSync(
      program,
      [
        'process.stdin.setRawMode(true);',
        'let [presses, releases] = [0, 0];',
        "const link = (row, url, text) => `\\x1b[${row};1H\\x1b]8;;${url}\\x07${text}\\x1b]8;;\\x07`;",
        "const count = () => process.stdout.write(`\\x1b[9;1H\\x1b[2Kheard ${presses} and ${releases}.`);",
        "process.stdout.write('\\x1b[?1049h\\x1b[?1003h\\x1b[?1006h\\x1b[2J' + link(5, 'https://claude.ai/public/artifacts/1', 'the artifact link') + link(7, 'https://example.com/', 'the other link'));",
        'count();',
        "process.stdin.on('data', (data) => {",
        "  for (const [, end] of String(data).matchAll(/\\x1b\\[<0;\\d+;\\d+([Mm])/g)) end === 'M' ? presses++ : releases++;",
        '  count();',
        '});',
      ].join('\n'),
    );
    await window.keyboard.type(`'${process.execPath}' '${program}'`);
    await window.keyboard.press('Enter');
    const rows = terminal.locator('.xterm-rows > div');
    const heard = (presses: number, releases: number) => expect(rows.nth(8)).toHaveText(new RegExp(`^heard\\s${presses}\\sand\\s${releases}\\.`));
    await heard(0, 0);
    const at = async (row: number) => {
      const box = (await rows.nth(row).boundingBox())!;
      return { x: box.x + 30, y: box.y + box.height / 2 };
    };
    const claude = await at(4);
    const other = await at(6);

    await window.mouse.move(claude.x, claude.y);
    await expect.poll(() => linkHintIn(terminal)).toMatch(/^https:\/\/claude\.ai\/public\/artifacts\/1 — click to open in the browser, .+ for a web tab$/);
    await window.mouse.dblclick(claude.x, claude.y);
    await expect.poll(() => opened(app)).toEqual([...before, 'https://claude.ai/public/artifacts/1']);

    // A drag along the link, then a plain click on another link: the program hears both whole, and neither opens.
    await window.mouse.down();
    await window.mouse.move(claude.x + 40, claude.y, { steps: 4 });
    await window.mouse.up();
    await heard(1, 1);
    await window.mouse.click(other.x, other.y);
    await heard(2, 2);
    expect(await opened(app)).toEqual([...before, 'https://claude.ai/public/artifacts/1']);
    await expect(tabs(window)).toHaveCount(1);
  } finally {
    await app.close();
    await removeDataDir(dataDir);
    rmSync(dir, { recursive: true, force: true });
  }
});

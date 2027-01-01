// A whiteboard exported from its own menu: the hidden window that draws it, main's check, and each kind of file. What
// is on the sheet here is what an agent could write to get at a file, the network or a script.
import { expect, type ElectronApplication } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { daemonPaths } from '@agent-board/daemon/paths';
import { runBoardCommand } from '../../../packages/daemon/src/board-cli.ts';
import { BOARD_SOCKET_ENV, BOARD_TOKEN_ENV } from '../../../packages/daemon/src/board-env.ts';
import { launch } from './agent-helpers.ts';
import { tokenOf, withDaemon } from './board-helpers.ts';
import { addRepoZone, startAgent } from './huddle-helpers.ts';
import { removeDataDir, tempDataDir, test } from './launch.ts';
import { scratch } from './scratch.ts';

/** Makes the next save dialogs answer `path`, or be called off, and keeps what they were asked. */
const saveTo = (app: ElectronApplication, path: string | undefined) =>
  app.evaluate(({ dialog }, picked) => {
    dialog.showSaveDialog = (async () => ({ canceled: picked === undefined, filePath: picked ?? '' })) as unknown as typeof dialog.showSaveDialog;
  }, path);

/** The share of each of `areas` of the PNG at `path` that isn't the colour of its pixel at `ground`, and the colours at `at`. In px of the picture. */
const looksOf = (app: ElectronApplication, path: string, ask: { ground: [number, number]; areas: [number, number, number, number][]; at: [number, number][] }) =>
  app.evaluate(
    ({ nativeImage }, { path: file, ground, areas, at }) => {
      const image = nativeImage.createFromPath(file);
      const { width, height } = image.getSize();
      const pixels = image.toBitmap();
      // Blue, green, red, then how solid.
      const colour = (x: number, y: number) => [2, 1, 0, 3].map((part) => pixels[(y * width + x) * 4 + part]!);
      const paper = colour(...ground);
      const differs = (x: number, y: number) => colour(x, y).some((part, index) => Math.abs(part - paper[index]!) > 8);
      const inked = areas.map(([left, top, wide, high]) => {
        let count = 0;
        for (let y = top; y < top + high; y += 1) for (let x = left; x < left + wide; x += 1) if (differs(x, y)) count += 1;
        return count / (wide * high);
      });
      return { width, height, inked, colours: at.map(([x, y]) => colour(x, y)) };
    },
    { path, ...ask },
  );

/** The words of the PDF at `path` as macOS reads them, for Preview's copy and search. */
const wordsOf = (path: string) =>
  execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', "ObjC.import('PDFKit'); function run([path]) { return ObjC.unwrap($.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(path)).string); }", path], { encoding: 'utf8' });

const SCRIPT = '<script>fetch("https://a.example")</script><img src=x onerror=alert(1)>';

test('a whiteboard is saved as an SVG, a PNG, a PDF and its source from its pop-up, whole, by section and by what is picked, with nothing in it that runs or loads', async () => {
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, {});
  const out = test.info().outputPath();
  try {
    await window.evaluate(async (script) => {
      const { whiteboards } = globalThis.window.agentBoard;
      const made = await whiteboards.create({ title: 'Checkout: how/why', place: { zoneId: null, x: 200, y: 200 } });
      const canvas = Object.assign(document.createElement('canvas'), { width: 40, height: 30 });
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#1098ad';
      context.fillRect(0, 0, 40, 30);
      const png = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), 'image/png'));
      const image = await globalThis.window.agentBoard.items.importImage(await png.arrayBuffer());
      await whiteboards.change(made.id, [
        { op: 'add', kind: 'section', x: 0, y: 0, width: 1200, height: 640, data: { title: 'Today' } },
        { op: 'add', kind: 'shape', as: 'shop', x: 40, y: 80, width: 200, height: 100, data: { shape: 'rectangle', text: 'Shop' } },
        { op: 'add', kind: 'shape', as: 'ledger', x: 420, y: 70, width: 160, height: 120, data: { shape: 'database', text: 'Ledger' } },
        { op: 'add', kind: 'connector', data: { from: { id: 'shop' }, to: { id: 'ledger' }, label: 'charge' } },
        { op: 'add', kind: 'sticky', x: 660, y: 70, width: 200, height: 160, rotation: -8, data: { text: `Charged twice? ${script}` } },
        { op: 'add', kind: 'text', x: 40, y: 220, width: 300, height: 60, data: { text: 'How an order\nis paid for' } },
        { op: 'add', kind: 'pen', x: 660, y: 260, width: 200, height: 20, data: { points: [[0, 10], [40, 2], [80, 14], [120, 4], [160, 16], [200, 6]], color: null, thickness: 3 } },
        { op: 'add', kind: 'image', x: 920, y: 70, width: 200, height: 150, data: { sha256: image.sha256, ext: image.ext } },
        { op: 'add', kind: 'markdown', x: 40, y: 320, width: 340, height: 290, data: { source: `## Why once\n\n- **Total** in \`cart\`\n- [the docs](https://example.com)\n\n1. first\n2. second\n\n- [x] done\n- [ ] not yet\n\n| Kind | Kept |\n| --- | --- |\n| card | yes |\n\n${script}` } },
        { op: 'add', kind: 'code', x: 420, y: 320, width: 360, height: 160, data: { source: 'export const charge = (order) =>\n\tpay(order.total); // once', language: 'ts', path: 'src/pay.ts', startLine: 9 } },
        { op: 'add', kind: 'mermaid', x: 820, y: 320, width: 340, height: 280, data: { source: 'sequenceDiagram\n  Shop->>Ledger: charge' } },
        { op: 'add', kind: 'section', x: 1400, y: 0, width: 500, height: 300, data: { title: 'Later' } },
        { op: 'add', kind: 'mermaid', x: 1440, y: 60, width: 340, height: 200, data: { source: 'flowchart LR\n  a[Refund] --> b[Settle]' } },
        { op: 'add', kind: 'sticky', x: 2200, y: 0, width: 160, height: 120, data: { text: 'In no section\n\nשלום עולם, once' } },
      ]);
    }, SCRIPT);
    const frame = window.getByTestId('whiteboard-frame');
    await expect(frame).toHaveCount(1);
    await frame.dblclick();
    const popup = window.getByTestId('whiteboard-full');
    await expect(popup.getByTestId('whiteboard-sheet')).toHaveAttribute('data-state', 'open');
    const menu = window.getByRole('menu');
    const toast = window.locator('.ui-toast');
    // The keys pick a section, and the menu stays open. Both are pressed while the page is busy, so they come one right
    // after the other: Space is for the row the arrow went to, not the one it left.
    await popup.getByRole('button', { name: 'Export' }).press('Enter');
    await expect(menu.getByRole('menuitemradio', { name: 'Whole whiteboard' })).toBeFocused();
    await window.evaluate(() => void setTimeout(() => {
      const until = performance.now() + 150;
      while (performance.now() < until);
    }));
    await Promise.all([window.keyboard.press('ArrowDown'), window.keyboard.press('Space')]);
    await expect(menu.getByRole('menuitemradio', { name: 'Section: Today' })).toBeFocused();
    await expect(menu.getByRole('menuitemradio', { name: 'Section: Today' })).toHaveAttribute('aria-checked', 'true');
    await menu.getByRole('menuitemradio', { name: 'Whole whiteboard' }).click();
    await window.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    /** Picks `format` for `scope` from the pop-up's menu. */
    const exportAs = async (format: RegExp, scope?: string) => {
      await popup.getByRole('button', { name: 'Export' }).click();
      if (scope !== undefined) {
        await menu.getByRole('menuitemradio', { name: scope }).click();
        await expect(menu.getByRole('menuitemradio', { name: scope })).toHaveAttribute('aria-checked', 'true');
      }
      await menu.getByRole('menuitem', { name: format }).click();
      await expect(menu).toBeHidden();
    };

    // Called off: nothing is drawn or said.
    await saveTo(app, undefined);
    await exportAs(/^SVG/);
    await expect(toast).toHaveCount(0);

    await saveTo(app, join(out, 'whole.svg'));
    await exportAs(/^SVG/);
    await expect(toast).toContainText('Saved whole.svg.', { timeout: 60_000 });
    const svg = readFileSync(join(out, 'whole.svg'), 'utf8');
    // Read as a browser would: the words an agent wrote are words, and no element or attribute runs or loads anything.
    const read = await window.evaluate((text) => {
      // A diagram is a picture of its own in it, which is held to the same.
      const inIt = (svg: string): Document[] => {
        const drawn = new DOMParser().parseFromString(svg, 'image/svg+xml');
        const pictures = [...drawn.querySelectorAll('image')].flatMap((image) => /^data:image\/svg\+xml;base64,(.*)$/.exec(image.getAttribute('href') ?? '')?.[1] ?? []);
        return [drawn, ...pictures.flatMap((picture) => inIt(new TextDecoder().decode(Uint8Array.from(atob(picture), (byte) => byte.charCodeAt(0)))))];
      };
      const documents = inIt(text);
      const all = documents.flatMap((drawn) => [...drawn.querySelectorAll('*')]);
      const attributes = all.flatMap((element) => [...element.attributes]);
      const looks = [...attributes.map(({ value }) => value), ...all.filter(({ localName }) => localName === 'style').map((sheet) => sheet.textContent)];
      return {
        diagrams: documents.length - 1,
        words: documents.map((drawn) => drawn.documentElement.textContent).join(' '),
        elsewhere: all.filter(({ namespaceURI }) => namespaceURI !== 'http://www.w3.org/2000/svg').map(({ localName }) => localName),
        runs: all.filter(({ localName }) => /^(?:script|foreignObject|a|iframe|animate.*|set|parsererror)$/i.test(localName)).map(({ localName }) => localName),
        handlers: attributes.filter(({ localName }) => /^on/i.test(localName)).map(({ localName }) => localName),
        links: attributes.filter(({ localName }) => /^(?:href|src)$/i.test(localName)).map(({ value }) => value.slice(0, 30)).filter((to) => !/^(?:#|data:image\/(?:png|svg\+xml);base64,)/.test(to)),
        loads: looks.flatMap((css) => css.match(/@import|url\((?!["']?(?:#|data:font\/woff2)).{0,30}/g) ?? []),
      };
    }, svg);
    expect(read).toMatchObject({ diagrams: 2, elsewhere: [], runs: [], handlers: [], links: [], loads: [] });
    expect(read.words).toContain('<script>');
    expect(read.words).toContain('onerror=alert(1)');
    for (const words of ['Shop', 'Ledger', 'charge', 'Today', 'Later', 'In no section', 'How an order', 'is paid for', 'src/pay.ts', 'Refund', 'שלום עולם']) expect(read.words).toContain(words);
    expect(svg).toContain('rotate(-8 ');
    expect(svg).toContain('data:image/png;base64,');
    expect(svg).toContain('font-family:"Caveat"');

    await saveTo(app, join(out, 'whole.png'));
    await exportAs(/^PNG/);
    await expect(toast).toContainText('Saved whole.png.', { timeout: 60_000 });
    expect(readFileSync(join(out, 'whole.png')).subarray(1, 4).toString()).toBe('PNG');
    await saveTo(app, join(out, 'today.png'));
    await exportAs(/^PNG/, 'Section: Today');
    await expect(toast).toContainText('Saved today.png.', { timeout: 60_000 });
    // The section with its margin, at twice its size.
    const today = readFileSync(join(out, 'today.png'));
    expect([today.readUInt32BE(16), today.readUInt32BE(20)]).toEqual([2 * (1200 + 64), 2 * (640 + 64)]);
    // Each thing is painted where it is on the sheet, and nothing where there is nothing. A px of the sheet is two here, past the margin.
    const px = (at: number) => 2 * (at + 32);
    const area = (x: number, y: number, width: number, height: number): [number, number, number, number] => [px(x), px(y), 2 * width, 2 * height];
    const looks = {
      ground: [px(600), px(235)] as [number, number],
      areas: [area(40, 80, 200, 100), area(420, 70, 160, 120), area(260, 100, 140, 60), area(660, 70, 200, 160), area(40, 220, 300, 60), area(660, 260, 200, 20), area(40, 320, 340, 290), area(420, 320, 360, 160), area(820, 320, 340, 280), area(590, 230, 40, 12)],
      // The middle of the image, and the margin's corner.
      at: [[px(1020), px(145)], [4, 4]] as [number, number][],
    };
    const isToday = async (path: string) => {
      const { width, height, inked, colours } = await looksOf(app, path, looks);
      expect([width, height]).toEqual([2 * (1200 + 64), 2 * (640 + 64)]);
      expect(inked.pop()).toBe(0);
      for (const [index, share] of inked.entries()) expect(share, `thing ${index} of the section`).toBeGreaterThan(0.005);
      const [image, margin] = colours;
      for (const [index, part] of [0x10, 0x98, 0xad, 255].entries()) expect(Math.abs(image![index]! - part)).toBeLessThan(6);
      for (const part of margin!) expect(part).toBeGreaterThan(225);
      // A card's border and header are drawn whether or not what it holds is: under its header, over its own ground.
      for (const [card, x, y, wide, high] of [['Markdown', 40, 320, 340, 290], ['code', 420, 320, 360, 160], ['diagram', 820, 320, 340, 280]] as const) {
        const { inked: inside } = await looksOf(app, path, { ground: [px(x + 6), px(y + 46)], areas: [area(x + 8, y + 46, wide - 16, high - 54)], at: [] });
        expect(inside[0], `inside the ${card} card`).toBeGreaterThan(0.005);
      }
    };
    await isToday(join(out, 'today.png'));

    // Copied: what is put on the clipboard is caught, as the real one is the user's.
    await app.evaluate(({ clipboard }) => {
      const kept = globalThis as unknown as { copied?: Promise<string> };
      clipboard.write = async ([item]: Electron.ClipboardItem[]) => {
        kept.copied = item!.getType('image/png').then(async (blob) => Buffer.from(await blob.arrayBuffer()).toString('base64'));
        await kept.copied;
      };
    });
    await exportAs(/^Copy as image/, 'Section: Today');
    await expect(toast).toContainText('Copied as an image.', { timeout: 60_000 });
    writeFileSync(join(out, 'copied.png'), Buffer.from((await app.evaluate(() => (globalThis as unknown as { copied?: Promise<string> }).copied))!, 'base64'));
    await isToday(join(out, 'copied.png'));

    await saveTo(app, join(out, 'plan.pdf'));
    // A page for each section, and one for what is in neither.
    await exportAs(/^PDF, a page per section/, 'Whole whiteboard');
    await expect(toast).toContainText('Saved plan.pdf.', { timeout: 60_000 });
    const pdf = readFileSync(join(out, 'plan.pdf'), 'latin1');
    const pages = [...pdf.matchAll(/\/Type ?\/Page\b[^]*?\/Contents/g)].map(([page]) => page);
    expect(pages).toHaveLength(3);
    // Each has text on it in a font that is in the file, and is as big as its section with its margin, in points.
    for (const page of pages) expect(page).toMatch(/\/Font ?<</);
    expect(pdf).toContain('/FontFile2');
    expect(pdf).toMatch(/\/Subtype ?\/Image/);
    // The handwriting and the code swap or join letters into signs of their own: each is still read as its letters.
    if (process.platform === 'darwin') {
      const words = wordsOf(join(out, 'plan.pdf'));
      for (const line of ['Charged twice?', 'In no section', 'export const charge = (order) =>', 'pay(order.total); // once']) expect(words).toContain(line);
    }
    const sides = pages.map((page) => /\/MediaBox ?\[0 0 ([\d.]+) ([\d.]+)\]/.exec(page)!.slice(1).map(Number));
    for (const [index, side] of [(1200 + 64) * 0.75, (640 + 64) * 0.75].entries()) expect(Math.abs(sides[0]![index]! - side)).toBeLessThan(1);

    // Two diagrams are a folder of two files.
    await saveTo(app, join(out, 'diagrams'));
    await exportAs(/^Mermaid sources/);
    await expect(toast).toContainText('Saved diagrams.');
    expect(readdirSync(join(out, 'diagrams')).sort()).toEqual(['Diagram 2.mmd', 'Diagram.mmd']);
    expect(readFileSync(join(out, 'diagrams', 'Diagram.mmd'), 'utf8')).toBe('sequenceDiagram\n  Shop->>Ledger: charge');

    // What is picked, from a right-click on it, with the keys.
    const sheet = popup.getByTestId('whiteboard-sheet');
    const shop = sheet.locator('.react-flow__node', { hasText: 'Shop' }).first();
    await shop.click();
    // A right-click on something else has no menu.
    await sheet.locator('.react-flow__node', { hasText: 'Ledger' }).first().click({ button: 'right' });
    await expect(menu).toHaveCount(0);
    await shop.click({ button: 'right' });
    await expect(menu.getByRole('menuitemradio', { name: 'Selection (1)' })).toHaveAttribute('aria-checked', 'true');
    await saveTo(app, join(out, 'shop.svg'));
    await menu.getByRole('menuitem', { name: /^SVG/ }).press('Enter');
    await expect(toast).toContainText('Saved shop.svg.', { timeout: 60_000 });
    const picked = readFileSync(join(out, 'shop.svg'), 'utf8');
    expect(picked).toContain('Shop');
    expect(picked).not.toContain('Ledger');
    // The hidden windows have gone.
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('an agent exports a whiteboard to a file in its worktree with its own command, and is shown one as a picture, with no window seen', async () => {
  const { repo, env } = scratch('orchestrate');
  const dataDir = tempDataDir();
  const { app, window } = await launch(dataDir, { ...env, FAKE_HARNESS_PRINT_IDENTITY: '1' });
  try {
    const zone = await addRepoZone(window, repo);
    const { sessionId, worktree } = await startAgent(window, { zoneId: zone.id, prompt: 'Draw the plan' });
    const token = await withDaemon(dataDir, (client) => tokenOf(client, sessionId));
    const id = await window.evaluate(async () => {
      const { whiteboards } = globalThis.window.agentBoard;
      const made = await whiteboards.create({ title: 'Plan', place: { zoneId: null, x: 1800, y: 200 } });
      await whiteboards.change(made.id, [
        { op: 'add', kind: 'section', x: 0, y: 0, width: 1200, height: 640, data: { title: 'Today' } },
        { op: 'add', kind: 'shape', x: 40, y: 80, width: 200, height: 100, data: { shape: 'rectangle', text: 'Shop' } },
        { op: 'add', kind: 'section', x: 1400, y: 0, width: 1200, height: 640, data: { title: 'Later' } },
        { op: 'add', kind: 'shape', x: 1440, y: 80, width: 200, height: 100, data: { shape: 'database', text: 'Ledger' } },
      ]);
      return made.id;
    });
    // Every window that is shown, or takes the focus, from here on.
    await app.evaluate(({ app: electron, BrowserWindow }) => {
      const seen: string[] = [];
      Object.assign(globalThis, { seenWindows: seen });
      electron.on('browser-window-created', (_event, made) => {
        if (made.isVisible()) seen.push('made visible');
        made.on('show', () => seen.push('shown'));
        made.on('focus', () => seen.push('focused'));
      });
      return BrowserWindow.getAllWindows().length;
    });
    const run = async (...args: string[]) => {
      let said = '';
      const say = (text: string) => void (said += text);
      const code = await runBoardCommand('whiteboard', ['export', 'Plan', ...args], { out: say, err: say, env: { [BOARD_SOCKET_ENV]: daemonPaths(dataDir).socket, [BOARD_TOKEN_ENV]: token } });
      return { code, said };
    };

    expect(await run('--out', join(worktree, 'today.svg'), '--section', 'Today')).toMatchObject({ code: 0, said: expect.stringContaining('today.svg') });
    const svg = readFileSync(join(worktree, 'today.svg'), 'utf8');
    expect(svg).toContain('Shop');
    expect(svg).not.toContain('Ledger');
    expect(await run('--out', join(worktree, 'plan.pdf'))).toMatchObject({ code: 0 });
    expect(readFileSync(join(worktree, 'plan.pdf'), 'latin1').match(/\/Type ?\/Page\b/g)).toHaveLength(2);
    // One page with no image on it, whose text is all there is to wait for before it is printed.
    expect(await run('--out', join(worktree, 'today.pdf'), '--section', 'Today')).toMatchObject({ code: 0 });
    if (process.platform === 'darwin') {
      expect(wordsOf(join(worktree, 'plan.pdf')).split(/\s+/).filter(Boolean)).toEqual(['Today', 'Shop', 'Later', 'Ledger']);
      expect(wordsOf(join(worktree, 'today.pdf')).split(/\s+/).filter(Boolean)).toEqual(['Today', 'Shop']);
    }
    expect(await run('--out', join(worktree, 'plan.png'))).toMatchObject({ code: 0 });
    expect((await looksOf(app, join(worktree, 'plan.png'), { ground: [4, 4], areas: [[0, 0, 600, 400]], at: [] })).inked[0]).toBeGreaterThan(0);

    // To look at: a PNG no wider than a model is shown.
    const look = await withDaemon(dataDir, (client) => client.call('board.exportWhiteboard', { token, id, format: 'look' }));
    const png = Buffer.from(look.data, 'base64');
    expect([png.subarray(1, 4).toString(), png.readUInt32BE(16)]).toEqual(['PNG', 1568]);
    expect(look.scale).toBeLessThan(1);

    expect(await run('--out', join(dataDir, 'plan.png'))).toMatchObject({ code: 1, said: expect.stringContaining('worktree') });
    expect(readdirSync(dataDir)).not.toContain('plan.png');
    expect(await app.evaluate(({ BrowserWindow }) => [(globalThis as unknown as { seenWindows: string[] }).seenWindows, BrowserWindow.getAllWindows().length])).toEqual([[], 1]);
    await expect(window.locator('.ui-toast')).toHaveCount(0);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('the page a PDF is painted in runs no script, loads nothing, goes nowhere and has no network, whatever is on it', async () => {
  const dataDir = tempDataDir();
  const asked: string[] = [];
  const server = createServer(({ url }, response) => {
    asked.push(url ?? '');
    response.end('here');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { app, window } = await launch(dataDir, {});
  try {
    // Each PDF's page is tried just before it is printed, as if the check of the drawing had let all of this by.
    await app.evaluate(({ app: electron }, at) => {
      electron.on('browser-window-created', (_event, { webContents }) => {
        const print = webContents.printToPDF.bind(webContents);
        webContents.printToPDF = async (options) => {
          const page = await webContents.executeJavaScript(`new Promise((resolve) => {
            const stopped = new Set();
            const tried = new DOMParser().parseFromString('<div><img src="${at}/image" onerror="globalThis.ran = true"><iframe src="${at}/frame"></iframe><form action="${at}/form"></form></div>', 'text/html').querySelector('div');
            const done = () => { tried.remove(); resolve({ stopped: [...stopped].sort(), ran: globalThis.ran === true, opened: window.open('${at}/window') !== null }); };
            document.addEventListener('securitypolicyviolation', ({ effectiveDirective }) => { if (stopped.add(effectiveDirective).size === 6) setTimeout(done, 50); });
            setTimeout(done, 5000);
            document.body.append(tried);
            // Once in the page: in the parser's own document a script is never tried.
            tried.append(Object.assign(document.createElement('script'), { textContent: 'globalThis.ran = true' }));
            tried.querySelector('form').submit();
            fetch('${at}/fetch').catch(() => {});
          })`);
          // Heard after the painter's own guard, which has said no by then.
          const refused = new Promise((resolve) => {
            webContents.once('will-frame-navigate', (event) => resolve(event.defaultPrevented));
            setTimeout(() => resolve('not asked'), 5000);
          });
          await webContents.executeJavaScript(`location.href = '${at}/page'; 0`);
          const network = await webContents.session.fetch(`${at}/session`).then(
            () => 'reached',
            () => 'none',
          );
          Object.assign(globalThis, { painterPage: { ...page, refused: await refused, network, at: webContents.getURL().slice(0, 14) } });
          return print(options);
        };
      });
    }, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    const saved = test.info().outputPath('held.pdf');
    await saveTo(app, saved);
    await window.evaluate(async () => {
      const { whiteboards, whiteboardExport } = globalThis.window.agentBoard;
      const made = await whiteboards.create({ title: 'Held', place: { zoneId: null, x: 200, y: 200 } });
      await whiteboards.change(made.id, [{ op: 'add', kind: 'shape', x: 0, y: 0, width: 200, height: 100, data: { shape: 'rectangle', text: 'Shop' } }]);
      await whiteboardExport.save({ id: made.id, format: 'pdf', scope: { kind: 'whole' }, name: 'Held' });
    });
    expect(await app.evaluate(() => (globalThis as unknown as { painterPage: unknown }).painterPage)).toEqual({
      stopped: ['connect-src', 'form-action', 'frame-src', 'img-src', 'script-src-attr', 'script-src-elem'],
      ran: false,
      opened: false,
      refused: true,
      network: 'none',
      at: 'data:text/html',
    });
    expect(asked).toEqual([]);
    if (process.platform === 'darwin') expect(wordsOf(saved).trim()).toBe('Shop');
  } finally {
    await app.close();
    server.close();
    removeDataDir(dataDir);
  }
});

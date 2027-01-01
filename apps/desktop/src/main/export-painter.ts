// Paints an exported whiteboard as a PNG or a PDF, in a hidden page of its own. Should the check of the drawing
// (export-files.ts) let something by, it still can't act: the page's content policy runs no script and loads nothing but
// `data:` images and fonts, the page goes nowhere and opens nothing (`guardContents`), its session is kept offline, and
// it has no preload.
import { BrowserWindow, session, type Session } from 'electron';
import { NOT_DRAWN } from './export-files';
import { keepContentsOffline, keepSessionOffline } from './offline';
import type { PaintedPage } from './exporter';
import { denyEverything, guardContents } from './web-lockdown';

const PAGE = `data:text/html,${encodeURIComponent(`<!doctype html><meta http-equiv="content-security-policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"><body style="margin:0">`)}`;
/** How long painting one may take. */
const PAINT_MS = 120_000;

const imageOf = (svg: string) => JSON.stringify(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
const LOAD = `const load = (src) => { const image = new Image(); image.src = src; return image.decode().then(() => image); };`;

let offline: Session | undefined;
function offlineSession(): Session {
  if (offline !== undefined) return offline;
  offline = session.fromPartition('whiteboard-export');
  denyEverything(offline);
  offline.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !url.startsWith('data:') }));
  return offline;
}

/** Runs `work` in a page of its own, and closes it whatever comes of it, or once `signal` says it is not wanted. */
async function inPage<T>(work: (contents: Electron.WebContents) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const own = offlineSession();
  await keepSessionOffline(own);
  signal?.throwIfAborted();
  const window = new BrowserWindow({ show: false, frame: false, width: 100, height: 100, webPreferences: { session: own, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, disableDialogs: true, backgroundThrottling: false } });
  const contents = window.webContents;
  let timer: NodeJS.Timeout | undefined;
  let stop = () => {};
  try {
    const failed = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('It took too long to paint. Try one section, or a selection.')), PAINT_MS);
      stop = () => reject(signal!.reason as Error);
      signal?.addEventListener('abort', stop);
      contents.once('render-process-gone', () => reject(new Error('It is too big to paint. Try one section, or a selection.')));
    });
    failed.catch(() => {});
    const done = (async () => {
      await contents.loadURL(PAGE);
      guardContents(contents, { mayGo: () => false, onBlocked: () => {}, onWindowOpen: () => {} });
      keepContentsOffline(contents);
      return work(contents);
    })();
    done.catch(() => {});
    return await Promise.race([done, failed]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    if (!window.isDestroyed()) window.destroy();
  }
}

/** `page` as a PNG of its size. */
export const paintPng = (page: PaintedPage, signal?: AbortSignal): Promise<Buffer> =>
  inPage(async (contents) => {
    const base64 = (await contents.executeJavaScript(`(async () => {
      ${LOAD}
      const canvas = Object.assign(document.createElement('canvas'), { width: ${page.width}, height: ${page.height} });
      canvas.getContext('2d', { willReadFrequently: true }).drawImage(await load(${imageOf(page.svg)}), 0, 0, ${page.width}, ${page.height});
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (blob === null) return '';
      return new Promise((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1)); reader.readAsDataURL(blob); });
    })()`)) as string;
    if (base64 === '') throw new Error('It is too big to paint. Try one section, or a selection.');
    return Buffer.from(base64, 'base64');
  }, signal);

/**
 * `pages` as a PDF, each a page of its own size. Each drawing is part of the page, not an image on it: of an image's text a
 * PDF keeps no letters for the signs a font joins or swaps them into (`=>`, much of the handwriting), so those can't be
 * copied or found.
 */
export const paintPdf = (pages: AsyncIterable<PaintedPage>, signal?: AbortSignal): Promise<Buffer> =>
  inPage(async (contents) => {
    const style = (rules: string) => `document.head.append(Object.assign(document.createElement('style'), { textContent: ${JSON.stringify(rules)} }));`;
    await contents.executeJavaScript(`${style('div{break-inside:avoid}div+div{break-before:page}')} globalThis.fontRules = new Set(); 0`);
    // One at a time: main makes the next only once this one is in the page, and keeps none.
    let at = 0;
    for await (const { svg, width, height } of pages) {
      const rules = `@page p${at}{size:${width}px ${height}px;margin:0}#p${at}{page:p${at};width:${width}px;height:${height}px}`;
      await contents.executeJavaScript(`(async () => {
        const read = new DOMParser().parseFromString(${JSON.stringify(svg)}, 'image/svg+xml');
        const drawing = read.documentElement;
        if (drawing.localName !== 'svg' || read.querySelector('parsererror') !== null) throw new Error(${JSON.stringify(NOT_DRAWN)});
        ${style(rules)}
        drawing.setAttribute('width', '${width}');
        drawing.setAttribute('height', '${height}');
        drawing.style.display = 'block';
        const images = [...drawing.querySelectorAll('image[*|href^="data:"]')].map((image) => new Promise((resolve) => (image.onload = image.onerror = resolve)));
        // A shadow root of its own, so its ids and styles are not another page's. Fonts are only loaded for the whole document.
        const page = Object.assign(document.createElement('div'), { id: 'p${at}' });
        page.attachShadow({ mode: 'open' }).append(drawing);
        document.body.append(page);
        for (const { sheet } of drawing.querySelectorAll('style'))
          for (const rule of sheet?.cssRules ?? [])
            if (rule instanceof CSSFontFaceRule && !fontRules.has(rule.cssText)) {
              fontRules.add(rule.cssText);
              document.head.append(Object.assign(document.createElement('style'), { textContent: rule.cssText }));
            }
        await Promise.all(images);
      })()`);
      at += 1;
    }
    // Text whose font is still loading is printed as nothing. One that can't be loaded is drawn in another.
    await contents.executeJavaScript(`(async () => {
      await Promise.allSettled([...document.fonts].map((font) => font.load()));
      await document.fonts.ready;
      if ([...document.fonts].some(({ status }) => status !== 'loaded' && status !== 'error')) throw new Error(${JSON.stringify(NOT_DRAWN)});
    })()`);
    return contents.printToPDF({ preferCSSPageSize: true, printBackground: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } });
  }, signal);

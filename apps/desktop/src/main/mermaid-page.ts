// The hidden page Mermaid source is drawn in (ADR-0035). The source is untrusted, so the page has nothing of the app's:
// a process, a session and an origin of its own, a sandbox, no preload, and only its own files to load. Main asks it
// for a drawing and reads the answer as data; ending the page ends a drawing that never finishes.
import { net, session, WebContentsView, type Session } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { MermaidPage } from './mermaid-drawer';
import { keepContentsOffline, keepSessionOffline } from './offline';
import { denyEverything, guardContents } from './web-lockdown';

export const MERMAID_SCHEME = 'agent-board-mermaid';
const ORIGIN = `${MERMAID_SCHEME}://page`;
const PAGE_URL = `${ORIGIN}/mermaid.html`;
/** How long the page may take to open. */
const OPEN_MS = 10_000;

/** The page's own scripts, and styles written in it, which Mermaid measures with. Nothing else, from anywhere. */
export const MERMAID_CSP = ["default-src 'none'", "script-src 'self'", "style-src 'unsafe-inline'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join('; ');

/** The file of the built renderer that `url` names: the page, or a script of the build. Nothing else is served. */
export function mermaidPageFile(url: string): string | undefined {
  if (url === PAGE_URL) return 'mermaid.html';
  return new RegExp(`^${ORIGIN}/(assets/[\\w-]+(?:\\.[\\w-]+)*\\.js)$`).exec(url)?.[1];
}

let locked: Session | undefined;
/** The open pages: a view nothing holds is collected, and its page with it, in the middle of a drawing. */
const open = new Set<WebContentsView>();

/** The page's session, kept in memory only: it is refused every permission and download, and every request but for its own files. */
function lockedSession(rendererFolder: string): Session {
  if (locked !== undefined) return locked;
  locked = session.fromPartition('mermaid');
  denyEverything(locked);
  locked.webRequest.onBeforeRequest((details, callback) => callback({ cancel: mermaidPageFile(details.url) === undefined }));
  locked.protocol.handle(MERMAID_SCHEME, async (request) => {
    const file = mermaidPageFile(request.url);
    if (file === undefined) return new Response('not found', { status: 404 });
    const found = await net.fetch(pathToFileURL(join(rendererFolder, file)).href);
    return new Response(found.body, { headers: { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'content-security-policy': MERMAID_CSP } });
  });
  return locked;
}

/** Opens the page, from the built renderer in `rendererFolder`. */
export async function openMermaidPage(rendererFolder: string): Promise<MermaidPage> {
  const offline = lockedSession(rendererFolder);
  await keepSessionOffline(offline);
  // A view in no window: it is never shown, and never keeps the app open.
  const view = new WebContentsView({
    webPreferences: { session: offline, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, disableDialogs: true, backgroundThrottling: false },
  });
  open.add(view);
  const contents = view.webContents;
  guardContents(contents, { mayGo: () => false, onBlocked: () => {}, onWindowOpen: () => {} });
  keepContentsOffline(contents);
  const gone = new Promise<never>((_resolve, reject) => {
    contents.once('render-process-gone', (_event, { reason }) => reject(new Error(`its process ended (${reason})`)));
    contents.once('destroyed', () => reject(new Error('it was closed')));
  });
  gone.catch(() => {});
  const close = () => {
    open.delete(view);
    if (contents.isDestroyed()) return;
    // A page stuck in a drawing answers nothing, a close among it: its process is ended.
    contents.forcefullyCrashRenderer();
    contents.close();
  };
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`it didn't open within ${OPEN_MS / 1000} s`)), OPEN_MS);
    });
    await Promise.race([contents.loadURL(PAGE_URL), gone, late]);
  } catch (error) {
    close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return {
    draw: (source, look) => Promise.race([contents.executeJavaScript(`drawMermaid(${JSON.stringify(source)}, ${JSON.stringify(look)})`) as Promise<unknown>, gone]),
    gone,
    close,
  };
}

import { beforeEach, describe, expect, it, vi } from 'vitest';

/** What happened, in order: a session set, a view made, a page held to its session's proxy. */
const happened: string[] = [];
let setProxy: () => Promise<void> = async () => {};
const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();

/** Anything of Electron's that these tests don't look at: every method answers with another such thing. */
const anything = (own: Record<string, unknown> = {}): unknown =>
  new Proxy(own, { get: (known, key) => (key in known ? known[key as string] : key === 'then' ? undefined : () => anything()) });

vi.mock('electron', () => {
  const session = anything({
    setProxy: () => setProxy().then(() => void happened.push('session set')),
    webRequest: anything(),
    protocol: anything(),
  });
  return {
    app: { isPackaged: true },
    ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(channel, handler), on: () => {} },
    net: {},
    shell: {},
    session: { fromPartition: () => session },
    BrowserWindow: { fromWebContents: () => anything({ contentView: anything() }) },
    WebContentsView: class {
      webContents = anything({ session, loadURL: async () => void happened.push('loaded'), setWebRTCIPHandlingPolicy: () => void happened.push('page held') });
      setVisible = () => {};
      constructor() {
        happened.push('view made');
      }
    },
  };
});

const { registerWebTabIpc } = await import('./web-tabs');
const { openMermaidPage } = await import('./mermaid-page');
registerWebTabIpc({ isBoard: () => true, isSettings: () => false, keepLogins: async () => true });
const owner = anything({ id: 1, isDestroyed: () => false });

const PAGES: ReadonlyArray<readonly [name: string, open: () => Promise<unknown>]> = [
  ["a plan's", () => handlers.get('web-tab:openPlan')!({ sender: owner }, 'plan', '<h1>Plan</h1>')],
  ['the Mermaid', () => openMermaidPage('/renderer')],
];

describe.each(PAGES)('%s page', (_name, open) => {
  beforeEach(() => {
    happened.length = 0;
  });

  it('has no view until its session is set, and is held before it loads', async () => {
    let taken = () => {};
    let asked = false;
    setProxy = () => new Promise((resolve) => ((asked = true), (taken = resolve)));
    const opening = open();
    await expect.poll(() => asked).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(happened).toEqual([]);
    taken();
    await opening;
    expect(happened).toEqual(['session set', 'view made', 'page held', 'loaded']);
  });

  it("isn't opened when its session can't be set", async () => {
    setProxy = () => Promise.reject(new Error('not taken'));
    await expect(open()).rejects.toThrow('not taken');
    expect(happened).toEqual([]);
  });
});

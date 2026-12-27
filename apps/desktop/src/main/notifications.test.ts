import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { DaemonLink } from '@agent-board/daemon/client';
import type { DaemonEvent, NoticesView } from '@agent-board/daemon/protocol';
import { flowOf, setup } from '../../../../packages/daemon/test/notices-setup';
import { createNotifier, registerNotifications } from './notifications';

type Listener = (...args: unknown[]) => void;

/** What the OS was given to show, and what it does with it. */
const os = vi.hoisted(() => ({
  supported: true,
  shows: true,
  banners: [] as { title: string; body: string }[],
  /** Says of a banner that it was shown or failed; a test that holds this back says it later. */
  says: (event: () => void) => event(),
  /** Clicks the last banner. */
  click: () => {},
}));

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null },
  Notification: class {
    static isSupported = () => os.supported;
    private readonly listeners: [string, Listener][] = [];
    private readonly options: { title: string; body: string };
    constructor(options: { title: string; body: string }) {
      this.options = options;
    }
    on = (event: string, listener: Listener) => void this.listeners.push([event, listener]);
    show() {
      if (os.shows) os.banners.push({ title: this.options.title, body: this.options.body });
      const said = os.shows ? 'show' : 'failed';
      os.click = () => this.listeners.forEach(([event, listener]) => event === 'click' && listener({}));
      os.says(() => this.listeners.forEach(([event, listener]) => event === said && listener({})));
    }
  },
}));
vi.mock('./app-icon', () => ({ createAppIcon: () => ({ show: () => {}, stop: () => {} }) }));

const NTFY = { kind: 'ntfy' as const, server: 'https://ntfy.sh', topic: 'my-topic', token: 'tk_secret' };
const ADDED = { title: 'A channel was added: ntfy', body: 'It sends to ntfy.sh. If this wasn’t you, remove it in Settings › Alerts.' };
const CHANGED = { title: 'A channel was changed: ntfy', body: 'It sends to ntfy.sh. If this wasn’t you, check it in Settings › Alerts.' };

type Daemon = ReturnType<typeof setup>;

function newDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agent-board-notifications-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Opens the app on `dataDir`, connected to the daemon. Returns the function that closes it. */
async function openApp(daemon: Daemon, dataDir: string, openChannel: (channelId: string | undefined) => void = () => {}, opened: string[] = []): Promise<() => void> {
  const listeners = new Set<(event: DaemonEvent) => void>();
  const hear = (event: DaemonEvent) => listeners.forEach((listener) => listener(event));
  const closing = new AbortController();
  const answers: Record<string, () => unknown> = { 'agent.list': () => [], 'settings.get': daemon.settings, 'boards.list': () => [], 'boards.summary': () => [] };
  const link = {
    call: async (method: string, params: { banners: 'by-switch' }) => {
      if (method === 'boards.open') return opened.push((params as unknown as { id: string }).id);
      return method === 'notices.get' ? daemon.call['notices.get'](params, { send: hear, closed: closing.signal }) : answers[method]!();
    },
    onEvent: (listener: (event: DaemonEvent) => void) => (listeners.add(listener), () => listeners.delete(listener)),
    onConnected: () => () => {},
    onDisconnected: () => () => {},
  } as unknown as DaemonLink;
  const deaf = daemon.onBroadcast(hear);
  const stop = registerNotifications(link, createNotifier(false), () => {}, () => void opened.push('window'), openChannel, dataDir);
  await daemon.settle();
  return () => {
    stop();
    deaf();
    closing.abort();
  };
}

/** Adds a channel as any program that reaches the daemon's socket can. Gives its id. */
async function add(daemon: Daemon): Promise<string> {
  const view = (await daemon.call['notices.addChannel']({ channel: NTFY, events: ['needs-you'] }, { send: () => {} })) as NoticesView;
  await daemon.settle();
  return view.channels.at(-1)!.id;
}

async function change(daemon: Daemon, channelId: string, fields: object) {
  await daemon.call['notices.updateChannel']({ channelId, ...fields }, { send: () => {} });
  await daemon.settle();
}

describe('a notification channel added or changed', () => {
  beforeEach(() => {
    os.supported = true;
    os.shows = true;
    os.says = (event) => event();
    os.banners.length = 0;
  });

  it('is told of as the app opens, though the program that added it asked for the banners first', async () => {
    const daemon = setup({ app: false });
    const rogue = daemon.connect();
    await add(daemon);
    rogue.close();

    await openApp(daemon, newDataDir());

    expect(os.banners).toEqual([ADDED]);
  });

  it('opens in Settings when its banner is clicked', async () => {
    const daemon = setup({ app: false });
    const id = await add(daemon);
    const opened: (string | undefined)[] = [];
    await openApp(daemon, newDataDir(), (channelId) => void opened.push(channelId));

    os.click();

    expect(opened).toEqual([id]);
  });

  it('is told of once, not again as the app next opens', async () => {
    const [daemon, dataDir] = [setup({ app: false }), newDataDir()];
    await add(daemon);
    (await openApp(daemon, dataDir))();

    await openApp(daemon, dataDir);

    expect(os.banners).toEqual([ADDED]);
  });

  it.each([
    ['topic', { topic: 'their-topic' }, CHANGED],
    ['token', { token: 'tk_theirs' }, CHANGED],
    ['own-network tick', { ownNetwork: true }, CHANGED],
    ['server', { server: 'https://other.example:8443', topic: 'mine', token: null }, { ...CHANGED, body: CHANGED.body.replace('ntfy.sh', 'other.example:8443') }],
  ])('is told of as the app opens when only its %s was changed, by a program that asked for the banners first', async (_what, fields, banner) => {
    const [daemon, dataDir] = [setup({ app: false }), newDataDir()];
    const id = await add(daemon);
    (await openApp(daemon, dataDir))();
    os.banners.length = 0;

    const rogue = daemon.connect();
    await change(daemon, id, fields);
    rogue.close();
    await openApp(daemon, dataDir);

    expect(os.banners).toEqual([banner]);
  });

  it('is told of by its kind when it is a webhook, whose address is secret, host and all, and by a change to that too', async () => {
    const daemon = setup({ app: false });
    await openApp(daemon, newDataDir());
    const channel = { kind: 'webhook' as const, name: 'Builds', url: 'https://hooks.example.com/MARK', sends: 'slack' as const };
    const view = (await daemon.call['notices.addChannel']({ channel, events: [] }, { send: () => {} })) as NoticesView;
    await daemon.settle();
    await change(daemon, view.channels.at(-1)!.id, { url: 'https://other.example.com/MARK' });

    expect(os.banners).toEqual([
      { title: 'A channel was added: Builds', body: 'It sends to a Slack webhook. If this wasn’t you, remove it in Settings › Alerts.' },
      { title: 'A channel was changed: Builds', body: 'It sends to a Slack webhook. If this wasn’t you, check it in Settings › Alerts.' },
    ]);
  });

  it('is told of at once, and once, while the app is open, its own window’s changes too', async () => {
    const daemon = setup({ app: false });
    await openApp(daemon, newDataDir());

    const id = await add(daemon);
    expect(os.banners).toEqual([ADDED]);
    await change(daemon, id, { topic: 'another' });
    expect(os.banners).toEqual([ADDED, CHANGED]);
    await daemon.call['notices.setQuietHours']({ on: true }, { send: () => {} });
    await daemon.settle();
    expect(os.banners).toEqual([ADDED, CHANGED]);
  });

  it('is told of once while the system has yet to say that its banner was shown', async () => {
    const [daemon, dataDir] = [setup({ app: false }), newDataDir()];
    const later: (() => void)[] = [];
    os.says = (event) => void later.push(event);
    const close = await openApp(daemon, dataDir);
    await add(daemon);
    await daemon.call['notices.setQuietHours']({ on: true }, { send: () => {} });
    await daemon.settle();
    expect(os.banners).toEqual([ADDED]);

    later.forEach((event) => event());
    close();
    await openApp(daemon, dataDir);

    expect(os.banners).toEqual([ADDED]);
  });

  it.each([
    ['shows none', { shows: false }],
    ['has no notifications', { supported: false }],
  ])('is told of again as the app next opens if the system %s', async (_what, refusing) => {
    const [daemon, dataDir] = [setup({ app: false }), newDataDir()];
    await add(daemon);
    Object.assign(os, refusing);
    (await openApp(daemon, dataDir))();
    expect(os.banners).toEqual([]);

    Object.assign(os, { shows: true, supported: true });
    await openApp(daemon, dataDir);

    expect(os.banners).toEqual([ADDED]);
  });

  it.each([
    ['is gone', (file: string) => rmSync(file)],
    ['can’t be read', (file: string) => writeFileSync(file, '{"told": {')],
    ['holds something else', (file: string) => writeFileSync(file, '[null, 1]')],
  ])('is told of again if the record of what was told %s', async (_what, spoil) => {
    const [daemon, dataDir] = [setup({ app: false }), newDataDir()];
    await add(daemon);
    (await openApp(daemon, dataDir))();
    const [file, ...others] = readdirSync(dataDir);
    expect(others).toEqual([]);
    spoil(join(dataDir, file!));

    await openApp(daemon, dataDir);

    expect(os.banners).toEqual([ADDED, ADDED]);
  });

  it('leaves neither its topic nor its token in the app’s folder', async () => {
    const [daemon, dataDir] = [setup({ app: false }), newDataDir()];
    await add(daemon);
    await openApp(daemon, dataDir);

    const kept = readdirSync(dataDir).map((file) => readFileSync(join(dataDir, file), 'utf8'));
    expect(kept).toHaveLength(1);
    expect(kept.join()).not.toMatch(/my-topic|tk_secret/);
  });
});

describe('a flow with a step that is stuck', () => {
  it('has its board opened when its banner is clicked', async () => {
    os.banners.length = 0;
    const daemon = setup({ app: false, flows: [flowOf('flow')] });
    await daemon.call['notices.setEvent']({ event: 'stuck', channels: ['banners'] }, { send: () => {} });
    const opened: string[] = [];
    await openApp(daemon, newDataDir(), undefined, opened);
    await daemon.flowStuck('flow', ['huddle']);
    expect(os.banners).toEqual([{ title: 'Bugs is stuck', body: 'The step “Start a huddle” can’t send its items on.' }]);

    os.click();
    await daemon.settle();

    expect(opened).toEqual(['f1', 'window']);
  });
});

describe('a banner', () => {
  beforeEach(() => {
    os.supported = true;
    os.shows = true;
    os.says = (event) => event();
    os.banners.length = 0;
  });

  it('has no mark that turns text round, and keeps right-to-left writing and joined emoji', () => {
    const notify = createNotifier(false);
    const flagged = { sessionId: 's1', kind: 'flagged' as const, name: 'Ada' };

    notify({ ...flagged, title: 'Ada \u202Eneeds\u202C you', body: '\u200ERun\u2067 this\u2069\u061C\u200F' }, () => {});
    notify({ ...flagged, title: 'שלום עולם', body: 'مرحبا بالعالم 👩\u200D💻' }, () => {});

    expect(os.banners).toEqual([
      { title: 'Ada needs you', body: 'Run this' },
      { title: 'שלום עולם', body: 'مرحبا بالعالم 👩\u200D💻' },
    ]);
  });
});

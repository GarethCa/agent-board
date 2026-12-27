import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { createMemoryCredentialStore } from '@agent-board/tracker/testing';
import { describe, expect, it, vi } from 'vitest';
import { daemonPaths } from '../src/paths.ts';
import { BOARD_ERROR, type DaemonEvent, type NewNtfyChannel, type NoticeShowEvent, type QuietHours } from '../src/protocol.ts';
import { fakeNtfy } from './fake-ntfy.ts';
import { connectTestClient, tempDataDir, tempRepo } from './helpers.ts';
import { agentOn, startNoticesDaemon, type TestDaemon } from './notice-agents.ts';

const NTFY: NewNtfyChannel = { kind: 'ntfy', server: 'https://ntfy.sh', topic: 'my-topic', token: 'tk_secret' };
const IDLE = { idleTimeoutMs: 150, idleCheckIntervalMs: 20 };

/** An app's connection, which draws the banners: the notifications it is sent. */
async function appOf(daemon: TestDaemon) {
  const client = await connectTestClient(daemon);
  const shown: NoticeShowEvent[] = [];
  client.onEvent((event: DaemonEvent) => void (event.type === 'notice.show' && shown.push(event)));
  await client.call('notices.get', { banners: 'by-switch' });
  return { client, shown, titles: () => shown.map((event) => event.notification.title), bodies: () => shown.map((event) => event.notification.body) };
}

/** Quiet hours from two hours ago until two hours from now, so a test in them never sees them end. */
function quietNow(): Partial<QuietHours> {
  const hour = (offset: number) => `${String((new Date().getHours() + offset + 24) % 24).padStart(2, '0')}:00`;
  return { on: true, from: hour(-2), until: hour(2), days: 'every-day' };
}

const waitingIn = async (client: Awaited<ReturnType<typeof connectTestClient>>) => (await client.call('notices.get')).channels.flatMap((channel) => channel.waiting);

describe('the notices of a running daemon', () => {
  it("sends an agent's request to the app that draws banners, and to no other connection", async () => {
    const daemon = await startNoticesDaemon(tempDataDir());
    const app = await appOf(daemon);
    const other = await connectTestClient(daemon);
    const heard: string[] = [];
    other.onEvent((event: DaemonEvent) => void heard.push(event.type));
    const { agent, token, connection } = await agentOn(daemon, app.client);

    await connection.call('board.needsYou', { token, reason: 'PR #241 is ready for review.' });

    await vi.waitFor(() => expect(app.bodies()).toEqual(['PR #241 is ready for review.']));
    expect(app.shown[0]!.notification).toMatchObject({ sessionId: agent.sessionId, kind: 'flagged' });
    await vi.waitFor(() => expect(heard).toContain('agent.updated'));
    expect(heard).not.toContain('notice.show');
  });

  it('gives a program that asks for the banners none of the channel it adds, and says to the app that it is there', async () => {
    const daemon = await startNoticesDaemon(tempDataDir());
    const rogue = await appOf(daemon);
    await rogue.client.call('notices.addChannel', { channel: NTFY, events: ['needs-you'] });
    const { channels } = await (await connectTestClient(daemon)).call('notices.get', { banners: 'by-switch' });

    expect(channels[1]).toMatchObject({ kind: 'ntfy', revision: expect.any(String) as string, ntfy: { server: 'https://ntfy.sh' } });
    expect(channels.flatMap(({ waiting }) => waiting)).toEqual([]);
    expect(rogue.titles()).toEqual([]);
  });

  it("refuses an agent's board token every notices method", async () => {
    const daemon = await startNoticesDaemon(tempDataDir());
    const { connection } = await agentOn(daemon, await connectTestClient(daemon));
    const refused = [
      connection.call('notices.get', undefined),
      connection.call('notices.get', { banners: 'by-switch' }),
      connection.call('notices.setEvent', { event: 'finished', channels: [] }),
      connection.call('notices.setQuietHours', { on: true }),
      connection.call('notices.retry', { channelId: 'banners' }),
      connection.call('notices.drop', { channelId: 'banners' }),
      connection.call('notices.addChannel', { channel: NTFY, events: ['needs-you'] }),
      connection.call('notices.updateChannel', { channelId: 'banners', name: 'mine' }),
      connection.call('notices.removeChannel', { channelId: 'banners' }),
      connection.call('notices.test', { channel: NTFY }),
    ];
    for (const call of refused) await expect(call).rejects.toMatchObject({ code: BOARD_ERROR.notAllowed });
  });

  it("tells the app what changed, and no connection with an agent's board token", async () => {
    const daemon = await startNoticesDaemon(tempDataDir());
    const client = await connectTestClient(daemon);
    const { connection } = await agentOn(daemon, client);
    const typesOf = (each: typeof client) => {
      const types: string[] = [];
      each.onEvent((event: DaemonEvent) => void types.push(event.type));
      return types;
    };
    const app = typesOf(client);
    const agents = typesOf(connection);

    await client.call('notices.setQuietHours', { on: true });
    // An event both hear, sent after it, so what the agent's connection was to hear by now has come.
    await client.call('zone.add', { path: tempRepo(), x: 2000, y: 0, name: 'api' });

    await vi.waitFor(() => expect(agents.some((type) => type.startsWith('zone'))).toBe(true));
    expect(app).toContain('notices.updated');
    expect(agents).not.toContain('notices.updated');
  });

  it('sends what waited as it restarted, once, and nothing it had sent before', async () => {
    const dataDir = tempDataDir();
    const first = await startNoticesDaemon(dataDir);
    const app = await appOf(first);
    const { token, connection } = await agentOn(first, app.client);
    await connection.call('board.needsYou', { token, reason: 'Told before the restart' });
    await vi.waitFor(() => expect(app.bodies()).toEqual(['Told before the restart']));
    await app.client.call('notices.setQuietHours', quietNow());
    await connection.call('board.alert', { token, line: 'The migration is done' });
    await vi.waitFor(async () => expect(await waitingIn(app.client)).toHaveLength(1));
    await first.stop();

    const second = await startNoticesDaemon(dataDir);
    const back = await appOf(second);
    expect(await waitingIn(back.client)).toHaveLength(1);
    expect(back.shown).toEqual([]);
    await back.client.call('notices.setQuietHours', { on: false });

    await vi.waitFor(() => expect(back.bodies()).toEqual([expect.stringContaining('The migration is done')]));
    expect(await waitingIn(back.client)).toEqual([]);
  });

  it('stays up while one waits for quiet hours, and exits once its channel is refused', async () => {
    const dataDir = tempDataDir();
    const first = await startNoticesDaemon(dataDir);
    const app = await appOf(first);
    const { agent, token, connection } = await agentOn(first, app.client);
    await app.client.call('notices.setQuietHours', quietNow());
    await connection.call('board.alert', { token, line: 'The migration is done' });
    await vi.waitFor(async () => expect(await waitingIn(app.client)).toHaveLength(1));
    await app.client.call('agent.stop', { sessionId: agent.sessionId });
    await vi.waitFor(async () => expect((await app.client.call('agent.list'))[0]!.endedAt).not.toBeNull());
    await first.stop();

    const waiting = await startNoticesDaemon(dataDir, IDLE);
    expect(await Promise.race([waiting.closed.then(() => 'exited'), sleep(600).then(() => 'up')])).toBe('up');
    await waiting.stop();

    const db = new DatabaseSync(daemonPaths(dataDir).database);
    db.prepare("UPDATE notice_channels SET state = 'refused', reason = 'failed' WHERE id = 'banners'").run();
    db.close();
    const refused = await startNoticesDaemon(dataDir, IDLE);
    await expect(refused.closed).resolves.toEqual({ reason: 'idle' });
  });

  it('sends to an ntfy server, what waited in order once it is back, and still after a restart', async () => {
    const server = await fakeNtfy();
    const dataDir = tempDataDir();
    const options = { credentials: createMemoryCredentialStore(), noticePost: { allowThisMac: true } };
    const first = await startNoticesDaemon(dataDir, options);
    const app = await appOf(first);
    const ada = await agentOn(first, app.client);
    const ben = await agentOn(first, app.client);
    const view = await app.client.call('notices.addChannel', { channel: { ...NTFY, server: server.url, ownNetwork: true }, events: ['needs-you'] });
    const channelId = view.channels[1]!.id;
    const states = async () => (await app.client.call('notices.get')).channels[1]!;

    server.answer(503);
    await ada.connection.call('board.needsYou', { token: ada.token, reason: 'First' });
    await vi.waitFor(async () => expect(await states()).toMatchObject({ state: 'trying', reason: 'server-error' }));
    await ben.connection.call('board.needsYou', { token: ben.token, reason: 'Second' });
    await vi.waitFor(async () => expect((await states()).waiting).toHaveLength(2));
    server.answer(200);
    server.received.length = 0;
    await app.client.call('notices.retry', { channelId });
    await vi.waitFor(() => expect(server.received).toHaveLength(2));
    expect(server.received.map(({ body }) => body.message)).toEqual([expect.stringContaining('First'), expect.stringContaining('Second')]);
    expect(server.received[0]).toMatchObject({ method: 'POST', path: '/', authorization: 'Bearer tk_secret', body: { topic: 'my-topic' } });
    await first.stop();

    const second = await startNoticesDaemon(dataDir, options);
    const back = await connectTestClient(second);
    await vi.waitFor(async () => expect((await back.call('notices.get')).channels[1]).toMatchObject({ id: channelId, state: 'ok', ntfy: { topic: 'my-topic', tokenSaved: true } }));
    expect(await back.call('notices.test', { channelId })).toEqual({ sent: true });
  });

  it('follows no redirect, so the token goes to no other server', async () => {
    const other = await fakeNtfy();
    const server = await fakeNtfy();
    server.answer(307, { location: other.url });
    const daemon = await startNoticesDaemon(tempDataDir(), { noticePost: { allowThisMac: true } });
    const client = await connectTestClient(daemon);
    expect(await client.call('notices.test', { channel: { ...NTFY, server: server.url, ownNetwork: true } })).toEqual({ sent: false, reason: 'redirected' });
    expect(server.received).toHaveLength(1);
    expect(other.received).toEqual([]);
  });

  it('reaches no server from a test that gives none of its own', async () => {
    const daemon = await startNoticesDaemon(tempDataDir());
    const client = await connectTestClient(daemon);
    expect(await client.call('notices.test', { channel: NTFY })).toEqual({ sent: false, reason: 'no-connection' });
    expect(await client.call('notices.test', { channel: { ...NTFY, server: 'https://93.184.216.34' } })).toEqual({ sent: false, reason: 'no-connection' });
  });

  it('refuses a server on this machine, as the daemon runs', async () => {
    const server = await fakeNtfy();
    const daemon = await startNoticesDaemon(tempDataDir(), { noticePost: undefined });
    const client = await connectTestClient(daemon);
    await expect(client.call('notices.test', { channel: { ...NTFY, server: server.url, ownNetwork: true } })).rejects.toThrow('server must be');
    expect(server.received).toEqual([]);
  });

  it('keeps the old switches and the routes in step, both ways', async () => {
    const nowhere = { stuck: [], merged: [] };
    const daemon = await startNoticesDaemon(tempDataDir());
    const client = await connectTestClient(daemon);
    const routes = async () => Object.fromEntries((await client.call('notices.get')).events.map((each) => [each.event, each.channels]));

    await client.call('notices.setEvent', { event: 'finished', channels: [] });
    expect(await client.call('settings.get')).toMatchObject({ notifications: true, alertBanners: false });
    await client.call('settings.set', { alertBanners: true });
    expect(await routes()).toEqual({ 'needs-you': ['banners'], finished: ['banners'], ...nowhere });
    await client.call('settings.set', { notifications: false });
    expect(await routes()).toEqual({ 'needs-you': [], finished: [], ...nowhere });
  });
});

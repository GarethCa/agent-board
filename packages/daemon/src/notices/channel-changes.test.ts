import { describe, expect, it } from 'vitest';
import type { CredentialStore } from '@agent-board/tracker';
import { createMemoryCredentialStore } from '@agent-board/tracker/testing';
import { agent, ALL_DAY, done, flagged, prompt, setup } from '../../test/notices-setup.ts';
import type { NewNtfyChannel, NewWebhookChannel, NoticeEvent, NoticesView } from '../protocol.ts';
import { APP_BACK_MS, type SendResult } from './channels.ts';

type Setup = ReturnType<typeof setup>;

const NTFY: NewNtfyChannel = { kind: 'ntfy', server: 'https://ntfy.sh', topic: 'my-topic', token: 'tk_secret' };
const nobody = { send: () => {} };
const REFUSED: SendResult = { outcome: 'refused', reason: 'refused' };

/** Adds a channel as the app does, and gives its id. */
async function added({ call, settle }: Setup, channel: Partial<NewNtfyChannel> = {}, events: NoticeEvent[] = ['needs-you']): Promise<string> {
  const view = (await call['notices.addChannel']({ channel: { ...NTFY, ...channel }, events }, nobody)) as NoticesView;
  await settle();
  return view.channels.at(-1)!.id;
}

/** The events sent nowhere until a channel is picked. */
const NOWHERE = { stuck: [], merged: [] };
const routesOf = (view: NoticesView) => Object.fromEntries(view.events.map(({ event, channels }) => [event, channels]));

/** A keychain that can be made to fail. */
function failingKeychain() {
  const inner = createMemoryCredentialStore();
  const state = { failing: false };
  const check = () => {
    if (state.failing) throw new Error('security: MARK');
  };
  const credentials: CredentialStore = {
    get: async (account) => (check(), inner.get(account)),
    set: async (account, secret) => (check(), inner.set(account, secret)),
    delete: async (account) => (check(), inner.delete(account)),
  };
  return { credentials, inner, state };
}

/** Makes the database refuse every channel added, or changed, from now on. */
const failWrites = ({ db }: Setup, write: 'INSERT' | 'UPDATE OF config') => db.exec(`CREATE TEMP TRIGGER full BEFORE ${write} ON notice_channels BEGIN SELECT RAISE(ABORT, 'disk full'); END`);

describe('adding a channel', () => {
  it('sends it the ticked events from then on, and leaves the banners as they were', async () => {
    const notices = setup();
    const id = await added(notices, {}, ['needs-you']);
    const view = await notices.view();
    expect(routesOf(view)).toEqual({ 'needs-you': ['banners', id], finished: ['banners'], ...NOWHERE });
    expect(view.channels[1]).toMatchObject({ kind: 'ntfy', name: 'ntfy', state: 'ok', waiting: [], ntfy: { server: 'https://ntfy.sh', ownNetwork: false, tokenSaved: true, topic: 'my-topic' } });

    await notices.hear(agent('a', flagged(1)));
    await notices.hear(agent('a', done(1, 'Merged.')));
    expect(notices.posts).toEqual([{ url: 'https://ntfy.sh/', token: 'Bearer tk_secret', topic: 'my-topic', title: 'Ada needs you', message: 'Look at this.' }]);
  });

  it('keeps the topic and token out of the database, the log and every answer and event but the topic in the app’s own', async () => {
    const notices = setup();
    const answers = [await notices.call['notices.addChannel']({ channel: NTFY, events: ['finished'] }, nobody), notices.updates, await notices.call['notices.setQuietHours']({ on: false }, nobody)];
    expect(JSON.stringify(answers)).not.toMatch(/my-topic|tk_secret/);
    expect(JSON.stringify(await notices.view())).not.toContain('tk_secret');
    expect(JSON.stringify(notices.db.prepare('SELECT * FROM notice_channels').all())).not.toMatch(/my-topic|tk_secret/);
    expect(notices.lines).toEqual([]);
  });

  it('adds nothing if the keychain does not take it, and says none of its words', async () => {
    const { credentials, state } = failingKeychain();
    const notices = setup({ credentials });
    state.failing = true;
    const adding = Promise.resolve(notices.call['notices.addChannel']({ channel: NTFY, events: ['needs-you'] }, nobody));
    await expect(adding).rejects.toThrow('the keychain gave an error, so nothing was saved');
    expect((await notices.view()).channels).toHaveLength(1);
  });

  it('leaves no secret in the keychain if the database does not take it', async () => {
    const credentials = createMemoryCredentialStore();
    const notices = setup({ credentials });
    failWrites(notices, 'INSERT');
    await expect(Promise.resolve(notices.call['notices.addChannel']({ channel: NTFY, events: ['needs-you'] }, nobody))).rejects.toThrow('disk full');
    expect((await notices.view()).channels).toHaveLength(1);
    expect(credentials.secrets.size).toBe(0);
  });

  it.each([
    [{ channel: { ...NTFY, kind: 'slack' }, events: [] }, /^kind must be/],
    [{ channel: { ...NTFY, topic: 'MARK MARK' }, events: [] }, /^topic must be/],
    [{ channel: NTFY, events: ['MARK'] }, /^events must be/],
    [{ channel: NTFY }, /^events must be/],
  ])('refuses %j, saving nothing', async (params, words) => {
    const notices = setup();
    const adding = (async () => notices.call['notices.addChannel'](params as never, nobody))();
    await expect(adding).rejects.toThrow(words);
    await expect(adding).rejects.not.toThrow('MARK');
    expect((await notices.view()).channels).toHaveLength(1);
  });

  it('sends no banner of it, which any program could take by asking first', async () => {
    const notices = setup();
    const channelId = await added(notices);
    await notices.call['notices.updateChannel']({ channelId, topic: 'another' }, nobody);
    await notices.settle();
    expect(notices.shown).toEqual([]);
    expect((await notices.view()).channels[0]!.waiting).toEqual([]);
  });
});

describe('what a channel outside this Mac is sent', () => {
  it('is a permission prompt’s tool, never its command', async () => {
    const notices = setup();
    await added(notices);
    await notices.hear(agent('a', { state: 'needs-permission', permissions: [prompt('p1', 'export KEY=hunter2')] }));
    expect(notices.posts.map(({ message }) => message)).toEqual(['Bash']);
  });

  it('goes with the app closed, and waits through no connection', async () => {
    let up = false;
    const notices = setup({ app: false, answer: () => (up ? { outcome: 'sent' } : { outcome: 'retry', reason: 'no-connection' }) });
    const id = await added(notices);
    notices.clock.advance(APP_BACK_MS);
    await notices.hear(agent('a', flagged(1, 'First')));
    await notices.hear(agent('a', { ...flagged(1, 'First'), ...{ ask: null } }));
    expect((await notices.view()).channels.find((each) => each.id === id)).toMatchObject({ state: 'trying', reason: 'no-connection' });
    expect(notices.notices.busy()).toBe(true);
    up = true;
    notices.clock.advance(5_000);
    await notices.settle();
    expect(notices.posts.map(({ message }) => message)).toEqual(['First', 'First']);
  });

  it('is nothing of a muted agent’s', async () => {
    const notices = setup();
    await added(notices);
    await notices.hear(agent('a', { ...flagged(1), muted: true }));
    expect(notices.posts).toEqual([]);
  });
});

describe('changing a channel', () => {
  it('sends by what it is now, what waits too, and starts again if it was refused', async () => {
    let answer: SendResult = REFUSED;
    const notices = setup({ answer: () => answer });
    const channelId = await added(notices);
    await notices.hear(agent('a', flagged(1)));
    expect((await notices.view()).channels[1]).toMatchObject({ state: 'refused', reason: 'refused' });

    answer = { outcome: 'sent' };
    await notices.call['notices.updateChannel']({ channelId, token: 'tk_new', name: 'My phone' }, nobody);
    await notices.settle();
    expect(notices.posts.map(({ token }) => token)).toEqual(['Bearer tk_secret', 'Bearer tk_new']);
    expect((await notices.view()).channels[1]).toMatchObject({ name: 'My phone', state: 'ok', waiting: [], ntfy: { topic: 'my-topic' } });
  });

  it('gives it another revision whatever was changed, in every answer and event, and nothing else does', async () => {
    const notices = setup();
    const channelId = await added(notices);
    const revisions = [notices.updates.at(-1)!.channels[1]!.revision];
    for (const change of [{ topic: 'another' }, { token: 'tk_new' }, { ownNetwork: true }, { name: 'My phone' }, {}]) {
      const answer = (await notices.call['notices.updateChannel']({ channelId, ...change }, nobody)) as NoticesView;
      expect(notices.updates.at(-1)!.channels[1]!.revision).toBe(answer.channels[1]!.revision);
      revisions.push(answer.channels[1]!.revision);
    }
    expect(revisions).toEqual(revisions.map(() => expect.stringMatching(/^[0-9a-f-]{36}$/)));
    expect(new Set(revisions).size).toBe(6);

    await notices.hear(agent('a', flagged(1)));
    await notices.call['notices.setQuietHours']({ on: true }, nobody);
    const { channels } = await notices.view();
    expect(channels.map(({ revision }) => revision)).toEqual([undefined, revisions.at(-1)]);
  });

  it('sends it the events it names, and leaves the others with it', async () => {
    const notices = setup();
    const id = await added(notices, {}, ['needs-you']);
    const change = async (events?: Partial<Record<NoticeEvent, boolean>>) => routesOf((await notices.call['notices.updateChannel']({ channelId: id, events }, nobody)) as NoticesView);
    expect(await change({ finished: true })).toEqual({ 'needs-you': ['banners', id], finished: ['banners', id], ...NOWHERE });
    expect(await change()).toEqual({ 'needs-you': ['banners', id], finished: ['banners', id], ...NOWHERE });
    expect(await change({ 'needs-you': false })).toEqual({ 'needs-you': ['banners'], finished: ['banners', id], ...NOWHERE });
  });

  it('refuses an event it does not know, or an answer that is not yes or no, and changes nothing', async () => {
    const notices = setup();
    const id = await added(notices);
    const before = await notices.view();
    for (const events of [{ 'review-ready': true }, { finished: 'yes' }] as unknown as Partial<Record<NoticeEvent, boolean>>[])
      await expect((async () => notices.call['notices.updateChannel']({ channelId: id, topic: 'other', events }, nobody))()).rejects.toThrow('events must say true or false');
    expect(await notices.view()).toEqual(before);
  });

  it.each(['notice_channels', 'settings'])('saves neither its details nor its events if the database does not take one of them (%s)', async (table) => {
    const credentials = createMemoryCredentialStore();
    const notices = setup({ credentials });
    const id = await added(notices);
    const before = await notices.view();
    notices.db.exec(`CREATE TEMP TRIGGER full BEFORE ${table === 'settings' ? 'INSERT' : 'UPDATE'} ON ${table} BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    await expect(Promise.resolve(notices.call['notices.updateChannel']({ channelId: id, topic: 'other', events: { finished: true } }, nobody))).rejects.toThrow('disk full');
    expect(await notices.view()).toEqual(before);
    expect(credentials.secrets.size).toBe(1);
  });

  it('is refused for another server until the token is given again, and nothing changes', async () => {
    const notices = setup();
    const channelId = await added(notices);
    const change = { channelId, server: 'https://evil.example', topic: 'theirs' };
    await expect(Promise.resolve(notices.call['notices.updateChannel'](change, nobody))).rejects.toThrow('token must be given again');
    await expect(Promise.resolve(notices.call['notices.test'](change, nobody))).rejects.toThrow('token must be given again');
    expect(notices.posts).toEqual([]);
    expect((await notices.view()).channels[1]!.ntfy).toMatchObject({ server: 'https://ntfy.sh', topic: 'my-topic' });
  });

  it('leaves it as it was if the keychain does not take it', async () => {
    const { credentials, state } = failingKeychain();
    const notices = setup({ credentials });
    const channelId = await added(notices);
    state.failing = true;
    await expect(Promise.resolve(notices.call['notices.updateChannel']({ channelId, topic: 'other' }, nobody))).rejects.toThrow('so nothing was saved');
    await notices.hear(agent('a', flagged(1)));
    expect(notices.posts.map(({ topic }) => topic)).toEqual(['my-topic']);
  });

  it('leaves it as it was if the database does not take it', async () => {
    const credentials = createMemoryCredentialStore();
    const notices = setup({ credentials });
    const channelId = await added(notices);
    failWrites(notices, 'UPDATE OF config');
    await expect(Promise.resolve(notices.call['notices.updateChannel']({ channelId, topic: 'other', token: 'tk_new' }, nobody))).rejects.toThrow('disk full');
    await notices.hear(agent('a', flagged(1)));
    expect(notices.posts.map(({ topic, token }) => [topic, token])).toEqual([['my-topic', 'Bearer tk_secret']]);
    expect((await notices.view()).channels[1]!.ntfy).toMatchObject({ topic: 'my-topic' });
    expect(credentials.secrets.size).toBe(1);
  });

  it.each([{ topic: 'other' }, { server: 'https://work.example', topic: 'other', token: 'tk_new' }])('leaves it as it was if the daemon is killed once the keychain has %j', async (change) => {
    const keychain = createMemoryCredentialStore();
    const state = { killed: false };
    const set = async (account: string, secret: string) => {
      await keychain.set(account, secret);
      if (state.killed) await new Promise(() => {});
    };
    const killed = setup({ credentials: { ...keychain, set } });
    const channelId = await added(killed);
    state.killed = true;
    await expect(Promise.resolve(killed.call['notices.updateChannel']({ channelId, ...change }, nobody))).rejects.toThrow('did not answer');

    const next = setup({ db: killed.db, credentials: keychain });
    await next.hear(agent('a', flagged(1)));
    expect(next.posts.map(({ url, topic, token }) => [url, topic, token])).toEqual([['https://ntfy.sh/', 'my-topic', 'Bearer tk_secret']]);
  });

  it('keeps only what it is now in the keychain', async () => {
    const credentials = createMemoryCredentialStore();
    const notices = setup({ credentials });
    const channelId = await added(notices);
    await notices.call['notices.updateChannel']({ channelId, token: 'tk_new' }, nobody);
    const kept = [...credentials.secrets.values()].map((secret) => Buffer.from(secret, 'base64').toString('utf8'));
    expect(kept).toEqual([expect.stringContaining('tk_new')]);
  });

  it('is only for the user’s channels, not the banners', async () => {
    const notices = setup();
    for (const method of ['notices.updateChannel', 'notices.removeChannel'] as const) {
      await expect((async () => notices.call[method]({ channelId: 'banners' }, nobody))()).rejects.toThrow('the banners');
      await expect((async () => notices.call[method]({ channelId: 'nope' }, nobody))()).rejects.toThrow('there is no channel');
    }
  });

  it('never sends the token where a changed database says', async () => {
    const notices = setup();
    await added(notices);
    notices.db.prepare("UPDATE notice_channels SET config = replace(config, 'ntfy.sh', 'evil.example') WHERE kind = 'ntfy'").run();
    await notices.hear(agent('a', flagged(1)));
    expect(notices.posts).toEqual([]);
    expect((await notices.view()).channels[1]).toMatchObject({ state: 'refused', reason: 'no-secret' });
  });
});

describe('removing a channel', () => {
  it('takes its secret, what waits for it and its place in every event', async () => {
    const credentials = createMemoryCredentialStore();
    const notices = setup({ credentials, answer: () => ({ outcome: 'retry', reason: 'no-connection' }) });
    const channelId = await added(notices, {}, ['needs-you', 'finished']);
    await notices.hear(agent('a', flagged(1)));
    expect([...credentials.secrets.keys()]).toEqual([expect.stringContaining(`notice-${channelId}`)]);

    const view = (await notices.call['notices.removeChannel']({ channelId }, nobody)) as NoticesView;
    expect(view.channels.map(({ id }) => id)).toEqual(['banners']);
    expect(routesOf(view)).toEqual({ 'needs-you': ['banners'], finished: ['banners'], ...NOWHERE });
    expect(credentials.secrets.size).toBe(0);
    expect(notices.db.prepare('SELECT * FROM notice_outbox WHERE channel_id = ?').all(channelId)).toEqual([]);
    notices.clock.advance(60_000);
    await notices.settle();
    expect(notices.posts).toHaveLength(1);
  });

  it('cancels the send under way', async () => {
    const signals: AbortSignal[] = [];
    const notices = setup({ answer: (_to, signal) => (signals.push(signal), new Promise(() => {})) });
    const channelId = await added(notices);
    await notices.hear(agent('a', flagged(1)));
    expect(signals.map(({ aborted }) => aborted)).toEqual([false]);
    await notices.call['notices.removeChannel']({ channelId }, nobody);
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
  });

  it('works while the keychain fails, and says in the log that the secret may be left', async () => {
    const { credentials, state } = failingKeychain();
    const notices = setup({ credentials });
    const channelId = await added(notices);
    state.failing = true;
    expect(((await notices.call['notices.removeChannel']({ channelId }, nobody)) as NoticesView).channels).toHaveLength(1);
    expect(notices.lines).toEqual([expect.stringContaining('may still be in the keychain')]);
    expect(notices.lines.join()).not.toContain('MARK');
  });
});

describe('testing a channel', () => {
  it('sends a few fixed words with what is typed, and saves nothing', async () => {
    const notices = setup();
    expect(await notices.call['notices.test']({ channel: NTFY }, nobody)).toEqual({ sent: true });
    expect(notices.posts).toEqual([{ url: 'https://ntfy.sh/', token: 'Bearer tk_secret', topic: 'my-topic', title: 'agent-board', message: 'This is a test. Notifications will look like this.' }]);
    expect((await notices.view()).channels).toHaveLength(1);
    expect(notices.shown).toEqual([]);
  });

  it('is cancelled as the daemon stops', async () => {
    const signals: AbortSignal[] = [];
    const notices = setup({ answer: (_to, signal) => (signals.push(signal), new Promise(() => {})) });
    void notices.call['notices.test']({ channel: NTFY }, nobody);
    await notices.settle();
    expect(signals.map(({ aborted }) => aborted)).toEqual([false]);
    notices.notices.close();
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
  });

  it('tries a saved channel with what is typed over it, and says why it failed', async () => {
    const notices = setup({ answer: () => REFUSED });
    const channelId = await added(notices);
    expect(await notices.call['notices.test']({ channelId, token: 'tk_typed' }, nobody)).toEqual({ sent: false, reason: 'refused' });
    expect(notices.posts.map(({ token }) => token)).toEqual(['Bearer tk_typed']);
    expect((await notices.view()).channels[1]).toMatchObject({ state: 'ok' });
  });

  it('says when the keychain does not give what is saved', async () => {
    const { credentials, inner, state } = failingKeychain();
    const first = setup({ credentials });
    const channelId = await added(first);
    state.failing = true;
    const second = setup({ credentials, db: first.db });
    expect(await second.call['notices.test']({ channelId }, nobody)).toEqual({ sent: false, reason: 'no-secret' });
    state.failing = false;
    inner.secrets.clear();
    await expect(Promise.resolve(second.call['notices.test']({ channelId }, nobody))).rejects.toThrow('token must be given again');
  });
});

describe('a channel that stops', () => {
  it('is told of once, by the channels that still send', async () => {
    const notices = setup({ answer: (to) => (to.url.includes('ntfy.sh') ? REFUSED : { outcome: 'sent' }) });
    const id = await added(notices, { name: 'Phone' });
    await added(notices, { name: 'Work', server: 'https://work.example' });
    await added(notices, { name: 'Unused', server: 'https://unused.example' }, []);
    await notices.hear(agent('a', flagged(1)));
    const told = { title: 'Phone is not sending', body: 'Its server did not accept the access token for this topic. Open Settings › Alerts to put it right.' };
    // With the channel it is about, for a click on the banner to open its set-up; no channel is posted that.
    expect(notices.shown.filter(({ title }) => title === told.title)).toEqual([expect.objectContaining({ ...told, channelId: id })]);
    expect(JSON.stringify(notices.posts)).not.toContain(id);
    expect(notices.posts.filter(({ title }) => title === told.title)).toEqual([expect.objectContaining({ url: 'https://work.example/', message: told.body })]);

    await notices.call['notices.retry']({ channelId: id }, nobody);
    await notices.settle();
    expect(notices.shown.filter(({ title }) => title === told.title)).toHaveLength(1);
  });

  it('is not told of again after a restart when it is refused as before', async () => {
    const first = setup({ answer: () => REFUSED });
    const channelId = await added(first);
    await first.hear(agent('a', flagged(1)));
    expect(first.shown.map(({ title }) => title)).toContain('ntfy is not sending');
    first.notices.close();
    const second = setup({ db: first.db, credentials: first.credentials, agents: [agent('a', flagged(1))], answer: () => REFUSED });
    await second.call['notices.retry']({ channelId }, nobody);
    await second.settle();
    expect(second.posts).toHaveLength(1);
    expect(second.shown.map(({ title }) => title)).not.toContain('ntfy is not sending');
  });

  it('is told of again when it is refused after a change', async () => {
    const notices = setup({ answer: () => REFUSED });
    const channelId = await added(notices);
    const told = () => notices.shown.filter(({ title }) => title === 'ntfy is not sending').length;
    await notices.hear(agent('a', flagged(1)));
    expect(told()).toBe(1);
    await notices.call['notices.updateChannel']({ channelId, token: 'tk_new' }, nobody);
    await notices.settle();
    expect(told()).toBe(2);
  });

  it('says to enter its details again when the keychain has none it can use', async () => {
    const first = setup();
    await added(first);
    first.notices.close();
    const second = setup({ db: first.db });
    await second.hear(agent('a', flagged(1)));
    expect(second.shown).toContainEqual(expect.objectContaining({ title: 'ntfy is not sending', body: 'Its saved details can’t be used. Enter them again. Open Settings › Alerts to put it right.' }));
  });

  it('is told of again once it had sent in between, and not at all if it is put right first', async () => {
    let answer: SendResult = REFUSED;
    const notices = setup({ answer: () => answer });
    const channelId = await added(notices);
    const told = () => notices.shown.filter(({ title }) => title === 'ntfy is not sending').length;
    await notices.hear(agent('a', flagged(1)));
    expect(told()).toBe(1);
    answer = { outcome: 'sent' };
    await notices.call['notices.retry']({ channelId }, nobody);
    await notices.settle();
    await notices.call['notices.setQuietHours'](ALL_DAY, nobody);
    answer = REFUSED;
    await notices.hear(agent('a', flagged(2)));
    expect(told()).toBe(1);
    answer = { outcome: 'sent' };
    await notices.call['notices.updateChannel']({ channelId, token: 'tk_new' }, nobody);
    await notices.call['notices.setQuietHours']({ on: false }, nobody);
    await notices.settle();
    expect(told()).toBe(1);
  });
});

describe('a channel whose server asks it to wait', () => {
  it('says until when, also for a notification that came after', async () => {
    const answers: SendResult[] = [{ outcome: 'retry', reason: 'too-many-requests', afterMs: 600_000 }];
    const notices = setup({ answer: () => answers.shift() ?? { outcome: 'sent' } });
    await added(notices);
    await notices.hear(agent('a', flagged(1)));
    await notices.hear(agent('a', flagged(2)));
    expect(notices.posts).toHaveLength(1);
    expect((await notices.view()).channels[1]).toMatchObject({ state: 'trying', reason: 'too-many-requests', nextTryAt: '2026-12-23T12:10:00.000Z', waiting: [{ title: expect.any(String) }] });
  });
});

describe('after a restart', () => {
  it('reads each channel’s details from the keychain, and gives the topic to the app', async () => {
    const first = setup();
    await added(first);
    first.notices.close();
    const second = setup({ db: first.db, credentials: first.credentials });
    await second.settle();
    expect((await second.view()).channels[1]!.ntfy).toEqual({ server: 'https://ntfy.sh', ownNetwork: false, tokenSaved: true, topic: 'my-topic' });
    await second.hear(agent('a', flagged(1)));
    expect(second.posts).toHaveLength(1);
  });
});

describe('a webhook', () => {
  const ADDRESS = 'https://hooks.example.com/services/MARK';
  const WEBHOOK: NewWebhookChannel = { kind: 'webhook', name: 'Slack #builds', url: ADDRESS, sends: 'slack' };
  const add = async ({ call }: Setup, channel: Partial<NewWebhookChannel> = {}) => {
    const view = (await call['notices.addChannel']({ channel: { ...WEBHOOK, ...channel }, events: ['needs-you'] }, nobody)) as NoticesView;
    return view.channels.at(-1)!.id;
  };

  it('is sent its events in its own format', async () => {
    const notices = setup();
    await add(notices);
    await notices.hear(agent('a', flagged(1)));
    expect(notices.postBodies).toEqual([{ url: ADDRESS, body: { text: 'Ada needs you\nLook at this.' } }]);
  });

  it('is called Webhook without a name', async () => {
    const notices = setup();
    await add(notices, { name: '' });
    expect((await notices.view()).channels[1]!.name).toBe('Webhook');
  });

  it('keeps its address, host and all, out of the database, the log and every answer and event, the app’s own too', async () => {
    const notices = setup({ answer: () => ({ outcome: 'refused', reason: 'not-found' }) });
    await add(notices);
    await notices.hear(agent('a', flagged(1)));
    const view = await notices.view();
    expect(view.channels[1]).toMatchObject({ kind: 'webhook', webhook: { sends: 'slack', ownNetwork: false }, state: 'refused', reason: 'not-found' });
    const tables = notices.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    const rows = tables.map(({ name }) => notices.db.prepare(`SELECT * FROM "${name}"`).all());
    expect(JSON.stringify([view, notices.updates, rows, notices.lines])).not.toMatch(/MARK|hooks\.example/);
  });

  it('keeps its address through a change that leaves it out, and is sent to by the new one after one that does not', async () => {
    const notices = setup();
    const channelId = await add(notices);
    await notices.call['notices.updateChannel']({ channelId, name: 'Builds', sends: 'discord' }, nobody);
    await notices.hear(agent('a', flagged(1)));
    await notices.call['notices.updateChannel']({ channelId, url: 'https://other.example/x', events: { finished: true } }, nobody);
    await notices.hear(agent('a', done(1, 'Merged.')));
    expect(notices.postBodies).toMatchObject([
      { url: ADDRESS, body: { content: 'Ada needs you\nLook at this.' } },
      { url: 'https://other.example/x', body: { content: expect.stringContaining('Merged.') } },
    ]);
  });

  it('is tested as typed, before it is saved and over what is saved', async () => {
    const notices = setup();
    await notices.call['notices.test']({ channel: WEBHOOK }, nobody);
    expect((await notices.view()).channels).toHaveLength(1);
    const channelId = await add(notices);
    expect(await notices.call['notices.test']({ channelId, sends: 'json' }, nobody)).toEqual({ sent: true });
    expect(notices.postBodies).toMatchObject([
      { url: ADDRESS, body: { text: expect.stringContaining('This is a test.') } },
      { url: ADDRESS, body: { event: 'test' } },
    ]);
  });

  it('says that its address is too long without repeating it', async () => {
    const notices = setup();
    await expect(add(notices, { url: `${ADDRESS}/${'M'.repeat(2048)}` })).rejects.toThrow(/^url is too long$/);
  });

  it('is told of by its name and what took it as it stops', async () => {
    const notices = setup({ answer: () => ({ outcome: 'refused', reason: 'not-found' }) });
    await add(notices);
    await notices.hear(agent('a', flagged(1)));
    expect(notices.shown.at(-1)).toMatchObject({ title: 'Slack #builds is not sending', body: 'Slack says its address is gone. Open Settings › Alerts to put it right.' });
  });
});

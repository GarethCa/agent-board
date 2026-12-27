import { describe, expect, it } from 'vitest';
import { agent, ALL_DAY, done, flagged, prompt, setup } from '../../test/notices-setup.ts';
import type { NoticesView } from '../protocol.ts';
import { APP_BACK_MS } from './channels.ts';

describe('telling the user', () => {
  it('sends a new request to every app that asked, and none to one that did not', async () => {
    const { connect, hear, bodies } = setup();
    const second = connect();
    await hear(agent('a', flagged(1, 'Look at this.')));

    expect(bodies()).toEqual(['Look at this.']);
    expect(second.bodies()).toEqual(['Look at this.']);
  });

  it('tells of each request once, however often its agent is heard', async () => {
    const { hear, bodies } = setup();
    await hear(agent('a', flagged(1)));
    await hear(agent('a', flagged(1)));
    expect(bodies()).toEqual(['Look at this.']);
  });

  it('goes by the switches for an older app that asked for its banners always', async () => {
    const { call, caller, hear, set, bodies } = setup();
    await call['notices.get']({ banners: 'always' as never }, caller);
    await hear(agent('a', flagged(1, 'First')));
    set({ notifications: false });
    await hear(agent('a', flagged(2, 'Second')));

    expect(bodies()).toEqual(['First']);
  });

  it('makes no banner while no app is connected', async () => {
    const { clock, hear, view, close, connect, settle, notices } = setup();
    close();
    clock.advance(APP_BACK_MS);
    await hear(agent('a', flagged(1)));

    expect((await view()).channels[0]!.waiting).toEqual([]);
    expect(notices.busy()).toBe(false);
    const back = connect();
    await settle();
    expect(back.bodies()).toEqual([]);
  });

  it('follows the switches: all off, or finished work alone', async () => {
    const { set, hear, bodies } = setup({ settings: { alertBanners: false } });
    await hear(agent('a', done(1, 'Merged.')));
    await hear(agent('a', { ...done(1, 'Merged.'), ...flagged(1, 'First') }));
    set({ notifications: false });
    await hear(agent('a', flagged(2, 'Second')));

    expect(bodies()).toEqual(['First']);
  });

  it("changes no switch as a channel's events change, and shows no banner with the notifications switch left off", async () => {
    const { call, caller, connect, hear, settle, settings } = setup({ settings: { notifications: false }, app: false });
    const app = connect();
    const view = (await call['notices.addChannel']({ channel: { kind: 'ntfy', server: 'https://ntfy.sh', topic: 'my-topic' }, events: [] }, caller)) as NoticesView;
    await call['notices.updateChannel']({ channelId: view.channels.at(-1)!.id, events: { 'needs-you': true, finished: true } }, caller);
    await settle();
    const before = app.bodies().length;
    await hear(agent('a', flagged(1, 'First')));
    await hear(agent('a', { ...flagged(1, 'First'), ...done(1, 'Merged.') }));

    expect(app.bodies().slice(before)).toEqual([]);
    expect(settings()).toMatchObject({ notifications: false, alertBanners: true });
  });

  it("shows an app that lost its connection for a moment what was asked meanwhile", async () => {
    const { clock, close, connect, hear, settle } = setup();
    clock.advance(10 * APP_BACK_MS);
    close();
    await hear(agent('a', flagged(1, 'While it was away')));
    clock.advance(1000);
    const back = connect();
    await settle();
    expect(back.bodies()).toEqual(['While it was away']);
  });

  it('adds no time to a flag that becomes the user\'s long after it was raised, and tells of it again as it returns', async () => {
    const { clock, hear, bodies } = setup();
    const flag = (to: 'user' | 'orchestrator') => agent('a', { flag: { ...flagged(1, 'Approve?').flag!, to } });
    await hear(flag('orchestrator'));
    clock.advance(5 * 60_000);
    await hear(flag('user'));
    expect(bodies()).toEqual(['Approve?']);

    clock.advance(60_000);
    await hear(flag('orchestrator'));
    clock.advance(60_000);
    await hear(flag('user'));
    expect(bodies()).toEqual(['Approve?', 'Approve?']);
  });
});

describe('quiet hours', () => {
  it('holds what waits for them, says until when, and sends it as they are turned off', async () => {
    const { call, caller, hear, bodies, view, settle, notices } = setup();
    await call['notices.setQuietHours'](ALL_DAY, caller);
    await hear(agent('a', done(1, 'Merged.')));
    await hear(agent('a', { ...done(1, 'Merged.'), ...flagged(1, 'Needs you goes anyway') }));

    expect(bodies()).toEqual(['Needs you goes anyway']);
    expect((await view()).channels[0]!.waiting).toEqual([{ id: expect.any(String), event: 'finished', title: 'Ada is done', at: '2026-12-23T12:00:00.000Z', heldUntil: expect.any(String) }]);
    expect(notices.busy()).toBe(true);

    await call['notices.setQuietHours']({ on: false }, caller);
    await settle();
    expect(bodies()).toEqual(['Needs you goes anyway', 'Merged.']);
  });

  it('drops a request answered before it could be sent, or whose agent is removed', async () => {
    const { call, caller, hear, remove, view, bodies, settle } = setup({ agents: [agent('a'), agent('b')] });
    await call['notices.setEvent']({ event: 'needs-you', inQuietHours: 'wait' }, caller);
    await call['notices.setQuietHours'](ALL_DAY, caller);
    await hear(agent('a', flagged(1, 'A')));
    await hear(agent('b', flagged(2, 'B')));
    expect((await view()).channels[0]!.waiting).toHaveLength(2);

    await hear(agent('a'));
    await remove('b');
    expect((await view()).channels[0]!.waiting).toEqual([]);
    await call['notices.setQuietHours']({ on: false }, caller);
    await settle();
    expect(bodies()).toEqual([]);
  });

  it('refuses what is not a time or a choice of days', () => {
    const { call, caller } = setup();
    expect(() => call['notices.setQuietHours']({ from: '25:00' }, caller)).toThrow(/time of day/);
    expect(() => call['notices.setQuietHours']({ days: 'mondays' as never }, caller)).toThrow(/days must be one of/);
  });

  it('names the prompt that still stands once the one it waited for is answered', async () => {
    const { call, caller, hear, bodies, settle } = setup();
    await call['notices.setEvent']({ event: 'needs-you', inQuietHours: 'wait' }, caller);
    await call['notices.setQuietHours'](ALL_DAY, caller);
    await hear(agent('a', { permissions: [prompt('p1', 'rm A')] }));
    await hear(agent('a', { permissions: [prompt('p1', 'rm A'), prompt('p2', 'rm B')] }));
    await hear(agent('a', { permissions: [prompt('p2', 'rm B')] }));

    await call['notices.setQuietHours']({ on: false }, caller);
    await settle();
    expect(bodies()).toEqual(['Bash: rm B']);
  });

  it('lets a held banner go once the app is closed, and the daemon with it', async () => {
    const { call, caller, clock, close, hear, notices, settle, view } = setup();
    await call['notices.setQuietHours'](ALL_DAY, caller);
    await hear(agent('a', done(1, 'Merged.')));
    close();
    await settle();
    expect(notices.busy()).toBe(true);

    for (let gone = 0; gone < APP_BACK_MS + 60_000; gone += 1000) {
      clock.advance(1000);
      await settle();
    }
    expect(notices.busy()).toBe(false);
    expect((await view()).channels[0]).toMatchObject({ state: 'ok', waiting: [] });
  });
});

describe('a restart', () => {
  it('sends what waited, once, and tells of nothing asked before it', async () => {
    const before = setup();
    await before.call['notices.setEvent']({ event: 'needs-you', inQuietHours: 'wait' }, before.caller);
    await before.call['notices.setQuietHours'](ALL_DAY, before.caller);
    const asking = agent('a', flagged(1, 'Held'));
    await before.hear(asking);
    before.notices.close();

    const after = setup({ db: before.db, clock: before.clock, agents: [asking, agent('b', flagged(2, 'Asked while it was down'))] });
    await after.call['notices.setQuietHours']({ on: false }, after.caller);
    await after.settle();
    after.notices.close();
    const again = setup({ db: before.db, clock: before.clock, agents: [asking] });
    await again.settle();

    expect(after.bodies()).toEqual(['Held']);
    expect(again.bodies()).toEqual([]);
  });

  it('keeps a banner a moment for the app to come back, then lets it go', async () => {
    const back = setup({ app: false });
    await back.hear(agent('a', flagged(1, 'Soon')));
    expect(back.notices.busy()).toBe(true);
    const app = back.connect();
    await back.settle();
    expect(app.bodies()).toEqual(['Soon']);

    const alone = setup({ app: false });
    await alone.hear(agent('a', flagged(1)));
    for (let gone = 0; gone < 2 * APP_BACK_MS; gone += 1000) {
      alone.clock.advance(1000);
      await alone.settle();
    }
    expect((await alone.view()).channels[0]).toMatchObject({ waiting: [], state: 'ok' });
    expect(alone.notices.busy()).toBe(false);
  });

  it('keeps what waits for quiet hours, and shows what is new as the app comes back', async () => {
    const before = setup();
    await before.call['notices.setQuietHours'](ALL_DAY, before.caller);
    const finished = agent('a', done(1, 'Held'));
    await before.hear(finished);
    before.notices.close();

    const after = setup({ app: false, db: before.db, clock: before.clock, agents: [finished] });
    await after.hear({ ...finished, ...flagged(1, 'New') });
    const back = after.connect();
    await after.settle();
    expect(back.bodies()).toEqual(['New']);

    await after.call['notices.setQuietHours']({ on: false }, after.caller);
    await after.settle();
    expect(back.bodies()).toEqual(['New', 'Held']);
  });

  it('shows nothing it kept to an app that comes back with its switch off', async () => {
    const { connect, hear, settle, view } = setup({ settings: { notifications: false }, app: false });
    await hear(agent('a', flagged(1)));
    const back = connect();
    await settle();
    expect(back.bodies()).toEqual([]);
    expect((await view()).channels[0]).toMatchObject({ state: 'ok', waiting: [] });
  });
});

describe('the settings', () => {
  it('start from the old switches, and change them as they are changed', async () => {
    const { view, call, caller, settings, set } = setup({ settings: { alertBanners: false } });
    expect((await view()).events).toEqual([
      { event: 'needs-you', channels: ['banners'], inQuietHours: 'send' },
      { event: 'finished', channels: [], inQuietHours: 'wait' },
      { event: 'stuck', channels: [], inQuietHours: 'wait' },
      { event: 'merged', channels: [], inQuietHours: 'wait' },
    ]);

    await call['notices.setEvent']({ event: 'finished', channels: ['banners'] }, caller);
    expect(settings()).toMatchObject({ notifications: true, alertBanners: true });
    await call['notices.setEvent']({ event: 'needs-you', channels: [] }, caller);
    expect(settings()).toMatchObject({ notifications: false, alertBanners: true });
    // Finished work alone is more than the switches can say: the route is what counts.
    expect((await view()).events.map((each) => each.channels)).toEqual([[], ['banners'], [], []]);

    set({ notifications: true });
    expect((await view()).events.map((each) => each.channels)).toEqual([['banners'], ['banners'], [], []]);
  });

  it('refuse an unknown event or channel, and tell the apps of each change', async () => {
    const { call, caller, updates } = setup();
    expect(() => call['notices.setEvent']({ event: 'merges' as never }, caller)).toThrow(/event must be one of/);
    expect(() => call['notices.setEvent']({ event: 'finished', channels: ['slack'] }, caller)).toThrow(/there is no channel slack/);
    expect(() => call['notices.retry']({ channelId: 'slack' }, caller)).toThrow(/there is no channel slack/);
    expect(() => call['notices.drop']({ channelId: 'slack' }, caller)).toThrow(/there is no channel slack/);

    await call['notices.setEvent']({ event: 'finished', inQuietHours: 'send' }, caller);
    expect(updates.at(-1)!.events[1]).toEqual({ event: 'finished', channels: ['banners'], inQuietHours: 'send' });
  });

  it('leave the switch of the event that was not set as it was, with notifications off too', async () => {
    const { call, caller, connect, hear, settings, view } = setup({ settings: { notifications: false, alertBanners: true }, app: false });
    const app = connect();
    await call['notices.setEvent']({ event: 'needs-you', channels: [] }, caller);
    expect(settings()).toMatchObject({ notifications: false, alertBanners: true });
    await hear(agent('a', done(1, 'Merged.')));
    expect(app.bodies()).toEqual([]);

    // Turning them on brings finished work's back, as the notifications switch does.
    await call['notices.setEvent']({ event: 'needs-you', channels: ['banners'] }, caller);
    expect(settings()).toMatchObject({ notifications: true, alertBanners: true });
    expect((await view()).events.map((each) => each.channels)).toEqual([['banners'], ['banners'], [], []]);

    // Turning them off again takes only their own.
    await call['notices.setEvent']({ event: 'needs-you', channels: [] }, caller);
    expect((await view()).events.map((each) => each.channels)).toEqual([[], ['banners'], [], []]);
  });

  it('hold for each event set by itself', async () => {
    const { call, caller, hear, bodies } = setup();
    await call['notices.setEvent']({ event: 'finished', channels: [] }, caller);
    await hear(agent('a', flagged(1, 'Needs you was left as it was')));
    await call['notices.setEvent']({ event: 'needs-you', channels: [] }, caller);
    await hear(agent('a', { ...flagged(2, 'Turned off'), ...done(1, 'Turned off') }));

    expect(bodies()).toEqual(['Needs you was left as it was']);
  });

  it('come with what waits, each time one more does', async () => {
    const { hear, updates } = setup({ agents: [agent('a'), agent('b')], app: false });
    await hear(agent('a', flagged(1)));
    await hear(agent('b', flagged(2)));
    expect(updates.at(-1)!.channels[0]).toMatchObject({ state: 'trying', waiting: [{}, {}] });
  });

  it('say a channel is trying only while one is to be tried again, not while one waits for quiet hours', async () => {
    const { call, caller, hear, view } = setup({ agents: [agent('a'), agent('b')], app: false });
    await call['notices.setQuietHours'](ALL_DAY, caller);
    await hear(agent('a', done(1, 'Merged.')));
    await hear(agent('b', flagged(1)));
    expect((await view()).channels[0]).toMatchObject({ state: 'trying', reason: 'no-connection' });
    await hear(agent('b'));
    expect((await view()).channels[0]).toMatchObject({ state: 'ok', reason: null, waiting: [{ event: 'finished' }] });
  });
});

describe('a channel that sends nothing until the user acts', () => {
  it('holds up no idle exit, and is tried again when they ask', async () => {
    const { db, hear, notices, call, caller, bodies, settle, view } = setup();
    db.prepare("UPDATE notice_channels SET state = 'refused', reason = 'failed' WHERE id = 'banners'").run();
    await hear(agent('a', flagged(1, 'Kept')));

    expect(bodies()).toEqual([]);
    expect(notices.busy()).toBe(false);
    expect((await view()).channels[0]).toMatchObject({ state: 'refused', waiting: [{ title: 'Ada needs you' }] });

    await call['notices.retry']({ channelId: 'banners' }, caller);
    await settle();
    expect(bodies()).toEqual(['Kept']);
  });

  it('has what waits for it dropped, all or one, when they ask', async () => {
    const { db, hear, call, caller, view } = setup({ agents: [agent('a'), agent('b'), agent('c')] });
    db.prepare("UPDATE notice_channels SET state = 'refused', reason = 'failed' WHERE id = 'banners'").run();
    for (const [i, id] of ['a', 'b', 'c'].entries()) await hear(agent(id, flagged(i + 1)));
    const [first] = (await view()).channels[0]!.waiting;

    const left = (await call['notices.drop']({ channelId: 'banners', id: first!.id }, caller)) as NoticesView;
    expect(left.channels[0]!.waiting).toHaveLength(2);
    const none = (await call['notices.drop']({ channelId: 'banners' }, caller)) as NoticesView;
    expect(none.channels[0]!.waiting).toEqual([]);
  });
});

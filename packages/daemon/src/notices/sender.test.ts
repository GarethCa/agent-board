import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createFakeClock, type FakeClock } from '../../test/fake-clock.ts';
import { migrate } from '../migrate.ts';
import type { NoticeEvent, QuietHours } from '../protocol.ts';
import type { Notice, SendResult } from './channels.ts';
import { createNoticeSender } from './sender.ts';
import { createNoticeStore, type WaitingRow } from './store.ts';

const MINUTE = 60_000;
const NIGHTS: QuietHours = { on: true, from: '22:00', until: '08:00', days: 'every-day' };

interface Setup {
  db?: DatabaseSync;
  clock?: FakeClock;
  quietHours?: QuietHours;
  /** What each send comes to, in turn; `sent` once they run out. */
  answers?: (SendResult | Promise<SendResult> | Error)[];
  wanted?: (row: WaitingRow) => boolean;
  /** What the keychain gives for a channel. */
  secretOf?: (channelId: string) => Promise<string | undefined>;
}

function setup({ db = new DatabaseSync(':memory:'), clock = createFakeClock(new Date(2026, 11, 23, 12, 0)), quietHours, answers = [], wanted = () => true, secretOf = async () => undefined }: Setup = {}) {
  migrate(db);
  const store = createNoticeStore(db, clock.now);
  const tried: { title: string; at: string }[] = [];
  const signals: AbortSignal[] = [];
  const secrets: (string | undefined)[] = [];
  const stopped: string[] = [];
  const time = () => new Date(clock.now()).toTimeString().slice(0, 8);
  const now = { quietHours: quietHours ?? { ...NIGHTS, on: false } };
  const kind = {
    send: async (notice: Notice, _config: unknown, secret: string | undefined, signal: AbortSignal) => {
      tried.push({ title: notice.notification.title, at: time() });
      signals.push(signal);
      secrets.push(secret);
      const answer = answers.shift() ?? { outcome: 'sent' as const };
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  const sender = createNoticeSender({
    store,
    kinds: { banners: kind, ntfy: kind, webhook: kind },
    secretOf: ({ id }) => secretOf(id),
    stopped: (channelId) => void stopped.push(channelId),
    quietHours: () => now.quietHours,
    inQuietHours: (event) => (event === 'finished' ? 'wait' : 'send'),
    current: (row) => (wanted(row) ? row : undefined),
    clock,
    changed: () => {},
    log: () => {},
  });
  const add = (title: string, event: NoticeEvent = 'needs-you', channel = 'banners') => {
    const added = store.add(`${channel}:${title}`, channel, event, { about: title, notification: { sessionId: 's1', kind: 'flagged', name: 'Ada', title, body: 'body' } }, new Date(clock.now()).toISOString());
    sender.pump(channel);
    return added;
  };
  /** Lets every send that is under way finish. */
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  /** Moves time on in steps, with each step's sends finishing in it. */
  const pass = async (ms: number, step = 1000) => {
    for (let gone = 0; gone < ms; gone += step) {
      clock.advance(Math.min(step, ms - gone));
      await settle();
    }
  };
  const addChannel = (id: string) => db.prepare("INSERT INTO notice_channels (id, kind, name, position) VALUES (?, 'banners', ?, 1)").run(id, id);
  return { db, clock, store, sender, tried, signals, secrets, stopped, add, settle, pass, now, addChannel, titles: () => tried.map((each) => each.title), times: () => tried.map((each) => each.at) };
}

const down: SendResult = { outcome: 'retry', reason: 'no-connection' };

describe('sending', () => {
  it('sends what is added, oldest first, one at a time', async () => {
    let finish: (result: SendResult) => void = () => {};
    const first = new Promise<SendResult>((resolve) => (finish = resolve));
    const { add, settle, titles, store } = setup({ answers: [first] });
    add('one');
    add('two');
    await settle();
    expect(titles()).toEqual(['one']);
    finish({ outcome: 'sent' });
    await settle();
    expect(titles()).toEqual(['one', 'two']);
    expect(store.waiting('banners')).toEqual([]);
    expect(store.channel('banners')).toMatchObject({ state: 'ok', lastSentAt: new Date(2026, 11, 23, 12, 0).toISOString() });
  });

  it('sends the same key once, also after it was sent', async () => {
    const { add, settle, titles } = setup();
    expect(add('one')).toBe(true);
    expect(add('one')).toBe(false);
    await settle();
    expect(add('one')).toBe(false);
    await settle();
    expect(titles()).toEqual(['one']);
  });

  it('keeps nothing of what one said once it is sent or dropped', async () => {
    const { db, add, settle, sender } = setup({ answers: [{ outcome: 'sent' }, down] });
    const kept = () => (db.prepare('SELECT key, state, content FROM notice_outbox ORDER BY id').all() as object[]).map((row) => ({ ...row }));
    add('sent');
    await settle();
    expect(kept()).toEqual([{ key: 'banners:sent', state: 'sent', content: '' }]);
    add('dropped');
    await settle();
    sender.drop('banners');
    expect(kept()).toEqual([{ key: 'banners:sent', state: 'sent', content: '' }]);
  });

  it('forgets one sent over a day ago as the next is sent, with no restart', async () => {
    const { db, add, settle, clock } = setup();
    const keys = () => db.prepare('SELECT key FROM notice_outbox ORDER BY id').all().map((row) => row.key);
    add('old');
    await settle();
    clock.advance(23 * 60 * MINUTE);
    add('newer');
    await settle();
    expect(keys()).toEqual(['banners:old', 'banners:newer']);
    clock.advance(2 * 60 * MINUTE);
    add('newest');
    await settle();
    expect(keys()).toEqual(['banners:newer', 'banners:newest']);
  });

  it('forgets one that nobody was there to see', async () => {
    const { add, settle, store, sender } = setup({ answers: [{ outcome: 'gone' }] });
    add('one');
    await settle();
    expect(store.waiting('banners')).toEqual([]);
    expect(store.channel('banners')).toMatchObject({ state: 'ok', lastSentAt: null });
    expect(sender.busy()).toBe(false);
  });

  it('drops one that is no longer wanted as its turn comes', async () => {
    const { add, settle, titles, store } = setup({ wanted: (row) => row.about !== 'answered' });
    add('answered');
    add('open');
    await settle();
    expect(titles()).toEqual(['open']);
    expect(store.waiting('banners')).toEqual([]);
  });
});

describe('a send that fails', () => {
  it('is tried again after 5 seconds, then twice as long each time, up to 5 minutes, for ever', async () => {
    const { add, pass, settle, times } = setup({ answers: Array(9).fill(down) });
    add('one');
    await settle();
    await pass(16 * MINUTE);
    expect(times()).toEqual(['12:00:00', '12:00:05', '12:00:15', '12:00:35', '12:01:15', '12:02:35', '12:05:15', '12:10:15', '12:15:15']);
  });

  it('says it is trying again and why, until one gets through', async () => {
    const { add, pass, settle, store, sender } = setup({ answers: [down] });
    add('one');
    await settle();
    expect(store.channel('banners')).toMatchObject({ state: 'trying', reason: 'no-connection' });
    expect(sender.busy()).toBe(true);
    await pass(5000);
    expect(store.channel('banners')).toMatchObject({ state: 'ok', reason: null });
    expect(sender.busy()).toBe(false);
  });

  it('waits as long as the server asks, up to an hour', async () => {
    const busy = (afterMs: number): SendResult => ({ outcome: 'retry', reason: 'too-many-requests', afterMs });
    const { add, pass, settle, times } = setup({ answers: [busy(10 * MINUTE), busy(5 * 60 * MINUTE)] });
    add('one');
    await settle();
    await pass(80 * MINUTE, 5000);
    expect(times()).toEqual(['12:00:00', '12:10:00', '13:10:00']);
  });

  it('keeps the order: what came after waits behind it', async () => {
    const { add, pass, settle, titles } = setup({ answers: [down] });
    add('one');
    await settle();
    add('two');
    await pass(4000);
    expect(titles()).toEqual(['one']);
    await pass(1000);
    expect(titles()).toEqual(['one', 'one', 'two']);
  });

  it('counts as failed when it throws, and never says what was thrown', async () => {
    const { add, settle, store } = setup({ answers: [new Error('connect ECONNREFUSED 10.0.0.1')] });
    add('one');
    await settle();
    expect(store.channel('banners')).toMatchObject({ state: 'trying', reason: 'failed' });
  });

  it('is given up on after 30 seconds, and tried again', async () => {
    const { add, pass, settle, store, signals, titles } = setup({ answers: [new Promise(() => {})] });
    add('one');
    await settle();
    await pass(29_000);
    expect(signals[0]!.aborted).toBe(false);
    await pass(1000);
    expect(signals[0]!.aborted).toBe(true);
    expect(store.channel('banners')).toMatchObject({ state: 'trying', reason: 'timed-out' });
    await pass(5000);
    expect(titles()).toEqual(['one', 'one']);
  });

  it("doesn't hold up another channel", async () => {
    const { add, settle, titles, addChannel } = setup({ answers: [new Promise(() => {})] });
    addChannel('phone');
    add('slow');
    add('quick', 'needs-you', 'phone');
    await settle();
    expect(titles()).toEqual(['slow', 'quick']);
  });
});

describe('a refused channel', () => {
  it('stops, and keeps what waits, until the user tries it again', async () => {
    const { add, pass, settle, titles, store, sender } = setup({ answers: [{ outcome: 'refused', reason: 'refused' }] });
    add('one');
    add('two');
    await settle();
    await pass(10 * MINUTE);
    expect(titles()).toEqual(['one']);
    expect(store.channel('banners')).toMatchObject({ state: 'refused', reason: 'refused' });
    expect(store.waiting('banners').map((row) => row.about)).toEqual(['one', 'two']);
    expect(sender.busy()).toBe(false);
    sender.retry('banners');
    await settle();
    expect(titles()).toEqual(['one', 'one', 'two']);
    expect(store.channel('banners')).toMatchObject({ state: 'ok', reason: null });
  });

  it('drops what waits when the user says so, all or one', async () => {
    const { add, settle, store, sender } = setup({ answers: [{ outcome: 'refused', reason: 'refused' }] });
    add('one');
    await settle();
    add('two');
    add('three');
    sender.drop('banners', String(store.waiting('banners')[1]!.id));
    expect(store.waiting('banners').map((row) => row.about)).toEqual(['one', 'three']);
    sender.drop('banners');
    expect(store.waiting('banners')).toEqual([]);
  });
});

it('tries a failed one at once when the user asks, and is not trying once it is dropped', async () => {
  const { add, settle, titles, store, sender } = setup({ answers: [down, down] });
  add('one');
  await settle();
  sender.retry('banners');
  await settle();
  expect(titles()).toEqual(['one', 'one']);
  sender.drop('banners');
  expect(store.channel('banners')).toMatchObject({ state: 'ok', reason: null });
  expect(sender.busy()).toBe(false);
});

describe('quiet hours', () => {
  const night = () => createFakeClock(new Date(2026, 11, 23, 23, 0));

  it('hold what waits for them, and send it oldest first as they end', async () => {
    const { add, pass, settle, tried, store, sender } = setup({ clock: night(), quietHours: NIGHTS });
    add('done one', 'finished');
    await pass(MINUTE);
    add('done two', 'finished');
    add('asks', 'needs-you');
    await settle();
    expect(tried).toEqual([{ title: 'asks', at: '23:01:00' }]);
    expect(store.waiting('banners').map((row) => row.heldUntil)).toEqual([new Date(2026, 11, 24, 8, 0).getTime(), new Date(2026, 11, 24, 8, 0).getTime()]);
    expect(sender.busy()).toBe(true);
    await pass(9 * 60 * MINUTE, MINUTE);
    expect(tried.slice(1)).toEqual([
      { title: 'done one', at: '08:00:00' },
      { title: 'done two', at: '08:00:00' },
    ]);
  });

  it('let go at once when the user turns them off', async () => {
    const { add, settle, titles, now, sender } = setup({ clock: night(), quietHours: NIGHTS });
    add('done', 'finished');
    await settle();
    expect(titles()).toEqual([]);
    now.quietHours = { ...NIGHTS, on: false };
    sender.pumpAll();
    await settle();
    expect(titles()).toEqual(['done']);
  });

  it('end on time after the machine slept through it', async () => {
    const { add, settle, titles, clock } = setup({ clock: night(), quietHours: NIGHTS });
    add('done', 'finished');
    await settle();
    clock.sleep(10 * 60 * MINUTE);
    await settle();
    expect(titles()).toEqual(['done']);
  });
});

describe('a wait the server asks for', () => {
  const busy: SendResult = { outcome: 'retry', reason: 'too-many-requests', afterMs: 10 * MINUTE };

  it('holds back what comes after it too, though the one it was asked for is answered meanwhile', async () => {
    const answered = new Set<string>();
    const { add, settle, pass, tried, sender } = setup({ answers: [busy], wanted: (row) => !answered.has(row.about) });
    add('one');
    await settle();
    answered.add('one');
    sender.pumpAll();
    add('two');
    await settle();
    expect(tried).toEqual([{ title: 'one', at: '12:00:00' }]);
    expect(sender.waitsUntil('banners')).toBe(new Date(2026, 11, 23, 12, 10).getTime());
    await pass(10 * MINUTE, 10_000);
    expect(tried.slice(1)).toEqual([{ title: 'two', at: '12:10:00' }]);
    expect(sender.waitsUntil('banners')).toBeUndefined();
  });

  it.each(['retry', 'restart'] as const)('is over when the user acts (%s)', async (act) => {
    const { add, settle, titles, sender } = setup({ answers: [busy] });
    add('one');
    await settle();
    sender[act]('banners');
    await settle();
    add('two');
    await settle();
    expect(titles()).toEqual(['one', 'one', 'two']);
  });

  it('holds back no other channel', async () => {
    const { add, addChannel, settle, titles } = setup({ answers: [busy] });
    addChannel('c2');
    add('one');
    await settle();
    add('two', 'needs-you', 'c2');
    await settle();
    expect(titles()).toEqual(['one', 'two']);
  });
});

describe('a restart', () => {
  it('sends what was waiting, and what was under way again', async () => {
    const first = setup({ answers: [new Promise(() => {})] });
    first.add('one');
    first.add('two');
    await first.settle();
    first.sender.close();
    expect(first.signals[0]!.aborted).toBe(true);
    const second = setup({ db: first.db, clock: first.clock });
    second.sender.pumpAll();
    await second.settle();
    expect(second.titles()).toEqual(['one', 'two']);
  });

  it("keeps a failed one's place in its waits", async () => {
    const first = setup({ answers: [down, down, down] });
    first.add('one');
    await first.settle();
    await first.pass(15_000);
    first.sender.close();
    const second = setup({ db: first.db, clock: first.clock });
    second.sender.pumpAll();
    await second.pass(19_000);
    expect(second.titles()).toEqual([]);
    await second.pass(1000);
    expect(second.times()).toEqual(['12:00:35']);
  });

  it('forgets a sent one after a day', async () => {
    const first = setup();
    first.add('one');
    await first.settle();
    first.clock.advance(25 * 60 * MINUTE);
    const second = setup({ db: first.db, clock: first.clock });
    expect(second.add('one')).toBe(true);
  });
});

describe("a channel's secret", () => {
  it('is given to each send, read before it', async () => {
    const { add, settle, secrets } = setup({ secretOf: async (id) => `secret of ${id}` });
    add('one');
    await settle();
    expect(secrets).toEqual(['secret of banners']);
  });

  it('that the keychain does not give is tried again, and the channel is not stopped for it', async () => {
    let answers = false;
    const { add, settle, pass, titles, store } = setup({ secretOf: () => (answers ? Promise.resolve('s') : Promise.reject(new Error('the keychain did not answer'))) });
    add('one');
    await settle();
    expect(titles()).toEqual([]);
    expect(store.channel('banners')).toMatchObject({ state: 'trying', reason: 'no-secret' });
    answers = true;
    await pass(5_000);
    expect(titles()).toEqual(['one']);
  });
});

describe('a channel that changes', () => {
  it('forgets the send under way, whose answer then counts for nothing, and sends again as it is now', async () => {
    let finish: (result: SendResult) => void = () => {};
    const { add, settle, titles, store, sender, signals, stopped } = setup({ answers: [new Promise<SendResult>((resolve) => (finish = resolve))] });
    add('one');
    await settle();
    sender.restart('banners');
    expect(signals[0]!.aborted).toBe(true);
    await settle();
    expect(titles()).toEqual(['one', 'one']);
    finish({ outcome: 'refused', reason: 'refused' });
    await settle();
    expect(store.channel('banners')).toMatchObject({ state: 'ok' });
    expect(stopped).toEqual([]);
  });

  it('says so each time a server refuses it', async () => {
    const refused: SendResult = { outcome: 'refused', reason: 'refused' };
    const { add, settle, stopped, sender } = setup({ answers: [refused, refused] });
    add('one');
    await settle();
    expect(stopped).toEqual(['banners']);
    sender.retry('banners');
    await settle();
    expect(stopped).toEqual(['banners', 'banners']);
  });
});

import { afterAll, describe, expect, it } from 'vitest';
import type { BoardItem, ClockData, ClockRun, ClockStatus } from '@agent-board/daemon/protocol';
import { clockCard, clockData, clockTethers, editedClock, presetCron, runningAgent } from './clocks';
import { itemNode } from './items/items';
import { galleryAgent } from './TileGallery';
import { tileNodeId } from './tiles';

const savedTz = process.env.TZ;
process.env.TZ = 'Europe/London';
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

/** Saturday 10 October 2026, 07:30 local time. */
const NOW = new Date(2026, 9, 10, 7, 30);

const data = (fields: Partial<ClockData> = {}): ClockData => ({ ...clockData({}), prompt: 'Check the deps', agent: 'a', ...fields });

const run = (outcome: ClockRun['outcome'], fields: Partial<ClockRun> = {}): ClockRun => ({
  id: 1,
  dueAt: '',
  firedAt: '',
  outcome,
  reason: null,
  sessionId: null,
  agentName: null,
  finishedAt: null,
  result: null,
  awaitsTurn: false,
  flag: null,
  ...fields,
});

const status = (fields: Partial<ClockStatus> = {}): ClockStatus => ({ id: 'c', nextRunAt: new Date(2026, 9, 10, 9).toISOString(), runs: [], skips: null, changes: [], ...fields });

const names: Record<string, string> = { a: 'Nightly deps check' };
const nameOf = (sessionId: string) => names[sessionId];

describe('editedClock', () => {
  const agent = { ...galleryAgent('waiting'), sessionId: 'a', description: 'Credentials are stored in the keychain.' };

  it('starts a new clock on the task typed for its agent', () => {
    expect(editedClock({ agent, typedTask: 'Check the deps' })).toEqual({ ...clockData({}), agent: 'a', prompt: 'Check the deps' });
  });

  it("starts a new clock with no prompt where its agent's description isn't a typed task", () => {
    expect(editedClock({ agent, typedTask: null })).toEqual({ ...clockData({}), agent: 'a', prompt: '' });
  });

  it("keeps an existing clock's own prompt", () => {
    expect(editedClock({ clockId: 'c', data: { cron: '@hourly', agent: 'a', prompt: 'Read the log' } })).toMatchObject({ cron: '@hourly', agent: 'a', prompt: 'Read the log' });
  });
});

describe('clockData', () => {
  it('fills in what is missing as a new clock has it', () => {
    expect(clockData({ cron: '@hourly', agent: 'a' })).toEqual({
      cron: '@hourly',
      enabled: true,
      does: 'message',
      hibernate: false,
      agent: 'a',
      prompt: '',
      fresh: { harness: 'claude', model: null, role: null, closeWhenDone: true },
      result: 'history',
      handoffTo: null,
      folded: false,
      startsFresh: false,
    });
  });

  it('carries on a conversation unless the clock says to start fresh', () => {
    expect(clockData({ cron: '@hourly', agent: 'a' }).startsFresh).toBe(false);
    expect(clockData({ cron: '@hourly', agent: 'a', startsFresh: true }).startsFresh).toBe(true);
  });
});

describe('clockCard', () => {
  it('says its check-ins are being skipped once its agent has been mid-turn through three of them, and needs you', () => {
    const card = (count: number, ...reasons: string[]) => {
      const skips = { count, since: new Date(2026, 9, 10, 7, 0).toISOString(), reasons: reasons.length === 0 ? ['it was still working'] : reasons };
      return clockCard(data({ cron: '*/10 * * * *' }), status({ runs: [run('skipped', { reason: skips.reasons[0]! })], skips }), nameOf, NOW);
    };
    expect(card(3)).toMatchObject({ detail: '→ Nightly deps check · skipped ×3 since 07:00 (still working)', stuck: true });
    expect(card(2)).toMatchObject({ detail: '→ Nightly deps check · next 09:00', stuck: false });
    expect(card(5, 'it was waiting for you')).toMatchObject({ detail: '→ Nightly deps check · next 09:00', stuck: false });
    expect(card(5, 'it was waiting for you', 'it was still working')).toMatchObject({
      detail: '→ Nightly deps check · skipped ×5 since 07:00 (waiting for you, still working)',
      stuck: true,
    });
  });

  it('says the schedule in words, the agent it messages and its next run', () => {
    expect(clockCard(data({ cron: '0 9 * * 1-5' }), status(), nameOf, NOW)).toEqual({
      words: 'Weekdays 09:00',
      detail: '→ Nightly deps check · next 09:00',
      who: '→ Nightly deps check',
      when: ' · next 09:00',
      soon: 'in 1h 30m',
      runs: [],
      running: false,
      stuck: false,
    });
  });

  it("names who it acts on as the start of its detail, the part a narrow card shortens; a clock that can't fire names no one", () => {
    expect(clockCard(data({ agent: 'gone' }), status(), nameOf, NOW)).toMatchObject({ who: '→ an agent no longer here', detail: '→ an agent no longer here · next 09:00' });
    expect(clockCard(data({ enabled: false }), status({ nextRunAt: null }), nameOf, NOW)).toMatchObject({ who: '→ Nightly deps check' });
    expect(clockCard(data({ agent: null }), status({ nextRunAt: null }), nameOf, NOW)).toMatchObject({ who: '', detail: 'not set: join it to an agent' });
  });

  it('splits every detail into who it acts on and the rest, whichever way the clock stands', () => {
    const fresh = { does: 'fresh' as const, agent: null, fresh: { harness: 'claude' as const, model: null, role: 'implementer', closeWhenDone: true } };
    const skips = { count: 4, since: new Date(NOW.getTime() - 3_600_000).toISOString(), reasons: ['it was still working'] };
    const cards = [
      clockCard(data(fresh), status({ runs: [run('running')] }), nameOf, NOW),
      clockCard(data({ enabled: false }), status({ nextRunAt: null }), nameOf, NOW),
      clockCard(data({ prompt: '' }), status({ nextRunAt: null }), nameOf, NOW),
      clockCard(data(fresh), status({ nextRunAt: null }), nameOf, NOW),
      clockCard(data({ cron: '*/10 * * * *' }), status({ skips }), nameOf, NOW),
      clockCard(data(), status(), nameOf, NOW),
    ];
    expect(cards.map((card) => [card.who, card.when])).toEqual([
      ['✦ fresh implementer', ' · running'],
      ['→ Nightly deps check', ' · off'],
      ['', 'not set: nothing to send'],
      ['✦ fresh implementer', ' · not set: put it in a zone'],
      ['→ Nightly deps check', expect.stringMatching(/^ · skipped ×4 since /)],
      ['→ Nightly deps check', ' · next 09:00'],
    ]);
    for (const card of cards) expect(card.detail).toBe(card.who + card.when);
  });

  it('says a fresh agent is running, and marks its last ten runs oldest first', () => {
    const runs = [run('running'), run('done'), run('failed'), run('skipped'), ...Array.from({ length: 10 }, () => run('started'))];
    const card = clockCard(data({ does: 'fresh', agent: null, fresh: { harness: 'claude', model: null, role: 'implementer', closeWhenDone: true } }), status({ runs }), nameOf, NOW);
    expect(card).toMatchObject({ detail: '✦ fresh implementer · running', soon: 'running', running: true });
    expect(card.runs).toEqual(['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'skip', 'fail', 'ok', 'run']);
  });

  it("says what it lacks while it can't fire, and when it is off", () => {
    expect(clockCard(data({ prompt: '' }), status({ nextRunAt: null }), nameOf, NOW)).toMatchObject({ detail: 'not set: nothing to send', soon: 'not set' });
    expect(clockCard(data({ agent: null }), status({ nextRunAt: null }), nameOf, NOW)).toMatchObject({ detail: 'not set: join it to an agent', soon: 'not set' });
    expect(clockCard(data({ agent: 'gone' }), status(), nameOf, NOW)).toMatchObject({ detail: '→ an agent no longer here · next 09:00' });
    expect(clockCard(data({ enabled: false }), status({ nextRunAt: null }), nameOf, NOW)).toMatchObject({ detail: '→ Nightly deps check · off', soon: 'off' });
   });

  it('says the day an off clock is off until, and that it is past that day once it has come', () => {
    const offUntil = (date: string) => data({ enabled: false, offUntil: { date, remindedAt: null } });
    expect(clockCard(offUntil('2026-10-12'), status({ nextRunAt: null }), nameOf, NOW)).toMatchObject({ detail: '→ Nightly deps check · off until Mon 12 Oct', soon: 'off' });
    expect(clockCard(offUntil('2027-01-04'), status({ nextRunAt: null }), nameOf, NOW).when).toBe(' · off until Mon 4 Jan 2027');
    expect(clockCard(offUntil('2026-10-10'), status({ nextRunAt: null }), nameOf, NOW).when).toBe(' · off, past its day Sat 10 Oct');
    expect(clockData({ enabled: false, offUntil: { date: '2026-10-12', remindedAt: null } }).offUntil).toEqual({ date: '2026-10-12', remindedAt: null });
    expect(clockData({ offUntil: { date: 'Monday' } }).offUntil).toBeUndefined();
  });

  it('says a run further off than a day by its day', () => {
    const card = clockCard(data({ cron: '0 2 * * 0' }), status({ nextRunAt: new Date(2026, 9, 11, 2).toISOString() }), nameOf, NOW);
    expect(card).toMatchObject({ words: 'Sundays 02:00', soon: 'in 18h 30m' });
    expect(clockCard(data(), status({ nextRunAt: new Date(2026, 9, 14, 9).toISOString() }), nameOf, NOW).soon).toBe('Wed 09:00');
  });
});

describe('clockTethers', () => {
  const clock = (id: string, fields: Partial<ClockData>): BoardItem => ({
    id,
    boardId: 'brd_test',
    kind: 'clock',
    zoneId: null,
    huddle: null,
    x: 0,
    y: 0,
    width: 256,
    height: 76,
    z: 1,
    rotation: 0,
    data: { ...data(fields) },
    createdAt: '',
    updatedAt: '',
  });
  const tile = (sessionId: string) => ({ id: tileNodeId('agent', sessionId), position: { x: 0, y: 0 }, data: {} });

  it('joins a clock to the agent it messages, and to the fresh agent its run started, while their tiles are on the board', () => {
    const nodes = [itemNode(clock('m', { agent: 'a' })), itemNode(clock('f', { does: 'fresh', agent: null })), itemNode(clock('lost', { agent: 'gone' })), tile('a'), tile('fresh-1')];
    const statuses = new Map([['f', status({ id: 'f', runs: [run('running', { sessionId: 'fresh-1' })] })]]);
    expect(clockTethers(nodes, statuses).map((edge) => [edge.source, edge.target])).toEqual([
      ['item:m', tileNodeId('agent', 'a')],
      ['item:f', tileNodeId('agent', 'fresh-1')],
    ]);
    expect(runningAgent(statuses.get('f'))).toBe('fresh-1');
  });
});

describe('presetCron', () => {
  it("keeps the time the expression fires at, else nine o'clock", () => {
    expect(presetCron('weekdays', '30 7 * * *')).toBe('30 7 * * 1-5');
    expect(presetCron('daily', '0 9 * * 1-5')).toBe('0 9 * * *');
    expect(presetCron('weekly', '15 18 * * *')).toBe('15 18 * * 1');
    expect(presetCron('hourly', '15 18 * * *')).toBe('0 * * * *');
    expect(presetCron('daily', '*/5 * * * *')).toBe('0 9 * * *');
    expect(presetCron('daily', 'nonsense')).toBe('0 9 * * *');
  });
});

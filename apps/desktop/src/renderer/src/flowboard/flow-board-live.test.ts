import type { Agent, IntakeGraph, IntakeHeldWay, IntakeItemSummary, IntakeLimitState, IntakeLiveItem, IntakeStuckNode } from '@agent-board/daemon/protocol';
import { describe, expect, it } from 'vitest';
import type { FlowWorld } from './flow-board-destinations';
import { goneRows, heldRow, heldRows, heldRowsHeight, holdsMoreThanListed, plusClears, raiseCap, stuckNote, type StuckSeen } from './flow-board-live';

const NOW = Date.parse('2026-12-01T10:00:00.000Z');
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const agent = (sessionId: string, more: Partial<Agent> = {}) =>
  ({ sessionId, name: sessionId, state: 'running', endedAt: null, boardId: 'brd-work', zoneId: null, flag: null, permissions: [], ask: null, plan: null, ledBy: null, pullRequests: [], pushedPullRequests: [], recordedPullRequests: [], ...more }) as unknown as Agent;
const pullRequest = (number: number, state = 'open') => ({ number, url: `https://github.com/acme/web/pull/${number}`, state });
const world = (...agents: Agent[]) => ({ boardId: 'brd-flow', boards: [], zones: [], items: [], agents, shows: {} }) as unknown as FlowWorld;

const slot = (agentId: string | null, title: string) => ({ itemId: title, title, agent: agentId, job: null, cutOff: null, since: minutesAgo(50) });
const limit = (more: Partial<IntakeLimitState> = {}): IntakeLimitState =>
  ({ nodeId: 'two', name: 'Two at once', config: { atATime: 2, perDay: 6 }, slots: [slot('a1', 'Checkout errors'), slot('a2', 'Slow login')], waiting: ['w1', 'w2', 'w3'].map((itemId) => ({ itemId, title: itemId, since: minutesAgo(40) })), lastHour: 2, lastDay: 3, ...more }) as IntakeLimitState;

const full: IntakeStuckNode = { nodeId: 'two', kind: 'limitFull', why: 'full for over 30 min, 3 waiting: all 2 at a time are taken', since: minutesAgo(40) };
const seen = (more: Partial<StuckSeen> = {}): StuckSeen => ({ limit: limit(), world: world(agent('a1'), agent('a2')), canEdit: true, canConnect: true, now: NOW, ...more });

describe('a stuck step’s callout', () => {
  it('says how long a limit has been full, and offers the pull request that would free a slot, then a higher cap', () => {
    const note = stuckNote(full, seen({ world: world(agent('a1'), agent('a2', { pullRequests: [pullRequest(1052)] as Agent['pullRequests'] })) }));
    expect(note.title).toBe('Stuck 40 min: both slots full');
    expect(note.why).toBe('One slot is Slow login. 3 waiting.');
    expect(note.ways).toEqual([
      { does: 'link', label: 'Open PR #1052', url: 'https://github.com/acme/web/pull/1052' },
      { does: 'raise', label: 'Raise the cap to 3', cap: 'atATime', to: 3 },
    ]);
  });

  it('puts the slot whose agent needs you first, and goes to its board when it has no open pull request', () => {
    const merged = agent('a1', { pullRequests: [pullRequest(7, 'merged')] as Agent['pullRequests'] });
    const needing = agent('a2', { flag: { to: 'user', reason: 'Which region?' } as Agent['flag'] });
    const note = stuckNote(full, seen({ world: world(merged, needing) }));
    expect(note.why).toBe('One slot is Slow login, whose agent needs you. 3 waiting.');
    expect(note.ways[0]).toEqual({ does: 'board', label: 'Go to its agent', boardId: 'brd-work' });
  });

  it('names the cap that is reached, not the slots, when a limit let its fill through', () => {
    const day = stuckNote({ ...full, why: 'full for over 30 min, 1 waiting: it let 6 through in the last day' }, seen({ limit: limit({ slots: [slot('a1', 'Checkout errors')], lastDay: 6 }) }));
    expect(day.title).toBe('Stuck 40 min: all 6 for the day used');
    expect(day.ways).toEqual([{ does: 'raise', label: 'Raise the cap to 7', cap: 'perDay', to: 7 }]);
    const hour = stuckNote(full, seen({ limit: limit({ config: { atATime: 5, perHour: 2 } as IntakeLimitState['config'] }) }));
    expect(hour.title).toBe('Stuck 40 min: both for the hour used');
  });

  it('counts a full limit’s slots in words a person would use', () => {
    const titled = (config: object, slots: number) => stuckNote(full, seen({ limit: limit({ config: config as IntakeLimitState['config'], slots: Array.from({ length: slots }, (_, index) => slot(null, `s${index}`)), lastHour: 1 }) })).title;
    expect(titled({ atATime: 1 }, 1)).toBe('Stuck 40 min: the only slot is full');
    expect(titled({ atATime: 6 }, 6)).toBe('Stuck 40 min: all 6 slots full');
    expect(titled({ perHour: 1 }, 0)).toBe('Stuck 40 min: the only one for the hour used');
  });

  it('says what the daemon said while its limit is not read, with nothing to press', () => {
    const note = stuckNote(full, seen({ limit: undefined }));
    expect(note).toEqual({ title: 'Stuck 40 min: its limit is full', why: 'Full for over 30 min, 3 waiting: all 2 at a time are taken.', ways: [] });
  });

  it('asks where an item goes when its destination is gone, reconnects a source, and opens a step that times out', () => {
    const at = { nodeId: 'x', since: minutesAgo(125) };
    expect(stuckNote({ ...at, kind: 'destinationGone', why: 'zone z-old was deleted' }, seen())).toEqual({ title: 'Stuck 2 h: nowhere to go', why: 'Zone z-old was deleted.', ways: [{ does: 'guide', label: 'Pick where it goes' }] });
    expect(stuckNote({ ...at, kind: 'sourceFailing', why: 'Issues cannot read: 401' }, seen()).ways).toEqual([{ does: 'connect', label: 'Check its connection' }]);
    expect(stuckNote({ ...at, kind: 'timingOut', why: 'its last 3 items each ran out of time: x' }, seen()).ways).toEqual([{ does: 'open', label: 'Open the step' }]);
  });

  it('says why a destination is gone, then what follows for the items waiting there', () => {
    const why = (more: Partial<StuckSeen>) => stuckNote({ nodeId: 'x', since: minutesAgo(5), kind: 'destinationGone', why: 'its agent is gone' }, seen(more)).why;
    expect(why({ waiting: 2 })).toBe('Its agent is gone. 2 items wait here until you pick a new place.');
    expect(why({ waiting: 1, canEdit: false })).toBe('Its agent is gone. 1 item waits here until it has a new place.');
    expect(why({ waiting: 0 })).toBe('Its agent is gone.');
  });

  it('offers no change to a board that can’t be edited', () => {
    expect(stuckNote(full, seen({ canEdit: false })).ways).toEqual([{ does: 'board', label: 'Go to its agent', boardId: 'brd-work' }]);
    for (const kind of ['destinationGone', 'timingOut'] as const) expect(stuckNote({ ...full, kind }, seen({ canEdit: false })).ways).toEqual([]);
    expect(stuckNote({ ...full, kind: 'sourceFailing' }, seen({ canConnect: false })).ways).toEqual([]);
  });
});

describe('a free answer’s +', () => {
  const clears = (answer: string, counted: string[]) => plusClears(['a', 'b', 'c'], answer, (each) => (each !== null && counted.includes(each) ? 4 : 0));

  it('moves off the count on the line beside it, and stays when neither or both have one', () => {
    expect(clears('b', ['a'])).toBe('down');
    expect(clears('b', ['c'])).toBe('up');
    expect(clears('c', ['a'])).toBeNull();
    expect(clears('b', ['a', 'c'])).toBeNull();
  });
});

describe('raising a cap', () => {
  const graph = { sources: [], nodes: [{ id: 'two', kind: 'limit', name: 'Two', config: { atATime: 2, perDay: 6 }, next: 'end' }] } as unknown as IntakeGraph;

  it('changes that cap alone, and nothing once it is as high already', () => {
    expect(raiseCap(graph, 'two', 'atATime', 3)?.nodes[0]).toMatchObject({ config: { atATime: 3, perDay: 6 } });
    expect(raiseCap(graph, 'two', 'perDay', 5)).toBeNull();
    expect(raiseCap(graph, 'gone', 'atATime', 3)).toBeNull();
  });
});

describe('the items held for your approval', () => {
  const item = (id: string) => ({ id, title: id, reason: null }) as unknown as IntakeItemSummary;
  const newestFirst = [item('d'), item('c'), item('b'), item('a')];
  const nodes = (...steps: [string, string][]) => steps.map(([id, kind]) => ({ id, kind }));

  it('are all on the flow’s Your approval, the longest waiting first', () => {
    const rows = heldRows(nodes(['kind', 'rule'], ['ok', 'hold']), newestFirst, new Map([['a', 'kind']]));
    expect([...rows].map(([step, items]) => [step, items.map(({ id }) => id)])).toEqual([['ok', ['a', 'b', 'c', 'd']]]);
  });

  it('are each on the Your approval they were sent to in a flow with several, and on the first when they stopped elsewhere', () => {
    const rows = heldRows(nodes(['check', 'hold'], ['kind', 'rule'], ['ok', 'hold']), newestFirst, new Map([['a', 'ok'], ['b', 'kind'], ['c', 'check']]));
    expect([...rows].map(([step, items]) => [step, items.map(({ id }) => id)])).toEqual([['ok', ['a']], ['check', ['b', 'c', 'd']]]);
  });

  it('are on the step each stopped at in a flow with no Your approval, but for one whose step is gone or not read', () => {
    const rows = heldRows(nodes(['kind', 'rule'], ['bugs', 'queue']), newestFirst, new Map([['a', 'kind'], ['b', 'bugs'], ['c', 'gone']]));
    expect([...rows].map(([step, items]) => [step, items.map(({ id }) => id)])).toEqual([['kind', ['a']], ['bugs', ['b']]]);
  });

  it('take room for three rows at most, and a line for the rest', () => {
    const rows = newestFirst.map((each) => heldRow(each, undefined, String));
    expect(heldRowsHeight(rows)).toBeGreaterThan(heldRowsHeight(rows.slice(0, 3)));
    expect(heldRowsHeight([...rows, rows[0]!])).toBe(heldRowsHeight(rows));
    expect(heldRowsHeight([])).toBe(0);
  });

  it('give a reason one line when it is drawn on one, and two when it wraps', () => {
    const tall = (why: string) => heldRowsHeight([{ why }]);
    expect(tall('The flow asks for your approval')).toBe(tall('Held'));
    expect(tall('The flow asks for your approval again')).toBe(tall('Held') + 17);
  });

  it('say what letting each go does, with when it was held and the version it was shown on', () => {
    const names: Record<string, string> = { sort: 'Sort', bugs: 'Bugs' };
    const lets = (way: IntakeHeldWay) => heldRow(item('a'), { itemId: 'a', title: 'a', place: 'held', nodeId: null, why: null, since: minutesAgo(5), way }, (id) => names[id]!).let;
    const seen = { heldAt: minutesAgo(5), version: 3, paused: false };
    expect(lets({ does: 'on', from: 'sort', answer: 'no', to: 'bugs', version: 3 })).toEqual({ does: 'on', tells: 'Send it on to Bugs', ...seen });
    expect(lets({ does: 'again', from: 'sort', version: 3 })).toEqual({ does: 'again', tells: 'Run it again from Sort', ...seen });
    expect(lets({ does: 'done', version: 3 })).toMatchObject({ does: 'done', ...seen });
    expect(heldRow(item('a'), undefined, String).let).toBeNull();
  });

  it('say why each stopped with a capital, as the flow’s own words have', () => {
    expect(heldRow({ ...item('a'), reason: 'the zone On call has no folder' }, undefined, String).why).toBe('The zone On call has no folder');
    expect(heldRow({ ...item('a'), reason: null }, undefined, String).why).toBe('The flow asks for your approval');
  });

  it('say why one has no OK when its flow holds more than are listed live, and why it stopped', () => {
    const row = heldRow({ ...item('a'), reason: 'the zone On call has no folder' }, undefined, String, { tooMany: true });
    expect(row).toMatchObject({ why: 'OK is off while more than 200 items wait. The zone On call has no folder', let: null });
    const listed: IntakeLiveItem = { itemId: 'b', title: 'b', place: 'held', nodeId: null, why: null, since: minutesAgo(5), way: { does: 'done', version: 3 } };
    expect(heldRow({ ...item('b'), reason: 'the step failed' }, listed, String, { tooMany: true })).toMatchObject({ why: 'The step failed', let: { does: 'done' } });
    expect(holdsMoreThanListed({ heldCount: 2, items: [listed] })).toBe(true);
    // An item still on its way is no held one.
    expect(holdsMoreThanListed({ heldCount: 1, items: [listed, { ...listed, itemId: 'c', place: 'running' }] })).toBe(false);
    expect(holdsMoreThanListed(undefined)).toBe(false);
  });

  it('ask for your approval only where there is one, and say that Done starts nothing', () => {
    const why = (way: IntakeHeldWay, reason: string | null = null) => heldRow({ ...item('a'), reason }, { itemId: 'a', title: 'a', place: 'held', nodeId: null, why: null, since: minutesAgo(5), way }, String).why;
    expect(why({ does: 'on', from: 'sort', answer: 'no', to: 'bugs', version: 3 })).toBe('The flow asks for your approval');
    expect(why({ does: 'done', version: 3 })).toBe('No single way on from here. Done closes it.');
    expect(why({ does: 'done', version: 3 }, 'the step failed')).toBe('The step failed');
  });

  it('go on only once a paused flow is resumed, but can be marked done', () => {
    const lets = (way: IntakeHeldWay) => heldRow(item('a'), { itemId: 'a', title: 'a', place: 'held', nodeId: null, why: null, since: minutesAgo(5), way }, String, { paused: true }).let;
    expect(lets({ does: 'again', from: 'sort', version: 3 })).toMatchObject({ paused: true, tells: 'Resume the flow to let this go on' });
    expect(lets({ does: 'done', version: 3 })).toMatchObject({ paused: false });
  });

  it('are apart from those stuck where a destination is gone, which only a save lets go on', () => {
    const at = (itemId: string, more: Partial<IntakeLiveItem>): IntakeLiveItem => ({ itemId, title: itemId, place: 'waiting', nodeId: 'sort', why: 'its zone is gone', since: minutesAgo(5), ...more });
    const rows = goneRows([at('a', { goneAt: 'huddle' }), at('b', {}), at('c', { goneAt: 'huddle', why: 'its folder is gone' })], new Map([['huddle', 'its zone is gone']]));
    // The callout over them says why already: a row says only what differs.
    expect([...rows]).toEqual([
      [
        'huddle',
        [
          { itemId: 'a', title: 'a', why: null, let: null },
          { itemId: 'c', title: 'c', why: 'Its folder is gone', let: null },
        ],
      ],
    ]);
    expect(heldRowsHeight([{ why: null }])).toBeLessThan(heldRowsHeight([{ why: 'Its folder is gone' }]));
  });
});

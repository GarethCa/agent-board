import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IntakeFlow, IntakeFlowLive, IntakeItemSummary, IntakeLiveItem, IntakeUpdatedEvent } from '@agent-board/daemon/protocol';
import { FlowLive, noMotion, travels, withLiveChange, type LiveBoard } from './use-flow-live';

const line = (from: string, answer: string | null, to: string, lastHour = 0) => ({ from, answer, to, lastHour });
const running = (itemId: string, nodeId: string): IntakeLiveItem => ({ itemId, title: itemId.toUpperCase(), place: 'running', nodeId, why: null, since: null });
const held = (itemId: string): IntakeLiveItem => ({ itemId, title: itemId.toUpperCase(), place: 'held', nodeId: null, why: 'the agent was unsure', since: '2026-12-01T09:00:00Z' });

/** in → sort, which sends bugs to `cap` and on to `fix`, and the rest to `ok`. */
const flow = (over: Partial<IntakeFlowLive> = {}): IntakeFlowLive => ({
  flowId: 'f',
  lines: [line('in', null, 'sort'), line('sort', 'bug', 'cap'), line('sort', 'other', 'ok'), line('cap', null, 'fix')],
  items: [],
  heldCount: 0,
  stuck: [],
  ...over,
});

describe("a flow's live state after a change", () => {
  it('replaces the counts, items and stuck steps it names, adds new ones, and keeps the rest', () => {
    const before = flow({
      items: [running('a', 'sort'), running('b', 'cap')],
      heldCount: 1,
      stuck: [{ nodeId: 'cap', kind: 'limitFull', why: 'full', since: '2026-12-01T09:00:00Z' }],
    });
    const after = withLiveChange(before, {
      lines: [line('sort', 'bug', 'cap', 4)],
      items: [running('a', 'cap'), held('c')],
      itemsGone: ['b'],
      heldCount: 2,
      stuck: [{ nodeId: 'in', kind: 'sourceFailing', why: 'no token', since: '2026-12-01T09:30:00Z' }],
      unstuck: ['cap'],
    });
    expect(after.lines.map((each) => each.lastHour)).toEqual([0, 4, 0, 0]);
    expect(after.items).toEqual([running('a', 'cap'), held('c')]);
    expect(after.heldCount).toBe(2);
    expect(after.stuck.map((each) => each.nodeId)).toEqual(['in']);
  });
});

describe('the lines an item went along', () => {
  const ways = (before: IntakeFlowLive, after: IntakeFlowLive, heard: { id: string; title: string }[] = []) =>
    travels(before, after, heard).map((each) => `${each.title}: ${each.legs.map((leg) => `${leg.from}>${leg.to}`).join(' ')}`);

  it('is each line between the step it was at and the step it is at now', () => {
    const before = flow({ items: [running('a', 'sort')] });
    const after = withLiveChange(before, { lines: [line('sort', 'bug', 'cap', 1), line('cap', null, 'fix', 1)], items: [running('a', 'fix')] });
    expect(ways(before, after)).toEqual(['A: sort>cap cap>fix']);
  });

  it('starts at the source for an item just come in', () => {
    const after = withLiveChange(flow(), { lines: [line('in', null, 'sort', 1)], items: [running('a', 'sort')] });
    expect(ways(flow(), after)).toEqual(['A: in>sort']);
  });

  it('runs to the end of the way for an item that ended', () => {
    const before = flow({ items: [running('a', 'sort')] });
    const after = withLiveChange(before, { lines: [line('sort', 'other', 'ok', 1)], itemsGone: ['a'] });
    expect(ways(before, after)).toEqual(['A: sort>ok']);
  });

  it('is told for an item that came and went between two changes, by the name it was heard with', () => {
    const after = withLiveChange(flow(), { lines: [line('in', null, 'sort', 1), line('sort', 'other', 'ok', 1)], itemsGone: [] });
    expect(ways(flow(), after, [{ id: 'z', title: 'Typo' }])).toEqual(['Typo: in>sort sort>ok']);
  });

  it('gives each rise in a count to one item', () => {
    const before = flow({ items: [running('a', 'sort')] });
    const after = withLiveChange(before, { lines: [line('in', null, 'sort', 1), line('sort', 'other', 'ok', 1)], items: [running('b', 'sort')], itemsGone: ['a'] });
    expect(ways(before, after).sort()).toEqual(['A: sort>ok', 'B: in>sort']);
  });

  it('is none for a held item dropped or done, whose lines are another item\'s', () => {
    const before = flow({ items: [held('a')] });
    const after = withLiveChange(before, { lines: [line('in', null, 'sort', 1)], items: [running('b', 'sort')], itemsGone: ['a'] });
    expect(ways(before, after)).toEqual(['B: in>sort']);
  });

  it('is shown for a held item let on that ended at once, by a rise no other item took', () => {
    const before = flow({ items: [held('a'), running('b', 'sort')] });
    const after = withLiveChange(before, { lines: [line('sort', 'bug', 'cap', 1), line('cap', null, 'fix', 1)], items: [running('b', 'cap')], itemsGone: ['a'] });
    expect(ways(before, after)).toEqual(['B: sort>cap', 'A: cap>fix']);
  });

  it('starts where the line was taken for a held item let on', () => {
    const before = flow({ items: [held('a')] });
    const after = withLiveChange(before, { lines: [line('sort', 'bug', 'cap', 1)], items: [running('a', 'cap')] });
    expect(ways(before, after)).toEqual(['A: sort>cap']);
  });

  it('is none when counts only roll out of the hour, or an item stays where it is', () => {
    const before = flow({ lines: [line('in', null, 'sort', 3)], items: [running('a', 'sort')] });
    expect(ways(before, withLiveChange(before, { lines: [line('in', null, 'sort', 2)] }))).toEqual([]);
  });
});

describe("a board's flows live", () => {
  const settle = () => new Promise((done) => setTimeout(done, 0));
  /** in → sort, which sends bugs to `fix`. */
  const graph = { sources: [{ id: 'in', next: 'sort' }], nodes: [{ id: 'sort', kind: 'rule', next: { bug: 'fix' } }, { id: 'fix', kind: 'outcome' }] };
  const saved = (id: string, boardId = 'brd') => ({ type: 'intake.updated', flowId: id, flow: { id, boardId, graph } as unknown as IntakeFlow }) as IntakeUpdatedEvent;
  const told = (live: Extract<IntakeUpdatedEvent, { live: object }>['live']): IntakeUpdatedEvent => ({ type: 'intake.updated', flowId: 'f', live });
  let still = false;
  afterEach(() => void (still = false));
  const board = (...reads: IntakeFlowLive[][]) => {
    const seen: LiveBoard[] = [];
    let asked = 0;
    const live = new FlowLive('brd', { still: () => still, read: async () => ({ flows: reads[Math.min(asked++, reads.length - 1)]! }), show: (next) => seen.push(next) });
    return { live, last: () => seen.at(-1)!, asked: () => asked };
  };

  it('is read once, then kept by the changes told', async () => {
    const { live, last, asked } = board([flow()]);
    live.read();
    await settle();
    live.changed(told({ heldCount: 3 }));
    expect(last().flows.get('f')!.heldCount).toBe(3);
    expect(asked()).toBe(1);
  });

  it('is read again when a change comes while the read is out, as either may be the newer', async () => {
    const { live, last, asked } = board([flow({ heldCount: 1 })], [flow({ heldCount: 2 })]);
    live.read();
    live.changed(told({ heldCount: 2 }));
    await settle();
    expect(asked()).toBe(2);
    expect(last().flows.get('f')!.heldCount).toBe(2);
  });

  it('is read again for a flow new on the board, as its changes are told only once it is read', async () => {
    const { live, asked, last } = board([flow()], [flow(), { ...flow(), flowId: 'g' }]);
    live.read();
    await settle();
    live.changed(saved('f'));
    live.changed(saved('other', 'elsewhere'));
    await settle();
    expect(asked()).toBe(1);
    live.changed(saved('g'));
    await settle();
    expect([...last().flows.keys()]).toEqual(['f', 'g']);
  });

  it('forgets a flow deleted or moved to another board', async () => {
    const { live, last } = board([flow()]);
    live.read();
    await settle();
    live.changed({ type: 'intake.updated', flowId: 'f', flow: null } as IntakeUpdatedEvent);
    expect([...last().flows.keys()]).toEqual([]);
  });

  it('tells what moved, once', async () => {
    const { live, last } = board([flow()]);
    live.read();
    await settle();
    live.item({ id: 'z', flowId: 'f', title: 'Typo' } as IntakeItemSummary);
    live.changed(told({ lines: [line('in', null, 'sort', 1)], items: [{ ...running('z', 'sort'), title: 'Typo' }] }));
    expect(last().travels.map((each) => each.title)).toEqual(['Typo']);
    live.arrived(last().travels[0]!.id);
    expect(last().travels).toEqual([]);
    live.changed(told({ heldCount: 1 }));
    expect(last().travels).toEqual([]);
  });

  it('moves no chip while motion is off, but keeps where each item is', async () => {
    const { live, last } = board([flow()]);
    live.read();
    await settle();
    still = true;
    live.changed(told({ lines: [line('in', null, 'sort', 1)], items: [running('z', 'sort')] }));
    expect(last().travels).toEqual([]);
    expect(last().flows.get('f')!.items).toEqual([running('z', 'sort')]);
    still = false;
    live.changed(told({ lines: [line('sort', 'bug', 'cap', 1)], items: [running('z', 'cap')] }));
    expect(last().travels).toHaveLength(1);
  });

  it('lets go of the lines a save took away', async () => {
    const { live, last } = board([flow({ lines: [line('in', null, 'sort'), line('old', null, 'sort'), line('sort', 'bug', 'fix'), line('sort', 'other', 'ok')] })]);
    live.read();
    await settle();
    live.changed(saved('f'));
    expect(last().flows.get('f')!.lines).toEqual([line('in', null, 'sort'), line('sort', 'bug', 'fix')]);
  });

  it('is read again when a save comes while the read is out, as that may still have the lines it took away', async () => {
    const { live, asked } = board([flow()]);
    live.read();
    await settle();
    live.read();
    live.changed(saved('f'));
    await settle();
    expect(asked()).toBe(3);
  });
});

describe('whether chips move', () => {
  afterEach(() => void vi.unstubAllGlobals());
  const screen = (hidden: boolean, reduced: boolean) => {
    vi.stubGlobal('document', { hidden });
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduced && query === '(prefers-reduced-motion: reduce)' }));
  };

  it('is no for someone who asked for less motion, or with the window hidden', () => {
    screen(false, false);
    expect(noMotion()).toBe(false);
    screen(false, true);
    expect(noMotion()).toBe(true);
    screen(true, false);
    expect(noMotion()).toBe(true);
  });
});

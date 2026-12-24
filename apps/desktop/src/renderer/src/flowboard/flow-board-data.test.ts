import { describe, expect, it } from 'vitest';
import type { IntakeFlow, IntakeItemSummary } from '@agent-board/daemon/protocol';
import { FlowBoardReader, HELD_LIMIT, heldLine, heldTally, needsOkLine, withFlowChange, withIntakeEvent, withItemChange, type BoardRead, type FlowBoardData } from './flow-board-data';

const flow = (id: string, more: Partial<IntakeFlow> = {}) => ({ id, boardId: 'brd_flows', name: id, createdAt: `2026-12-0${id.length}T09:00:00.000Z`, ...more }) as IntakeFlow;
const item = (id: string, flowId: string, status: IntakeItemSummary['status']) => ({ id, flowId, status, title: id }) as IntakeItemSummary;

describe('withFlowChange', () => {
  const flows = [flow('a'), flow('bb')];

  it('puts a saved flow in place of its old version', () => {
    const renamed = flow('a', { name: 'Triage' });
    expect(withFlowChange(flows, 'brd_flows', { flowId: 'a', flow: renamed })).toEqual([renamed, flows[1]]);
  });

  it('adds a new flow on this board after the older ones, and ignores one on another board', () => {
    const added = flow('ccc');
    expect(withFlowChange(flows, 'brd_flows', { flowId: 'ccc', flow: added })).toEqual([...flows, added]);
    expect(withFlowChange(flows, 'brd_flows', { flowId: 'x', flow: flow('x', { boardId: 'brd_other' }) })).toBe(flows);
  });

  it('takes away a deleted flow, and one moved to another board', () => {
    expect(withFlowChange(flows, 'brd_flows', { flowId: 'a', flow: null })).toEqual([flows[1]]);
    expect(withFlowChange(flows, 'brd_flows', { flowId: 'bb', flow: flow('bb', { boardId: 'brd_other' }) })).toEqual([flows[0]]);
  });
});

describe('withItemChange', () => {
  it('keeps the items waiting for your approval, newest first, and lets one go once it moves on', () => {
    const one = withItemChange(new Map([['a', []]]), item('i1', 'a', 'held'));
    const two = withItemChange(one, item('i2', 'a', 'held'));
    expect(two.get('a')!.map((each) => each.id)).toEqual(['i2', 'i1']);
    const okd = withItemChange(two, item('i1', 'a', 'routed'));
    expect(okd.get('a')!.map((each) => each.id)).toEqual(['i2']);
  });

  it('leaves the held items as they are for an item that was never held', () => {
    const held = withItemChange(new Map([['a', []]]), item('i1', 'a', 'held'));
    expect(withItemChange(held, item('i9', 'a', 'running'))).toBe(held);
  });

  it('leaves the held items as they are for an item from a flow not on the board', () => {
    const held = withItemChange(new Map([['a', []]]), item('i1', 'a', 'held'));
    expect(withItemChange(held, item('i2', 'elsewhere', 'held'))).toBe(held);
  });
});

describe('withIntakeEvent', () => {
  const read: BoardRead = { flows: [flow('a'), flow('bb')], held: new Map([['a', [item('i1', 'a', 'held')]], ['bb', []]]) };

  it('counts no item held on a flow on another board', () => {
    const next = withIntakeEvent(read, 'brd_flows', { item: item('i2', 'elsewhere', 'held') });
    expect(heldTally(next.held)).toEqual({ count: 1, more: false });
  });

  it("drops a deleted flow's held items with it", () => {
    const next = withIntakeEvent(read, 'brd_flows', { change: { flowId: 'a', flow: null } });
    expect(next.flows.map((each) => each.id)).toEqual(['bb']);
    expect(heldTally(next.held)).toEqual({ count: 0, more: false });
  });

  it('counts the items a flow added to the board holds from then on', () => {
    const added = withIntakeEvent(read, 'brd_flows', { change: { flowId: 'ccc', flow: flow('ccc') } });
    const next = withIntakeEvent(added, 'brd_flows', { item: item('i3', 'ccc', 'held') });
    expect(heldTally(next.held)).toEqual({ count: 2, more: false });
  });
});

describe("a flow board's flows and held items", () => {
  const settle = () => new Promise((done) => setTimeout(done, 0));
  const holding = (...ids: string[]): BoardRead => ({ flows: [flow('a')], held: new Map([['a', ids.map((id) => item(id, 'a', 'held'))]]) });
  const board = (...reads: (BoardRead | Error)[]) => {
    const seen: FlowBoardData[] = [];
    let asked = 0;
    const read = async () => {
      const next = reads[Math.min(asked++, reads.length - 1)]!;
      if (next instanceof Error) throw next;
      return next;
    };
    const reader = new FlowBoardReader('brd_flows', { read, show: (data) => seen.push(data) });
    return { reader, asked: () => asked, held: () => seen.at(-1)!.held.get('a')?.map((each) => each.id), last: () => seen.at(-1)! };
  };

  it('are what was read, with the events that came while the read was out', async () => {
    const { reader, held } = board(holding('i1'));
    reader.read();
    reader.hear({ item: item('i2', 'a', 'held') });
    await settle();
    expect(held()).toEqual(['i2', 'i1']);
  });

  it('are read again when the daemon is reached again, as what happened in between was told to no one', async () => {
    const { reader, held } = board(holding('i1'), holding('i2'));
    reader.read();
    await settle();
    reader.read();
    expect(held()).toEqual(['i1']);
    await settle();
    expect(held()).toEqual(['i2']);
  });

  it('stay as they were when they cannot be read again, and say why when they never were', async () => {
    const kept = board(holding('i1'), new Error('no daemon'));
    kept.reader.read();
    await settle();
    kept.reader.read();
    await settle();
    expect(kept.held()).toEqual(['i1']);
    expect(kept.last().problem).toBeNull();

    const never = board(new Error('no daemon'), holding('i1'));
    never.reader.read();
    await settle();
    expect(never.last()).toMatchObject({ flows: [], problem: 'no daemon' });
    never.reader.read();
    await settle();
    expect(never.last().problem).toBeNull();
    expect(never.held()).toEqual(['i1']);
  });

  it('are read once more when asked for while a read is out', async () => {
    const { reader, asked, held } = board(holding('i1'), holding('i2'));
    reader.read();
    reader.read();
    await settle();
    expect(asked()).toBe(2);
    expect(held()).toEqual(['i2']);
  });
});

describe('heldLine', () => {
  it('says how many items wait for your approval, and nothing when none do', () => {
    expect(heldLine({ count: 0, more: false })).toBe('');
    expect(heldLine({ count: 3, more: false })).toBe('3 at Your approval');
  });

  it('says there are more when a flow held more than it read', () => {
    const full = Array.from({ length: HELD_LIMIT }, (_, index) => item(`i${index}`, 'a', 'held'));
    const tally = heldTally(new Map([['a', full], ['bb', [item('j', 'bb', 'held')]]]));
    expect(tally).toEqual({ count: HELD_LIMIT + 1, more: true });
    expect(heldLine(tally)).toBe(`${HELD_LIMIT + 1}+ at Your approval`);
  });
});

describe('needsOkLine', () => {
  it('counts what needs your approval in words, or says nothing does', () => {
    expect(needsOkLine({ count: 0, more: false })).toBe('Nothing needs you');
    expect(needsOkLine({ count: 1, more: false })).toBe('1 needs your approval');
    expect(needsOkLine({ count: 3, more: false })).toBe('3 need your approval');
    expect(needsOkLine({ count: 200, more: true })).toBe('200+ need your approval');
  });
});

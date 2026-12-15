import { describe, expect, it } from 'vitest';
import type { IntakeFlow, IntakeItemSummary } from '@agent-board/daemon/protocol';
import { HELD_LIMIT, heldLine, heldTally, withFlowChange, withIntakeEvent, withItemChange, type BoardRead } from './flow-board-data';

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
  it('keeps the items waiting for your OK, newest first, and lets one go once it moves on', () => {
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

describe('heldLine', () => {
  it('says how many items wait for your OK, and nothing when none do', () => {
    expect(heldLine({ count: 0, more: false })).toBe('');
    expect(heldLine({ count: 3, more: false })).toBe('3 at Your OK');
  });

  it('says there are more when a flow held more than it read', () => {
    const full = Array.from({ length: HELD_LIMIT }, (_, index) => item(`i${index}`, 'a', 'held'));
    const tally = heldTally(new Map([['a', full], ['bb', [item('j', 'bb', 'held')]]]));
    expect(tally).toEqual({ count: HELD_LIMIT + 1, more: true });
    expect(heldLine(tally)).toBe(`${HELD_LIMIT + 1}+ at Your OK`);
  });
});

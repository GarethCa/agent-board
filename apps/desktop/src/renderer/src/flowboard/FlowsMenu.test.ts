import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { MenuAction } from '../ui';
import type { HeldItems } from './flow-board-data';
import type { FlowLane } from './flow-board-layout';
import { flowEntries, FlowsMenu, heldPlace, stoppedStep } from './FlowsMenu';

const lane = (flowId: string, name: string, paused = false) => ({ flowId, name, paused, color: 'var(--zone-blue)' }) as FlowLane;
const lanes = [lane('a', 'GitHub issues'), lane('b', 'Deploys', true)];
const held = new Map([['a', [{ waitingAt: null }, { waitingAt: null }]]]) as unknown as HeldItems;
const text = (html: string) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

describe('a flow board’s flows', () => {
  it('are one button, however many there are, with what needs your approval a button beside it', () => {
    const html = renderToStaticMarkup(createElement(FlowsMenu, { lanes, held, onFit: () => undefined, onHeld: () => undefined }));
    expect(html.match(/<button/g)).toHaveLength(2);
    expect(text(html)).toContain('2 flows');
    expect(text(html)).toContain('2 need your approval');
    expect(text(html)).not.toContain('Deploys');
  });

  it('say how many steps are stuck, on a button of its own, and nothing of it while none is', () => {
    const menu = (stuck: number, holding: HeldItems) => renderToStaticMarkup(createElement(FlowsMenu, { lanes, held: holding, stuck, onStuck: () => undefined, onFit: () => undefined, onHeld: () => undefined }));
    expect(menu(1, held).match(/<button/g)).toHaveLength(3);
    expect(text(menu(1, held))).toContain('1 stuck');
    expect(text(menu(1, held)).indexOf('1 stuck')).toBeLessThan(text(menu(1, held)).indexOf('need your approval'));
    expect(text(menu(0, held))).not.toContain('stuck');
    // A stuck step needs you, so nothing says that nothing does.
    expect(text(menu(2, new Map()))).toContain('2 stuck');
    expect(text(menu(2, new Map()))).not.toContain('Nothing needs you');
  });

  it('say that nothing needs you, with nothing to press, when nothing is held', () => {
    const html = renderToStaticMarkup(createElement(FlowsMenu, { lanes, held: new Map(), onFit: () => undefined, onHeld: () => undefined }));
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(text(html)).toContain('Nothing needs you');
  });

  it('say only that while there are none', () => {
    const html = renderToStaticMarkup(createElement(FlowsMenu, { lanes: [], held: new Map(), onFit: () => undefined, onHeld: () => undefined }));
    expect(html).not.toContain('<button');
    expect(text(html)).toContain('Nothing needs you');
  });

  it('list each with what it holds or that it is paused, and bring the one picked into view', () => {
    const onFit = vi.fn();
    const entries = flowEntries(lanes, held, onFit) as MenuAction[];
    expect(entries.map(({ label, detail }) => [label, detail])).toEqual([['GitHub issues', '2 at Your approval'], ['Deploys', 'paused']]);
    const toFix = flowEntries(lanes, held, onFit, new Set(['b'])) as MenuAction[];
    expect(toFix.map(({ detail }) => detail)).toEqual(['2 at Your approval', '1 thing to fix · paused']);
    entries[1]!.onSelect();
    expect(onFit).toHaveBeenCalledWith(lanes[1]);
  });
});

describe('heldPlace', () => {
  const at = (flowId: string, ...kinds: string[]) => ({ flowId, nodes: kinds.map((kind, index) => ({ id: `${flowId}${index}`, kind })) }) as unknown as FlowLane;
  const holding = (...flowIds: string[]) => new Map(flowIds.map((id) => [id, [{ id: `item-${id}` }]])) as unknown as HeldItems;
  const stoppedAt = (stepId: string | null) => vi.fn(async () => stepId);

  it('is the step that lists the item, in the first flow that holds something', async () => {
    const board = [at('a', 'source', 'hold'), at('b', 'source', 'rule', 'hold', 'hold')];
    const second = stoppedAt('b3');
    expect(await heldPlace(board, holding('b'), second)).toBe(board[1]!.nodes[3]);
    expect(second).toHaveBeenCalledWith('item-b');
    expect(await heldPlace(board, holding('a', 'b'), stoppedAt('a1'))).toBe(board[0]!.nodes[1]);
    // An answer joined to nothing holds its item at the rule, but its row is on the flow's Your approval, or on the rule with none.
    expect(await heldPlace(board, holding('b'), stoppedAt('b1'))).toBe(board[1]!.nodes[2]);
    expect(await heldPlace([at('c', 'source', 'rule')], holding('c'), stoppedAt('c1'))).toMatchObject({ id: 'c1' });
  });

  it('is the flow’s Your approval, else the flow itself, when the step is gone or can’t be read', async () => {
    const board = [at('a', 'source'), at('b', 'source', 'hold')];
    const unread = async () => Promise.reject(new Error('let go'));
    for (const stopped of [stoppedAt(null), stoppedAt('gone'), unread]) {
      expect(await heldPlace(board, holding('a', 'b'), stopped)).toBe(board[0]);
      expect(await heldPlace(board, holding('b'), stopped)).toBe(board[1]!.nodes[1]);
    }
  });

  it('is none when nothing is held', async () => {
    expect(await heldPlace([at('a', 'hold')], new Map(), stoppedAt('a0'))).toBeNull();
    expect(await heldPlace([at('a', 'hold')], new Map([['a', []]]), stoppedAt('a0'))).toBeNull();
  });
});

describe('stoppedStep', () => {
  const step = (nodeId: string) => ({ nodeId });
  it('is the last step of an item’s trail that is in its flow, as a hold the flow made itself is at none', () => {
    expect(stoppedStep([step('hook'), step('rule'), step('ok')])).toBe('ok');
    expect(stoppedStep([step('hook'), step('rule'), step('')])).toBe('rule');
    expect(stoppedStep([])).toBeNull();
  });
});

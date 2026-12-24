import { describe, expect, it } from 'vitest';
import type { IntakeFlow } from '@agent-board/daemon/protocol';
import { flowBoardKey, stillPicked, type FlowBoardKeyState, type Picked } from './flow-board-keys';
import { flowBoardLayout, LOOSE_FLOW, type FlowBoardLayout } from './flow-board-layout';

const step: Picked = { flowId: 'a', step: 'bug' };
const answer: Picked = { flowId: 'a', from: 'bug', answer: 'yes' };
/** A source's line, which carries no answer. */
const only: Picked = { flowId: 'a', from: 'issues', answer: null };

type Press = Parameters<typeof flowBoardKey>[0];
const press = (key: string, more: Partial<Press> = {}): Press => ({ key, code: `Key${key.toUpperCase()}`, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, repeat: false, ...more });
const does = (event: Press, at: Partial<FlowBoardKeyState> = {}) => flowBoardKey(event, { typing: false, sheet: false, picked: null, ...at });
const undo = press('z', { metaKey: true });
const redo = press('z', { metaKey: true, shiftKey: true });

describe('flowBoardKey', () => {
  it('picks Select with V and Hand with H, once a press', () => {
    expect(does(press('v'))).toBe('select');
    expect(does(press('h'))).toBe('hand');
    expect(does(press('h', { repeat: true }))).toBeUndefined();
    expect(does(press('v', { metaKey: true }))).toBeUndefined();
    expect(does(press('h', { altKey: true }))).toBeUndefined();
  });

  it('steps through the history, again while the key is held, and in a step’s sheet', () => {
    for (const at of [{}, { sheet: true }]) {
      expect(does(undo, at)).toBe('undo');
      expect(does(redo, at)).toBe('redo');
    }
    expect(does({ ...undo, repeat: true })).toBe('undo');
  });

  it('deletes the step or answer picked, and says why a source’s or limit’s only line stays', () => {
    for (const key of ['Backspace', 'Delete']) {
      expect(does(press(key), { picked: step })).toBe('remove');
      expect(does(press(key), { picked: answer })).toBe('remove');
      expect(does(press(key), { picked: only })).toBe('explain');
      // Nothing picked, as on a board that is only read.
      expect(does(press(key))).toBeUndefined();
      expect(does(press(key, { metaKey: true }), { picked: step })).toBeUndefined();
      expect(does(press(key, { repeat: true }), { picked: step })).toBeUndefined();
    }
  });

  it('leaves a sheet its own keys, and a field or dialog every key', () => {
    for (const key of ['Backspace', 'v', 'h']) expect(does(press(key), { picked: step, sheet: true }), key).toBeUndefined();
    for (const event of [press('Backspace'), press('v'), press('h'), undo, redo]) expect(does(event, { picked: step, typing: true }), event.key).toBeUndefined();
  });

  it('has no other key', () => {
    expect(does(press('n'), { picked: step })).toBeUndefined();
  });
});

describe('stillPicked', () => {
  const flow = {
    id: 'a',
    boardId: 'brd_flows',
    name: 'Triage',
    color: null,
    places: {},
    version: 1,
    paused: false,
    draft: null,
    graph: {
      sources: [{ id: 'issues', kind: 'github', name: 'Issues', next: 'bug', config: {} }],
      nodes: [
        { id: 'bug', kind: 'rule', name: 'Is it a bug?', config: {}, next: { yes: 'fix', no: 'ask' } },
        { id: 'fix', kind: 'outcome', name: 'Fix queue', outcome: 'queue', config: { zoneId: 'zone_web', queue: 'Fixes' } },
        { id: 'ask', kind: 'outcome', name: 'Your approval', outcome: 'hold', config: {} },
      ],
    },
  } as unknown as IntakeFlow;
  const layout = flowBoardLayout([flow], '#3b5bdb');

  it('keeps a step or line that is drawn', () => {
    for (const picked of [step, answer, only]) expect(stillPicked(picked, layout)).toBe(picked);
    expect(stillPicked(null, layout)).toBeNull();
  });

  it('drops one an undo or someone else’s save has taken', () => {
    expect(stillPicked({ flowId: 'a', step: 'gone' }, layout)).toBeNull();
    expect(stillPicked({ flowId: 'a', from: 'bug', answer: 'maybe' }, layout)).toBeNull();
    for (const picked of [step, answer, only]) expect(stillPicked(picked, flowBoardLayout([], '#3b5bdb'))).toBeNull();
  });

  it('finds a loose step among the loose ones only', () => {
    const loose: Picked = { flowId: LOOSE_FLOW, step: 'bug' };
    expect(stillPicked(loose, layout)).toBeNull();
    const withLoose: FlowBoardLayout = { ...layout, loose: layout.lanes[0]!.nodes };
    expect(stillPicked(loose, withLoose)).toBe(loose);
  });
});

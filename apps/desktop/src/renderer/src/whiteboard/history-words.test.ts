import { describe, expect, it } from 'vitest';
import type { WhiteboardChange, WhiteboardTouched } from '@agent-board/daemon/protocol';
import { changeSays, pickSays, shownChange, undoOff } from './history-words';

const change = (fields: Partial<WhiteboardChange> = {}): WhiteboardChange => ({
  change: 1, by: { kind: 'user' }, at: '2026-01-01T00:00:00.000Z', title: null, added: 0, edited: 0, removed: 0, touched: [], kept: 0, undoes: null, undoneBy: null, undoable: true, ...fields,
});
const thing = (name: string, what: WhiteboardTouched['what'] = 'added', kind: WhiteboardTouched['kind'] = 'shape'): WhiteboardTouched => ({ id: name, what, kind, name });

describe('what a change did, in words', () => {
  it('names what has words, and counts the rest by kind', () => {
    expect(changeSays(change({ added: 1, touched: [thing('Daemon')] }))).toBe('added Daemon');
    expect(changeSays(change({ added: 4, touched: [thing('Daemon'), thing('', 'added', 'connector'), thing('', 'added', 'connector'), thing('', 'added', 'sticky')] }))).toBe('added Daemon, 2 lines and a note');
  });

  it('names no more than three, and counts those past what is known', () => {
    expect(changeSays(change({ added: 60, touched: ['A', 'B', 'C', 'D'].map((name) => thing(name)) }))).toBe('added A, B, C and 57 more');
  });

  it('says each thing it did, and only how many once the history has let go of them', () => {
    expect(changeSays(change({ edited: 1, removed: 1, title: 'Plan', touched: [thing('A', 'edited'), thing('', 'removed', 'pen')] }))).toBe('changed A; deleted a pen stroke; named it “Plan”');
    expect(changeSays(change({ added: 2, edited: 1 }))).toBe('added 2 things; changed 1 thing');
  });

  it('says what an undo undid', () => {
    const first = change({ change: 4, by: { kind: 'agent', sessionId: 'a', name: 'Ada', harness: 'claude', role: null }, added: 1, touched: [thing('Daemon')] });
    const undo = change({ change: 5, undoes: 4, removed: 1 });
    expect(changeSays(undo, first)).toBe('undid: Ada added Daemon');
    expect(changeSays(change({ change: 6, undoes: 5 }), undo)).toBe('undid: you undid a change');
    expect(changeSays(undo)).toBe('undid an earlier change');
  });
});

it('shows the change picked while there is one, else the latest', () => {
  const all = [change({ change: 1 }), change({ change: 2 })];
  expect(shownChange(all, 1)?.change).toBe(1);
  expect(shownChange(all, 9)?.change).toBe(2);
  expect(shownChange(all, undefined)?.change).toBe(2);
  expect(shownChange([], 1)).toBeUndefined();
});

it('says what picking a change is for, and no undo of one that has none', () => {
  expect(pickSays(change())).toBe('Pick it to see or undo it');
  expect(pickSays(change({ undoneBy: 2, undoable: false }))).toBe('Pick it to see it');
  expect(pickSays(change({ undoable: false }))).toBe('Pick it to see it');
});

it('says why a change can no longer be undone', () => {
  expect(undoOff(change())).toBeUndefined();
  expect(undoOff(change({ undoneBy: 2, undoable: false }))).toMatch(/undone already/);
  expect(undoOff(change({ undoable: false }))).toMatch(/^Nothing of it/);
});

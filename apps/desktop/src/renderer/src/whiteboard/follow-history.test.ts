import { describe, expect, it, vi } from 'vitest';
import { WHITEBOARD_HISTORY_PAGE, type WhiteboardChange } from '@agent-board/daemon/protocol';
import type { WhiteboardEvent } from '../../../preload/api';
import { followHistory, type HistoryState } from './follow-history';

const change = (number: number): WhiteboardChange => ({ change: number, by: { kind: 'user' }, at: '', title: null, added: 1, edited: 0, removed: 0, touched: [], kept: 0, undoes: null, undoneBy: null, undoable: true });
const settle = () => new Promise((done) => setTimeout(done, 0));

/** A whiteboard changed `changes` times, followed. */
function follow(changes: number) {
  const now = { changes, down: false };
  const listeners = new Set<(event: WhiteboardEvent) => void>();
  const history = vi.fn(async (_id: string, before = Infinity) => {
    if (now.down) throw new Error('no daemon');
    const last = Math.min(now.changes, before - 1);
    return Array.from({ length: Math.min(last, WHITEBOARD_HISTORY_PAGE) }, (_, at) => change(last - at));
  });
  const shown: HistoryState[] = [];
  const followed = followHistory({ history, onChanged: (listener) => (listeners.add(listener), () => void listeners.delete(listener)) }, 'a', (state) => shown.push(state));
  const tell = (event: unknown) => listeners.forEach((listener) => listener(event as WhiteboardEvent));
  return { ...followed, now, history, shown, listeners, reset: () => tell({ type: 'whiteboard.reset' }), drew: (id = 'a') => tell({ type: 'whiteboard.changed', whiteboard: { id } }) };
}
const numbers = (state: HistoryState | undefined) => state?.changes.map((each) => each.change);

describe("a whiteboard's history, followed", () => {
  it('reads it oldest first, and again as it is drawn on, but not for another whiteboard', async () => {
    const it = follow(2);
    await settle();
    expect(it.shown.at(-1)).toMatchObject({ earlier: false, failed: false });
    expect(numbers(it.shown.at(-1))).toEqual([1, 2]);
    it.now.changes = 3;
    it.drew('b');
    await settle();
    expect(it.history).toHaveBeenCalledTimes(1);
    it.drew();
    await settle();
    expect(numbers(it.shown.at(-1))).toEqual([1, 2, 3]);
  });

  it('reads once more for all that changed while it was being read', async () => {
    const it = follow(1);
    it.drew();
    it.drew();
    it.drew();
    await settle();
    expect(it.history).toHaveBeenCalledTimes(2);
  });

  it('goes back a page at a time, and keeps those pages as it changes', async () => {
    const it = follow(WHITEBOARD_HISTORY_PAGE + 5);
    await settle();
    expect(it.shown.at(-1)).toMatchObject({ earlier: true });
    expect(numbers(it.shown.at(-1))![0]).toBe(6);
    it.more();
    await settle();
    expect(it.shown.at(-1)).toMatchObject({ earlier: false });
    expect(numbers(it.shown.at(-1))![0]).toBe(1);
    it.now.changes += 1;
    it.drew();
    await settle();
    expect(numbers(it.shown.at(-1))).toHaveLength(WHITEBOARD_HISTORY_PAGE + 6);
    const calls = it.history.mock.calls.length;
    it.more();
    await settle();
    expect(it.history).toHaveBeenCalledTimes(calls);
  });

  it('keeps what it had when it cannot be read, until the daemon is back', async () => {
    const it = follow(2);
    await settle();
    it.now.down = true;
    it.drew();
    await settle();
    expect(it.shown.at(-1)).toMatchObject({ failed: true });
    expect(numbers(it.shown.at(-1))).toEqual([1, 2]);
    it.now.down = false;
    it.reset();
    await settle();
    expect(it.shown.at(-1)).toMatchObject({ failed: false });
  });

  it('shows nothing more once stopped', async () => {
    const it = follow(2);
    it.stop();
    await settle();
    expect(it.shown).toEqual([]);
    expect(it.listeners.size).toBe(0);
  });
});

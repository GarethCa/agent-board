// The board's undo history as ⌘Z runs it: its own steps, and the Undo of a deleted session while the daemon holds it.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CleanUpUndo } from '@agent-board/daemon/protocol';
import { undoCleanUp } from '../done-lines';
import { historyKey, useHistory, type BoardHistory, type Change } from './use-history';

const renamed: Change = [historyKey.unfolded('n1'), { type: 'unfolded', open: false }, { type: 'unfolded', open: true }];

function boardHistory() {
  const applied = vi.fn();
  let history: BoardHistory | undefined;
  renderToStaticMarkup(createElement(() => ((history = useHistory(applied)), null)));
  return { history: history!, applied };
}

describe("a deleted session's Undo on ⌘Z", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('is pressed first, once, and then ⌘Z goes on to the board edit before it', () => {
    const { history, applied } = boardHistory();
    const press = vi.fn();
    history.record([renamed]);
    history.holdUndo({ id: 'a', heldMs: 10_000, press });

    expect(history.undo()).toBe(true);
    expect(press).toHaveBeenCalledTimes(1);
    expect(applied).not.toHaveBeenCalled();

    expect(history.undo()).toBe(true);
    expect(press).toHaveBeenCalledTimes(1);
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it('is pressed last delete first', () => {
    const { history } = boardHistory();
    const pressed: string[] = [];
    for (const id of ['a', 'b']) history.holdUndo({ id, heldMs: 10_000, press: () => pressed.push(id) });
    history.undo();
    history.undo();
    expect(pressed).toEqual(['b', 'a']);
  });

  it('is left alone once the board was edited since: ⌘Z takes back the edit', () => {
    const { history, applied } = boardHistory();
    const press = vi.fn();
    history.holdUndo({ id: 'a', heldMs: 10_000, press });
    history.record([renamed]);
    history.undo();
    history.undo();
    expect(applied).toHaveBeenCalledTimes(1);
    expect(press).not.toHaveBeenCalled();
  });

  it('is left alone once a step was done again since', () => {
    const { history } = boardHistory();
    const press = vi.fn();
    history.record([renamed]);
    history.undo();
    history.holdUndo({ id: 'a', heldMs: 10_000, press });
    expect(history.redo()).toBe(true);
    history.undo();
    expect(press).not.toHaveBeenCalled();
  });

  it('goes when its time is up, or when it is dropped', () => {
    const { history } = boardHistory();
    const press = vi.fn();
    history.holdUndo({ id: 'a', heldMs: 10_000, press });
    vi.advanceTimersByTime(10_000);
    expect(history.undo()).toBe(false);

    history.holdUndo({ id: 'b', heldMs: 10_000, press });
    history.dropUndo('b');
    expect(history.undo()).toBe(false);
    expect(press).not.toHaveBeenCalled();
  });

  it("leaves a tidy's own Undo working beside it, whichever is pressed first", () => {
    const tidied: Change = [historyKey.cleanUp('z'), { type: 'cleanUp', undo: {} as CleanUpUndo }, { type: 'cleanUp', undo: null }];
    for (const first of ['tidy', 'delete']) {
      const { history, applied } = boardHistory();
      const press = vi.fn();
      history.record([tidied]);
      history.holdUndo({ id: 'a', heldMs: 10_000, press });
      expect([...history.undoKeys()]).toEqual([historyKey.cleanUp('z')]);

      if (first === 'delete') expect(history.undo()).toBe(true);
      expect(applied).not.toHaveBeenCalled();
      expect(undoCleanUp(history, 'z')).toBe(true);
      expect(applied).toHaveBeenCalledTimes(1);
      expect(undoCleanUp(history, 'z')).toBe(false);

      // The tidy's never presses the delete's, which ⌘Z still has if it was not pressed.
      expect(press).toHaveBeenCalledTimes(first === 'delete' ? 1 : 0);
      history.undo();
      expect(press).toHaveBeenCalledTimes(1);
      expect(applied).toHaveBeenCalledTimes(1);
    }
  });
});

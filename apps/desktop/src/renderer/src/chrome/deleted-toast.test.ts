// The toast of a delete that can be undone for a while, of a board, an agent or a shell.
import { TILE_DELETE_UNDO_MS } from '@agent-board/daemon/protocol';
import { describe, expect, it, vi } from 'vitest';
import { keyText } from '../keys/registry';
import type { ToastOptions } from '../ui';
import { showDeleted, showKept } from './deleted-toast';

function toasts() {
  const shown: ToastOptions[] = [];
  return { shown, show: (options: ToastOptions) => shown.push(options) };
}
const settled = () => new Promise((resolve) => setTimeout(resolve));

describe('the toast of a delete that can be undone', () => {
  it('names what went, with an Undo for as long as it is held', () => {
    const { shown, show } = toasts();
    showDeleted({ show }, { id: 'delete s1', name: 'Shell 1', heldMs: TILE_DELETE_UNDO_MS, putBack: async () => {} });

    expect(shown).toMatchObject([{ id: 'delete s1', tone: 'success', message: 'Deleted Shell 1', action: { label: 'Undo' } }]);
    expect(shown[0]!.lingerMs).toBe(TILE_DELETE_UNDO_MS);
  });

  it('says it is back, in the same toast', async () => {
    const { shown, show } = toasts();
    showDeleted({ show }, { id: 'delete s1', name: 'Shell 1', heldMs: TILE_DELETE_UNDO_MS, putBack: async () => {} });
    shown[0]!.action!.onClick();
    await settled();

    expect(shown[1]).toEqual({ id: 'delete s1', tone: 'success', message: 'Put back Shell 1' });
  });

  it('says why when it is too late', async () => {
    const { shown, show } = toasts();
    showDeleted({ show }, { id: 'delete s1', name: 'Shell 1', heldMs: TILE_DELETE_UNDO_MS, putBack: () => Promise.reject(new Error('its ten seconds are up')) });
    shown[0]!.action!.onClick();
    await settled();

    expect(shown[1]).toEqual({ id: 'delete s1', tone: 'error', message: 'Could not put back Shell 1: its ten seconds are up' });
  });

  it('gives its Undo to ⌘Z too, and shows the key, until either has pressed it', async () => {
    const { shown, show } = toasts();
    const undoKey = { holdUndo: vi.fn(), dropUndo: vi.fn() };
    const putBack = vi.fn(async () => {});
    showDeleted({ show }, { id: 'delete s1', name: 'Shell 1', heldMs: TILE_DELETE_UNDO_MS, putBack, undoKey });

    expect(shown[0]!.action!.shortcut).toBe(keyText('edit.undo'));
    expect(undoKey.holdUndo).toHaveBeenCalledWith({ id: 'delete s1', heldMs: TILE_DELETE_UNDO_MS, press: expect.any(Function) });
    undoKey.holdUndo.mock.calls[0]![0].press();
    await settled();

    expect(putBack).toHaveBeenCalledTimes(1);
    expect(undoKey.dropUndo).toHaveBeenCalledWith('delete s1');
    expect(shown[1]).toMatchObject({ id: 'delete s1', message: 'Put back Shell 1' });
  });

  it('shows no key where ⌘Z is not its Undo', () => {
    const { shown, show } = toasts();
    showDeleted({ show }, { id: 'delete b1', name: 'Board 1', heldMs: TILE_DELETE_UNDO_MS, putBack: async () => {} });
    expect(shown[0]!.action).not.toHaveProperty('shortcut');
  });
});

it('says a tile was kept, and why, in place of the message that said it was deleted', () => {
  const { shown, show } = toasts();
  showKept({ show }, { id: 'delete s1', name: 'Shell 1', reason: 'it has unsaved work' });

  expect(shown).toEqual([{ id: 'delete s1', tone: 'error', message: 'Kept Shell 1: it has unsaved work' }]);
});

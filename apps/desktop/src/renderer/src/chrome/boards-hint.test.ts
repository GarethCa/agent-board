import { describe, expect, it } from 'vitest';
import { VIEW_KEYS } from '../../../shared/view-saver';
import { askBoardsHint, boardsHint, OLD_CAMERA_KEY } from './boards-hint';

/** The one camera an install kept before it had boards, as the old key held it. */
const OLD_CAMERA = { x: 120, y: -40, zoom: 0.8 };

describe('the one-time hint that there can be more than one board', () => {
  it('shows on an install that had a board before there were several, and marks itself seen as it does', () => {
    expect(boardsHint({ seen: null, oldCamera: OLD_CAMERA, boards: 1 })).toEqual({ show: true, markSeen: true });
  });

  it('never shows on a fresh install, which starts on My board with no old camera', () => {
    expect(boardsHint({ seen: null, oldCamera: null, boards: 1 })).toEqual({ show: false, markSeen: false });
  });

  it('never shows again once seen', () => {
    expect(boardsHint({ seen: true, oldCamera: OLD_CAMERA, boards: 1 })).toEqual({ show: false, markSeen: false });
  });

  it('stays quiet, and is put away for good, on an upgraded install that has made a second board already', () => {
    expect(boardsHint({ seen: null, oldCamera: OLD_CAMERA, boards: 2 })).toEqual({ show: false, markSeen: true });
  });

  it('waits while the boards are not listed yet', () => {
    expect(boardsHint({ seen: null, oldCamera: OLD_CAMERA, boards: 0 })).toEqual({ show: false, markSeen: false });
  });
});

/** A view state store with `saved` in it, that keeps what is set. */
function fakeView(saved: Record<string, unknown>) {
  const store = new Map(Object.entries(saved));
  return { store, get: async (key: string) => store.get(key) ?? null, set: async (key: string, value: unknown) => void store.set(key, value) };
}

describe('asking for the hint from what the app saved', () => {
  it('shows it on an upgraded install, and saves it seen under its own key', async () => {
    const view = fakeView({ [OLD_CAMERA_KEY]: OLD_CAMERA });
    expect(await askBoardsHint(view, 1)).toBe(true);
    expect(view.store.get(VIEW_KEYS.boardsHint)).toBe(true);
    expect(await askBoardsHint(view, 1)).toBe(false);
  });

  it('saves nothing on a fresh install', async () => {
    const view = fakeView({});
    expect(await askBoardsHint(view, 1)).toBe(false);
    expect(view.store.has(VIEW_KEYS.boardsHint)).toBe(false);
  });

  it('puts it away unshown when there is a second board already', async () => {
    const view = fakeView({ [OLD_CAMERA_KEY]: OLD_CAMERA });
    expect(await askBoardsHint(view, 2)).toBe(false);
    expect(view.store.get(VIEW_KEYS.boardsHint)).toBe(true);
  });

  it('stays quiet when the saved state cannot be read, or the seen mark cannot be saved', async () => {
    expect(await askBoardsHint({ get: () => Promise.reject(new Error('gone')), set: async () => undefined }, 1)).toBe(false);
    const unsaved = { get: fakeView({ [OLD_CAMERA_KEY]: OLD_CAMERA }).get, set: () => Promise.reject(new Error('full')) };
    expect(await askBoardsHint(unsaved, 1)).toBe(true);
  });
});

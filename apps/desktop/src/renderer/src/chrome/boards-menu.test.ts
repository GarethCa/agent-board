import { describe, expect, it } from 'vitest';
import type { Board } from '@agent-board/daemon/protocol';
import { boardDigit, boardsInOrder, boardsMatching, iconFits, movedOrder, placeFromFolder, settingsChanges } from './boards-menu';
import { boardFixture as board } from '../../../shared/board-fixture';

describe('the Boards section', () => {
  it('lists the boards in the order the user put them', () => {
    expect(boardsInOrder([board('b', 2), board('a', 0), board('c', 1)]).map((each) => each.id)).toEqual(['a', 'c', 'b']);
  });
});

describe('dragging a board row', () => {
  it('puts the dragged board where it was dropped, naming every board once', () => {
    expect(movedOrder(['a', 'b', 'c', 'd'], 'a', 'c')).toEqual(['b', 'c', 'a', 'd']);
    expect(movedOrder(['a', 'b', 'c', 'd'], 'd', 'b')).toEqual(['a', 'd', 'b', 'c']);
  });

  it('changes nothing dropped on itself or on a board it does not know', () => {
    expect(movedOrder(['a', 'b'], 'a', 'a')).toBeUndefined();
    expect(movedOrder(['a', 'b'], 'a', 'gone')).toBeUndefined();
  });
});

describe('the board keys, ⌘1–9', () => {
  const press = (code: string, extra: Partial<KeyboardEvent> = {}) => ({ code, key: code.replace('Digit', ''), metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, ...extra });

  it('take ⌘ and a digit as the nth board in order', () => {
    const boards = [board('b', 1), board('a', 0)];
    expect(boardDigit(boards, press('Digit1'), true)?.id).toBe('a');
    expect(boardDigit(boards, press('Digit2'), true)?.id).toBe('b');
  });

  it('take nothing past the last board, with Shift or Alt, or without ⌘', () => {
    const boards = [board('a', 0)];
    expect(boardDigit(boards, press('Digit2'), true)).toBeUndefined();
    expect(boardDigit(boards, press('Digit1', { shiftKey: true }), true)).toBeUndefined();
    expect(boardDigit(boards, press('Digit1', { altKey: true }), true)).toBeUndefined();
    expect(boardDigit(boards, press('Digit1', { metaKey: false }), true)).toBeUndefined();
    expect(boardDigit(boards, press('Digit0'), true)).toBeUndefined();
  });

  it("leave ⌘- to the interface size, on a French keyboard where it is a digit's key", () => {
    const boards = [1, 2, 3, 4, 5, 6].map((digit) => board(`${digit}`, digit));
    expect(boardDigit(boards, press('Digit6', { key: '-' }), true)).toBeUndefined();
    expect(boardDigit(boards, press('Digit2', { key: 'é' }), true)?.id).toBe('2');
  });

  it('are Ctrl and a digit off macOS', () => {
    expect(boardDigit([board('a', 0)], press('Digit1', { metaKey: false, ctrlKey: true }), false)?.id).toBe('a');
  });
});

describe("a board's default place, from a folder picked", () => {
  it('is the repo with no folder for the repo itself', () => {
    expect(placeFromFolder({ path: '/code/app', repoRoot: '/code/app' })).toEqual({ defaultRepo: '/code/app', defaultFolder: null });
  });

  it('is the repo and the folder inside it, for a folder in a repo', () => {
    expect(placeFromFolder({ path: '/code/app/packages/web', repoRoot: '/code/app' })).toEqual({ defaultRepo: '/code/app', defaultFolder: 'packages/web' });
  });

  it('is the folder itself, for one in no repo', () => {
    expect(placeFromFolder({ path: '/notes', repoRoot: null })).toEqual({ defaultRepo: '/notes', defaultFolder: null });
  });

  it('splits a Windows path at its backslash too', () => {
    expect(placeFromFolder({ path: 'C:\\code\\app\\packages\\web', repoRoot: 'C:\\code\\app' })).toEqual({ defaultRepo: 'C:\\code\\app', defaultFolder: 'packages\\web' });
  });
});

describe('saving board settings', () => {
  const draftOf = (each: Board) => ({ name: each.name, icon: each.icon ?? '', color: each.color, defaultRepo: each.defaultRepo, defaultFolder: each.defaultFolder });

  it('sends nothing when nothing changed', () => {
    const shown = board('one', 0, { defaultRepo: '/code/app' });
    expect(settingsChanges(shown, draftOf(shown))).toBeUndefined();
  });

  it('sends only what changed, the name trimmed and a blank icon as none', () => {
    const shown = board('one', 0, { icon: '🚀' });
    expect(settingsChanges(shown, { ...draftOf(shown), name: '  Two  ', icon: ' ' })).toEqual({ id: 'one', name: 'Two', icon: null });
  });

  it('clears the default repo and folder to none', () => {
    const shown = board('one', 0, { defaultRepo: '/code/app', defaultFolder: 'web' });
    expect(settingsChanges(shown, { ...draftOf(shown), defaultRepo: null, defaultFolder: null })).toEqual({ id: 'one', defaultRepo: null, defaultFolder: null });
    expect(settingsChanges(shown, { ...draftOf(shown), defaultFolder: null })).toEqual({ id: 'one', defaultFolder: null });
  });

  it('takes an icon of up to four characters, an emoji counted as the characters it is made of', () => {
    expect(iconFits('')).toBe(true);
    expect(iconFits('🧑‍💻')).toBe(true);
    expect(iconFits('👍🏽')).toBe(true);
    expect(iconFits(' AB ')).toBe(true);
    expect(iconFits('ABCDE')).toBe(false);
  });

  it('keeps the name when it is left blank', () => {
    const shown = board('one', 0);
    expect(settingsChanges(shown, { ...draftOf(shown), name: ' ' })).toBeUndefined();
  });
});

describe('searching the board menu', () => {
  const boards = [board('a', 0, { name: 'Work' }), board('b', 1, { name: 'Side projects', defaultRepo: '/Users/me/code/agent-board' }), board('c', 2, { name: 'Home', defaultRepo: 'C:\\code\\Website' })];
  const ids = (search: string) => boardsMatching(boards, search).map((each) => each.id);

  it('finds every board with no search', () => {
    expect(ids('')).toEqual(['a', 'b', 'c']);
    expect(ids('   ')).toEqual(['a', 'b', 'c']);
  });

  it('finds boards by name, ignoring case and spaces round the search', () => {
    expect(ids('  WORK ')).toEqual(['a']);
    expect(ids('o')).toEqual(['a', 'b', 'c']);
  });

  it("finds a board by its repo's name, not by the folders above it", () => {
    expect(ids('agent-board')).toEqual(['b']);
    expect(ids('website')).toEqual(['c']);
    expect(ids('code')).toEqual([]);
  });
});

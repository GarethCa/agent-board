import { describe, expect, it } from 'vitest';
import type { Agent, Whiteboard } from '@agent-board/daemon/protocol';
import { canGoToHuddle, frameFromTabChange, frameStays, goingTooLine, huddleChange, huddleOf, huddlesFor, huddleTaking, leftBehind, leftBehindLine, stillLeftBehind, tabMoves, whiteboardTabDrop } from './whiteboard-moves';

const board = (id: string, over: Partial<Whiteboard> = {}): Whiteboard => ({ id, title: id, huddle: 'chat', itemId: null, items: 3, createdAt: '2026-01-01T00:00:00.000Z', ...over }) as Whiteboard;
const agent = (sessionId: string, over: Partial<Agent> = {}) => ({ sessionId, name: sessionId, huddleChat: true, ...over }) as Agent;

describe("a whiteboard's tab's menu", () => {
  it('puts one that is only a tab on the board, as well as the tab or instead of it', () => {
    expect(tabMoves(board('a')).map(({ label, to }) => [label, to])).toEqual([
      ['Show on the board', { place: 'beside' }],
      ['Move to the board', { place: 'beside', huddle: null }],
    ]);
  });

  it('takes one that is on the board off it, or out of the huddle, and never out of both', () => {
    expect(tabMoves(board('a', { itemId: 'item' })).map(({ label, to }) => [label, to])).toEqual([
      ['Take off the board', { place: null }],
      ['Take out of this huddle', { huddle: null }],
    ]);
  });
});

it('offers the huddles a whiteboard could be a tab of, by name, with the one it is in marked', () => {
  const agents = [agent('Search'), agent('Checkout'), agent('Solo', { huddleChat: false })];
  expect(huddlesFor(board('a', { huddle: 'Search' }), agents)).toEqual([
    { sessionId: 'Checkout', name: 'Checkout', current: false },
    { sessionId: 'Search', name: 'Search', current: true },
  ]);
});

it('is opened in the huddle it is a tab of, and in none when it is in none or its agent has gone', () => {
  const agents = [agent('Search'), agent('Checkout')];
  expect(huddleOf(board('a', { huddle: 'Checkout' }), agents)?.name).toBe('Checkout');
  expect(huddleOf(board('a', { huddle: null }), agents)).toBeUndefined();
  expect(huddleOf(board('a', { huddle: 'gone' }), agents)).toBeUndefined();
  expect(huddleOf(undefined, agents)).toBeUndefined();
});

describe('a whiteboard dragged over a tile or a window', () => {
  const agents = [agent('Search'), agent('Checkout'), agent('Helper', { huddleChat: false, huddle: 'Checkout' }), agent('Solo', { huddleChat: false, huddle: null })];
  const at = (id: string, kind = 'agent') => ({ kind, id });
  const inSearch = board('a', { huddle: 'Search' });

  it("is taken by a huddle, over a helper of it too, whether it is another huddle's or in none", () => {
    expect(huddleTaking(inSearch, at('Checkout'), agents)).toBe('Checkout');
    expect(huddleTaking(inSearch, at('Helper'), agents)).toBe('Checkout');
    expect(huddleTaking(board('a', { huddle: null }), at('Search'), agents)).toBe('Search');
  });

  it('is not taken by the huddle that has it, a lone agent, a shell, bare board, or before it is read', () => {
    expect(huddleTaking(inSearch, at('Search'), agents)).toBeUndefined();
    expect(huddleTaking(board('a', { huddle: 'Checkout' }), at('Helper'), agents)).toBeUndefined();
    expect(huddleTaking(inSearch, at('Solo'), agents)).toBeUndefined();
    expect(huddleTaking(board('a', { huddle: null }), at('Solo'), agents)).toBeUndefined();
    expect(huddleTaking(inSearch, at('Checkout', 'shell'), agents)).toBeUndefined();
    expect(huddleTaking(inSearch, undefined, agents)).toBeUndefined();
    expect(huddleTaking(undefined, at('Checkout'), agents)).toBeUndefined();
  });

  describe('by its tab, let go', () => {
    const bare = { owner: undefined, onWindow: false, frame: undefined };

    it('puts a frame there, or moves the one this board has', () => {
      expect(whiteboardTabDrop(inSearch, bare, agents)).toEqual({ kind: 'frame' });
      expect(whiteboardTabDrop(board('a', { huddle: 'Search', itemId: 'i' }), { ...bare, frame: 'i' }, agents)).toEqual({ kind: 'frame', itemId: 'i' });
      // Put there a moment ago, and not heard of yet: never a second one.
      expect(whiteboardTabDrop(inSearch, { ...bare, frame: 'new' }, agents)).toEqual({ kind: 'frame', itemId: 'new' });
      expect(whiteboardTabDrop(inSearch, { ...bare, owner: at('Solo') }, agents)).toEqual({ kind: 'frame' });
    });

    it('leaves a frame on another board where it is', () => {
      expect(whiteboardTabDrop(board('a', { huddle: 'Search', itemId: 'i' }), bare, agents)).toEqual({ kind: 'otherBoard' });
    });

    it("is another huddle's tab over its tile or window, wherever its frame is", () => {
      expect(whiteboardTabDrop(inSearch, { ...bare, owner: at('Checkout') }, agents)).toEqual({ kind: 'huddle', huddle: 'Checkout' });
      expect(whiteboardTabDrop(board('a', { huddle: 'Search', itemId: 'i' }), { owner: at('Checkout'), onWindow: true, frame: undefined }, agents)).toEqual({ kind: 'huddle', huddle: 'Checkout' });
    });

    it('goes back over its own huddle, a window that is no huddle, or before it is read', () => {
      expect(whiteboardTabDrop(inSearch, { ...bare, owner: at('Search') }, agents)).toBeUndefined();
      expect(whiteboardTabDrop(inSearch, { ...bare, owner: at('Search'), onWindow: true }, agents)).toBeUndefined();
      expect(whiteboardTabDrop(inSearch, { ...bare, owner: at('Solo'), onWindow: true }, agents)).toBeUndefined();
      expect(whiteboardTabDrop(undefined, bare, agents)).toBeUndefined();
    });
  });

  it('goes from huddle to huddle as one step of the undo history', () => {
    expect(huddleChange('a', null, 'Search')).toEqual(['whiteboard-huddle:a', { type: 'whiteboardHuddle', huddle: null, from: 'Search' }, { type: 'whiteboardHuddle', huddle: 'Search', from: null }]);
  });

  it('goes back with an undo, but not to a huddle that has gone, nor into no place', () => {
    const inCheckout = board('a', { huddle: 'Checkout', itemId: 'i' });
    const to = (huddle: string | null) => ({ huddle, from: 'Checkout' });
    expect(canGoToHuddle(inCheckout, to('Search'), agents)).toBe(true);
    expect(canGoToHuddle(inCheckout, to('gone'), agents)).toBe(false);
    expect(canGoToHuddle(inCheckout, to('Solo'), agents)).toBe(false);
    expect(canGoToHuddle(inCheckout, to(null), agents)).toBe(true);
    expect(canGoToHuddle({ ...inCheckout, itemId: null }, to(null), agents)).toBe(false);
    expect(canGoToHuddle(undefined, to('Search'), agents)).toBe(false);
  });

  it('is left by an undo in the huddle it was moved to since, or out of every one', () => {
    expect(canGoToHuddle(board('a', { huddle: 'Third', itemId: 'i' }), { huddle: 'Search', from: 'Checkout' }, agents)).toBe(false);
    expect(canGoToHuddle(board('a', { huddle: null, itemId: 'i' }), { huddle: 'Search', from: 'Checkout' }, agents)).toBe(false);
    expect(canGoToHuddle(board('a', { huddle: null, itemId: 'i' }), { huddle: 'Search', from: null }, agents)).toBe(true);
  });

  it('keeps the frame its tab made as that is undone, once it is in no huddle', () => {
    expect(frameFromTabChange('i', 'a')).toEqual(['whiteboard-frame:i', { type: 'whiteboardFrame', itemId: 'i', whiteboardId: 'a' }, null]);
    expect(frameStays(board('a', { huddle: null, itemId: 'i' }))).toBe(true);
    expect(frameStays(board('a', { huddle: 'Search', itemId: 'i' }))).toBe(false);
    // Off the board already, it has no frame to keep.
    expect(frameStays(board('a', { huddle: null, itemId: null }))).toBe(false);
    expect(frameStays(undefined)).toBe(false);
  });
});

describe('what a huddle that goes would leave behind', () => {
  it('is its whiteboards with something on them that are nowhere else', () => {
    const all = [board('tab'), board('both', { itemId: 'item' }), board('empty', { items: 0 }), board('other', { huddle: 'other' }), board('loose', { huddle: null })];
    expect(leftBehind(all, ['chat']).map((each) => each.id)).toEqual(['tab']);
    expect(leftBehind(all, ['chat', 'other']).map((each) => each.id)).toEqual(['tab', 'other']);
  });

  it('is named, however many there are', () => {
    expect(leftBehindLine([board('Plan')])).toBe('The whiteboard “Plan” is only in this huddle. Where should it go?');
    expect(leftBehindLine([board('Plan'), board('Flow')])).toBe('The whiteboards “Plan” and “Flow” are only in this huddle. Where should they go?');
    expect(leftBehindLine([board('Plan'), board('Flow', { huddle: 'other' })])).toBe('The whiteboards “Plan” and “Flow” are only in these huddles. Where should they go?');
  });
});

describe('those the user chose to delete', () => {
  it('are only the ones still left behind as it is confirmed: one that has moved since stays', () => {
    const asked = [board('stays'), board('moved'), board('shown')];
    const now = [board('stays'), board('moved', { huddle: 'other' }), board('shown', { itemId: 'item' }), board('new')];
    expect(stillLeftBehind(now, 'chat', asked).map((each) => each.id)).toEqual(['stays']);
  });

  it('are named when the delete is asked about once more', () => {
    expect(goingTooLine([board('Plan')])).toBe('The whiteboard “Plan” goes too, kept for 30 days.');
    expect(goingTooLine([board('Plan'), board('Flow')])).toBe('The whiteboards “Plan” and “Flow” go too, kept for 30 days.');
  });
});

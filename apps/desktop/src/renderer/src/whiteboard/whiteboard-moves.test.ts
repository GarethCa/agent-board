import { describe, expect, it } from 'vitest';
import type { Agent, Whiteboard } from '@agent-board/daemon/protocol';
import { goingTooLine, huddleOf, huddlesFor, leftBehind, leftBehindLine, stillLeftBehind, tabMoves } from './whiteboard-moves';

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

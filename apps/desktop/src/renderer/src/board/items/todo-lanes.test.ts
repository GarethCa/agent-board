import { describe, expect, it } from 'vitest';
import type { StepsWho, TodoLine } from '@agent-board/daemon/protocol';
import { boardCursor, boardLanes, cardStep, laneChip, laneOf, laneStep, placeFor } from './todo-lanes';

const USER: StepsWho = { kind: 'user' };
const line = (id: string, lane?: string, done = false): TodoLine => ({
  id,
  text: id,
  by: USER,
  at: '2026-11-05T09:00:00.000Z',
  done: done ? { by: USER, at: '2026-11-05T10:00:00.000Z' } : null,
  ...(lane === undefined ? {} : { lane }),
});
// a, c in To do; b in progress; d done (it was in progress); e in a lane no board has, so To do.
const LINES = [line('a'), line('b', 'doing'), line('c'), line('d', 'doing', true), line('e', 'gone')];
const ids = (lines: readonly TodoLine[]) => lines.map((each) => each.id);

describe('laneOf', () => {
  it('puts a ticked line in Done whatever its lane, a line with no lane or an unknown one in To do', () => {
    expect(LINES.map(laneOf)).toEqual(['todo', 'doing', 'todo', 'done', 'todo']);
    expect(LINES.map(laneChip)).toEqual([undefined, 'In progress', undefined, undefined, undefined]);
  });
});

describe('boardLanes', () => {
  it('shows every lane, in order and empty ones too, each with its lines in the list order', () => {
    expect(boardLanes(LINES).map((lane) => [lane.name, ids(lane.lines)])).toEqual([
      ['To do', ['a', 'c', 'e']],
      ['In progress', ['b']],
      ['Done', ['d']],
    ]);
    expect(boardLanes([]).map((lane) => lane.lines.length)).toEqual([0, 0, 0]);
  });
});

describe('placeFor', () => {
  it('ticks a card dropped in Done, keeping its lane, and puts it before the card it lands on', () => {
    expect(placeFor(LINES, 'b', 'done', { before: 'd' })).toEqual({ done: true, to: 2 });
    // At Done's foot: after its last card.
    expect(placeFor(LINES, 'a', 'done')).toEqual({ done: true, to: 3 });
  });

  it('unticks a card dragged out of Done into the lane it is dropped in', () => {
    expect(placeFor(LINES, 'd', 'todo', { before: 'a' })).toEqual({ done: false, lane: null, to: 0 });
    expect(placeFor(LINES, 'd', 'doing')).toEqual({ done: false, to: 2 });
  });

  it('moves a card to another lane, and reorders it in its own', () => {
    expect(placeFor(LINES, 'c', 'doing', { before: 'b' })).toEqual({ lane: 'doing', to: 1 });
    expect(placeFor(LINES, 'e', 'todo', { before: 'a' })).toEqual({ lane: null, to: 0 });
    expect(placeFor(LINES, 'c', 'todo', { before: 'a' })).toEqual({ to: 0 });
    expect(placeFor(LINES, 'a', 'todo', { after: 'c' })).toEqual({ to: 2 });
    // Into an empty lane it keeps its place.
    expect(placeFor([line('a'), line('b')], 'b', 'doing')).toEqual({ lane: 'doing' });
  });

  it('changes nothing for a drop where the card already is, on itself, or of a line it lacks', () => {
    expect(placeFor(LINES, 'b', 'doing')).toBeUndefined();
    expect(placeFor(LINES, 'a', 'todo', { after: 'a' })).toBeUndefined();
    expect(placeFor(LINES, 'zz', 'done')).toBeUndefined();
  });
});

describe('laneStep and cardStep', () => {
  it('moves a card to the foot of the lane beside, ticking it into Done and unticking it out', () => {
    expect(laneStep(LINES, 'a', 1)).toEqual({ lane: 'doing', to: 1 });
    expect(laneStep(LINES, 'b', 1)).toEqual({ done: true, to: 3 });
    expect(laneStep(LINES, 'd', -1)).toEqual({ done: false, to: 2 });
    expect(laneStep(LINES, 'a', -1)).toBeUndefined();
    expect(laneStep(LINES, 'd', 1)).toBeUndefined();
  });

  it('swaps a card with the one above or below it in its lane as shown', () => {
    const shown = boardLanes(LINES);
    expect(cardStep(LINES, shown, 'c', -1)).toEqual({ to: 0 });
    expect(cardStep(LINES, shown, 'a', 1)).toEqual({ to: 2 });
    expect(cardStep(LINES, shown, 'a', -1)).toBeUndefined();
    expect(cardStep(LINES, shown, 'b', 1)).toBeUndefined();
  });

  it('puts a card just past the one below it as shown, not past the cards a search hides', () => {
    // To do is a, c, e; with e hidden, ⌥↓ on a puts it after c, before e.
    const shown = boardLanes(LINES.filter((each) => each.id !== 'e'));
    expect(cardStep(LINES, shown, 'a', 1)).toEqual({ to: 2 });
  });
});

describe('boardCursor', () => {
  const shown = boardLanes(LINES);
  it('steps up and down a lane, and across to the next lane with cards at the same height or its last', () => {
    expect(boardCursor(shown, undefined, 'down')).toBe('a');
    expect(boardCursor(shown, 'a', 'down')).toBe('c');
    expect(boardCursor(shown, 'e', 'down')).toBe('e');
    expect(boardCursor(shown, 'c', 'right')).toBe('b');
    expect(boardCursor(shown, 'b', 'right')).toBe('d');
    expect(boardCursor(shown, 'd', 'right')).toBe('d');
    const skip = boardLanes([line('a'), line('d', undefined, true)]);
    expect(boardCursor(skip, 'a', 'right')).toBe('d');
  });
});

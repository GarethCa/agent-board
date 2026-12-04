import { describe, expect, it } from 'vitest';
import { boardOf, sessionBoard } from './session-board';

describe('boardOf and sessionBoard', () => {
  it("puts a thing on its zone's board, else its own, else the board shown", () => {
    expect(boardOf('brd_a', 'brd_b', 'brd_c')).toBe('brd_a');
    expect(boardOf(undefined, 'brd_b', 'brd_c')).toBe('brd_b');
    expect(boardOf(undefined, null, 'brd_c')).toBe('brd_c');
  });

  it("reads a session's zone's board from the zones", () => {
    const zones = [{ id: 'z1', boardId: 'brd_a' }];
    expect(sessionBoard({ zoneId: 'z1', boardId: 'brd_b' }, zones, 'brd_c')).toBe('brd_a');
    expect(sessionBoard({ zoneId: null, boardId: 'brd_b' }, zones, 'brd_c')).toBe('brd_b');
    expect(sessionBoard({ zoneId: 'gone', boardId: undefined }, zones, 'brd_c')).toBe('brd_c');
  });
});

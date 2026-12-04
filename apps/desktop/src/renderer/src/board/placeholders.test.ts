import { describe, expect, it } from 'vitest';
import { onBoard } from './current-board';
import { placeholderStickies, placeholderTiles } from './placeholders';

describe('placeholders', () => {
  it('shows the placeholder sticky notes on whichever board is open, as the placeholder tiles', () => {
    expect(onBoard(placeholderStickies(3), 'brd_a')).toHaveLength(3);
    expect(onBoard(placeholderTiles(3), 'brd_a')).toHaveLength(3);
  });
});

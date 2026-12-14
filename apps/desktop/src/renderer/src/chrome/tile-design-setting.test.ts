import { describe, expect, it } from 'vitest';
import { tileDesignLabels } from './TileDesignSetting';

describe("the Tile design setting's choices", () => {
  it('name Porthole as the default, and today\'s tile Classic under Classic', () => {
    expect(tileDesignLabels(false)).toEqual({ porthole: 'Porthole (default)', current: 'Classic', shelf: 'Shelf' });
  });

  it("name today's tile Calm under the Simplified design, as that is the tile it draws there", () => {
    expect(tileDesignLabels(true).current).toBe('Calm');
  });
});

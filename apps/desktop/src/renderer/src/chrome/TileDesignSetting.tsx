import { setTileDesign, TILE_DESIGN_CHOICES, useTileDesign, type TileDesign } from '../board/tile-design';
import { useSimplified } from '../design';
import { Fieldset, Hint, Segmented } from '../ui';

/** Each choice's name: today's tile is Classic's own, or the calm tile under the Simplified design. */
export const tileDesignLabels = (simplified: boolean): Record<TileDesign, string> => ({ current: simplified ? 'Calm' : 'Classic', porthole: 'Porthole (default)', shelf: 'Shelf' });

/** Settings › General › Design › Tile design: how every agent's tile on the board is drawn. */
export function TileDesignSetting() {
  const labels = tileDesignLabels(useSimplified());
  return (
    <Fieldset legend="Tile design">
      <Segmented aria-label="Tile design" options={TILE_DESIGN_CHOICES.map((id) => ({ id, label: labels[id] }))} value={useTileDesign()} onChange={setTileDesign} />
      <Hint>How an agent’s tile looks on the board. Porthole shows its robot in a round window whose ring carries its state; Shelf has its robot peek over the top, and a band along the bottom carries its state.</Hint>
    </Fieldset>
  );
}

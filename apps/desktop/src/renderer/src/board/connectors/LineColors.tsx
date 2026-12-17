import { colorSlotOf, SLOT_COLORS } from '@agent-board/daemon/protocol';
import { covers, foldLines, slotName, slotToken } from '../../board-colors';
import { Swatch } from '../../ui';
import { BarLabel, BarRow, BarSwatch, slotTitle } from '../items/ItemStyleBar';
import { useFoldedSlots } from '../items/use-folded-slots';

/** A bar's row of line colours, the neutral one (null) first: a connector's, and a whiteboard's pen strokes' and sections'. */
export function LineColors({ color, onPick }: { color: string | null; onPick(color: string | null): void }) {
  const lineColors = useFoldedSlots(foldLines);
  return (
    <BarRow>
      <BarLabel>Colour</BarLabel>
      <Swatch className="item-bar-swatch" color="var(--connector-line)" aria-label="Neutral" pressed={color === null} onClick={() => onPick(null)} />
      {/* Its colour is stored as its slot's, which is drawn as the slot: the neutral line stands for Ink. */}
      {lineColors.map((group) => (
        <BarSwatch
          key={group.slot}
          name={slotName(group.slot)}
          title={slotTitle(group.slot, group.also)}
          paint={slotToken(group.slot)}
          folded={group.also.length > 0}
          pressed={covers(group, color === null ? null : colorSlotOf(color))}
          onPick={() => onPick(SLOT_COLORS[group.slot])}
        />
      ))}
      {color !== null && colorSlotOf(color) === null && <BarSwatch name={`${color}, fixed`} title={`${color} · fixed`} paint={color} fixed pressed onPick={() => undefined} />}
    </BarRow>
  );
}

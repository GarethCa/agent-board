import { setDockShown, setPart, useListedParts } from '../board/board-parts';
import { PART_GROUPS } from '../board/parts-shown';
import type { MenuBarAction } from '../../../shared/menu-bar';
import { useMenuBarAction } from '../keys/menu-bar-bridge';

const PARTS = PART_GROUPS.flatMap((group) => group.parts);

/** Lets the menu bar's View › Show turn each part of the board on or off from here. Draws nothing. */
export function PartActions() {
  const shown = useListedParts();
  return PARTS.map(({ part, action }) =>
    part === 'dock' ? (
      <PartAction key={part} action={action} on={shown.dock !== 'off'} set={setDockShown} />
    ) : (
      <PartAction key={part} action={action} on={shown[part]} set={(on) => setPart(part, on)} />
    ),
  );
}

function PartAction({ action, on, set }: { action: MenuBarAction; on: boolean; set(on: boolean): void }) {
  useMenuBarAction(action, () => set(!on), on);
  return null;
}

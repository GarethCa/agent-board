import { useEffect, useMemo, useState } from 'react';
import { EyeOff, SlidersHorizontal } from 'lucide-react';
import { hidePart, usePartsShown } from '../board/board-parts';
import type { ModelEntry } from '../board/menu-model';
import { PART_GROUPS, type ListedPart } from '../board/parts-shown';
import { ContextMenu, useToast } from '../ui';

/** Where each part is on the page, the more exact first. What stays (New agent, the eye) is in none of them. */
const ON_ISLANDS: readonly (readonly [selector: string, part: ListedPart])[] = [
  ['.create-toolbar[aria-label="Create"] :is(.ui-tool, .create-toolbar-drawing, .create-toolbar-drawing-folded)', 'tools'],
  ['.master-button', 'captain'],
  ['.zone-jump-track', 'zones'],
  ['.zone-jump .ui-tool', 'help'],
  ['.session-dock', 'dock'],
  ['.usage-pill', 'usage'],
  ['.zoom-controls :is(.ui-tool:not(.view-button), .zoom-level)', 'zoom'],
  ['.board-minimap', 'minimap'],
  // The whole edge: what a pointer lands on is the wider, unseen line beside the dashed one.
  ['.react-flow__edge:has(.clock-tether, .master-rail, .agent-note-tether)', 'tethers'],
];
/** The tiles that keep their footer with footers off, as app.css's rule for `data-no-footers` has them. */
export const KEEPS_FOOTER = "[data-needs-you], [data-tile-state='needs-you'], [data-status='needs-you'], [data-start='failed']";
/** On a tile or a zone, which has a menu of its own: the part's rows go at its end. A tile that keeps its footer offers none. */
const ON_TILES: typeof ON_ISLANDS = [
  ['.zone-tab :is(.zone-tab-tools, .zone-tab-slot)', 'zoneButtons'],
  [`.hybrid-tile:not(${KEEPS_FOOTER}) :is(.hybrid-tile-footer, .porthole-meta, .shelf-tile-band)`, 'footers'],
  ['.react-flow__node :is(.whiteboard-signature-line, .whiteboard-mark)', 'marks'],
];

type Pressed = Pick<Element, 'closest'>;
const partIn = (where: typeof ON_ISLANDS, target: Pressed) => where.find(([selector]) => target.closest(selector) !== null)?.[1];

/** The part of an island, or the tether, that `target` is in. */
export const islandPartAt = (target: Pressed): ListedPart | undefined => partIn(ON_ISLANDS, target);
/** The part of a tile or a zone that `target` is in. */
export const tilePartAt = (target: Pressed): ListedPart | undefined => partIn(ON_TILES, target);

const LABELS = Object.fromEntries(PART_GROUPS.flatMap(({ parts }) => parts.map(({ part, label }) => [part, label]))) as Record<ListedPart, string>;

/** What the toast says once `part` is hidden. */
export const hiddenMessage = (part: ListedPart): string =>
  part === 'captain' ? 'The Captain is off. The eye menu turns it on again.' : `${LABELS[part]} hidden. The eye menu brings ${LABELS[part].endsWith('s') ? 'them' : 'it'} back.`;

/** The rows that hide `part`, with an Undo on a toast, and open the list of all of them. */
export function usePartRows(): (part: ListedPart) => ModelEntry[] {
  const { dock } = usePartsShown();
  const toasts = useToast();
  return useMemo(
    () => (part) => [
      {
        id: 'hide-part',
        label: part === 'captain' ? 'Hide the Captain' : `Hide ${LABELS[part].toLowerCase()}`,
        icon: <EyeOff />,
        onSelect: () => {
          const undo = hidePart(part, dock);
          const id = `hidden ${part}`;
          toasts.show({
            id,
            message: hiddenMessage(part),
            action: {
              label: 'Undo',
              onClick: () => {
                undo();
                toasts.dismiss(id);
              },
            },
          });
        },
      },
      {
        id: 'what-shows',
        label: 'What shows…',
        icon: <SlidersHorizontal />,
        onSelect: () => void window.agentBoard.setup.openSettings('board.shows').catch((error: unknown) => console.error('Could not open Settings', error)),
      },
    ],
    [dock, toasts],
  );
}

/** The menu a right-click on a part of an island opens. */
export function PartMenu() {
  const [open, setOpen] = useState<{ part: ListedPart; at: { x: number; y: number } }>();
  const rows = usePartRows();
  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      const part = event.target instanceof Element ? islandPartAt(event.target) : undefined;
      if (part === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen({ part, at: { x: event.clientX, y: event.clientY } });
    };
    // On the way down: a huddle's board keeps the right-clicks on it from the board's.
    window.addEventListener('contextmenu', onContextMenu, true);
    return () => window.removeEventListener('contextmenu', onContextMenu, true);
  }, []);
  if (open === undefined) return null;
  return <ContextMenu key={open.part} at={open.at} label={LABELS[open.part]} entries={rows(open.part)} onClose={() => setOpen(undefined)} />;
}

import { useEffect, useRef, type CSSProperties } from 'react';
import type { Zone } from '@agent-board/daemon/protocol';
import { CircleHelp } from 'lucide-react';
import { usePart } from '../board/board-parts';
import { useExtendedShortcuts } from '../keys/extended-shortcuts';
import { keyText } from '../keys/registry';
import { Button, Island, IslandSeparator, ToolButton, Truncate, scrollIntoTrack, useSidewaysScroll } from '../ui';

const NO_ZONES: readonly Zone[] = [];

/**
 * The bottom-left island (chrome C): a button per zone that brings it into view, and the keyboard cheat sheet's button.
 * The zones scroll sideways inside it, and the current one (the zone last brought into view, by this island, the board
 * menu or ⌘K) is marked, and kept in view as the zones change and the window is resized.
 * Either can be turned off (Settings › Board › What shows); with both off there is no island.
 */
export function ZoneJump({ zones: all, current, onJump, onKeyboardHelp }: { zones: readonly Zone[]; current?: string; onJump(zone: Zone): void; onKeyboardHelp(): void }) {
  const help = usePart('help');
  const zones = usePart('zones') ? all : NO_ZONES;
  const extended = useExtendedShortcuts();
  const track = useRef<HTMLDivElement | null>(null);
  // A zone that has gone is no longer current.
  const currentId = zones.find((zone) => zone.id === current)?.id;
  useSidewaysScroll(track, zones.length > 0);
  useEffect(() => {
    const element = track.current;
    if (element === null || currentId === undefined) return;
    // In the track only: scrollIntoView would scroll the boxes round it too, `overflow: hidden` ones (the app's) as well.
    const show = () => scrollIntoTrack(element, [...element.children].find((child) => (child as HTMLElement).dataset.zoneId === currentId));
    show();
    globalThis.addEventListener('resize', show);
    return () => globalThis.removeEventListener('resize', show);
    // Keyed on the zone and whether there are any, not the zones array, which is rebuilt on every board change: the pill
    // must not snap back while it is being browsed. Nor does it as the islands beside it change width (the zoom going from
    // 99% to 100%): only the window being resized brings the current zone back into view.
  }, [currentId, zones.length > 0]);
  if (zones.length === 0 && !help) return null;
  return (
    <Island className="zone-jump board-control island-bottom-left" role="group" aria-label="Zones">
      {zones.length > 0 && (
        <div className="zone-jump-track" ref={track} data-testid="zone-jump-track">
          {zones.map((zone) => (
            <Button
              key={zone.id}
              size="sm"
              variant="ghost"
              className="zone-jump-zone"
              data-zone-id={zone.id}
              aria-current={zone.id === currentId || undefined}
              icon={<span className="board-menu-swatch" style={{ '--zone-color': zone.color } as CSSProperties} aria-hidden />}
              aria-label={zone.name}
              tooltip={`Show ${zone.name} on the board`}
              onClick={() => onJump(zone)}
            >
              <Truncate text={zone.name} title={null} className="zone-jump-name" />
            </Button>
          ))}
        </div>
      )}
      {zones.length > 0 && help && <IslandSeparator />}
      {help && <ToolButton size="sm" icon={<CircleHelp />} label="Keyboard shortcuts" shortcut={extended ? keyText('move.cheatSheet') : undefined} onClick={onKeyboardHelp} />}
    </Island>
  );
}

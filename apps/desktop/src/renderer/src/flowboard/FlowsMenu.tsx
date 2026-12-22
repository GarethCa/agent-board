// A flow board's flows as one menu, off the line saying what waits at Your OK: however many there are, it takes the same room.
import { ChevronDown } from 'lucide-react';
import type { CSSProperties } from 'react';
import { Button, Menu, type MenuEntry } from '../ui';
import { heldLine, heldTally, type HeldItems } from './flow-board-data';
import type { FlowLane } from './flow-board-layout';

const NONE: ReadonlySet<string> = new Set();
/** Said of a flow whose last change wasn't saved: a save is refused for one reason at a time. */
export const TO_FIX = '1 thing to fix';

/** A row for each flow: its colour, its name, and what it holds for your OK, that it is paused or that it has something to fix. Picking one brings it into view. */
export const flowEntries = (lanes: readonly FlowLane[], held: HeldItems, onFit: (lane: FlowLane) => void, toFix: ReadonlySet<string> = NONE): MenuEntry[] =>
  lanes.map((lane) => ({
    label: lane.name,
    icon: <span className="flow-board-lane-dot" style={{ '--lane-color': lane.color } as CSSProperties} />,
    detail: [toFix.has(lane.flowId) ? TO_FIX : '', lane.paused ? 'paused' : '', heldLine(heldTally(new Map([[lane.flowId, held.get(lane.flowId) ?? []]])))].filter(Boolean).join(' · ') || undefined,
    onSelect: () => onFit(lane),
  }));

export function FlowsMenu({ lanes, held, onFit, toFix }: { lanes: readonly FlowLane[]; held: HeldItems; onFit(lane: FlowLane): void; toFix?: ReadonlySet<string> }) {
  const waiting = heldTally(held);
  const line = (
    <span className="flow-board-held" data-quiet={waiting.count === 0 || undefined}>
      {heldLine(waiting) || 'Nothing at Your OK'}
    </span>
  );
  if (lanes.length === 0) return line;
  return (
    <Menu entries={flowEntries(lanes, held, onFit, toFix)} side="top">
      <Button size="sm" variant="ghost" className="flow-board-flows" trailingIcon={<ChevronDown aria-hidden />} tooltip="Bring a flow into view">
        {lanes.length === 1 ? '1 flow' : `${lanes.length} flows`}
        {line}
      </Button>
    </Menu>
  );
}

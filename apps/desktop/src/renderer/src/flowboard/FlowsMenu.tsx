// A flow board's flows as one menu, and beside it what needs your approval: however many flows there are, it takes the same room.
import { ChevronDown } from 'lucide-react';
import type { CSSProperties } from 'react';
import { Button, IslandSeparator, Menu, type MenuEntry } from '../ui';
import { heldLine, heldTally, needsOkLine, type HeldItems } from './flow-board-data';
import type { FlowBoardNode, FlowLane } from './flow-board-layout';
import { heldStep } from './flow-board-live';

const NONE: ReadonlySet<string> = new Set();
/** Said of a flow whose last change wasn't saved: a save is refused for one reason at a time. */
export const TO_FIX = '1 thing to fix';

/** A row for each flow: its colour, its name, and what it holds for your approval, that it is paused or that it has something to fix. Picking one brings it into view. */
export const flowEntries = (lanes: readonly FlowLane[], held: HeldItems, onFit: (lane: FlowLane) => void, toFix: ReadonlySet<string> = NONE): MenuEntry[] =>
  lanes.map((lane) => ({
    label: lane.name,
    icon: <span className="flow-board-lane-dot" style={{ '--lane-color': lane.color } as CSSProperties} />,
    detail: [toFix.has(lane.flowId) ? TO_FIX : '', lane.paused ? 'paused' : '', heldLine(heldTally(new Map([[lane.flowId, held.get(lane.flowId) ?? []]])))].filter(Boolean).join(' · ') || undefined,
    onSelect: () => onFit(lane),
  }));

/** The step an item stopped at, from its trail: a hold the flow made by itself is at no step, so it is the one before. */
export const stoppedStep = (steps: readonly { nodeId: string }[]): string | null => steps.findLast(({ nodeId }) => nodeId !== '')?.nodeId ?? null;

/**
 * Where the newest item held by the first flow that holds any is listed, in the order the flows are: the step with its
 * OK and Drop (see heldStep), or the whole flow when no step lists it. Null when nothing is held.
 */
export async function heldPlace(lanes: readonly FlowLane[], held: HeldItems, stoppedAt: (itemId: string) => Promise<string | null>): Promise<FlowBoardNode | FlowLane | null> {
  const lane = lanes.find(({ flowId }) => (held.get(flowId)?.length ?? 0) > 0);
  if (lane === undefined) return null;
  const stepId = await stoppedAt(held.get(lane.flowId)![0]!.id).catch(() => null);
  return heldStep(lane.nodes, stepId) ?? lane;
}

/** The menu of flows, then how many steps are stuck on the whole board and what needs your approval: pressed, each shows where. */
export function FlowsMenu({ lanes, held, stuck = 0, onFit, onHeld, onStuck, toFix }: { lanes: readonly FlowLane[]; held: HeldItems; stuck?: number; onFit(lane: FlowLane): void; onHeld(): void; onStuck?(): void; toFix?: ReadonlySet<string> }) {
  const waiting = heldTally(held);
  return (
    <>
      {lanes.length > 0 && (
        <>
          <Menu entries={flowEntries(lanes, held, onFit, toFix)} side="top">
            <Button size="sm" variant="ghost" className="flow-board-flows" trailingIcon={<ChevronDown aria-hidden />} tooltip="Bring a flow into view">
              {lanes.length === 1 ? '1 flow' : `${lanes.length} flows`}
            </Button>
          </Menu>
          <IslandSeparator />
        </>
      )}
      {stuck > 0 && (
        <Button size="sm" variant="ghost" className="flow-board-stuck" tooltip="Go to the first step that is stuck" onClick={onStuck}>
          {stuck} stuck
        </Button>
      )}
      {waiting.count === 0 ? (
        stuck === 0 && (
          <span className="flow-board-held" data-quiet>
            {needsOkLine(waiting)}
          </span>
        )
      ) : (
        <Button size="sm" variant="ghost" className="flow-board-held" tooltip="Go to the first step that needs your approval" onClick={onHeld}>
          {needsOkLine(waiting)}
        </Button>
      )}
    </>
  );
}

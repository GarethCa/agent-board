// A flow's items, as chips: one going along the lines it just took, a dot where a line has no room for its title clear of
// the steps, and then resting on the top edge of the step that works on it. Drawn in a layer over the board and never in a
// node, which drawn again loses its lines.
import { ViewportPortal } from '@xyflow/react';
import { createContext, useEffect, useMemo, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode, type Ref } from 'react';
import { Menu, Tooltip } from '../ui';
import type { Rect } from '../geometry';
import type { FlowBoardLayout } from './flow-board-layout';
import { lineKey } from './flow-board-paths';
import { goingChip, itemsAtRest, type StepItems } from './flow-item-chip';
import type { FlowLiveData, LiveBoard, ShownTravel } from './use-flow-live';

/** How many items took each line in the last hour, by the line's key. By context, so a count that changes draws only its line again. */
export const LineCounts = createContext<ReadonlyMap<string, number>>(new Map());

export const lineCounts = (live: LiveBoard): ReadonlyMap<string, number> =>
  new Map([...live.flows.values()].flatMap(({ flowId, lines }) => lines.map((line) => [lineKey(flowId, line.from, line.answer), line.lastHour] as const)));

/** A line as drawn: its path, its flow's colour, and the steps a chip on it keeps clear of. */
interface DrawnLine {
  path: string;
  color: string;
  steps: readonly Rect[];
}

export function LiveChips({ live, layout, onFollow }: { live: FlowLiveData; layout: FlowBoardLayout; onFollow(flowId: string, itemId: string): void }) {
  const { board, arrived } = live;
  const lines = useMemo(
    () => new Map(layout.lanes.flatMap((lane) => lane.lines.map((line): [string, DrawnLine] => [lineKey(lane.flowId, line.from, line.answer), { path: line.path, color: lane.color, steps: lane.nodes }]))),
    [layout],
  );
  const going = new Set(board.travels.map((travel) => travel.itemId));
  const resting = layout.lanes.flatMap((lane) =>
    itemsAtRest(board.flows.get(lane.flowId)?.items ?? [], going).flatMap((items) => {
      const step = lane.nodes.find((node) => node.id === items.nodeId);
      return step === undefined ? [] : [{ key: `${lane.flowId} ${items.nodeId}`, items, step, color: lane.color, onFollow: (itemId: string) => onFollow(lane.flowId, itemId) }];
    }),
  );
  return (
    <ViewportPortal>
      {resting.map(({ key, ...rest }) => (
        <RestingItems key={key} {...rest} />
      ))}
      {board.travels.map((travel) => (
        // A line deleted while an item is on its way is passed over.
        <TravelChip key={travel.id} travel={travel} lines={travel.legs.flatMap((leg) => lines.get(lineKey(travel.flowId, leg.from, leg.answer)) ?? [])} arrived={arrived} />
      ))}
    </ViewportPortal>
  );
}

/**
 * The items a step works on now, on its top edge: one stop for the keyboard, whose hint gives every title whole. Pressed,
 * it follows the item, or with several, opens a menu to pick which.
 */
export function RestingItems({ items: { itemId, title, more }, step, color, onFollow }: { items: StepItems; step: Rect; color: string; onFollow?(itemId: string): void }) {
  const items = [{ itemId, title }, ...more];
  const button = (
    <ChipButton
      hint={
        <>
          {items.map((each) => (
            <div key={each.itemId}>{each.title}</div>
          ))}
          <div>{more.length === 0 ? `Press to follow ${title}` : 'Press to pick one to follow'}</div>
        </>
      }
      type="button"
      className="flow-board-step-items nodrag nopan"
      aria-label={`Being worked on: ${items.map((each) => each.title).join(', ')}`}
      onClick={(event) => {
        event.stopPropagation();
        if (more.length === 0) onFollow?.(itemId);
      }}
      style={{ '--lane-color': color, left: step.x + step.width / 2, top: step.y, maxWidth: step.width } as CSSProperties}
      data-testid="flow-board-step-items"
    >
      <span className="flow-board-item-chip">{title}</span>
      {more.length > 0 && (
        <span className="flow-board-item-chip" data-more>
          +{more.length}
        </span>
      )}
    </ChipButton>
  );
  if (more.length === 0) return button;
  return <Menu entries={followChoices(items, (picked) => onFollow?.(picked))}>{button}</Menu>;
}

/** The items at one step as the menu lists them: each is followed. */
export const followChoices = (items: readonly { itemId: string; title: string }[], follow: (itemId: string) => void) => items.map(({ itemId, title }) => ({ id: itemId, label: title, onSelect: () => follow(itemId) }));

/** A button with a hint that a menu can open from: what the menu hands it goes to the button. */
function ChipButton({ hint, ref, ...button }: ButtonHTMLAttributes<HTMLButtonElement> & { hint: ReactNode; ref?: Ref<HTMLButtonElement> }) {
  return (
    <Tooltip content={hint}>
      <button ref={ref} {...button} />
    </Tooltip>
  );
}

/** One item going along `lines` in turn, then gone. None is drawn while nothing should move. */
function TravelChip({ travel, lines, arrived }: { travel: ShownTravel; lines: readonly DrawnLine[]; arrived(id: number): void }) {
  const [leg, setLeg] = useState(0);
  const line = lines[leg];
  const done = line === undefined;
  useEffect(() => {
    if (done) arrived(travel.id);
  }, [done, arrived, travel.id]);
  if (line === undefined) return null;
  const { dot, from, to } = goingChip(line.path, travel.title, line.steps);
  return (
    <span key={leg} className="flow-board-item-chip" data-going data-dot={dot || undefined} style={{ '--lane-color': line.color, offsetPath: `path("${line.path}")`, '--chip-from': `${from * 100}%`, '--chip-to': `${to * 100}%` } as CSSProperties} aria-hidden onAnimationEnd={() => setLeg(leg + 1)}>
      {!dot && travel.title}
    </span>
  );
}

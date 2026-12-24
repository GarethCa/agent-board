// Under a flow's step: why it is stuck and the way out, the items waiting there for a destination that is gone, each with
// Drop, and those it holds for your OK, each with OK, or Done when there is no one way on, and Drop. An OK that
// can't be pressed yet keeps its place, so nothing moves under the pointer when it can.
import { Button } from '../ui';
import { usePendingAction } from '../ui/use-pending-action';
import { MOST_ROWS, type HeldLet, type LiveRow, type StuckNote, type WayOut } from './flow-board-live';

/** What the buttons under a step do. */
export interface LiveActions {
  /** Follows one item: its trail beside the board, its way lit. */
  onFollow(flowId: string, itemId: string): void;
  onWay(flowId: string, stepId: string, way: WayOut): void;
  /** Both settle once the item went, or didn't: a refusal is said by them. */
  onLet(item: LiveRow, way: HeldLet): Promise<void>;
  onDrop(item: LiveRow): Promise<void>;
}

/** What a step shows live. */
export interface StepLive {
  stuck: StuckNote | null;
  held: readonly LiveRow[];
  /** The items stuck here, as its destination is gone. */
  gone: readonly LiveRow[];
}

/** Drawn from `top` down, in the room the layout gave it. A press is the box's own: kept from the step, which a click would open. */
export function LiveNotes({ flowId, stepId, live, actions, top, inside }: { flowId: string; stepId: string; live: StepLive; actions: LiveActions; top: number; inside: boolean }) {
  const follow = (itemId: string) => actions.onFollow(flowId, itemId);
  return (
    <div className="flow-board-live-notes nodrag" style={{ top }} data-inside={inside || undefined} onClick={(event) => event.stopPropagation()}>
      {live.stuck !== null && <StuckCallout note={live.stuck} onWay={(way) => actions.onWay(flowId, stepId, way)} />}
      {live.gone.length > 0 && <Rows items={live.gone} label="Waiting for somewhere to go" gone actions={actions} onFollow={follow} />}
      {live.held.length > 0 && <Rows items={live.held} label="Waiting for your approval" actions={actions} onFollow={follow} />}
    </div>
  );
}

function StuckCallout({ note: { title, why, ways }, onWay }: { note: StuckNote; onWay(way: WayOut): void }) {
  return (
    <div className="flow-board-stuck-note" role="status" data-testid="flow-board-stuck">
      <strong>{title}</strong>
      <span>{why}</span>
      {ways.map((way, index) => (
        <Button key={way.does} variant={index === 0 ? 'primary' : 'secondary'} size="sm" onClick={() => onWay(way)}>
          {way.label}
        </Button>
      ))}
    </div>
  );
}

type RowActions = Pick<LiveActions, 'onLet' | 'onDrop'>;

type Follow = (itemId: string) => void;

function Rows({ items, label, gone, actions, onFollow }: { items: readonly LiveRow[]; label: string; gone?: boolean; actions: RowActions; onFollow: Follow }) {
  const more = items.length - MOST_ROWS;
  return (
    <ul className="flow-board-held-rows" data-gone={gone} aria-label={label} data-testid={gone ? 'flow-board-gone-rows' : 'flow-board-held-rows'}>
      {items.slice(0, MOST_ROWS).map((item) => (
        <Row key={item.itemId} item={item} gone={gone} actions={actions} onFollow={onFollow} />
      ))}
      {more > 0 && <li className="flow-board-held-more">{more} more after these</li>}
    </ul>
  );
}

function Row({ item, gone, actions, onFollow }: { item: LiveRow; gone: boolean | undefined; actions: RowActions; onFollow: Follow }) {
  const { pending, run } = usePendingAction();
  const { title, why, let: way } = item;
  const label = way?.does === 'done' ? 'Done' : 'OK';
  return (
    <li className="flow-board-held-row">
      <button type="button" className="flow-board-held-words" aria-label={`Trail of ${title}`} onClick={() => onFollow(item.itemId)}>
        <strong title={title}>{title}</strong>
        {why !== null && <span title={why}>{why}</span>}
      </button>
      {!gone && (
        <Button variant="primary" size="sm" disabled={pending || way === null || way.paused} title={way?.tells} aria-label={`${label} ${title}`} onClick={() => way !== null && void run(() => actions.onLet(item, way))}>
          {label}
        </Button>
      )}
      <Button variant="secondary" size="sm" disabled={pending} aria-label={`Drop ${title}`} onClick={() => void run(() => actions.onDrop(item))}>
        Drop
      </Button>
    </li>
  );
}

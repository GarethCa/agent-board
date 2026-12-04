// A shelved zone's shelves, drawn under its tiles (`shelves.ts` lays them out): a heading per shelf, a card per stack on
// To do and Doing, a row per stack on Waiting, and Done's one line, then its chips once shown. A click on a stack fans
// its tiles out over the board, as Stage Manager does; another, or Esc, folds them back. Nothing on the board moves.
import { createContext, memo, useContext, useRef, type CSSProperties, type MouseEvent, type PointerEvent } from 'react';
import { useStore } from '@xyflow/react';
import { Check, Clock3, Layers, Pin, StickyNote } from 'lucide-react';
import { HUMAN_STATUS_LABELS } from '@agent-board/daemon/human-status';
import { MAX_MEMBER_LINES, needsUser, SHELF_NAMES, type ShelfStage } from '@agent-board/daemon/shelf-layout';
import { ISLAND_OUTSET, type ClusterMark } from '@agent-board/daemon/cluster-layout';
import { PERCH_ROOM } from '@agent-board/daemon/board-layout';
import type { Agent, NeedsYouShows } from '@agent-board/daemon/protocol';
import { calmFace } from './calm-tile';
import { roleText } from './AgentSetup';
import { StatusGlyph } from './StatusMark';
import { islandJoins, type ClusterView, type DrawnCluster, type DrawnStack, type IslandJoin, type ShelfView } from './shelves';
import { DRAG_THRESHOLD } from './use-tile-moves';

/**
 * What the shelves do: fan a stack out or fold it back, show or fold Done's chips. In clusters: drag one by its label
 * (moved `dx`, `dy` on the board as it goes), let it go there, or unpin one from a grid.
 */
export interface ShelvesActions {
  toggleStack(zoneId: string, key: string): void;
  toggleDone(zoneId: string): void;
  shows: NeedsYouShows;
  dragCluster(zoneId: string, key: string, dx: number, dy: number): void;
  dropCluster(zoneId: string, key: string, dx: number, dy: number): void;
  unpin(zoneId: string, key: string): void;
}

export const ShelvesContext = createContext<ShelvesActions>({ toggleStack: () => {}, toggleDone: () => {}, shows: 'explicit', dragCluster: () => {}, dropCluster: () => {}, unpin: () => {} });

/** How far above a pinned lead's tile its "Pinned" cue sits: in the room over every tile. */
const PIN_ABOVE = 20;

const place = (box: { x: number; y: number; width: number; height: number }): CSSProperties => ({ left: box.x, top: box.y, width: box.width, height: box.height });

/** A press or click on the shelves is theirs: it neither drags the zone nor selects it. */
const keep = (event: MouseEvent | PointerEvent) => event.stopPropagation();

/**
 * Swallows the click a drag ends in. It lands wherever the pointer was let go, often on the zone round the label, which
 * would take it as a click that selects the zone.
 */
function swallowClick() {
  const swallow = (event: Event) => event.stopPropagation();
  window.addEventListener('click', swallow, { capture: true, once: true });
  // The click comes with the pointer's release, or not at all.
  setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
}
const theirs = (act: () => void) => (event: MouseEvent) => {
  event.stopPropagation();
  act();
};

/**
 * An agent's line on its stack's card: its role (or its name, unless the card's title is it), its status in a word, and
 * what it asks or is doing, unless that only says the word again.
 */
export function MemberLine({ agent, title, stage, shows }: { agent: Agent; title: string; stage: ShelfStage; shows: NeedsYouShows }) {
  const face = calmFace(agent, shows);
  // On To do, an agent at its prompt with no turn ended hasn't started, though the six words would call it Done.
  const notStarted = stage === 'todo' && face.status === 'done' && agent.finishedAt === null && agent.endedAt === null;
  // Needs you only as the Needs-you pill counts it: a question asked in words at its prompt waits there, quietly.
  const atPrompt = face.status === 'needs-you' && !needsUser(agent, shows);
  const status = notStarted || atPrompt ? 'paused' : face.status;
  const word = notStarted ? 'Not started' : atPrompt ? 'At its prompt' : HUMAN_STATUS_LABELS[face.status];
  const who = agent.role === null ? (agent.name === title ? null : agent.name) : roleText(agent.role, agent.roleName);
  const line = face.line === null || face.line.toLowerCase() === word.toLowerCase() ? null : face.line;
  return (
    <div className="shelf-member" data-status={status}>
      <StatusGlyph status={status} className="shelf-member-glyph" />
      {who !== null && <span className="shelf-member-who">{who}</span>}
      <span className="shelf-member-word">{word}</span>
      {line !== null && <span className="shelf-member-line">{line}</span>}
    </div>
  );
}

/** The pull request a stack's card names: its agents' first. */
const prOf = (stack: DrawnStack) => stack.agents.flatMap((agent) => agent.pullRequests)[0];

/** What a waiting stack waits on, in a few words: its pull request's checks while they run, else its review. */
function waitingOn(stack: DrawnStack): string {
  const pr = prOf(stack);
  if (pr === undefined) return 'Waiting';
  return `#${pr.number} · ${pr.checks === 'pending' ? 'checks running' : pr.checks === 'failing' ? 'checks failing' : pr.state === 'draft' ? 'draft' : 'review'}`;
}

function StackCard({ stack, open, onToggle, shows }: { stack: DrawnStack; open: boolean; onToggle: () => void; shows: NeedsYouShows }) {
  const pr = prOf(stack);
  const more = stack.agents.length - MAX_MEMBER_LINES;
  return (
    <button
      type="button"
      className="shelf-card nodrag nopan"
      data-testid="shelf-stack"
      data-stack={stack.key}
      data-stage={stack.stage}
      data-needs-you={stack.needsYou || undefined}
      aria-expanded={open}
      aria-label={`${stack.title}: ${stack.agents.length} agent${stack.agents.length === 1 ? '' : 's'}, ${open ? 'open' : 'click to fan out'}`}
      style={place(stack)}
      onPointerDown={keep} onMouseDown={keep}
      onClick={theirs(onToggle)}
    >
      <span className="shelf-card-head">
        {stack.ticket !== null && <span className="shelf-ticket">{stack.ticket}</span>}
        <span className="shelf-card-title">{stack.title}</span>
        {stack.agents.length > 1 && (
          <span className="shelf-card-count" data-testid="shelf-stack-count" title={`${stack.agents.length} agents in this stack: click to fan them out`}>
            <Layers aria-hidden="true" />
            {stack.agents.length}
          </span>
        )}
      </span>
      {stack.agents.slice(0, more > 0 ? MAX_MEMBER_LINES : undefined).map((agent) => (
        <MemberLine key={agent.sessionId} agent={agent} title={stack.title} stage={stack.stage} shows={shows} />
      ))}
      {more > 0 && <span className="shelf-more">+{more} more</span>}
      {(pr !== undefined || stack.notes > 0) && (
        <span className="shelf-card-foot">
          {pr !== undefined && <span>PR #{pr.number}</span>}
          {stack.notes > 0 && (
            <span>
              <StickyNote aria-hidden="true" /> {stack.notes} note{stack.notes === 1 ? '' : 's'}
            </span>
          )}
        </span>
      )}
    </button>
  );
}

function WaitingRow({ stack, open, onToggle }: { stack: DrawnStack; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="shelf-row nodrag nopan" data-testid="shelf-stack" data-stack={stack.key} data-stage={stack.stage} aria-expanded={open} style={place(stack)} onPointerDown={keep} onMouseDown={keep} onClick={theirs(onToggle)}>
      <Clock3 aria-hidden="true" />
      <span className="shelf-row-text">
        <span className="shelf-card-head">
          {stack.ticket !== null && <span className="shelf-ticket">{stack.ticket}</span>}
          <span className="shelf-card-title">{stack.title}</span>
        </span>
        <span className="shelf-row-why">{waitingOn(stack)}</span>
      </span>
    </button>
  );
}

function DoneChip({ stack, open, onToggle }: { stack: DrawnStack; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="shelf-chip nodrag nopan" data-testid="shelf-stack" data-stack={stack.key} data-stage={stack.stage} data-needs-you={stack.needsYou || undefined} aria-expanded={open} style={place(stack)} onPointerDown={keep} onMouseDown={keep} onClick={theirs(onToggle)}>
      <Check aria-hidden="true" />
      {stack.ticket !== null && <span className="shelf-ticket">{stack.ticket}</span>}
      <span className="shelf-card-title">{stack.title}</span>
    </button>
  );
}

/** A lead pinned in the head row says so, and how to free it: on shelves and in clusters alike. */
function HeadPins({ head }: { head: ShelfView['head'] }) {
  return head
    .filter((place) => place.key.startsWith('agent:'))
    .map((pinned) => (
      <span key={pinned.key} className="shelf-pin" data-testid="shelf-pin" style={{ left: pinned.x, top: pinned.y - PIN_ABOVE }} title="Pinned top-left: right-click it to free it">
        <Pin aria-hidden="true" />
        Pinned
      </span>
    ));
}

/** A shelved zone's shelves, relative to the zone. */
export const ShelvesView = memo(function ShelvesView({ zoneId, view }: { zoneId: string; view: ShelfView }) {
  const { toggleStack, toggleDone, shows } = useContext(ShelvesContext);
  // The agents on Doing that need you, as the Needs-you pill counts them.
  const needYou = view.stacks.filter((stack) => stack.stage === 'doing').flatMap((stack) => stack.agents).filter((agent) => needsUser(agent, shows)).length;
  return (
    <div className="shelves" data-testid="shelves" data-open={view.open !== null || undefined} style={{ left: view.origin.x, top: view.origin.y }}>
      {view.shelves.map((shelf) => (
        <div key={shelf.stage} className="shelf-column" data-testid="shelf" data-stage={shelf.stage} style={place(shelf)}>
          <div className="shelf-heading">
            {SHELF_NAMES[shelf.stage]}
            <span className="shelf-count">{shelf.count}</span>
            {shelf.stage === 'doing' && needYou > 0 && <span className="shelf-needs">{needYou} need you</span>}
          </div>
        </div>
      ))}
      <HeadPins head={view.head} />
      {/* With a stack fanned out, the rest of the zone steps back, as Stage Manager does; a click on it folds the stack. */}
      {view.open !== null && (
        <div className="shelf-scrim nodrag nopan" data-testid="shelf-scrim" onPointerDown={keep} onMouseDown={keep} onClick={theirs(() => toggleStack(zoneId, view.open!))} />
      )}
      {view.stacks
        .filter((stack) => stack.placed)
        .map((stack) => {
          const open = view.open === stack.key;
          const onToggle = () => toggleStack(zoneId, stack.key);
          if (stack.stage === 'waiting') return <WaitingRow key={stack.key} stack={stack} open={open} onToggle={onToggle} />;
          if (stack.stage === 'done') return <DoneChip key={stack.key} stack={stack} open={open} onToggle={onToggle} />;
          return <StackCard key={stack.key} stack={stack} open={open} onToggle={onToggle} shows={shows} />;
        })}
      {view.doneLine !== null && (
        <button type="button" className="shelf-done-line nodrag nopan" data-testid="shelf-done" aria-expanded={view.doneLine.shown} style={place(view.doneLine)} onPointerDown={keep} onMouseDown={keep} onClick={theirs(() => toggleDone(zoneId))}>
          <span>{view.doneLine.count} done</span>
          <span className="shelf-done-toggle">{view.doneLine.shown ? 'Hide' : 'Show'}</span>
        </button>
      )}
    </div>
  );
});

/** What a cluster's label says the user did to it, but a pin, which is a button of its own. */
const MARK_WORDS: Record<Exclude<ClusterMark, 'pinned'>, string> = { placed: 'Placed', 'by-hand': 'Laid by hand', order: 'Your order' };

/**
 * A cluster's label: its ticket, title and stage, the notes folded into it, and what the user did to it. A press on it
 * drags the cluster, which goes where it is let go; a pinned one's pin unpins it.
 */
function ClusterLabel({ zoneId, cluster }: { zoneId: string; cluster: DrawnCluster }) {
  const { dragCluster, dropCluster, unpin } = useContext(ShelvesContext);
  const zoom = useStore((state) => state.transform[2]);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const by = (event: PointerEvent) => ({ dx: (event.clientX - drag.current!.x) / zoom, dy: (event.clientY - drag.current!.y) / zoom });
  return (
    <span
      className="zone-cluster-label nodrag nopan"
      data-testid="zone-cluster-label"
      title="Drag to move this cluster"
      onMouseDown={keep}
      onClick={keep}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, y: event.clientY, moved: false };
      }}
      onPointerMove={(event) => {
        if (drag.current === null) return;
        if (!drag.current.moved && Math.hypot(event.clientX - drag.current.x, event.clientY - drag.current.y) < DRAG_THRESHOLD) return;
        drag.current.moved = true;
        const { dx, dy } = by(event);
        dragCluster(zoneId, cluster.key, dx, dy);
      }}
      onPointerUp={(event) => {
        if (drag.current?.moved === true) {
          const { dx, dy } = by(event);
          dropCluster(zoneId, cluster.key, dx, dy);
          swallowClick();
        }
        drag.current = null;
      }}
      onPointerCancel={() => {
        if (drag.current?.moved === true) dropCluster(zoneId, cluster.key, 0, 0);
        drag.current = null;
      }}
    >
      {cluster.ticket !== null && <span className="shelf-ticket">{cluster.ticket}</span>}
      <span className="zone-cluster-title">{cluster.title}</span>
      <span className="zone-cluster-stage">{cluster.needsYou ? 'Needs you' : SHELF_NAMES[cluster.stage]}</span>
      {cluster.notes > 0 && (
        <span className="zone-cluster-notes" title={`${cluster.notes} agent note${cluster.notes === 1 ? '' : 's'} folded in`}>
          <StickyNote aria-hidden="true" /> {cluster.notes}
        </span>
      )}
      {cluster.mark === 'pinned' ? (
        <button
          type="button"
          className="zone-cluster-mark zone-cluster-pin"
          data-testid="zone-cluster-pin"
          title="Unpin: back in the rows"
          onPointerDown={keep}
          onClick={theirs(() => unpin(zoneId, cluster.key))}
        >
          <Pin aria-hidden="true" /> Pinned
        </button>
      ) : (
        cluster.mark !== null && <span className="zone-cluster-mark">{MARK_WORDS[cluster.mark]}</span>
      )}
    </span>
  );
}

/**
 * An island's outline: a rounded rectangle round each of its tiles (and what perches on it), and a square one across
 * each join between two, all of them in its edge's colour, then each filled a little inside that, so the tiles'
 * outlines run into one that hugs them, straight across where they meet.
 */
function IslandOutline({ cluster }: { cluster: DrawnCluster }) {
  const round = (tile: { x: number; y: number }, inset: number) => ({
    left: tile.x - cluster.x - ISLAND_OUTSET + inset,
    top: tile.y - cluster.y - PERCH_ROOM - ISLAND_OUTSET + inset,
    width: cluster.cell.width + 2 * (ISLAND_OUTSET - inset),
    height: cluster.cell.height + PERCH_ROOM + 2 * (ISLAND_OUTSET - inset),
  });
  // From the middle of one tile's rectangle to the middle of the other's, as wide (or tall) as both share.
  const join = ({ from, to, way }: IslandJoin, inset: number): CSSProperties => {
    const a = round(cluster.tiles[from]!, inset);
    const b = round(cluster.tiles[to]!, inset);
    const [start, end, across, length] = way === 'across' ? (['left', 'top', 'width', 'height'] as const) : (['top', 'left', 'height', 'width'] as const);
    const near = Math.min(a[start] + a[across] / 2, b[start] + b[across] / 2);
    const far = Math.max(a[start] + a[across] / 2, b[start] + b[across] / 2);
    const side = Math.max(a[end], b[end]);
    return { [start]: near, [across]: far - near, [end]: side, [length]: Math.min(a[end] + a[length], b[end] + b[length]) - side };
  };
  const joins = islandJoins(cluster.slots);
  return (
    <>
      {cluster.tiles.map((tile) => (
        <span key={`edge:${tile.key}`} className="zone-island-edge" style={round(tile, 0)} />
      ))}
      {joins.map((each) => (
        <span key={`edge:${each.from}:${each.to}`} className="zone-island-edge zone-island-join" style={join(each, 0)} />
      ))}
      {cluster.tiles.map((tile) => (
        <span key={`fill:${tile.key}`} className="zone-island-fill" style={round(tile, ISLAND_EDGE)} />
      ))}
      {joins.map((each) => (
        <span key={`fill:${each.from}:${each.to}`} className="zone-island-fill zone-island-join" style={join(each, ISLAND_EDGE)} />
      ))}
    </>
  );
}

/** How thick an island's edge is: how far inside each tile's edge its fill starts. */
const ISLAND_EDGE = 2;

/**
 * A zone in clusters' outlines, under its tiles, in the style the settings choose. Islands: an outline that hugs each
 * unit of work's tiles; a grid: a dashed box round them. Either is headed by its ticket, title and stage (and the notes
 * folded into it), orange round one that needs you; a lone tile is its own group, with no outline. Then Done's one line,
 * which shows its clusters. A cluster being dragged by its label is drawn where it is dragged to.
 */
export const ClustersView = memo(function ClustersView({ zoneId, view }: { zoneId: string; view: ClusterView }) {
  const { toggleDone } = useContext(ShelvesContext);
  return (
    <div className="shelves" data-testid="clusters" data-style={view.style} style={{ left: view.origin.x, top: view.origin.y }}>
      <HeadPins head={view.head} />
      {view.clusters
        .filter((cluster) => cluster.placed)
        .map((cluster) => {
          const moved = view.draft?.key === cluster.key ? view.draft : null;
          return (
            <div
              key={cluster.key}
              className="zone-cluster"
              data-testid="zone-cluster"
              data-cluster={cluster.key}
              data-stage={cluster.stage}
              data-style={view.style}
              data-needs-you={cluster.needsYou || undefined}
              data-solo={cluster.solo || undefined}
              data-dragging={moved !== null || undefined}
              style={{ ...place(cluster), ...(moved === null ? {} : { transform: `translate(${moved.dx}px, ${moved.dy}px)` }) }}
            >
              {view.style === 'islands' && !cluster.solo && <IslandOutline cluster={cluster} />}
              {!cluster.solo && <ClusterLabel zoneId={zoneId} cluster={cluster} />}
            </div>
          );
        })}
      {view.doneLine !== null && (
        <button type="button" className="shelf-done-line nodrag nopan" data-testid="shelf-done" aria-expanded={view.doneLine.shown} style={place(view.doneLine)} onPointerDown={keep} onMouseDown={keep} onClick={theirs(() => toggleDone(zoneId))}>
          <span>{view.doneLine.count} done</span>
          <span className="shelf-done-toggle">{view.doneLine.shown ? 'Hide' : 'Show'}</span>
        </button>
      )}
    </div>
  );
});

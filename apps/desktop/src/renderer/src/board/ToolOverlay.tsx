import { useReactFlow, useViewport } from '@xyflow/react';
import { useEffect, useRef, useState } from 'react';
import { AGENT_TILE_SIZE } from '@agent-board/daemon/board-layout';
import type { Point } from '../geometry';
import { binding, isActive, pressed } from '../keys/registry';
import { isTyping } from '../keys/typing';
import { boardKeysBlocked } from './board-shortcuts';
import { landingWords, movesTile, snapped, spokenLanding, stepped, type Landing, type PlacedTool } from './placing';

/**
 * A tool the user arms (T, S, W, Z, A, `, or its button) before clicking, or dragging, on the board. The Agent and Shell
 * tools carry a tile to where it lands, which says what putting it down there does.
 */
export type ArmedTool = 'text' | 'shape' | 'whiteboard' | 'zone' | 'agent' | 'shell';

/** What the Agent and Shell tools' tile is called. */
export const GHOST_LABELS: Record<PlacedTool, string> = { agent: 'New agent', shell: 'New shell' };

/** How far, px, a pointer must travel for a press to be a drag rather than a click. */
export const TOOL_DRAG_MIN = 6;

/** The box dragged out from `from` to `to`, whichever way, as the board makes an item of it: never smaller than `least`. */
export function draggedBox(from: Point, to: Point, least: { width: number; height: number }) {
  return {
    centre: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 },
    size: { width: Math.max(least.width, Math.abs(to.x - from.x)), height: Math.max(least.height, Math.abs(to.y - from.y)) },
  };
}

/** Where the Agent or Shell tool's tile is: under the pointer (`at` on the screen), or where the keyboard has it (`at` on the board). */
export type TilePlace = { by: 'click' | 'keys'; at: Point };

/** What the board tells the Agent and Shell tools' tile, and does for it. */
export interface TilePlacing {
  /** What putting it down with its centre at board point `at` does. */
  landing(tool: PlacedTool, at: Point): Landing;
  /** Lights the zone it would land in. */
  onOver(zoneId: string | undefined): void;
  /** The board point under `at` on the screen, or undefined where a tile let go lands nowhere: off the board, or on an island over it. */
  dropSpot(at: Point): Point | undefined;
  /** Where the keyboard takes it up. */
  start(tool: PlacedTool): Point;
  /** Where ⇧ and an arrow take it from the zone `from`, if there is another. */
  nextZone(from: string | null, key: string): Point | undefined;
  /** Moves the board so the tile at `at` is in view. */
  show(at: Point): void;
  /** Has `words` read out: where a tile moved by keyboard is, and what ↵ does there. */
  say(words: string): void;
}

/**
 * Takes the board's next click or drag while a tool is armed, over everything else, and reports it in screen
 * coordinates. A shape's, a whiteboard's or a zone's drag shows the box being sized. The Agent and Shell tools' tile
 * takes the arrows and ↵ too.
 */
export function ToolOverlay({
  tool,
  from,
  placing,
  onUse,
}: {
  tool: ArmedTool;
  /** Where the Agent or Shell tool's tile is as the tool is armed; undefined until the pointer is over the board. */
  from?: TilePlace | undefined;
  placing: TilePlacing;
  onUse(from: Point, to: Point): void;
}) {
  const [drag, setDrag] = useState<{ from: Point; to: Point }>();
  const [place, setPlace] = useState(from);
  /** Where the pointer was last. The board moving under a still pointer is no move of it, so the keyboard keeps the tile. */
  const pointer = useRef(from?.by === 'click' ? from.at : undefined);
  const placed = isPlaced(tool) ? tool : undefined;
  usePlacingKeys({ tool: placed, place, setPlace, placing, onPutDown: (at) => onUse(at, at) });
  return (
    <div
      className="board-tool"
      data-testid="board-tool"
      data-tool={tool}
      data-places={placed !== undefined || undefined}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const at = { x: event.clientX, y: event.clientY };
        setDrag({ from: at, to: at });
      }}
      onPointerLeave={() => setPlace((current) => (current?.by === 'keys' ? current : undefined))}
      onPointerMove={(event) => {
        const at = { x: event.clientX, y: event.clientY };
        if (pointer.current?.x !== at.x || pointer.current.y !== at.y) setPlace({ by: 'click', at });
        pointer.current = at;
        setDrag((current) => current && { ...current, to: at });
      }}
      onPointerUp={(event) => {
        if (drag === undefined) return;
        setDrag(undefined);
        onUse(drag.from, { x: event.clientX, y: event.clientY });
      }}
      onPointerCancel={() => setDrag(undefined)}
    >
      {(tool === 'shape' || tool === 'whiteboard' || tool === 'zone') && drag !== undefined && <Rubber from={drag.from} to={drag.to} zone={tool === 'zone'} />}
      {placed !== undefined && <CarriedTile tool={placed} place={place} placing={placing} />}
    </div>
  );
}

const isPlaced = (tool: ArmedTool): tool is PlacedTool => tool === 'agent' || tool === 'shell';

/** What has its own ↵ and arrows while a tile is carried: the controls on an island, but for the armed tool's own button. */
export const keepsKeys = (target: Pick<Element, 'closest'> | null): boolean => target !== null && target.closest('.ui-island') !== null && target.closest('[data-armed]') === null;

/** The arrows move the tile of the Agent or Shell tool, with ⇧ to the next zone, and ↵ puts it down; the first press shows it, if it isn't yet. */
function usePlacingKeys({
  tool,
  place,
  setPlace,
  placing,
  onPutDown,
}: {
  tool: PlacedTool | undefined;
  place: TilePlace | undefined;
  setPlace(place: TilePlace): void;
  placing: TilePlacing;
  /** Puts it down with its centre at `at` on the screen. */
  onPutDown(at: Point): void;
}) {
  const { flowToScreenPosition, screenToFlowPosition } = useReactFlow();
  const onKey = (event: KeyboardEvent) => {
    if (tool === undefined || event.metaKey || event.ctrlKey || event.altKey || isTyping(event) || boardKeysBlocked() || keepsKeys(event.target instanceof Element ? event.target : null)) return;
    const moves = movesTile(event.key) && isActive(binding('make.moveTile'));
    const putsDown = pressed('make.putDown', event);
    if (!moves && !putsDown) return;
    event.preventDefault();
    event.stopPropagation();
    // Held since it armed the tool, from its button: not a second press.
    if (putsDown && event.repeat) return;
    if (place === undefined) return setPlace({ by: 'keys', at: placing.start(tool) });
    if (putsDown) return onPutDown(place.by === 'keys' ? flowToScreenPosition(place.at) : place.at);
    const at = place.by === 'keys' ? place.at : screenToFlowPosition(place.at);
    const to = event.shiftKey ? (placing.nextZone(placing.landing(tool, at).zone?.id ?? null, event.key) ?? snapped(at)) : stepped(at, event.key);
    setPlace({ by: 'keys', at: to });
    placing.show(to);
  };
  const latest = useRef(onKey);
  useEffect(() => {
    latest.current = onKey;
  });
  useEffect(() => {
    if (tool === undefined) return;
    const onKeyDown = (event: KeyboardEvent) => latest.current(event);
    // Before the focused button's own ↵, and React Flow's arrows.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [tool]);
}

/** Lights the zone a tile would land in, while it is carried: none where it would be refused. */
export function useLitZone(placing: Pick<TilePlacing, 'onOver'>, landing: Landing | undefined): void {
  const { onOver } = placing;
  const zoneId = landing === undefined || landing.does === 'refuse' ? undefined : landing.zone?.id;
  useEffect(() => {
    onOver(zoneId);
    return () => onOver(undefined);
  }, [onOver, zoneId]);
}

/** The armed Agent or Shell tool's tile where it is now, and, moved by keyboard, what is read out of it. */
function CarriedTile({ tool, place, placing }: { tool: PlacedTool; place: TilePlace | undefined; placing: TilePlacing }) {
  // Followed as the board moves, which it does to keep a tile moved by keyboard in view.
  const { zoom } = useViewport();
  const { flowToScreenPosition, screenToFlowPosition } = useReactFlow();
  const byKeys = place?.by === 'keys';
  const landing = place && placing.landing(tool, byKeys ? place.at : screenToFlowPosition(place.at));
  useLitZone(placing, landing);
  const { say } = placing;
  const spoken = byKeys && landing !== undefined ? spokenLanding(landing) : '';
  useEffect(() => say(spoken), [say, spoken]);
  if (place === undefined || landing === undefined) return null;
  return (
    <ToolGhost
      at={byKeys ? flowToScreenPosition(place.at) : place.at}
      size={{ width: AGENT_TILE_SIZE.width * zoom, height: AGENT_TILE_SIZE.height * zoom }}
      label={GHOST_LABELS[tool]}
      words={landingWords(landing, place.by)}
    />
  );
}

/** The box dragged between two screen points, drawn inside the overlay (which fills the board's container); dashed for a zone. */
function Rubber({ from, to, zone = false }: { from: Point; to: Point; zone?: boolean }) {
  const container = document.querySelector('.board')?.getBoundingClientRect();
  const origin = { x: container?.left ?? 0, y: container?.top ?? 0 };
  return (
    <div
      className="board-tool-rubber"
      data-zone={zone || undefined}
      style={{
        left: Math.min(from.x, to.x) - origin.x,
        top: Math.min(from.y, to.y) - origin.y,
        width: Math.abs(to.x - from.x),
        height: Math.abs(to.y - from.y),
      }}
    />
  );
}

/** The least a tile is drawn at with its words inside it, px; smaller, as with the board zoomed out, they go under it. */
const ROOM_FOR_WORDS = { width: 200, height: 56 };
/** The room the words under a tile take, px: they go over one too near the window's foot. */
const WORDS_ROOM = 40;

/**
 * The tile the Agent or Shell tool will put down, centred at `at` on the screen, and what putting it down there does:
 * over the board while the tool is armed, or dragged straight off the toolbar.
 */
export function ToolGhost({
  at,
  size,
  label,
  words,
  fromToolbar = false,
}: {
  at: Point;
  size: { width: number; height: number };
  label: string;
  words: string;
  /** Dragged off the toolbar: drawn over the islands too. */
  fromToolbar?: boolean;
}) {
  const inside = size.width >= ROOM_FOR_WORDS.width && size.height >= ROOM_FOR_WORDS.height;
  const over = at.y + size.height / 2 + WORDS_ROOM > window.innerHeight;
  return (
    <div
      className="board-tool-ghost"
      data-testid="tool-ghost"
      data-from-toolbar={fromToolbar || undefined}
      data-words={inside ? 'inside' : over ? 'over' : 'under'}
      style={{ left: at.x - size.width / 2, top: at.y - size.height / 2, ...size }}
    >
      <span className="board-tool-ghost-label">{label}</span>
      <span className="board-tool-ghost-words">{words}</span>
    </div>
  );
}

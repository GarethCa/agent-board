// What a person's drawing on a whiteboard adds and changes: a tool's click or drag, a pen's stroke, a line from one item
// to another, as the ops that save it. No React here, so it is unit-tested.
import {
  DEFAULT_CONNECTOR_LOOK,
  MAX_PEN_POINTS,
  STICKY_SIZE,
  type ConnectorSide,
  type ShapeType,
  type UpdateConnectorParams,
  type WhiteboardConnectorData,
  type WhiteboardConnectorEnd,
  type WhiteboardItem,
  type WhiteboardItemFields,
  type WhiteboardItemKind,
  type WhiteboardOp,
} from '@agent-board/daemon/protocol';
import { autoSides } from '../board/connectors/endpoints';
import { SHAPES } from '../board/items/shapes/catalogue';
import { newStickyData } from '../board/items/StickyNode';
import { newShapeData, newTextData } from '../board/items/text-style';
import type { Point, Rect, Size } from '../geometry';

/** An item added by hand, whose id is picked here so it can be shown, and typed in, before it is saved. */
export type AddedOp = Extract<WhiteboardOp, { op: 'add' }> & { id: string };

/** The tools that draw on the sheet with a click or a drag. */
export type DrawTool = 'shape' | 'sticky' | 'text' | 'connector' | 'pen' | 'section' | 'mermaid' | 'markdown' | 'code';
/** What each click or drag of the box tools adds. */
export type BoxTool = Exclude<DrawTool, 'connector' | 'pen'>;

/** The least a drag makes, so a slip of the hand is not lost as a speck. */
const LEAST = 40;
export const SECTION_SIZE = { width: 600, height: 400 };
const TEXT_SIZE = { width: 40, height: 36 };
const CHIP_SIZE = { width: 200, height: 60 };
/** As wide as one an agent adds. */
const CARD_SIZE = { width: 480, height: 240 };
/** Room for the source and its diagram side by side. */
const MERMAID_SIZE = { width: 640, height: 360 };
/** The least and the most a new Mermaid block is made to fit its first drawing. */
const MERMAID_LEAST = { width: 320, height: 200 };
const MERMAID_MOST = { width: 960, height: 720 };
const PEN_THICKNESS = 3;

const round = ({ x, y, width, height }: Rect): Rect => ({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
const around = (centre: Point, { width, height }: Size): Rect => round({ x: centre.x - width / 2, y: centre.y - height / 2, width, height });
const between = (from: Point, to: Point): Rect =>
  round({ x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.max(LEAST, Math.abs(to.x - from.x)), height: Math.max(LEAST, Math.abs(to.y - from.y)) });

const add = (kind: WhiteboardItemKind, fields: WhiteboardItemFields): AddedOp => ({ op: 'add', id: crypto.randomUUID(), kind, ...fields });

/** "Section 3" for the third, or the next number nothing on the sheet has. */
function sectionTitle(items: readonly WhiteboardItem[]): string {
  const taken = new Set(items.filter((item) => item.kind === 'section').map((item) => item.data.title));
  let number = taken.size + 1;
  while (taken.has(`Section ${number}`)) number++;
  return `Section ${number}`;
}

/** What `tool` adds for a click at `from`, or a drag from there to `to`: a shape, a section and a card are drawn to size. */
export function boxOp(tool: BoxTool, from: Point, to: Point | undefined, { shape, items }: { shape: ShapeType; items: readonly WhiteboardItem[] }): AddedOp {
  switch (tool) {
    case 'shape':
      return add('shape', { ...(to === undefined ? around(from, SHAPES[shape].size) : between(from, to)), data: { ...newShapeData(shape) } });
    case 'section':
      return add('section', { ...(to === undefined ? around(from, SECTION_SIZE) : between(from, to)), data: { title: sectionTitle(items), color: null } });
    case 'mermaid':
    case 'markdown':
    case 'code':
      return add(tool, { ...(to === undefined ? around(from, tool === 'mermaid' ? MERMAID_SIZE : CARD_SIZE) : between(from, to)), data: { source: '' } });
    case 'sticky':
      return add('sticky', { ...around(from, STICKY_SIZE), data: { ...newStickyData() } });
    case 'text':
      // Typed from where it was clicked, on the line clicked.
      return add('text', { ...round({ x: from.x, y: from.y - TEXT_SIZE.height / 2, ...TEXT_SIZE }), data: { ...newTextData() } });
  }
}

/** A Mermaid block of pasted `source`. */
export const mermaidOp = (source: string, centre: Point): AddedOp => add('mermaid', { ...around(centre, MERMAID_SIZE), data: { source } });
/**
 * Where a new Mermaid `block` goes to fit its first drawing, `chrome` being what of the block is round that; about the
 * same middle. A drawing too big keeps its shape. Nothing for a block someone has sized.
 */
export function firstDrawingBox(block: Rect, picture: Size, chrome: Size): Rect | undefined {
  if (block.width !== MERMAID_SIZE.width || block.height !== MERMAID_SIZE.height) return undefined;
  const scale = Math.min(1, (MERMAID_MOST.width - chrome.width) / picture.width, (MERMAID_MOST.height - chrome.height) / picture.height);
  const fit = (side: 'width' | 'height') => Math.max(MERMAID_LEAST[side], picture[side] * scale + chrome[side]);
  return around({ x: block.x + block.width / 2, y: block.y + block.height / 2 }, { width: fit('width'), height: fit('height') });
}
export const chipOp = (sessionId: string, centre: Point): AddedOp => add('agent', { ...around(centre, CHIP_SIZE), data: { sessionId } });
export const imageOp = (image: { sha256: string; ext: string }, size: Size, centre: Point): AddedOp => add('image', { ...around(centre, size), data: { sha256: image.sha256, ext: image.ext } });

/** A pen's stroke through `points`, on the sheet; one with more than a stroke may have keeps its course with fewer. */
export function penOp(points: readonly Point[]): AddedOp {
  const step = Math.max(1, (points.length - 1) / (MAX_PEN_POINTS - 1));
  const kept = step === 1 ? points : Array.from({ length: MAX_PEN_POINTS }, (_each, n) => points[Math.round(n * step)]!);
  const tenth = (value: number) => Math.round(value * 10) / 10;
  const left = tenth(Math.min(...kept.map(({ x }) => x)));
  const top = tenth(Math.min(...kept.map(({ y }) => y)));
  const inside = kept.map(({ x, y }): [number, number] => [tenth(x - left), tenth(y - top)]);
  const extent = (at: 0 | 1) => Math.max(1, ...inside.map((point) => point[at]));
  return add('pen', { x: left, y: top, width: extent(0), height: extent(1), data: { points: inside, color: null, thickness: PEN_THICKNESS } });
}

/** A line from `from` to `to`, each joined on the side given, or else the one facing the other. */
export function lineOp(from: Rect & { id: string; side?: ConnectorSide }, to: Rect & { id: string; side?: ConnectorSide }): AddedOp {
  const sides = autoSides(from.side ?? 'auto', to.side ?? 'auto', from, to);
  return add('connector', { data: { ...DEFAULT_CONNECTOR_LOOK, from: { id: from.id, side: sides.fromSide }, to: { id: to.id, side: sides.toSide } } });
}

/** What the board's connector asks to change, as a whiteboard has it: its look, and its ends. A line here has no bends. */
export function lineEdit(item: WhiteboardItem, params: UpdateConnectorParams): WhiteboardOp | undefined {
  const now = item.data as unknown as WhiteboardConnectorData;
  const { from, to, fromSide, toSide } = params;
  const look = Object.fromEntries(Object.entries(params).filter(([key]) => key in DEFAULT_CONNECTOR_LOOK));
  const end = (was: WhiteboardConnectorEnd, onto: { id: string; side: ConnectorSide } | undefined, side: ConnectorSide | undefined) => {
    const next = { id: onto?.id ?? was.id, side: side ?? onto?.side ?? was.side };
    return next.id === was.id && next.side === was.side ? undefined : next;
  };
  const ends = { from: end(now.from, from, fromSide), to: end(now.to, to, toSide) };
  const data = { ...look, ...(ends.from && { from: ends.from }), ...(ends.to && { to: ends.to }) };
  return Object.keys(data).length === 0 ? undefined : { op: 'edit', id: item.id, data };
}

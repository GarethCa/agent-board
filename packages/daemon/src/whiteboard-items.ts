// What may go on a whiteboard (ADR-0035): each kind's data checked, its defaults and its starting size. A shape, sticky
// note, text or image is checked as the board checks its own, and a connector's look as the board's connectors are. All
// of it is untrusted: agents write it from what they read. Nothing here opens a path or renders a source.
import type { Rect, Size } from './board-layout.ts';
import { lookParams } from './connectors.ts';
import { facingSides, shapeSize } from './diagram.ts';
import { BOARD_EXTENT, connectorLookParams, NOTE_CONTROL, noteColor, shapeDataParams, shapeKindParam, textItemData, textSize } from './drawing-params.ts';
import { checkedData } from './items.ts';
import { isObject } from './json.ts';
import { finiteNumberParam, invalidParams, oneOf, paramsObject, stringParam } from './params.ts';
import {
  CONNECTOR_SIDES,
  DEFAULT_CONNECTOR_LOOK,
  MAX_ITEM_DATA_BYTES,
  MAX_PEN_POINTS,
  MAX_PEN_THICKNESS,
  MAX_WHITEBOARD_TITLE,
  newShapeData,
  normalisedAngle,
  SLOT_COLORS,
  STICKY_COLORS,
  STICKY_SIZE,
  type ConnectorLook,
  type ImageRef,
  type ShapeData,
  type ShapeType,
  type WhiteboardConnectorData,
  type WhiteboardConnectorEnd,
  type WhiteboardItem,
  type WhiteboardItemKind,
} from './protocol.ts';

type Data = Record<string, unknown>;

/** What the checks ask about the whiteboard and the board. */
export interface ItemSources {
  /** The id of the item a connector's end names; throws for one that isn't there, or can't be joined. */
  end(ref: string): string;
  /** Where an item is. */
  rect(id: string): Rect;
  /** The agent `ref` names, for a chip; throws for none. */
  agent(ref: string): { sessionId: string; name: string };
  hasImage(ref: ImageRef): boolean;
}

/** An item's data once checked, and, for a kind whose data says so, its box. */
export interface CheckedItem {
  data: Data;
  size?: Size;
  at?: { x: number; y: number };
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
/** How deep an item's data may nest: a connector's ends and a pen's points are two. */
const MAX_DEPTH = 4;
const BLOCK_WIDTH = 480;
const BLOCK_LINE = 20;
const MAX_LANGUAGE = 40;
const MAX_CODE_PATH = 1_000;

/** `value` with its line breaks as `\n`, refused if any text in it holds another control character but a tab. */
function cleaned(value: unknown, name: string, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw invalidParams(`${name} is nested too deep`);
  if (typeof value === 'string') {
    const text = value.replace(/\r\n?/g, '\n');
    if (NOTE_CONTROL.test(text)) throw invalidParams(`${name} may hold tabs and line breaks, but no other control character`);
    return text;
  }
  if (Array.isArray(value)) return value.map((each) => cleaned(each, name, depth + 1));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, cleaned(each, key, depth + 1)]));
}

function onlyKeys(what: string, data: Data, keys: readonly string[]): void {
  const unknown = Object.keys(data).find((key) => !keys.includes(key));
  if (unknown !== undefined) throw invalidParams(`${what} has no ${JSON.stringify(unknown.slice(0, 40))}: its data is ${keys.join(', ')}`);
}

/** A colour as `#rrggbb`, a sticky note's colour by name, or null for the theme's. */
function inkParam(data: Data, name: string): string | null {
  if (data[name] === null) return null;
  const color = stringParam(data, name).trim().toLowerCase();
  const named = STICKY_COLORS.find((preset) => preset.name.toLowerCase() === color);
  if (named !== undefined) return named.value;
  if (!HEX_COLOR.test(color)) throw invalidParams(`${name} must be #rrggbb, null or one of ${STICKY_COLORS.map((preset) => preset.name.toLowerCase()).join(', ')}`);
  return color;
}

/** Text on one line, at most `max` characters. */
function lineParam(data: Data, name: string, max: number): string {
  const text = stringParam(data, name).trim();
  if (/[\n\t]/.test(text)) throw invalidParams(`${name} must be one line`);
  if (text.length > max) throw invalidParams(`${name} is at most ${max} characters`);
  return text;
}

/** A whiteboard's title as kept. */
export function whiteboardTitle(title: unknown): string {
  const text = lineParam(cleaned({ title }, 'title') as Data, 'title', MAX_WHITEBOARD_TITLE);
  if (text === '') throw invalidParams(`title must be 1 to ${MAX_WHITEBOARD_TITLE} characters`);
  return text;
}

/** A number for where an item is, within the whiteboard's extent. */
function extentParam(fields: Data, name: string): number {
  const value = finiteNumberParam(fields, name);
  if (Math.abs(value) > BOARD_EXTENT) throw invalidParams(`${name} must be within ${BOARD_EXTENT} of 0`);
  return value;
}

/** An item's geometry as given, each checked; those left out are left out. */
export function geometryParams(fields: Data): Partial<Record<'x' | 'y' | 'width' | 'height' | 'z' | 'rotation', number>> {
  const given: ReturnType<typeof geometryParams> = {};
  for (const name of ['x', 'y', 'width', 'height'] as const) {
    if (fields[name] === undefined) continue;
    given[name] = extentParam(fields, name);
    if ((name === 'width' || name === 'height') && given[name] < 1) throw invalidParams(`${name} must be at least 1`);
  }
  if (fields.z !== undefined) {
    given.z = finiteNumberParam(fields, 'z');
    if (Math.abs(given.z) > Number.MAX_SAFE_INTEGER) throw invalidParams('z is too big');
  }
  if (fields.rotation !== undefined) given.rotation = normalisedAngle(finiteNumberParam(fields, 'rotation'));
  return given;
}

/** How tall a block starts: its lines, up to a limit it scrolls past. */
const blockHeight = (text: string): number => Math.min(2_000, Math.max(3, text.split('\n').length + 1) * BLOCK_LINE);

interface Kind {
  /** What a message calls it. */
  name: string;
  keys: readonly string[];
  /** The data it keeps, from the fields given (`given`) on what it has (`now`; undefined for a new one). */
  data(given: Data, now: Data | undefined, sources: ItemSources): Data;
  /** The size a new one starts at. */
  size(data: Data): Size;
}

/** A shape's, sticky note's, text's or image's data, checked as the board checks its own. */
const asOnBoard = (kind: 'shape' | 'sticky' | 'text' | 'image', data: Data): Data => {
  checkedData(kind, data);
  return data;
};

/** A colour given by name, with the slot that goes with it; one given with its slot is as the app sends it. */
const colorFields = (kind: 'sticky' | 'text', given: Data): Data => (given.color === undefined || given.colorSlot !== undefined ? {} : noteColor(kind, stringParam(given, 'color')));

function connectorEnd(given: unknown, now: WhiteboardConnectorEnd | undefined, name: string, sources: ItemSources): { id: string; side: WhiteboardConnectorEnd['side'] | undefined } {
  if (given === undefined) {
    if (now === undefined) throw invalidParams(`a connector needs its ${name}: { id, side }`);
    return now;
  }
  const end = typeof given === 'string' ? { id: given } : paramsObject(given);
  onlyKeys(`a connector's ${name}`, end, ['id', 'side']);
  const id = end.id === undefined && now !== undefined ? now.id : sources.end(stringParam(end, 'id'));
  return { id, side: end.side === undefined ? (id === now?.id ? now.side : undefined) : oneOf(end, 'side', CONNECTOR_SIDES) };
}

const BLOCK_SIZE = (data: Data): Size => ({ width: BLOCK_WIDTH, height: blockHeight(data.source as string) });
const source = (what: string, given: Data, now: Data | undefined): Data => {
  if (given.source === undefined && now === undefined) throw invalidParams(`${what} needs its source`);
  return given.source === undefined ? {} : { source: stringParam(given, 'source') };
};

const KINDS: Record<WhiteboardItemKind, Kind> = {
  shape: {
    name: 'a shape',
    keys: Object.keys(newShapeData('rectangle')),
    data(given, now) {
      const shape = shapeKindParam(given) ?? (now?.shape as ShapeType | undefined) ?? 'rectangle';
      const { fill, ...rest } = given;
      const asSent = fill === undefined ? {} : fill === null || given.fillSlot !== undefined ? { fill } : shapeDataParams({ fill }, shape);
      return asOnBoard('shape', { ...(now ?? newShapeData(shape)), ...rest, ...shapeDataParams(rest, shape), shape, ...asSent });
    },
    size: (data) => shapeSize(data as unknown as ShapeData),
  },
  sticky: {
    name: 'a sticky note',
    keys: ['text', 'color'],
    data: (given, now) => asOnBoard('sticky', { ...(now ?? { text: '', color: STICKY_COLORS[0]!.value }), ...given, ...colorFields('sticky', given) }),
    size: () => STICKY_SIZE,
  },
  text: {
    name: 'text',
    keys: Object.keys(textItemData('', { color: SLOT_COLORS.ink, colorSlot: 'ink' })),
    data: (given, now) => asOnBoard('text', { ...(now ?? textItemData('', { color: SLOT_COLORS.ink, colorSlot: 'ink' })), ...given, ...colorFields('text', given) }),
    size: (data) => textSize(data.text as string),
  },
  image: {
    name: 'an image',
    keys: ['sha256', 'ext'],
    data(given, now, sources) {
      if (now !== undefined && ((given.sha256 ?? now.sha256) !== now.sha256 || (given.ext ?? now.ext) !== now.ext)) throw invalidParams("an image can't be changed for another: add the other and remove this one");
      const data = asOnBoard('image', { ...now, ...given });
      if (now === undefined && !sources.hasImage(data as unknown as ImageRef)) throw invalidParams('that image is not stored: store it first');
      return data;
    },
    size: () => ({ width: 320, height: 240 }),
  },
  connector: {
    name: 'a connector',
    keys: ['from', 'to', 'relation', ...Object.keys(DEFAULT_CONNECTOR_LOOK)],
    data(given, now, sources) {
      const was = now as unknown as WhiteboardConnectorData | undefined;
      const from = connectorEnd(given.from, was?.from, 'from', sources);
      const to = connectorEnd(given.to, was?.to, 'to', sources);
      if (from.id === to.id) throw invalidParams("a connector can't join an item to itself");
      const facing = from.side === undefined || to.side === undefined ? facingSides(sources.rect(from.id), sources.rect(to.id)) : undefined;
      const { relation, ...look } = given;
      const base: ConnectorLook = { ...DEFAULT_CONNECTOR_LOOK, ...pick(was, Object.keys(DEFAULT_CONNECTOR_LOOK)), ...connectorLookParams({ relation }) };
      return {
        ...lookParams(look, base),
        from: { id: from.id, side: from.side ?? facing!.from },
        to: { id: to.id, side: to.side ?? facing!.to },
      };
    },
    size: () => ({ width: 0, height: 0 }),
  },
  pen: {
    name: 'a pen stroke',
    keys: ['points', 'color', 'thickness'],
    data(given, now) {
      const points = given.points ?? now?.points;
      if (!Array.isArray(points) || points.length === 0 || points.length > MAX_PEN_POINTS) throw invalidParams(`a pen stroke's points are 1 to ${MAX_PEN_POINTS} of [x, y]`);
      for (const point of points as unknown[]) {
        const ok = Array.isArray(point) && point.length === 2 && point.every((each) => typeof each === 'number' && Number.isFinite(each) && Math.abs(each) <= BOARD_EXTENT);
        if (!ok) throw invalidParams(`each of a pen stroke's points is [x, y], within ${BOARD_EXTENT} of 0`);
      }
      const thickness = given.thickness === undefined ? (now?.thickness ?? 4) : finiteNumberParam(given, 'thickness');
      if ((thickness as number) < 1 || (thickness as number) > MAX_PEN_THICKNESS) throw invalidParams(`thickness is 1 to ${MAX_PEN_THICKNESS}`);
      return { points, color: given.color === undefined ? (now?.color ?? null) : inkParam(given, 'color'), thickness };
    },
    size(data) {
      const points = data.points as [number, number][];
      return { width: Math.max(1, ...points.map(([x]) => x)), height: Math.max(1, ...points.map(([, y]) => y)) };
    },
  },
  section: {
    name: 'a section',
    keys: ['title', 'color'],
    data: (given, now) => ({
      title: given.title === undefined ? (now?.title ?? '') : lineParam(given, 'title', MAX_WHITEBOARD_TITLE),
      color: given.color === undefined ? (now?.color ?? null) : inkParam(given, 'color'),
    }),
    size: () => ({ width: 600, height: 400 }),
  },
  agent: {
    name: "an agent's chip",
    keys: ['sessionId'],
    data(given, now, sources) {
      if (given.sessionId === undefined && now !== undefined) return now;
      const { sessionId, name } = sources.agent(stringParam(given, 'sessionId'));
      return { sessionId, name };
    },
    size: () => ({ width: 200, height: 60 }),
  },
  mermaid: {
    name: 'a Mermaid block',
    keys: ['source'],
    data: (given, now) => ({ ...now, ...source('a Mermaid block', given, now) }),
    size: BLOCK_SIZE,
  },
  markdown: {
    name: 'a Markdown block',
    keys: ['source'],
    data: (given, now) => ({ ...now, ...source('a Markdown block', given, now) }),
    size: BLOCK_SIZE,
  },
  code: {
    name: 'a code block',
    keys: ['source', 'language', 'path', 'startLine'],
    data(given, now) {
      const data: Data = { language: '', ...now, ...source('a code block', given, now) };
      if (given.language !== undefined) data.language = lineParam(given, 'language', MAX_LANGUAGE);
      if (given.path !== undefined) data.path = lineParam(given, 'path', MAX_CODE_PATH);
      if (given.startLine !== undefined) {
        if (!Number.isSafeInteger(given.startLine) || (given.startLine as number) < 1) throw invalidParams('startLine must be a whole number from 1');
        data.startLine = given.startLine;
      }
      return data;
    },
    size: BLOCK_SIZE,
  },
};

function pick(from: object | undefined, keys: readonly string[]): Data {
  return from === undefined ? {} : Object.fromEntries(Object.entries(from).filter(([key]) => keys.includes(key)));
}

/** `kind` as given, if it is one a whiteboard holds. */
export function itemKindParam(kind: unknown): WhiteboardItemKind {
  if (typeof kind !== 'string' || !Object.hasOwn(KINDS, kind)) {
    throw invalidParams(`kind must be one of ${Object.keys(KINDS).join(', ')}${kind === 'shell' ? ': a whiteboard holds no shells' : ''}`);
  }
  return kind as WhiteboardItemKind;
}

/** Throws, as a write that left `item` so would, for one that is not valid where `sources` are. */
export function checkItem(item: WhiteboardItem, sources: ItemSources): void {
  const { x, y, width, height, z, rotation } = item;
  geometryParams(item.kind === 'connector' ? { z } : { x, y, width, height, z, rotation });
  // A shape keeps fields that only some shapes can be given, which the board's own check of it allows; a chip outlives its agent.
  const asKept = item.kind === 'shape' || item.kind === 'agent';
  checkedItem(item.kind, asKept ? {} : item.data, asKept ? item.data : undefined, true, sources);
}

/**
 * The data an item of `kind` keeps once `given` is merged into what it has (`now`; undefined for a new one). A new
 * one's starting size comes with it. A new pen stroke's points may be where they are on the whiteboard (`placed` false):
 * it is placed at their top left, and they are kept from there.
 */
export function checkedItem(kind: WhiteboardItemKind, given: unknown, now: Data | undefined, placed: boolean, sources: ItemSources): CheckedItem {
  const { name, keys, data: dataOf, size } = KINDS[kind];
  const fields = cleaned(given === undefined ? {} : paramsObject(given), 'data') as Data;
  onlyKeys(name, fields, keys);
  let data = dataOf(fields, now, sources);
  let at: CheckedItem['at'];
  if (kind === 'pen' && now === undefined && !placed) {
    const points = data.points as [number, number][];
    at = { x: Math.min(...points.map(([x]) => x)), y: Math.min(...points.map(([, y]) => y)) };
    data = { ...data, points: points.map(([x, y]) => [x - at!.x, y - at!.y]) };
  }
  if (Buffer.byteLength(JSON.stringify(data)) > MAX_ITEM_DATA_BYTES) throw invalidParams(`${name} is at most ${MAX_ITEM_DATA_BYTES} bytes`);
  const sized = now === undefined || (kind === 'pen' && fields.points !== undefined);
  return { data, ...(sized ? { size: size(data) } : {}), ...(at === undefined ? {} : { at }) };
}

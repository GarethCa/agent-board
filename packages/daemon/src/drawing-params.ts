// What an agent may give for a thing it draws, on the board or on a whiteboard: its text, colours and fill by name, a
// shape's kind and sections, a connector's look, and the size a piece of text starts at.
import type { Size } from './board-layout.ts';
import { invalidParams, optionalStringParam } from './params.ts';
import {
  COLOR_SLOTS,
  CONNECTOR_STYLES,
  FILL_SLOT_COLORS,
  FILL_SLOTS,
  MAX_CONNECTOR_LABEL,
  MAX_TEXT_LENGTH,
  RELATIONS,
  SECTIONED_SHAPES,
  SHAPE_SECTIONS,
  SHAPE_TYPES,
  SLOT_COLORS,
  STICKY_COLORS,
  TEXT_PRESET_FONT_SIZES,
  type ColorSlot,
  type Connector,
  type FillSlot,
  type NoteKind,
  type ShapeType,
} from './protocol.ts';

/** A text item's line height, and the room round its text, as the board draws body text (about). */
const TEXT_LINE = 1.4;
const TEXT_PAD = 8;
/** The widest a text item an orchestrator makes starts, before it wraps. */
const MAX_TEXT_WIDTH = 480;

/** How far from the board's origin `at` (loose) and a new group may be, px: a wish further off is put at the edge. */
export const BOARD_EXTENT = 100_000;
/** A control character but a tab or line break: never in a note, a shape or anything else an agent writes. */
export const NOTE_CONTROL = /(?![\t\n])\p{Cc}/u;

/** The size a text item of `text` starts at: as wide as its longest line, up to a limit, and as tall as its lines. */
export function textSize(text: string): Size {
  const fontSize = TEXT_PRESET_FONT_SIZES.body;
  const lines = text.split('\n');
  const longest = Math.max(...lines.map((line) => line.length));
  const width = Math.min(MAX_TEXT_WIDTH, Math.max(40, Math.ceil(longest * fontSize * 0.55) + TEXT_PAD));
  const perLine = Math.max(1, Math.floor((width - TEXT_PAD) / (fontSize * 0.55)));
  const rows = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0);
  return { width, height: Math.ceil(rows * fontSize * TEXT_LINE) + TEXT_PAD };
}

/** A text item's data: body text of `text` in `colors` (its colour, and its slot), wrapping at the width it is given. */
export function textItemData(text: string, colors: NoteColors): Record<string, unknown> {
  return { text, size: 'body', fontSize: TEXT_PRESET_FONT_SIZES.body, minHeight: 0, bold: false, italic: false, align: 'left', ...colors, wrap: true };
}

/** Text's colours by name: the theme colour slots, each stored as its colour, which the board draws as the slot. */
const TEXT_SLOT_COLORS = COLOR_SLOTS.map((slot) => ({ name: slot, value: SLOT_COLORS[slot] }));

/** A note's colour as its data keeps it: a text item's slot beside it, so a colour set writes over the slot it had. */
export type NoteColors = { color: string; colorSlot?: ColorSlot | null };

/**
 * `color` as a note of `kind` keeps it: one of its colours by name (any case), or any #rrggbb. A text item's colour by
 * name is its theme colour slot, and a #rrggbb is fixed, in no slot.
 */
export function noteColor(kind: NoteKind, color: string): NoteColors {
  const presets = kind === 'sticky' ? STICKY_COLORS : TEXT_SLOT_COLORS;
  const named = presets.find((preset) => preset.name.toLowerCase() === color.trim().toLowerCase());
  if (named !== undefined) return kind === 'sticky' ? { color: named.value } : { color: named.value, colorSlot: named.name as ColorSlot };
  if (/^#[0-9a-fA-F]{6}$/.test(color.trim())) return kind === 'sticky' ? { color: color.trim().toLowerCase() } : { color: color.trim().toLowerCase(), colorSlot: null };
  throw invalidParams(`a ${kind === 'sticky' ? 'sticky note' : 'text'} colour is #rrggbb or one of ${presets.map((preset) => preset.name.toLowerCase()).join(', ')}`);
}

/** Text an agent gives a shape or connector: no control character but tabs and line breaks, at most `max` characters. */
function diagramText(fields: Record<string, unknown>, name: string, max: number): string | undefined {
  const text = optionalStringParam(fields, name);
  if (text === undefined) return undefined;
  if (NOTE_CONTROL.test(text)) throw invalidParams(`${name} may hold tabs and line breaks, but no other control character`);
  if (text.length > max) throw invalidParams(`${name} is at most ${max} characters`);
  return text;
}

/**
 * A shape's fill as given, with its slot: one of `FILL_SLOTS` by name (any case; `white`, as the tile was once called,
 * too), any #rrggbb, fixed, or `none`.
 */
function shapeFill(fill: string): { fill: string | null; fillSlot: FillSlot | null } {
  const wanted = fill.trim().toLowerCase();
  if (wanted === 'none') return { fill: null, fillSlot: null };
  const named = wanted === 'white' ? 'tile' : FILL_SLOTS.find((slot) => slot === wanted);
  if (named !== undefined) return { fill: FILL_SLOT_COLORS[named], fillSlot: named };
  if (/^#[0-9a-f]{6}$/.test(wanted)) return { fill: wanted, fillSlot: null };
  throw invalidParams(`a shape's fill is none, #rrggbb or one of ${FILL_SLOTS.join(', ')}`);
}

/**
 * The data fields a shape's params set, checked against its kind `shape`: only a class or box interface has sections,
 * so a section given another kind is refused.
 */
export function shapeDataParams(fields: Record<string, unknown>, shape: ShapeType): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  const text = diagramText(fields, 'text', MAX_TEXT_LENGTH);
  if (text !== undefined) data.text = text;
  for (const section of SHAPE_SECTIONS) {
    const lines = diagramText(fields, section, MAX_TEXT_LENGTH);
    if (lines === undefined) continue;
    // Empty, as in a new shape's whole data, it asks for nothing.
    if (lines === '' && !SECTIONED_SHAPES.includes(shape)) continue;
    if (!SECTIONED_SHAPES.includes(shape)) throw invalidParams(`a ${shape} has no ${section}: only ${SECTIONED_SHAPES.join(' and ')} shapes have sections`);
    data[section] = lines;
  }
  const fill = optionalStringParam(fields, 'fill');
  if (fill !== undefined) Object.assign(data, shapeFill(fill));
  return data;
}

/** A shape's kind as given, if it is. */
export function shapeKindParam(fields: Record<string, unknown>): ShapeType | undefined {
  if (fields.shape === undefined) return undefined;
  if (!SHAPE_TYPES.includes(fields.shape as ShapeType)) throw invalidParams(`shape must be one of ${SHAPE_TYPES.join(', ')}`);
  return fields.shape as ShapeType;
}

/** The look a connector's params set: its relation's ends and dash, its style and its labels, each only if given. */
export function connectorLookParams(fields: Record<string, unknown>): Partial<Pick<Connector, 'startEnd' | 'endEnd' | 'dashed' | 'style' | 'label' | 'startLabel' | 'endLabel'>> {
  const look: ReturnType<typeof connectorLookParams> = {};
  if (fields.relation !== undefined) {
    const relation = RELATIONS.find((each) => each.id === fields.relation);
    if (relation === undefined) throw invalidParams(`relation must be one of ${RELATIONS.map((each) => each.id).join(', ')}`);
    Object.assign(look, relation.look);
  }
  if (fields.style !== undefined) {
    if (!CONNECTOR_STYLES.includes(fields.style as Connector['style'])) throw invalidParams(`style must be one of ${CONNECTOR_STYLES.join(', ')}`);
    look.style = fields.style as Connector['style'];
  }
  for (const name of ['label', 'startLabel', 'endLabel'] as const) {
    const text = diagramText(fields, name, MAX_CONNECTOR_LABEL);
    if (text !== undefined) look[name] = text;
  }
  return look;
}

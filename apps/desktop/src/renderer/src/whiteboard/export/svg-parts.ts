// The parts of a sheet read off the page as SVG (read-sheet.ts), as text. What the page says is measured there; what it
// is written as is here, with no page needed, so it is unit-tested.
import type { FontUse } from '../../../../shared/whiteboard-export';
import type { Rect } from '../../geometry';

/** A length as it is written: to a hundredth of a px. */
export const px = (value: number): string => String(Math.round(value * 100) / 100 || 0);

/** What XML can't hold, as a stray control character in a note. */
const NOT_XML = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu;
const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
export const escaped = (text: string): string => text.replace(NOT_XML, '').replace(/[&<>"]/g, (character) => ENTITIES[character]!);

export type Attributes = Record<string, string | number | undefined>;

/** An element, leaving out each attribute that is undefined. `inside` is SVG already. */
export function tag(name: string, attributes: Attributes, inside = ''): string {
  const written = Object.entries(attributes).map(([key, value]) => (value === undefined ? '' : ` ${key}="${typeof value === 'number' ? px(value) : escaped(value)}"`));
  return `<${name}${written.join('')}${inside === '' ? '/>' : `>${inside}</${name}>`}`;
}

/** A colour with how solid it is apart, as SVG's older readers need it. */
export interface Paint {
  color: string;
  opacity: number;
}
/** A colour read off the page, by how red, green and blue it is from 0 to 255, as every reader of SVG knows one. */
export const hexOf = (...parts: readonly number[]): string => `#${parts.map((part) => part.toString(16).padStart(2, '0')).join('')}`;
/** `paint` as the attributes of what is filled or stroked with it. */
export const painted = (what: 'fill' | 'stroke', paint: Paint | undefined): Attributes =>
  paint === undefined || paint.opacity === 0 ? { [what]: 'none' } : { [what]: paint.color, ...(paint.opacity < 1 ? { [`${what}-opacity`]: String(Math.round(paint.opacity * 1000) / 1000) } : {}) };

/** `value` at its commas, but for those in brackets. */
const atCommas = (value: string): string[] => value.split(/,(?![^(]*\))/).map((part) => part.trim());

export interface Shadow {
  color: string;
  x: number;
  y: number;
  blur: number;
  spread: number;
}
/** The shadows a computed `box-shadow` draws outside its box, the furthest back first. */
export function shadowsOf(value: string): Shadow[] {
  if (value === 'none') return [];
  return atCommas(value).flatMap((part) => {
    const found = /^(.+?) (-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px$/.exec(part);
    return found === null ? [] : [{ color: found[1]!, x: Number(found[2]), y: Number(found[3]), blur: Number(found[4]), spread: Number(found[5]) }];
  }).toReversed();
}

export interface Side {
  width: number;
  style: string;
  paint: Paint;
}
export interface Frame {
  rect: Rect;
  radius: number;
  ground: Paint;
  /** Top, right, bottom, left. */
  sides: readonly [Side, Side, Side, Side];
  shadows: readonly { paint: Paint; x: number; y: number; spread: number }[];
}

const rounded = ({ x, y, width, height }: Rect, radius: number): Attributes => {
  const rx = Math.max(0, Math.min(radius, width / 2, height / 2));
  return { x, y, width: Math.max(0, width), height: Math.max(0, height), rx: rx === 0 ? undefined : rx };
};
const grown = ({ x, y, width, height }: Rect, by: number): Rect => ({ x: x - by, y: y - by, width: width + 2 * by, height: height + 2 * by });
const shows = ({ width, style, paint }: Side) => width > 0 && style !== 'none' && style !== 'hidden' && paint.opacity > 0;
const line = ({ width, style, paint }: Side): Attributes => ({
  ...painted('stroke', paint),
  'stroke-width': width,
  'stroke-dasharray': style === 'dashed' ? `${px(width * 3)} ${px(width * 2)}` : style === 'dotted' ? `0 ${px(width * 2)}` : undefined,
  'stroke-linecap': style === 'dotted' ? 'round' : undefined,
});
const alike = (a: Side, b: Side) => a.width === b.width && a.style === b.style && a.paint.color === b.paint.color && a.paint.opacity === b.paint.opacity;

/** A table's cell that shares its borders, out to the far edge of each: its own box ends in the middle of them, so the cell beside it then draws the same line. */
export const sharing = ({ x, y, width, height }: Rect, [top, right, bottom, left]: Frame['sides']): Rect => ({
  x: x - left.width / 2,
  y: y - top.width / 2,
  width: width + (left.width + right.width) / 2,
  height: height + (top.width + bottom.width) / 2,
});

/** A box: its shadows, its ground, and its edges, as one line round it when they are all alike. */
export function framed({ rect, radius, ground, sides, shadows }: Frame): string {
  if (rect.width <= 0 || rect.height <= 0) return '';
  const under = shadows.filter(({ paint }) => paint.opacity > 0).map(({ paint, x, y, spread }) => tag('rect', { ...rounded(grown({ ...rect, x: rect.x + x, y: rect.y + y }, spread), radius === 0 ? 0 : radius + spread), ...painted('fill', paint) }));
  const [top, right, bottom, left] = sides;
  const all = [right, bottom, left].every((side) => alike(side, top));
  const filled = ground.opacity > 0 ? [tag('rect', { ...rounded(rect, radius), ...painted('fill', ground) })] : [];
  if (all) return [...under, ...filled, ...(shows(top) ? [tag('rect', { ...rounded(grown(rect, -top.width / 2), radius - top.width / 2), fill: 'none', ...line(top) })] : [])].join('');
  const { x, y } = rect;
  const [x2, y2] = [x + rect.width, y + rect.height];
  const edges: [Side, Attributes][] = [
    [top, { x1: x, y1: y + top.width / 2, x2, y2: y + top.width / 2 }],
    [right, { x1: x2 - right.width / 2, y1: y, x2: x2 - right.width / 2, y2 }],
    [bottom, { x1: x, y1: y2 - bottom.width / 2, x2, y2: y2 - bottom.width / 2 }],
    [left, { x1: x + left.width / 2, y1: y, x2: x + left.width / 2, y2 }],
  ];
  return [...under, ...filled, ...edges.filter(([side]) => shows(side)).map(([side, at]) => tag('line', { ...at, ...line(side) }))].join('');
}

/** The rect everything outside of is cut off, as the shape in a `<clipPath>`. */
export const clipShape = (rect: Rect, radius: number): string => tag('rect', rounded(rect, radius));

/** Where `rect` reaches once it is turned `angle` degrees about `centre`. */
export function turnedBounds(rect: Rect, angle: number, centre: { x: number; y: number }): Rect {
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  const corners = [[rect.x, rect.y], [rect.x + rect.width, rect.y], [rect.x, rect.y + rect.height], [rect.x + rect.width, rect.y + rect.height]].map(([x, y]) => {
    const [dx, dy] = [x! - centre.x, y! - centre.y];
    return { x: centre.x + dx * cos - dy * sin, y: centre.y + dx * sin + dy * cos };
  });
  const [xs, ys] = [corners.map(({ x }) => x), corners.map(({ y }) => y)];
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** The part of `a` in `b`; undefined when there is none. */
export function overlap(a: Rect, b: Rect | undefined): Rect | undefined {
  if (b === undefined) return a;
  const [x, y] = [Math.max(a.x, b.x), Math.max(a.y, b.y)];
  const [width, height] = [Math.min(a.x + a.width, b.x + b.width) - x, Math.min(a.y + a.height, b.y + b.height) - y];
  return width < 0 || height < 0 ? undefined : { x, y, width, height };
}

/** Grows to take in each rect it is given. */
export function reach() {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  return {
    add({ x, y, width, height }: Rect): void {
      [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x + width), Math.max(bottom, y + height)];
    },
    rect: (): Rect | undefined => (right < left ? undefined : { x: left, y: top, width: right - left, height: bottom - top }),
  };
}

/** A page of `drawn`, on `paper`, with `margin` px round what is on it. */
export function pageOf(drawn: string, defs: string, on: Rect, paper: Paint, margin: number): { svg: string; width: number; height: number } {
  const x = Math.floor(on.x - margin);
  const y = Math.floor(on.y - margin);
  const width = Math.ceil(on.x + on.width + margin) - x;
  const height = Math.ceil(on.y + on.height + margin) - y;
  const svg = tag(
    'svg',
    { xmlns: 'http://www.w3.org/2000/svg', width, height, viewBox: `${x} ${y} ${width} ${height}` },
    `${defs === '' ? '' : tag('defs', {}, defs)}${tag('rect', { x, y, width, height, ...painted('fill', paper) })}${drawn}`,
  );
  return { svg, width, height };
}

/** Whether a `unicode-range` has any of `characters`. */
function hasAny(range: string, characters: ReadonlySet<number>): boolean {
  if (range.trim() === '') return true;
  const spans = range.split(',').flatMap((part): [number, number][] => {
    const found = /^\s*U\+([\dA-F?]+)(?:-([\dA-F]+))?\s*$/i.exec(part);
    if (found === null) return [];
    const [, from, to] = found;
    return [[parseInt(from!.replaceAll('?', '0'), 16), parseInt(to ?? from!.replaceAll('?', 'F'), 16)]];
  });
  return [...characters].some((character) => spans.some(([from, to]) => character >= from && character <= to));
}

/** The names in a `font-family`. */
export const familiesOf = (value: string): string[] => atCommas(value).map((name) => name.replace(/^["']|["']$/g, ''));

/** The characters drawn in each `font-family`, upright and italic apart. */
export type TextUse = ReadonlyMap<string, { family: string; italic: boolean; characters: ReadonlySet<number> }>;

/** Of `faces`, those that some text is drawn in: of its family, with a character of it, and italic for italic text if the family has one. */
export function facesFor(use: TextUse, faces: readonly FontUse[]): FontUse[] {
  const wanted = new Set<FontUse>();
  for (const { family, italic, characters } of use.values()) {
    for (const name of familiesOf(family)) {
      const own = faces.filter((face) => face.family === name);
      const styled = own.filter((face) => (face.style === 'italic') === italic);
      for (const face of styled.length > 0 ? styled : own) if (hasAny(face.range, characters)) wanted.add(face);
    }
  }
  return faces.filter((face) => wanted.has(face));
}

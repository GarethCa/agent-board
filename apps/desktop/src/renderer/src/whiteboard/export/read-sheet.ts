// Reads a drawn sheet off the page as plain SVG: what the browser laid out, box by box and line by line, so
// an export is the sheet as it is seen, with no HTML, style sheet or script in it. Only for the hidden window that
// draws exports (ExportSheet.tsx): it straightens the turned things on the page to measure them.
import type { DrawnPage } from '../../../../shared/whiteboard-export';
import { CONNECTOR_EDGE_PREFIX } from '../../board/connectors/endpoints';
import { centreOf, type Rect } from '../../geometry';
import { nodeIdOf } from '../sheet-nodes';
import { clipShape, escaped, familiesOf, framed, hexOf, overlap, pageOf, painted, px, reach, shadowsOf, sharing, tag, turnedBounds, type Attributes, type Paint, type Side } from './svg-parts';

/** The paper left round what is drawn, px. */
const MARGIN = 32;
/** What is on the page to be pressed or to pick with, and not drawn. */
const NOT_DRAWN = '.react-flow__handle, .connections-badge, .whiteboard-pen-reach, .react-flow__edge-interaction, .connector-halo, .whiteboard-mermaid-error button, defs, title, desc, script, style';
const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
const GEOMETRY = ['d', 'x', 'y', 'width', 'height', 'rx', 'ry', 'cx', 'cy', 'r', 'x1', 'y1', 'x2', 'y2', 'points', 'pathLength'];

/** What the text of a sheet is drawn in, gathered as it is read. */
export type TextUsed = Map<string, { family: string; italic: boolean; characters: Set<number> }>;

const brush = () => Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })!;

/** Reads colours and letters' heights as the browser has them. */
function createMeasure() {
  const canvas = brush();
  const paints = new Map<string, Paint>();
  const fonts = new Map<string, { ascent: number; height: number; dots: number }>();
  const draw = (value: string): Paint => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = '#000';
    canvas.fillStyle = value;
    canvas.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = canvas.getImageData(0, 0, 1, 1).data;
    return { color: hexOf(r, g, b), opacity: a / 255 };
  };
  return {
    paint(value: string): Paint {
      const plain = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(value);
      if (plain !== null) return { color: hexOf(Number(plain[1]), Number(plain[2]), Number(plain[3])), opacity: Number(plain[4] ?? 1) };
      let paint = paints.get(value);
      if (paint === undefined) paints.set(value, (paint = draw(value)));
      return paint;
    },
    font({ fontStyle, fontWeight, fontSize, fontFamily }: CSSStyleDeclaration) {
      const font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
      let found = fonts.get(font);
      if (found === undefined) {
        canvas.font = font;
        const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = canvas.measureText('x');
        found = { ascent: Math.round(ascent), height: Math.round(ascent) + Math.round(descent), dots: canvas.measureText('…').width };
        fonts.set(font, found);
      }
      return found;
    },
  };
}

const rectOf = ({ x, y, width, height }: DOMRect): Rect => ({ x, y, width, height });
const size = (value: string): number => Number.parseFloat(value) || 0;

/** Where something is drawn: what cuts it off, how it is turned, and what its text has from what it is in. */
interface Place {
  clip?: Rect | undefined;
  turn?: { angle: number; centre: { x: number; y: number } };
  decoration: string;
  /** The right edge its text ends in dots at. */
  dots?: number | undefined;
}

/** Reads pages off the sheet drawn under `root`. `used` gathers what their text is drawn in. */
export function createSheetReader(root: HTMLElement, used: TextUsed) {
  const measure = createMeasure();
  // Turned things are measured straight, and turned again as they are written.
  for (const rotor of root.querySelectorAll<HTMLElement>('.item-rotor[data-rotated]')) rotor.style.rotate = 'none';

  const nodes = new Map([...root.querySelectorAll<HTMLElement>('.react-flow__node')].map((node) => [node.dataset.id!, node]));
  const lines = new Map([...root.querySelectorAll<SVGElement>('.react-flow__edge')].flatMap((line) => (line.dataset.id?.startsWith(CONNECTOR_EDGE_PREFIX) === true ? [[line.dataset.id.slice(CONNECTOR_EDGE_PREFIX.length), line] as const] : [])));
  const labels = Map.groupBy(root.querySelectorAll<HTMLElement>('.react-flow__edgelabel-renderer > [data-connector]'), (label) => label.dataset.connector!);

  return (ids: ReadonlySet<string>, paper: string): DrawnPage | undefined => {
    const on = reach();
    const defs = new Map<string, string>();
    const define = (key: string, make: (id: string) => string): string => {
      const id = key.replace(/[^\w-]/g, '-');
      if (!defs.has(id)) defs.set(id, make(id));
      return id;
    };
    const cover = (rect: Rect, { clip, turn }: Place) => {
      const seen = overlap(rect, clip);
      if (seen !== undefined) on.add(turn === undefined ? seen : turnedBounds(seen, turn.angle, turn.centre));
    };

    const words = (text: string, x: number, baseline: number, style: CSSStyleDeclaration, decoration: string, end = false): string => {
      const { fontFamily, fontSize, fontWeight, fontStyle, letterSpacing } = style;
      const italic = fontStyle !== 'normal';
      const key = `${fontFamily}|${italic}`;
      if (!used.has(key)) used.set(key, { family: fontFamily, italic, characters: new Set() });
      for (const character of text) used.get(key)!.characters.add(character.codePointAt(0)!);
      const attributes: Attributes = {
        x,
        y: baseline,
        'font-family': familiesOf(fontFamily).map((name) => (/^[\w-]+$/.test(name) ? name : `'${name.replace(/['\\]/g, '')}'`)).join(', '),
        'font-size': size(fontSize),
        'font-weight': fontWeight === '400' ? undefined : fontWeight,
        'font-style': italic ? 'italic' : undefined,
        'letter-spacing': letterSpacing === 'normal' || size(letterSpacing) === 0 ? undefined : size(letterSpacing),
        'text-decoration': decoration === '' ? undefined : decoration,
        'text-anchor': end ? 'end' : undefined,
        'xml:space': /^\s|\s$|\s\s/.test(text) ? 'preserve' : undefined,
        ...painted('fill', measure.paint(style.color)),
      };
      return tag('text', attributes, escaped(text));
    };

    /** A text node, a line at a time, as the browser broke it. */
    const textOf = (node: Text, style: CSSStyleDeclaration, place: Place): string => {
      const { data } = node;
      const paint = measure.paint(style.color);
      if (data === '' || paint.opacity === 0 || size(style.fontSize) === 0) return '';
      const { ascent, height } = measure.font(style);
      const shown = style.textTransform === 'uppercase' ? (text: string) => text.toUpperCase() : style.textTransform === 'lowercase' ? (text: string) => text.toLowerCase() : (text: string) => text;
      const runs: { text: string; rect: Rect; cut: boolean }[] = [];
      const range = document.createRange();
      range.selectNodeContents(node);
      const all = range.getClientRects();
      const first = all[0];
      if (first === undefined) return '';
      if (all.length === 1 && place.dots === undefined && /^\S+( \S+)*$/.test(data)) runs.push({ text: data, rect: rectOf(first), cut: false });
      else {
        const bottom = place.clip === undefined ? Infinity : place.clip.y + place.clip.height;
        const dots = measure.font(style).dots;
        const over = place.dots !== undefined && Math.max(...[...all].map(({ right }) => right)) > place.dots + 0.5 ? place.dots - dots : undefined;
        let run: (typeof runs)[number] | undefined;
        let at = 0;
        for (const character of data) {
          range.setStart(node, at);
          range.setEnd(node, (at += character.length));
          const rect = range.getClientRects()[0];
          // Not drawn: a space at a line's end, or beside another.
          if (rect === undefined || (rect.width === 0 && /\s/.test(character))) {
            if (character === '\n') run = undefined;
            continue;
          }
          if (rect.top > bottom) break;
          if (run?.cut === true && Math.abs(rect.top - run.rect.y) < 1) continue;
          // A tab is as wide as where it stops: what is after it starts there.
          if (character === '\t') {
            run = undefined;
            continue;
          }
          if (run === undefined || Math.abs(rect.top - run.rect.y) > 1) runs.push((run = { text: '', rect: rectOf(rect), cut: false }));
          // Each letter of Arabic or Hebrew is to the left of the last. They stay one run, which its reader sets right to left again.
          else if (rect.left < run.rect.x) run.rect = { ...run.rect, x: rect.left, width: run.rect.x + run.rect.width - rect.left };
          if (over !== undefined && rect.right > over) {
            run.cut = true;
            run.text += '…';
            continue;
          }
          run.text += /\s/.test(character) && character !== '\u00a0' ? ' ' : character;
          run.rect.width = Math.max(run.rect.width, rect.right - run.rect.x);
        }
      }
      return runs
        .filter(({ text, rect }) => text.trim() !== '' && overlap(rect, place.clip) !== undefined)
        .map(({ text, rect }) => {
          cover(rect, place);
          return words(shown(text), rect.x, rect.y + (rect.height - height) / 2 + ascent, style, place.decoration);
        })
        .join('');
    };

    /** A line's end, in the line's own colour: a marker has none in many readers. */
    const endOf = (value: string, stroke: Paint): string | undefined => {
      const name = /#([\w-]+)/.exec(value)?.[1];
      const marker = name === undefined ? null : root.ownerDocument.getElementById(name);
      if (marker === null) return undefined;
      const id = define(`${name}-${stroke.color}-${stroke.opacity}`, (own) => {
        const kept = Object.fromEntries(['viewBox', 'refX', 'refY', 'markerWidth', 'markerHeight', 'markerUnits', 'orient'].map((key) => [key, marker.getAttribute(key) ?? undefined]));
        return tag('marker', { id: own, ...kept }, [...marker.children].map((part) => shape(part as SVGGraphicsElement, stroke)).join(''));
      });
      return `url(#${id})`;
    };

    /** One shape of an SVG on the page, or with `context`, of a marker on a line of that colour. */
    const shape = (part: SVGGraphicsElement, context?: Paint, place?: Place): string => {
      const style = getComputedStyle(part);
      const paintOf = (value: string): Paint | undefined => (value === 'none' || value.startsWith('url(') ? undefined : value.startsWith('context-') ? context : measure.paint(value));
      const solid = (paint: Paint | undefined, opacity: string) => paint && { ...paint, opacity: paint.opacity * Number(opacity) };
      const fill = solid(paintOf(style.fill), style.fillOpacity);
      const stroke = solid(paintOf(style.stroke), style.strokeOpacity);
      const strokes = stroke !== undefined && stroke.opacity > 0 && size(style.strokeWidth) > 0;
      if (!strokes && (fill === undefined || fill.opacity === 0)) return '';
      const matrix = context === undefined ? part.getScreenCTM() : null;
      const scale = matrix === null ? 1 : Math.hypot(matrix.a, matrix.b);
      const width = size(style.strokeWidth) / (style.vectorEffect === 'non-scaling-stroke' ? scale : 1);
      const box = part.getBoundingClientRect();
      if (place !== undefined) {
        const around = strokes ? (width * scale) / 2 : 0;
        cover({ x: box.x - around, y: box.y - around, width: box.width + 2 * around, height: box.height + 2 * around }, place);
      }
      const geometry = Object.fromEntries(GEOMETRY.map((key) => [key, part.getAttribute(key) ?? undefined]));
      if (part.localName === 'rect') {
        const { x, y, width: wide, height: high } = part as SVGRectElement;
        Object.assign(geometry, { x: px(x.baseVal.value), y: px(y.baseVal.value), width: px(wide.baseVal.value), height: px(high.baseVal.value) });
        for (const corner of ['rx', 'ry'] as const) if (style[corner].endsWith('px')) geometry[corner] = px(size(style[corner]));
      }
      const flat = matrix !== null && matrix.a === 1 && matrix.d === 1 && matrix.b === 0 && matrix.c === 0;
      const moved = matrix === null || (flat && matrix.e === 0 && matrix.f === 0) ? undefined : flat ? `translate(${px(matrix.e)} ${px(matrix.f)})` : `matrix(${[matrix.a, matrix.b, matrix.c, matrix.d].map((value) => Math.round(value * 1e5) / 1e5).join(' ')} ${px(matrix.e)} ${px(matrix.f)})`;
      return tag(part.localName, {
        ...geometry,
        transform: moved,
        ...painted('fill', fill),
        'fill-rule': style.fillRule === 'evenodd' ? 'evenodd' : undefined,
        ...(strokes
          ? {
              ...painted('stroke', stroke),
              'stroke-width': width,
              'stroke-linecap': style.strokeLinecap === 'butt' ? undefined : style.strokeLinecap,
              'stroke-linejoin': style.strokeLinejoin === 'miter' ? undefined : style.strokeLinejoin,
              'stroke-dasharray': style.strokeDasharray === 'none' ? undefined : style.strokeDasharray.replaceAll('px', ''),
              'stroke-dashoffset': size(style.strokeDashoffset) === 0 ? undefined : size(style.strokeDashoffset),
              'marker-start': endOf(style.markerStart, stroke),
              'marker-end': endOf(style.markerEnd, stroke),
            }
          : {}),
        opacity: context === undefined || style.opacity === '1' ? undefined : style.opacity,
      });
    };

    const picture = (image: HTMLImageElement, style: CSSStyleDeclaration, box: Rect, place: Place): string => {
      if (!image.complete || image.naturalWidth === 0) return '';
      let at = box;
      if (style.objectFit !== 'fill') {
        const [across, down] = [box.width / image.naturalWidth, box.height / image.naturalHeight];
        const scale = style.objectFit === 'cover' ? Math.max(across, down) : style.objectFit === 'contain' ? Math.min(across, down) : Math.min(1, across, down);
        const [width, height] = [image.naturalWidth * scale, image.naturalHeight * scale];
        at = { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height };
      }
      cover(at, place);
      return tag('image', { ...at, preserveAspectRatio: 'none', href: image.currentSrc.replace(/\/$/, '') });
    };

    const tick = (input: HTMLInputElement, style: CSSStyleDeclaration, { x, y, width, height }: Rect): string => {
      const ink = measure.paint(style.color);
      const edge: Side = { width: 1, style: 'solid', paint: ink };
      const box = framed({ rect: { x, y, width, height }, radius: 2, ground: { ...ink, opacity: 0 }, sides: [edge, edge, edge, edge], shadows: [] });
      const mark = `M${px(x + width * 0.22)} ${px(y + height * 0.52)}l${px(width * 0.2)} ${px(height * 0.2)}l${px(width * 0.36)} ${px(-height * 0.42)}`;
      return input.checked ? box + tag('path', { d: mark, fill: 'none', ...painted('stroke', ink), 'stroke-width': 1.5 }) : box;
    };

    /** The baseline of the first line of text in `element`. */
    const firstLine = (element: Element): number | undefined => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = [...range.getClientRects()].find(({ width }) => width > 0);
        if (rect === undefined) continue;
        const { ascent, height } = measure.font(getComputedStyle(node.parentElement!));
        return rect.y + (rect.height - height) / 2 + ascent;
      }
      return undefined;
    };

    /** What a list puts before `item`: a dot, a ring or a square, or its number. */
    const bullet = (item: HTMLElement, style: CSSStyleDeclaration, box: Rect, place: Place): string => {
      const baseline = firstLine(item);
      if (style.display !== 'list-item' || style.listStyleType === 'none' || baseline === undefined) return '';
      if (place.clip !== undefined && baseline > place.clip.y + place.clip.height + box.height) return '';
      const list = item.parentElement;
      const em = size(style.fontSize);
      if (list instanceof HTMLOListElement) {
        const at = [...list.children].indexOf(item) + (list.hasAttribute('start') ? list.start : 1);
        return words(`${at}.`, box.x - em * 0.35, baseline, style, '', true);
      }
      const ink = measure.paint(style.color);
      const centre = { cx: box.x - em * 0.65, cy: baseline - em * 0.32 };
      if (style.listStyleType === 'square') return tag('rect', { x: centre.cx - em * 0.17, y: centre.cy - em * 0.17, width: em * 0.34, height: em * 0.34, ...painted('fill', ink) });
      return tag('circle', { ...centre, r: em * 0.17, ...(style.listStyleType === 'circle' ? { fill: 'none', ...painted('stroke', ink), 'stroke-width': 1 } : painted('fill', ink)) });
    };

    const draw = (element: Element, place: Place): string => {
      if (element.matches(NOT_DRAWN)) return '';
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.opacity === '0') return '';
      const seen = style.visibility === 'visible';
      let drawn = '';
      if (element instanceof SVGElement) {
        if (SHAPES.has(element.localName)) drawn = seen ? shape(element as SVGGraphicsElement, undefined, place) : '';
        else for (const child of element.children) drawn += draw(child, place);
      } else if (element instanceof HTMLElement) drawn = box(element, style, place, seen);
      return drawn === '' || style.opacity === '1' ? drawn : tag('g', { opacity: style.opacity }, drawn);
    };

    const box = (element: HTMLElement, style: CSSStyleDeclaration, outer: Place, seen: boolean): string => {
      const rect = rectOf(element.getBoundingClientRect());
      const cuts = style.overflowX !== 'visible' || style.overflowY !== 'visible';
      // Past what it is cut off by, with all it holds.
      if (cuts && overlap(rect, outer.clip) === undefined) return '';
      const radius = size(style.borderTopLeftRadius);
      const side = (width: string, kind: string, color: string): Side => ({ width: size(width), style: kind, paint: measure.paint(color) });
      let drawn = '';
      const inline = style.display === 'inline';
      if (seen && element instanceof HTMLInputElement && element.type === 'checkbox') return tick(element, style, rect);
      if (seen) {
        const sides = [
          side(style.borderTopWidth, style.borderTopStyle, style.borderTopColor),
          side(style.borderRightWidth, style.borderRightStyle, style.borderRightColor),
          side(style.borderBottomWidth, style.borderBottomStyle, style.borderBottomColor),
          side(style.borderLeftWidth, style.borderLeftStyle, style.borderLeftColor),
        ] as const;
        const shadows = shadowsOf(style.boxShadow).filter(({ blur }) => blur === 0).map(({ color, ...shadow }) => ({ ...shadow, paint: measure.paint(color) }));
        const whole = style.display === 'table-cell' && style.borderCollapse === 'collapse' ? sharing(rect, sides) : rect;
        // An inline box broken over lines is a box on each.
        for (const part of inline ? [...element.getClientRects()].map(rectOf) : [whole]) {
          const made = framed({ rect: part, radius, ground: measure.paint(style.backgroundColor), sides, shadows });
          if (made !== '') cover(part, outer);
          drawn += made;
        }
      }
      if (element.localName === 'li') drawn += bullet(element, style, rect, outer);
      const place: Place = { ...outer };
      if (style.textDecorationLine !== 'none') place.decoration = [...new Set([...outer.decoration.split(' ').filter(Boolean), ...style.textDecorationLine.split(' ')])].join(' ');
      let clip: Rect | undefined;
      if (cuts) {
        const more = style.overflowX === 'clip' ? size(style.overflowClipMargin) : 0;
        const [left, top] = [size(style.borderLeftWidth), size(style.borderTopWidth)];
        clip = { x: rect.x + left - more, y: rect.y + top - more, width: element.clientWidth + 2 * more, height: element.clientHeight + 2 * more };
        place.clip = overlap(clip, outer.clip) ?? { ...clip, width: 0, height: 0 };
        if (style.textOverflow === 'ellipsis') place.dots = rect.x + rect.width - size(style.borderRightWidth) - size(style.paddingRight);
      }
      let inside = '';
      if (element instanceof HTMLImageElement) inside = seen ? picture(element, style, rect, place) : '';
      else {
        const number = element.dataset.line;
        // A code line's number, which the style sheet writes before it.
        if (number !== undefined && element.firstElementChild !== null && overlap(rect, place.clip) !== undefined) {
          const before = getComputedStyle(element, '::before');
          const baseline = firstLine(element) ?? rect.y + (rect.height - measure.font(style).height) / 2 + measure.font(style).ascent;
          inside += words(number, element.firstElementChild.getBoundingClientRect().x - size(before.paddingRight), baseline, before, '', true);
        }
        for (const child of element.childNodes) {
          if (child instanceof Text) inside += seen ? textOf(child, style, place) : '';
          else if (child instanceof Element) inside += draw(child, place);
        }
      }
      if (clip === undefined || inside === '') return drawn + inside;
      const spills = element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight || radius > 0;
      if (!spills) return drawn + inside;
      const cut = clip;
      const id = define(`clip-${defs.size + 1}`, (own) => tag('clipPath', { id: own }, clipShape(cut, Math.max(0, radius - size(style.borderLeftWidth)))));
      return drawn + tag('g', { 'clip-path': `url(#${id})` }, inside);
    };

    const drawnNodes = new Set([...ids].map(nodeIdOf));
    // The lowest first, as the page stacks them; the words on lines over it all.
    const things = [
      ...[...nodes].filter(([id]) => drawnNodes.has(id)).map(([, node]) => node),
      ...[...lines].filter(([id]) => ids.has(id)).map(([, line]) => line),
    ].map((element) => ({ element, z: size(getComputedStyle(element instanceof SVGElement ? element.closest('svg')! : element).zIndex) }));
    let drawn = '';
    for (const { element } of things.toSorted((a, b) => a.z - b.z)) {
      const rotor = element.querySelector<HTMLElement>('.item-rotor[data-rotated]');
      const angle = Number(rotor?.dataset.rotation ?? 0);
      if (rotor === null || angle === 0) drawn += draw(element, { decoration: '' });
      else {
        const centre = centreOf(rectOf(rotor.getBoundingClientRect()));
        const made = draw(element, { decoration: '', turn: { angle, centre } });
        if (made !== '') drawn += tag('g', { transform: `rotate(${px(angle)} ${px(centre.x)} ${px(centre.y)})` }, made);
      }
    }
    for (const id of ids) for (const label of labels.get(id) ?? []) drawn += draw(label, { decoration: '' });
    const covered = on.rect();
    return covered === undefined ? undefined : pageOf(drawn, [...defs.values()].join(''), covered, measure.paint(paper), MARGIN);
  };
}

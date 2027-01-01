// What a picture's links make a browser draw again: a `<use>` its part, a line its markers, a shape the paint it names.
// A few links could stand for any amount of drawing, so a part that is linked to holds no link of its own, and what the
// links draw counts towards the most of a picture (mermaid-picture.ts).
import type { QualifiedTag } from 'sax';

/** What hands its shapes no paint from a sheet, as it has none: a sheet may link to these, whatever its rules are for. */
const NO_SHAPES = /^(?:linearGradient|radialGradient|stop|filter|fe[A-Z]\w*)$/;
/** What holds letters, each of which may be painted for itself. */
const TEXT = /^(?:text|tspan|textPath)$/;
/** A look drawn once for each shape that has it, or each piece of a text, which may be a letter. Any other may be drawn at each point of a line, as `marker-mid` is, or give a sheet its address by a name of its own. */
const ONCE_EACH = /^(?:fill|stroke|marker-start|marker-end|clip-path|mask|filter)$/;
/** Of those, the looks an element keeps to itself, drawn once for all that is in it. The others are its children's too. */
const ITS_OWN = /^(?:clip-path|mask|filter)$/;

const HANDED_ON = /\binherit\b|\battr\(/i;
/** What a look is called. Anything else before a colon is a selector's. */
const LOOK = /^(?:--.*|-?[a-z][\w-]*)$/;
/** The looks that may be handed on by name: a shape is given them anyway, or they paint with no part of the picture. Any other may be a clip, a mask or a filter by another name. */
const PLAIN =
  /^(?:--.*|(?:fill|stroke|font|text|line|letter|word|border|margin|padding|min|max|stop|flood)(?:-[a-z]+)*|color|background-color|width|height|opacity|display|visibility|overflow|white-space|cursor|pointer-events|direction|dominant-baseline)$/;
/** Whether `css` hands on a look an element keeps to itself. A comment could hide which look a word is for, so with one it may. What `attr(` reads could be any of these words. */
function handsOn(css: string): boolean {
  if (!HANDED_ON.test(css)) return false;
  if (css.includes('/*')) return true;
  return css.split(/[;{}]/).some((rule) => {
    const look = HANDED_ON.test(rule) ? lookOf(rule) : '';
    return LOOK.test(look) && (/\battr\(/i.test(rule) ? look !== 'content' : !PLAIN.test(look));
  });
}

/** What chooses a look by a test, or by a rule of its own. Its parts read as rules do, and no diagram has one. */
const CHOSEN = /\bif\(|@function\b/i;

const count = (text: string, character: string) => text.split(character).length - 1;

/** Whether `css` may give a link to a name of its own (`--a`), which a sheet could then use any number of times, with no link to read there. */
function namesALink(css: string): boolean {
  if (!css.includes('--') || !/url\(/i.test(css)) return false;
  // What is in a comment or a string is no rule. A quote left over opens a string that doesn't close.
  const bare = css.replace(/\/\*[\s\S]*?(?:\*\/|$)|"[^"\n]*"|'[^'\n]*'/g, ' ');
  if (/["']/.test(bare)) return true;
  // A `;` inside brackets ends no rule, so what follows it may still be the name's.
  return bare.split(/[;{}]/).some((rule) => count(rule, '(') !== count(rule, ')') || count(rule, '[') !== count(rule, ']') || (/url\(/i.test(rule) && /^(?:--|initial-value$)/.test(lookOf(rule))));
}

/** The attributes that hold words, a participant's name for one. No look reads them: `attr(` is refused. */
const WORDS = /^(?:(?:data|aria)-.*|name|title|class|id)$/is;

/** What gives each shape in a marker the paint of the line it is on. */
const LINES_PAINT = /\bcontext-(?:fill|stroke)\b/i;

/** What a rule of a style is for: `fill` of `fill:red`. */
const lookOf = (rule: string) => rule.slice(0, Math.max(0, rule.indexOf(':'))).trim().toLowerCase();

/** A link written plainly, its id with nothing in it that a browser could read as something else. */
const PLAIN_LINK = /url\((["']?)#([^\s%"'()[\]{};/*\\]*)\1\)/gi;

/** The ids of the parts of the picture `css` names, one for each time it does, or undefined when it has a link written any other way. */
function namedIn(css: string): string[] | undefined {
  const ids = [...css.matchAll(PLAIN_LINK)].map(([, , id = '']) => id);
  return ids.length === (css.match(/url\(/gi)?.length ?? 0) ? ids : undefined;
}

/** The looks that name a part of the picture, in one attribute, each with the id it names. */
function looksIn(attribute: string, value: string): { look: string; id: string }[] | undefined {
  const ids = namedIn(value);
  if (ids === undefined) return undefined;
  if (attribute !== 'style') return ids.map((id) => ({ look: attribute, id }));
  // A comment could hold what looks like the start of a rule.
  if (value.includes('/*')) return ids.map((id) => ({ look: '', id }));
  return value.split(';').flatMap((rule) => (namedIn(rule) ?? []).map((id) => ({ look: lookOf(rule), id })));
}

/** How much a part is: its elements, itself with them, and its characters as written. */
interface Size {
  elements: number;
  characters: number;
}

interface Open {
  id: string | undefined;
  looks: { look: string; id: string }[];
  /** Whether it has a link, or something in it does. */
  links: boolean;
  /** Whether it is given paint by what it is in, or gives some to what is in it. */
  paints: boolean;
  hasShapes: boolean;
  hasText: boolean;
}

/** Reads a picture's links as its elements open and close. `total` answers once it has all been read. */
export function pictureLinks(refuse: (why: string) => never) {
  const open: Open[] = [];
  /** The parts with an id. Of two with one id, the bigger counts, and what is so of either. */
  const parts = new Map<string, Size & { links: boolean; hasShapes: boolean }>();
  /** How many times each part is drawn by a link to it, and by the looks that name it. */
  const linked = new Map<string, number>();
  const named = new Map<string, number>();
  const inSheets = new Map<string, number>();
  let takesPaint = false;
  let hasPaint = false;
  const add = (to: Map<string, number>, id: string, times: number) => void to.set(id, (to.get(id) ?? 0) + times);

  return {
    opened({ local, attributes }: QualifiedTag): void {
      const parent = open.at(-1);
      const looks: Open['looks'] = [];
      let hasLink = false;
      for (const { local: name, prefix, value } of Object.values(attributes)) {
        if (prefix === 'xmlns' || WORDS.test(name)) continue;
        if (name === 'href' && value.startsWith('#')) {
          add(linked, value.slice(1), 1);
          hasLink = true;
        } else for (const look of looksIn(name.toLowerCase(), value) ?? refuse('a link not written plainly')) looks.push(look);
        if (name === 'style' ? handsOn(value) : ITS_OWN.test(name) && HANDED_ON.test(value)) refuse('paint handed on');
        if (name === 'style' && (CHOSEN.test(value) || namesALink(value))) refuse('a look given another way');
        takesPaint ||= /^(?:style|fill|stroke)$/.test(name) && LINES_PAINT.test(value);
      }
      const paints = parent?.paints === true || looks.some(({ look }) => !ITS_OWN.test(look));
      hasPaint ||= looks.some(({ look }) => !/^(?:marker-start|marker-end|clip-path|mask|filter)$/.test(look));
      // It would be painted again with each shape the `<use>` draws.
      if (local === 'use' && paints) refuse('a painted <use>');
      open.push({ id: attributes['id']?.value, looks, links: hasLink || looks.length > 0 || paints, paints, hasShapes: !NO_SHAPES.test(local), hasText: TEXT.test(local) });
    },
    closed(size: Size): void {
      const closed = open.pop();
      if (closed === undefined) return;
      const parent = open.at(-1);
      if (parent !== undefined) {
        parent.links ||= closed.links;
        parent.hasShapes ||= closed.hasShapes;
        parent.hasText ||= closed.hasText;
      }
      for (const { look, id } of closed.looks) add(named, id, ITS_OWN.test(look) ? 1 : ONCE_EACH.test(look) && !closed.hasText ? size.elements : size.characters);
      if (closed.id === undefined) return;
      const other = parts.get(closed.id);
      parts.set(closed.id, {
        elements: Math.max(size.elements, other?.elements ?? 0),
        characters: Math.max(size.characters, other?.characters ?? 0),
        links: closed.links || other?.links === true,
        hasShapes: closed.hasShapes || other?.hasShapes === true,
      });
    },
    sheet(css: string): void {
      if (handsOn(css)) refuse('paint handed on');
      if (CHOSEN.test(css) || namesALink(css)) refuse('a look given another way');
      takesPaint ||= LINES_PAINT.test(css);
      for (const id of namedIn(css) ?? refuse('a link not written plainly')) add(inSheets, id, 1);
    },
    /** How many elements there are as drawn, `written` being how many are written, the characters the links add to those written, and those of what its sheets paint with, for every shape. */
    total(written: number): { elements: number; added: number; inSheets: number } {
      // The paint would be drawn again for each shape in the marker.
      if (takesPaint && (hasPaint || inSheets.size > 0)) refuse('paint handed on');
      let elements = written;
      let added = 0;
      let painted = 0;
      let paint = 0;
      for (const [id, times] of linked) {
        const part = parts.get(id);
        if (part?.links) refuse('a link to what links');
        elements += times * (part?.elements ?? 0);
        added += times * (part?.characters ?? 0);
      }
      for (const [id, times] of named) {
        const part = parts.get(id);
        if (part?.links) refuse('a link to what links');
        added += times * (part?.characters ?? 0);
        painted += times * (part?.elements ?? 0);
      }
      for (const [id, times] of inSheets) {
        const part = parts.get(id);
        // Which shapes a rule is for isn't read here. It could be for those in the part itself, or in another that links.
        if (part?.hasShapes) refuse('a sheet that links to shapes');
        paint += times * (elements + painted) * (part?.characters ?? 0);
      }
      return { elements, added, inSheets: paint };
    },
  };
}

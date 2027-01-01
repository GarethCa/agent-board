// Main's own check of a drawn picture: Mermaid's, and a whiteboard's to export (export-files.ts). The page that drew it
// ran or showed what any agent may have written, so what it says is a clean picture is read here with a real parser, and
// refused if it holds anything a picture may not (shared/picture-parts.ts).
import sax, { type QualifiedTag } from 'sax';
import { isPictureAttribute, isPictureElement, NOT_XML } from '../shared/picture-parts';
import { isQuietCss } from '../shared/quiet-css';
import { pictureLinks } from './picture-links';

/** The most of a picture, in characters, as given and as written again. */
const MAX_LENGTH = 4_000_000;
/**
 * How many times its most characters what its sheets paint with may come to, for every shape: a gradient is quick to
 * paint. How long a shadow or a blur takes isn't told by its characters, and no limit here is for that. What links add to what is written may come to its most characters once.
 */
const MAX_SHEET_TIMES = 10;
/** The most of each in a picture, an element counted again each time a `<use>` draws it. The parser slows with depth, with namespaces and with attributes on one element, and main waits for it. */
const MAX_DEPTH = 500;
const MAX_ELEMENTS = 200_000;
const MAX_ATTRIBUTES = 500_000;
const MAX_ATTRIBUTES_EACH = 200;
/** Declared on an element and all those round it. */
const MAX_NAMESPACES = 20;

// What XML forbids and the parser lets through, beside NOT_XML.
const NOT_AN_ENTITY = /&(?!(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9A-Fa-f]+);)/;
const NAME = /^[\w.-]+(?::[\w.-]+)?$/;

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\t': '&#9;', '\n': '&#10;', '\r': '&#13;' };
const inText = (text: string) => text.replace(/[&<>\r]/g, (character) => ESCAPES[character] ?? '');
const inValue = (value: string) => value.replace(/[&<>"\t\n\r]/g, (character) => ESCAPES[character] ?? '');

class Refused extends Error {}

function refuse(why: string): never {
  throw new Refused(why);
}

/** How many attributes are written in the tag `part` starts with, `part` being what follows one `<` up to the next. */
function attributesWritten(part: string): number {
  // Not a tag: a comment, a doctype, CDATA or an instruction.
  if (!/^\/?[A-Za-z]/.test(part)) refuse('not a tag');
  const bare = part.replace(/"[^"]*"|'[^']*'/g, '');
  const end = bare.indexOf('>');
  if (end === -1) refuse('a tag with no end, or a < in a value');
  return bare.slice(0, end).split('=').length - 1;
}

export interface PictureRules {
  /** The most of it, in characters, as given: `MAX_LENGTH`. */
  maxLength?: number;
  /** The most of it as written again, with what its images became: `maxLength`. */
  maxWritten?: number;
  /** The address an image is given in place of its own, or undefined for one it may not have. Without it, no image has an address outside the picture. */
  image?(href: string): string | undefined;
}

/** `svg` written again from what the parser read in it. Throws at the first thing a picture may not have. */
function rewritten(svg: string, { maxLength = MAX_LENGTH, maxWritten = maxLength, image }: PictureRules = {}): string {
  if (svg.length > maxLength) refuse('too long');
  if (!svg.startsWith('<svg')) refuse('not a picture');
  if (NOT_XML.test(svg) || NOT_AN_ENTITY.test(svg)) refuse('not XML');
  const parts = svg.split('<').slice(1);
  const written: string[] = [];
  const open: { tag: QualifiedTag; namespaces: number; at: number; from: number }[] = [];
  const links = pictureLinks(refuse);
  let elements = 0;
  let attributes = 0;
  let inThisTag = 0;
  let length = 0;
  const write = (...pieces: string[]) => {
    for (const piece of pieces) length += piece.length;
    if (length > maxWritten) refuse('too long, as written again');
    written.push(...pieces);
  };

  const parser = sax.parser(true, ((options) => options)({ xmlns: true, strictEntities: true, position: false }));
  // Its own error quotes the picture, which is not for the log.
  parser.onerror = () => refuse('not XML');
  parser.onopentag = (read) => {
    const tag = read as QualifiedTag;
    const parent = open.at(-1);
    let namespaces = parent?.namespaces ?? 0;
    if (parent === undefined && (elements > 0 || tag.local !== 'svg')) refuse('not one picture');
    if (parent?.tag.local === 'style') refuse('an element in a sheet');
    if (!NAME.test(tag.name) || !isPictureElement({ localName: tag.local, namespaceURI: tag.uri })) refuse('an element');
    const names = new Set<string>();
    const start = ['<', tag.name];
    for (const { name, prefix, local, uri, value: given } of Object.values(tag.attributes)) {
      const isImage = image !== undefined && tag.local === 'image' && local === 'href' && uri === '';
      const value = isImage ? (image(given) ?? refuse('an image from elsewhere')) : given;
      if (!isImage && (!NAME.test(name) || !isPictureAttribute({ localName: local, namespaceURI: uri || null, value }))) refuse('an attribute');
      if (prefix === 'xmlns') namespaces += 1;
      names.add(`${uri} ${local}`);
      start.push(' ', name, '="', inValue(value), '"');
    }
    // The parser leaves out an attribute given twice without a word.
    if (names.size !== inThisTag) refuse('an attribute given twice');
    const from = length;
    write(...start, tag.isSelfClosing ? '/>' : '>');
    elements += 1;
    links.opened(tag);
    if (open.push({ tag, namespaces, at: elements, from }) > MAX_DEPTH || namespaces > MAX_NAMESPACES) refuse('too deep');
  };
  parser.onclosetag = (name) => {
    const closed = open.pop();
    if (closed === undefined) return;
    if (!closed.tag.isSelfClosing) write('</', name, '>');
    links.closed({ elements: elements - closed.at + 1, characters: length - closed.from });
  };
  parser.ontext = (text) => {
    if (open.at(-1)?.tag.local === 'style') {
      if (!isQuietCss(text)) refuse('a sheet that loads');
      links.sheet(text);
    }
    write(inText(text));
  };

  for (const part of parts) {
    inThisTag = attributesWritten(part);
    attributes += inThisTag;
    if (inThisTag > MAX_ATTRIBUTES_EACH || attributes > MAX_ATTRIBUTES || elements > MAX_ELEMENTS) refuse('too many');
    parser.write(`<${part}`);
  }
  parser.close();
  const drawn = links.total(elements);
  if (drawn.elements > MAX_ELEMENTS || drawn.added > maxLength || drawn.inSheets > MAX_SHEET_TIMES * maxLength) refuse('too many, as drawn');
  return written.join('');
}

/**
 * `svg` as main reads it, or undefined when it isn't a picture and nothing more. It is written again from what was read,
 * so a browser that would read the given text another way never gets it. `refused` is told why, and nothing of what is in it.
 */
export function checkedPicture(
  svg: string,
  refused: (why: string) => void = (why) => console.warn(`agent-board: refused a drawn Mermaid picture: ${why}`),
  rules?: PictureRules,
): string | undefined {
  try {
    return rewritten(svg, rules);
  } catch (error) {
    refused(error instanceof Refused ? error.message : 'it could not be read');
    return undefined;
  }
}

// What may be in a drawn Mermaid picture. The page that draws it leaves everything else out (renderer mermaid-page/picture.ts),
// and main refuses a picture with anything else in it (main/mermaid-picture.ts): the page ran an untrusted source, so its word isn't taken.
import { isQuietCss } from './quiet-css';

const SVG = 'http://www.w3.org/2000/svg';
const XLINK = 'http://www.w3.org/1999/xlink';
const XML = 'http://www.w3.org/XML/1998/namespace';
const XMLNS = 'http://www.w3.org/2000/xmlns/';

const names = (...lines: string[]): ReadonlySet<string> => new Set(lines.join(' ').split(' '));

/** A character XML can't have, not even as a number. */
export const NOT_XML = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/u;

/** Shapes, text, and what they are painted with. Nothing that runs, links, holds HTML or changes the picture later. */
const ELEMENTS = names(
  'svg g defs symbol use switch title desc style path rect circle ellipse line polyline polygon text tspan textPath image',
  'marker clipPath mask pattern linearGradient radialGradient stop filter',
  'feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood',
  'feFuncA feFuncB feFuncG feFuncR feGaussianBlur feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence',
);

/** Those in no namespace, in lower case. `data-` and `aria-` ones are let through beside these, and links by where they go. */
const ATTRIBUTES = names(
  'id class style name title role tabindex lang type version viewbox preserveaspectratio transform transform-origin',
  'x y x1 y1 x2 y2 cx cy r rx ry fx fy dx dy d points width height rotate pathlength offset orient refx refy markerwidth markerheight markerunits',
  'fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit',
  'color opacity display visibility overflow cursor pointer-events paint-order vector-effect shape-rendering color-rendering image-rendering',
  'color-interpolation color-interpolation-filters stop-color stop-opacity flood-color flood-opacity lighting-color marker-start marker-mid marker-end',
  'font-family font-size font-size-adjust font-stretch font-style font-variant font-weight text-anchor text-decoration text-orientation text-rendering',
  'textlength lengthadjust letter-spacing word-spacing writing-mode direction kerning startoffset method spacing side',
  'dominant-baseline alignment-baseline baseline-shift clip clip-path clip-rule clippathunits mask mask-type maskunits maskcontentunits',
  'gradientunits gradienttransform spreadmethod patternunits patterncontentunits patterntransform filter filterunits primitiveunits',
  'in in2 result mode operator values k1 k2 k3 k4 scale stddeviation edgemode basefrequency numoctaves seed stitchtiles radius order kernelmatrix divisor bias',
  'targetx targety preservealpha surfacescale diffuseconstant specularconstant specularexponent azimuth elevation z limitingconeangle',
  'pointsatx pointsaty pointsatz tablevalues slope intercept amplitude exponent xchannelselector ychannelselector',
);

/** Whether a picture may have this element. */
export const isPictureElement = ({ localName, namespaceURI }: { localName: string | null; namespaceURI: string | null }): boolean =>
  namespaceURI === SVG && localName !== null && ELEMENTS.has(localName);

/** A link to a part of the same picture, by its id as it is written: no escape or space, which a browser reads as something else. */
const OWN_PART = /^#[^%\s]*$/;

/** Whether a picture's element may have this attribute: a link only to a part of the same picture, and nothing that loads. */
export function isPictureAttribute({ localName, namespaceURI, value }: { localName: string | null; namespaceURI: string | null; value: string }): boolean {
  const name = localName?.toLowerCase() ?? '';
  if (namespaceURI === XMLNS) return value === SVG || value === XLINK;
  if (namespaceURI === XML) return name === 'space' || name === 'lang';
  if (name === 'href' && (namespaceURI === null || namespaceURI === XLINK)) return OWN_PART.test(value);
  return namespaceURI === null && (ATTRIBUTES.has(name) || /^(?:data|aria)-[\w.-]+$/.test(name)) && isQuietCss(value);
}

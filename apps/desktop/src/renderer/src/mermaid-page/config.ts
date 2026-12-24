// How Mermaid is set to draw in its page: what a source may not do or change, and what each look needs to be read.
import type { MermaidConfig } from 'mermaid';
import { C4_FILLS, MERMAID_COLOURS, type MermaidColours } from '../../../shared/mermaid-colours';
import { MAX_MERMAID_LINES, MAX_MERMAID_SOURCE, type MermaidLook } from '../../../shared/mermaid';

/**
 * What Mermaid's own themes leave unreadable on one page or the other: a journey's names in the colour they are on, black
 * or dark grey lines on the dark page, and names coloured apart from what they are on.
 */
const readable = ({ text, edge, bands }: MermaidColours) => `
  text.journey-section, text.task { fill: ${text}; }
  .treeView-node-label { fill: ${text}; }
  .treeView-node-line { stroke: ${text}; }
  [stroke="#444444"] { stroke: ${text}; }
  text[fill="#444444"] { fill: ${text}; }
  marker[id$="-arrowhead"] path { fill: ${text}; }
  .node-labels text { fill: ${text}; }
  .links .link { mix-blend-mode: ${bands} !important; }
  .venn-area .label { fill: ${text} !important; }
  .venn-circle path { stroke: ${edge} !important; }
  .usecase-actor .usecase-actor-glyph :is(path, circle) { stroke: ${edge} !important; }
  .treemapLabel, .treemapValue, .treemapSectionLabel, .treemapSectionValue { fill: ${text} !important; }
  .treemapLeaf, rect.treemapSection { stroke: ${edge}; stroke-width: 1; stroke-opacity: 1; fill-opacity: 0.25; }
`;

/** Each of a C4 diagram's kinds of box comes as a plain one, a database and a queue. */
const c4 = Object.fromEntries(Object.entries(C4_FILLS).flatMap(([kind, fill]) => ['', '_db', '_queue'].map((form) => [`${kind}${form}_bg_color`, fill])));

export const mermaidConfig = (look: MermaidLook, fontFamily: string): MermaidConfig => ({
  startOnLoad: false,
  securityLevel: 'strict',
  htmlLabels: false,
  suppressErrorRendering: true,
  maxTextSize: MAX_MERMAID_SOURCE,
  // It refuses one that has as many as this.
  maxEdges: MAX_MERMAID_LINES + 1,
  journey: { textPlacement: 'tspan' },
  c4,
  layout: 'dagre',
  theme: look === 'dark' ? 'dark' : 'neutral',
  themeVariables: MERMAID_COLOURS[look].variables,
  themeCSS: readable(MERMAID_COLOURS[look]),
  fontFamily,
  // What the source's own front matter and init blocks can't set, at any depth.
  secure: ['secure', 'securityLevel', 'startOnLoad', 'htmlLabels', 'suppressErrorRendering', 'maxTextSize', 'maxEdges', 'layout', 'fontFamily', 'altFontFamily', 'themeCSS', 'dompurifyConfig'],
});

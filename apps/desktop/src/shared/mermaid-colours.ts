// The colours a Mermaid drawing is given over its theme's own. They are plain values, not the app's tokens: Mermaid works
// other colours out from them, in a page with none of the app's styles, and the picture is kept apart from the theme.
import type { MermaidLook } from './mermaid';

export interface MermaidColours {
  text: string;
  /** Round what is filled. */
  edge: string;
  /** How a Sankey's bands mix with the names they are drawn over: away from the page's own colour, so the names stay clear. */
  bands: 'multiply' | 'screen';
  /** Mermaid's own `themeVariables`. */
  variables: Record<string, unknown>;
}

const INK = '#333';
const PAPER = '#fff';

/** What a C4 diagram's boxes are filled with, whose names are white in either look: Mermaid's own are too light for them. */
export const C4_FILLS = {
  container: '#2f74b5',
  component: '#4a769f',
  external_system: '#6b6b6b',
  external_container: '#707070',
  external_component: '#757575',
};

export const MERMAID_COLOURS: Record<MermaidLook, MermaidColours> = {
  // Two of the theme's greys are too dark for the dark text on them.
  light: { text: INK, edge: '#999', bands: 'multiply', variables: { cScale4: '#a0a0a0', cScale11: '#a0a0a0' } },
  dark: {
    text: '#ddd',
    edge: '#888',
    bands: 'screen',
    variables: {
      // The theme's first two are as dark as the page.
      cScale0: '#3f5f7d',
      cScale1: '#6b4a75',
      // A mind map's root and git's first branch, and the name on them.
      git0: '#5a5e5e',
      gitBranchLabel0: '#ddd',
      // A Wardley map drops its styles and draws some of its lines and names in black, so it keeps a light page.
      wardley: {
        backgroundColor: '#ddd',
        axisColor: INK,
        axisTextColor: INK,
        componentFill: PAPER,
        componentStroke: INK,
        componentLabelColor: INK,
        linkStroke: INK,
        annotationStroke: INK,
        annotationTextColor: INK,
        annotationFill: PAPER,
      },
    },
  },
};

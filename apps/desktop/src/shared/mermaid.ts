/** The longest Mermaid source drawn, in characters. */
export const MAX_MERMAID_SOURCE = 50_000;

/** The most lines a diagram's shapes are joined by: a layout with more takes too long. */
export const MAX_MERMAID_LINES = 500;

/** Whether a drawing is for a light page or a dark one. */
export type MermaidLook = 'light' | 'dark';

/** Mermaid source as a picture: where the window loads it from, and its own size. */
export interface MermaidPicture {
  url: string;
  width: number;
  height: number;
}

/**
 * What drawing some Mermaid source came to: its picture, or why there is none, in words to show. For a `mistake` in the
 * source the words are Mermaid's own. One `stopped` for the time it took is drawn again only when asked for again.
 */
export type MermaidDrawing = MermaidPicture | { error: string; mistake?: true; stopped?: true };

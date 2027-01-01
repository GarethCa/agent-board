// Exporting a whiteboard. A hidden window draws the sheet and reads it off the page as plain SVG
// (renderer whiteboard/export/); main checks that, puts the fonts and images in it (main/export-files.ts), and makes
// every other format from it (main/whiteboard-export.ts).
import type { Agent, WhiteboardView } from '@agent-board/daemon/protocol';
import type { ExportScope, SourceKind } from '@agent-board/daemon/whiteboard-scope';

/** What a drawing of one can be: a file of a kind, or an image on the clipboard. */
export type ExportFormat = 'png' | 'svg' | 'pdf' | 'copy';

export interface ExportAsk {
  id: string;
  format: ExportFormat;
  scope: ExportScope;
  /** What the file is called until the user names it. */
  name: string;
}

/** The source of one or more blocks, each a file; several go in a folder. */
export interface SourceAsk {
  kind: SourceKind;
  name: string;
  files: { name: string; text: string }[];
}

/** What an export came to; null for one the user called off at the save dialog. */
export type Exported = {
  /** Where the file or folder is; undefined for one copied. */
  path?: string;
  /** A picture drawn smaller than others are, to fit. */
  smaller?: boolean;
} | null;

/** The query of the hidden window that draws one. */
export const EXPORT_QUERY = 'whiteboardExport';

/** What that window is told to draw. `paged`: a page for each section, if there are any, and one of the rest. */
export interface SheetToDraw {
  view: WhiteboardView;
  /** Those its chips may name. */
  agents: Agent[];
  scope: ExportScope;
  paged: boolean;
}

/** One of the app's font files that a drawn sheet's text uses, as the window's styles have it. */
export interface FontUse {
  family: string;
  weight: string;
  style: string;
  /** The characters it has (`unicode-range`). */
  range: string;
  url: string;
}

/** A page of a sheet as the window drew it. Its `<image>`s have the app's own addresses, and its fonts are only named. */
export interface DrawnPage {
  svg: string;
  width: number;
  height: number;
}

/** What the window answers with. Main does not take its word for any of it. */
export type DrawnSheet = { pages: DrawnPage[]; fonts: FontUse[] } | { error: string };

/** Said when there is nothing in what was asked for. */
export const NOTHING_TO_EXPORT = 'There is nothing in it to export.';

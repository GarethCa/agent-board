// How a whiteboard is exported, apart from Electron: the save dialog, the window that draws the sheet and
// the page that paints it come in as functions, so the rules (nothing drawn before the user says where, one at a time,
// nothing written unless all of it was made) are tested with fakes.
import { join } from 'node:path';
import { MAX_CAPTURE_PNG_BYTES, MAX_CAPTURE_SIDE, MAX_WHITEBOARD_EXPORT_BYTES, type Agent, type WhiteboardExportFormat, type WhiteboardView } from '@agent-board/daemon/protocol';
import { apart, fileName, SOURCE_KINDS } from '@agent-board/daemon/whiteboard-scope';
import type { Exported, ExportAsk, ExportFormat, SheetToDraw, SourceAsk } from '../shared/whiteboard-export';
import { drawnSheetOf, MAX_PAGES_SIZE, MAX_PNG_SIDE, pdfScale, pdfSize, pngScale, sheetFile, TOO_BIG, type FileParts } from './export-files';

/** A page as it is painted: an SVG that needs nothing else, and the size it is painted at. */
export interface PaintedPage {
  svg: string;
  width: number;
  height: number;
}

export interface FileKind {
  name: string;
  /** Without its dot; undefined for a folder. */
  extension?: string;
}

export interface ExporterOptions {
  read(id: string): Promise<WhiteboardView>;
  agents(): Promise<Agent[]>;
  /** Draws a sheet in a hidden window, and gives what that answered with, whatever it is. */
  draw(sheet: SheetToDraw, signal?: AbortSignal): Promise<unknown>;
  parts: FileParts;
  png(page: PaintedPage, signal?: AbortSignal): Promise<Buffer>;
  /** Asks for each page as it is ready to paint it. */
  pdf(pages: AsyncIterable<PaintedPage>, signal?: AbortSignal): Promise<Buffer>;
  copy(png: Buffer): Promise<void>;
  /** Writes a file; with `fresh`, rejects if there is one there. */
  write(path: string, bytes: string | Buffer, fresh?: boolean): Promise<void>;
  /** Makes a folder; rejects if there is something at `path` already. */
  makeFolder(path: string): Promise<void>;
}

/** What the save dialog is asked for. */
export const saveDialog = (defaultPath: string, { name, extension }: FileKind) => ({
  title: 'Export whiteboard',
  defaultPath,
  ...(extension === undefined ? { message: 'Each one is a file in a new folder.', nameFieldLabel: 'Folder:' } : { filters: [{ name, extensions: [extension] }] }),
});

/** Asks the user where a file goes: its path, or undefined when they call it off. */
export type PickPath = (name: string, kind: FileKind) => Promise<string | undefined>;

const KINDS = { png: 'PNG image', svg: 'SVG image', pdf: 'PDF document' } as const;
const SOURCE_NAMES = { mermaid: 'Mermaid source', markdown: 'Markdown' } as const;

/** What an agent asks for (`whiteboard.exportRequested`). */
export type AgentAsk = { id: string; format: WhiteboardExportFormat; section: string | null };

/** How many times a PNG over an agent's limit is painted smaller before it is given up. */
const SHRINK_TRIES = 4;

export function createExporter({ read, agents, draw, parts, png, pdf, copy, write, makeFolder }: ExporterOptions) {
  const drawn = async ({ id, format, scope }: Pick<ExportAsk, 'id' | 'scope'> & { format: ExportFormat | WhiteboardExportFormat }, signal?: AbortSignal) => {
    const sheet = { view: await read(id), agents: await agents(), scope, paged: format === 'pdf' };
    return drawnSheetOf(await draw(sheet, signal));
  };
  type Drawn = Awaited<ReturnType<typeof drawn>>;
  const fileOf = async ({ fonts }: Drawn, page: Drawn['pages'][number]): Promise<PaintedPage> => ({ svg: await sheetFile(page, fonts, parts), width: page.width, height: page.height });
  /** The pages of a PDF, each made only as it is asked for: one picture on many of them is in each. */
  async function* pdfPages(sheet: Drawn): AsyncGenerator<PaintedPage> {
    let size = 0;
    for (const page of sheet.pages) {
      const file = await fileOf(sheet, page);
      size += file.svg.length;
      if (size > MAX_PAGES_SIZE) throw new Error(TOO_BIG);
      yield { svg: file.svg, ...pdfSize(page) };
    }
  }
  const firstOf = async (...ask: Parameters<typeof drawn>) => {
    const sheet = await drawn(...ask);
    return fileOf(sheet, sheet.pages[0]!);
  };
  const paintedAt = (page: PaintedPage, scale: number, signal?: AbortSignal) =>
    png({ svg: page.svg, width: Math.max(1, Math.round(page.width * scale)), height: Math.max(1, Math.round(page.height * scale)) }, signal);
  const painted = async (page: PaintedPage) => {
    const scale = pngScale(page);
    return { bytes: await paintedAt(page, scale), smaller: scale < pngScale({ width: 1, height: 1 }) };
  };
  /** `page` as a PNG of at most `most` bytes, painted smaller until it is. */
  const paintedWithin = async (page: PaintedPage, side: number, most: number, signal: AbortSignal) => {
    let scale = pngScale(page, side);
    for (let tries = 0; ; tries += 1) {
      const bytes = await paintedAt(page, scale, signal);
      if (bytes.length <= most || tries === SHRINK_TRIES) return { bytes, scale };
      // Bytes go about with the area: both sides by the root of how far over it is, and a little more.
      scale *= Math.sqrt(most / bytes.length) * 0.9;
    }
  };

  // One at a time: each has a window of its own, and may be big.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work);
    last = next.catch(() => {});
    return next;
  };

  return {
    /** Makes one for an agent, in its turn, and hands back its bytes: where they go is not decided here. Stops once `signal` says nobody waits for it. */
    forAgent: ({ id, format, section }: AgentAsk, signal: AbortSignal): Promise<{ bytes: Buffer; scale: number }> =>
      inTurn(async () => {
        signal.throwIfAborted();
        const ask = { id, format, scope: section === null ? { kind: 'whole' as const } : { kind: 'section' as const, id: section } };
        const make = async () => {
          if (format === 'pdf') {
            const sheet = await drawn(ask, signal);
            return { bytes: await pdf(pdfPages(sheet), signal), scale: Math.min(...sheet.pages.map(pdfScale)) };
          }
          const file = await firstOf(ask, signal);
          if (format === 'svg') return { bytes: Buffer.from(file.svg), scale: 1 };
          return format === 'look' ? paintedWithin(file, MAX_CAPTURE_SIDE, MAX_CAPTURE_PNG_BYTES, signal) : paintedWithin(file, MAX_PNG_SIDE, MAX_WHITEBOARD_EXPORT_BYTES, signal);
        };
        const made = await make();
        const most = format === 'look' ? MAX_CAPTURE_PNG_BYTES : MAX_WHITEBOARD_EXPORT_BYTES;
        if (made.bytes.length > most) throw new Error(`It comes to ${(made.bytes.length / 1024 / 1024).toFixed(1)} MB, and an agent's has at most ${Math.floor(most / 1024 / 1024)} MB. Try one section.`);
        return made;
      }),

    async save(ask: ExportAsk, pickPath: PickPath): Promise<Exported> {
      const { format } = ask;
      if (format === 'copy') {
        return inTurn(async () => {
          const { bytes, smaller } = await painted(await firstOf(ask));
          await copy(bytes);
          return { smaller };
        });
      }
      const path = await pickPath(`${fileName(ask.name)}.${format}`, { name: KINDS[format], extension: format });
      if (path === undefined) return null;
      return inTurn(async () => {
        if (format === 'pdf') {
          const sheet = await drawn(ask);
          await write(path, await pdf(pdfPages(sheet)));
          return { path, smaller: sheet.pages.some((page) => pdfScale(page) < 1) };
        }
        const file = await firstOf(ask);
        if (format === 'svg') {
          await write(path, file.svg);
          return { path };
        }
        const { bytes, smaller } = await painted(file);
        await write(path, bytes);
        return { path, smaller };
      });
    },

    async source({ kind, name, files }: SourceAsk, pickPath: PickPath): Promise<Exported> {
      const extension = SOURCE_KINDS[kind];
      const [only] = files;
      if (only === undefined) throw new Error('There is no source in it to export.');
      if (files.length === 1) {
        const path = await pickPath(`${fileName(name)}.${extension}`, { name: SOURCE_NAMES[kind], extension });
        if (path === undefined) return null;
        await write(path, only.text);
        return { path };
      }
      const folder = await pickPath(fileName(name), { name: SOURCE_NAMES[kind] });
      if (folder === undefined) return null;
      await makeFolder(folder);
      const names = apart(files.map((file) => fileName(file.name, SOURCE_NAMES[kind])));
      for (const [at, { text }] of files.entries()) await write(join(folder, `${names[at]!}.${extension}`), text, true);
      return { path: folder };
    },
  };
}

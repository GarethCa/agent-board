// A whiteboard's exports for the user's menus: the windows, files and dialogs that exporter.ts works with.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { clipboard, ClipboardItem, ipcMain, net, type BrowserWindow } from 'electron';
import type { DaemonLink } from '@agent-board/daemon/client';
import { WHITEBOARD_EXPORT_IPC } from '../preload/api';
import { EXPORT_QUERY, type ExportAsk, type SourceAsk } from '../shared/whiteboard-export';
import { createAgentExports } from './agent-exports';
import { createExporter, saveDialog, type PickPath } from './exporter';
import { paintPdf, paintPng } from './export-painter';
import { createSheetDrawer } from './export-window';
import { imageFile } from './image-file';
import { pickSavePath } from './pick-path';

export interface WhiteboardExportOptions {
  daemon: Pick<DaemonLink, 'call' | 'onEvent'>;
  dataDir: string;
  /** The built renderer's folder, which has the app's fonts, and in development where they are served from. */
  rendererFolder: string;
  devServer: string | undefined;
  /** The SVG of the Mermaid picture at an address, checked already. */
  mermaid(url: string): string | undefined;
  openHidden(query: Record<string, string>): BrowserWindow;
}

const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon' };
/** An image in the image store, by what is in it: not a simulator's screen, which is no whiteboard's. */
const STORED = /^agent-board-image:\/\/[0-9a-f]{64}\.[a-z]+$/;

export function registerWhiteboardExport({ daemon, dataDir, rendererFolder, devServer, mermaid, openHidden }: WhiteboardExportOptions): void {
  const drawer = createSheetDrawer(() => {
    const window = openHidden({ [EXPORT_QUERY]: '1', onboarding: 'off' });
    return {
      id: window.webContents.id,
      onGone: (gone) => void window.webContents.once('render-process-gone', gone),
      close: () => {
        if (!window.isDestroyed()) window.destroy();
      },
    };
  });

  const exporter = createExporter({
    read: (id) => daemon.call('whiteboard.read', { id }),
    agents: () => daemon.call('agent.list'),
    draw: drawer.draw,
    parts: {
      font: async (url) => {
        const file = basename(new URL(url).pathname);
        if (devServer !== undefined) {
          if (new URL(url).origin !== new URL(devServer).origin || extname(file) !== '.woff2') return undefined;
          const found = await net.fetch(url);
          return found.ok ? Buffer.from(await found.arrayBuffer()) : undefined;
        }
        return readFile(join(rendererFolder, 'assets', file)).catch(() => undefined);
      },
      image: async (url) => {
        const drawn = mermaid(url);
        if (drawn !== undefined) return `data:image/svg+xml;base64,${Buffer.from(drawn).toString('base64')}`;
        const file = STORED.test(url) ? imageFile(dataDir, url) : undefined;
        const type = file === undefined ? undefined : IMAGE_TYPES[extname(file)];
        if (file === undefined || type === undefined) return undefined;
        const bytes = await readFile(file).catch(() => undefined);
        return bytes && `data:${type};base64,${bytes.toString('base64')}`;
      },
    },
    png: paintPng,
    pdf: paintPdf,
    copy: (png) => clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })]),
    write: (path, bytes, fresh = false) => writeFile(path, bytes, fresh ? { flag: 'wx' } : {}),
    makeFolder: async (path) => {
      await mkdir(path).catch((error: NodeJS.ErrnoException) => {
        throw error.code === 'EEXIST' ? new Error(`There is already something called “${basename(path)}” there. Pick another name.`) : error;
      });
    },
  });

  // For agents, over the connection that takes pictures of zones (captures.ts): the bytes go back to the daemon, and to no file here.
  const forAgents = createAgentExports({ call: daemon.call, make: exporter.forAgent });
  daemon.onEvent((event) => {
    if (event.type === 'whiteboard.exportRequested') void forAgents.requested(event);
    if (event.type === 'whiteboard.exportDropped') forAgents.dropped(event.id);
  });

  /** The user's own save dialog, on the window they asked from. */
  const pickFor = (event: Electron.IpcMainInvokeEvent): PickPath => (defaultPath, kind) => pickSavePath(event, saveDialog(defaultPath, kind));

  ipcMain.handle(WHITEBOARD_EXPORT_IPC.save, (event, ask: ExportAsk) => exporter.save(ask, pickFor(event)));
  ipcMain.handle(WHITEBOARD_EXPORT_IPC.source, (event, ask: SourceAsk) => exporter.source(ask, pickFor(event)));
  ipcMain.handle(WHITEBOARD_EXPORT_IPC.task, ({ sender }) => drawer.sheetOf(sender.id));
  ipcMain.handle(WHITEBOARD_EXPORT_IPC.drawn, ({ sender }, drawn: unknown) => drawer.answer(sender.id, drawn));
}

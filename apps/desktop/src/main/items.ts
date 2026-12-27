import { ipcMain, net, protocol } from 'electron';
import { pathToFileURL } from 'node:url';
import type { DaemonLink } from '@agent-board/daemon/client';
import type { ClockData, ClockPlace, CreateItemParams, QueueChange, TodoChange, UpdateItemParams } from '@agent-board/daemon/protocol';
import { ITEM_IPC } from '../preload/api';
import { IMAGE_SCHEME } from '../shared/image-url';
import { forwardEvents } from './broadcast';
import { imageFile } from './image-file';
import { handImage } from './image-staging';
import { MERMAID_SCHEME } from './mermaid-page';
import { passthrough, passthroughVoid } from './passthrough';

/** The board item IPC the preload's `items` API calls. Every window hears every change, so boards stay in step. */
export function registerItemIpc(daemon: DaemonLink, dataDir: string): void {
  forwardEvents(daemon, ['item.updated', 'item.removed'], ITEM_IPC.changed);
  forwardEvents(daemon, ['clock.updated'], ITEM_IPC.clockChanged);

  passthrough(daemon, ITEM_IPC.list, 'item.list', (huddle?: string) => ({ huddle }));
  passthrough(daemon, ITEM_IPC.create, 'item.create', (params: CreateItemParams) => params);
  passthrough(daemon, ITEM_IPC.update, 'item.update', (params: UpdateItemParams) => params);
  ipcMain.handle(ITEM_IPC.importImage, (_event, bytes: unknown) => handImage(dataDir, bytes, (path) => daemon.call('image.import', { path })));
  // What the Edit menu's Paste does: the window gets a paste event of its own, with the clipboard in it.
  ipcMain.handle(ITEM_IPC.paste, (event) => event.sender.paste());
  passthroughVoid(daemon, ITEM_IPC.delete, 'item.delete', (id: string) => ({ id }));
  passthrough(daemon, ITEM_IPC.clocks, 'clock.list');
  passthrough(daemon, ITEM_IPC.runClock, 'clock.runNow', (id: string) => ({ id }));
  passthrough(daemon, ITEM_IPC.addClock, 'clock.add', (data: Partial<ClockData>, place: ClockPlace) => ({ data, place }));
  passthrough(daemon, ITEM_IPC.setClockOnlyIf, 'clock.setOnlyIf', (id: string, command: string | null) => ({ id, command }));
  passthrough(daemon, ITEM_IPC.readQueue, 'queue.read', (id: string) => ({ id }));
  passthrough(daemon, ITEM_IPC.changeQueue, 'queue.change', (id: string, change: QueueChange) => ({ id, change }));
  passthrough(daemon, ITEM_IPC.queueHistory, 'queue.history', (id: string, job: string) => ({ id, job }));
  passthrough(daemon, ITEM_IPC.handJob, 'queue.hand', (id: string, job: string, sessionId: string, text: string) => ({ id, job, sessionId, text }));
  passthrough(daemon, ITEM_IPC.takenJobs, 'queue.taken');
  passthrough(daemon, ITEM_IPC.changeTodo, 'todo.change', (id: string, change: TodoChange) => ({ id, change }));
}

/**
 * `agent-board-image://<sha256>.<ext>` is a scheme the renderer loads images through, and `agent-board-mermaid:` the one
 * the page that draws Mermaid is served on (mermaid-page.ts). Electron takes one such list, before `app` is ready.
 */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([IMAGE_SCHEME, MERMAID_SCHEME].map((scheme) => ({ scheme, privileges: { standard: true, secure: true } })));
}

/** An SVG drawn for a window is only ever a picture: opened as a page, nothing in it would run or load. */
const PICTURE_HEADERS = { 'content-type': 'image/svg+xml', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" };

/**
 * Serves the image store's files, the simulators' screenshots and the pictures drawn from Mermaid (`drawn`) under the
 * image scheme, and nothing else, once `app` is ready.
 */
export function registerImageProtocol(dataDir: string, drawn: (url: string) => string | undefined): void {
  protocol.handle(IMAGE_SCHEME, (request) => {
    const picture = drawn(request.url);
    if (picture !== undefined) return new Response(picture, { headers: PICTURE_HEADERS });
    const file = imageFile(dataDir, request.url);
    if (file === undefined) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });
}

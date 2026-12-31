import { screen, type BrowserWindow, type Point, type Rectangle, type Size } from 'electron';
import { registerFileSetting, type FileSetting } from './file-setting';
import { placeTrafficLights } from './chrome';
import { INTERFACE_SIZE_IPC } from '../preload/api';
import { DEFAULT_INTERFACE_SIZE, interfaceSizeFrom, isInterfaceSize, type InterfaceSize } from '../shared/interface-size';
import type { ChromeFor } from '../shared/traffic-lights';

/**
 * The Interface size setting (shared/interface-size.ts): kept in `interfaceSize.json` (file-setting.ts), so a window
 * opens at it. Main alone draws a window at it (`keepAtInterfaceSize`), as its page's zoom.
 */
export function registerInterfaceSize(dataDir: string): FileSetting<InterfaceSize> {
  return registerFileSetting({
    dataDir,
    name: 'interfaceSize',
    channels: INTERFACE_SIZE_IPC,
    fallback: DEFAULT_INTERFACE_SIZE,
    from: interfaceSizeFrom,
    is: isInterfaceSize,
  });
}

/** What opening a window needs of the setting. */
export interface InterfaceScale {
  /** How many of the window's pixels a page's CSS pixel takes. */
  zoom(): number;
  /** A size written for 100%, as a window opens at now, on the display at `near`, else the main one. Never for a size a window had: that is in its own pixels. */
  openingSize(size: Size, near?: Point): Size;
}

export function interfaceScale(setting: Pick<FileSetting<InterfaceSize>, 'current'>): InterfaceScale {
  const zoom = () => setting.current() / 100;
  return {
    zoom,
    openingSize: (size, near) => scaledSize(size, zoom(), () => (near === undefined ? screen.getPrimaryDisplay() : screen.getDisplayNearestPoint(near)).workArea),
  };
}

/** `size` at `zoom`, no larger than the work area. At 100% it is left as it is written, whatever the display. */
export function scaledSize({ width, height }: Size, zoom: number, workArea: () => Size): Size {
  if (zoom === 1) return { width, height };
  const area = workArea();
  return { width: Math.min(Math.round(width * zoom), area.width), height: Math.min(Math.round(height * zoom), area.height) };
}

/** A box in a page's CSS pixels, in its window's own at `zoom`, as Electron's calls take one. */
export function scaledBox({ x, y, width, height }: Rectangle, zoom: number): Rectangle {
  return { x: Math.round(x * zoom), y: Math.round(y * zoom), width: Math.round(width * zoom), height: Math.round(height * zoom) };
}

/** The place of a window at `bounds` once it is at least `minimum`, moved only as far as keeps what it grew by on the display; undefined when it is large enough. */
export function grownTo(bounds: Rectangle, minimum: Size, area: Rectangle): Rectangle | undefined {
  const width = Math.max(bounds.width, minimum.width);
  const height = Math.max(bounds.height, minimum.height);
  if (width === bounds.width && height === bounds.height) return undefined;
  const along = (at: number, length: number, was: number, from: number, room: number) => (length === was ? at : Math.max(from, Math.min(at, from + room - length)));
  return { x: along(bounds.x, width, bounds.width, area.x, area.width), y: along(bounds.y, height, bounds.height, area.y, area.height), width, height };
}

/**
 * Draws `window` at the setting, now and at every pick until it closes: its page's zoom, the least it can be made
 * (`minimum`, written for 100%, and held to the display it is on), and its traffic lights on their midline. One a pick leaves under its minimum grows.
 * `drawn` is called after each time, for what main lays over the page.
 *
 * Chromium keeps a zoom by the page's address and brings it back over the one a window opens with, so it is set again
 * whenever the window's address changes: a reload, or a query the page rewrites.
 */
export function keepAtInterfaceSize(
  window: BrowserWindow,
  setting: Pick<FileSetting<InterfaceSize>, 'current' | 'onChanged'>,
  { kind, minimum, drawn }: { kind: ChromeFor; minimum?: Size; drawn(): void },
): void {
  const zoom = () => setting.current() / 100;
  const draw = () => {
    window.webContents.setZoomFactor(zoom());
    drawn();
  };
  // The least it can be made on the display it is on, and that display's work area. Full screen it is the display's size
  // already: it is fitted as it leaves.
  const hold = () => {
    if (minimum === undefined || window.isFullScreen()) return undefined;
    const { workArea } = screen.getDisplayMatching(window.getBounds());
    const least = scaledSize(minimum, zoom(), () => workArea);
    const [width, height] = window.getMinimumSize();
    if (width !== least.width || height !== least.height) window.setMinimumSize(least.width, least.height);
    return { least, workArea };
  };
  const fit = () => {
    const held = hold();
    if (held === undefined) return;
    const { least, workArea } = held;
    const grown = grownTo(window.getBounds(), least, workArea);
    if (grown !== undefined) window.setBounds(grown);
  };
  window.webContents.on('did-navigate', draw);
  window.webContents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
    if (isMainFrame) draw();
  });
  window.on('leave-full-screen', fit);
  // Dragged to a smaller display, it can be made to fit there. It isn't sized here: it is under the pointer.
  window.on('move', hold);
  const stop = setting.onChanged(() => {
    if (window.isDestroyed()) return;
    fit();
    placeTrafficLights(window, process.platform, kind, zoom());
    draw();
  });
  window.on('closed', stop);
}

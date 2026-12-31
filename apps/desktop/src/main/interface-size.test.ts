import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow, Rectangle } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INTERFACE_SIZE_IPC } from '../preload/api';
import { INTERFACE_SIZES, type InterfaceSize } from '../shared/interface-size';
import { trafficLightsAt } from '../shared/traffic-lights';
import { grownTo, interfaceScale, keepAtInterfaceSize, registerInterfaceSize, scaledBox, scaledSize } from './interface-size';

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  sent: [] as unknown[][],
  workArea: { x: 0, y: 25, width: 1440, height: 875 },
}));

vi.mock('electron', () => {
  const display = () => ({ workArea: electron.workArea });
  return {
    ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => electron.handlers.set(channel, handler) },
    screen: { getPrimaryDisplay: display, getDisplayNearestPoint: display, getDisplayMatching: display },
  };
});
vi.mock('./broadcast', () => ({ sendToAllWindows: (...args: unknown[]) => electron.sent.push(args) }));

describe('the Interface size setting', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'interface-size-'));
    electron.handlers.clear();
    electron.sent.length = 0;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const call = (channel: string, ...args: unknown[]) => electron.handlers.get(channel)!({}, ...args);

  it('is 100% until another is picked', async () => {
    registerInterfaceSize(dir);
    expect(await call(INTERFACE_SIZE_IPC.get)).toBe(100);
  });

  it('keeps each of the five sizes for the next launch and tells every window', async () => {
    registerInterfaceSize(dir);
    for (const size of INTERFACE_SIZES) {
      await call(INTERFACE_SIZE_IPC.set, size);
      expect(electron.sent.at(-1)).toEqual([INTERFACE_SIZE_IPC.changed, size]);
      expect(JSON.parse(readFileSync(join(dir, 'interfaceSize.json'), 'utf8'))).toEqual({ interfaceSize: size });
    }
    expect(registerInterfaceSize(dir).current()).toBe(200);
  });

  it('refuses any other size, and reads a damaged file as 100%', () => {
    registerInterfaceSize(dir);
    for (const size of [110, 0, 400, '150', null, NaN]) expect(() => call(INTERFACE_SIZE_IPC.set, size)).toThrow(/no such interfaceSize/);
    writeFileSync(join(dir, 'interfaceSize.json'), '{"interfaceSize":9000}');
    expect(registerInterfaceSize(dir).current()).toBe(100);
  });
});

describe('sizes and boxes at a zoom', () => {
  const area = { x: 0, y: 25, width: 1440, height: 875 };

  it('scales a size written for 100%, held to the work area', () => {
    expect(scaledSize({ width: 620, height: 400 }, 1.25, () => area)).toEqual({ width: 775, height: 500 });
    expect(scaledSize({ width: 1280, height: 400 }, 2, () => area)).toEqual({ width: 1440, height: 800 });
  });

  it('leaves a size alone at 100%, even one past the display', () => {
    expect(scaledSize({ width: 1600, height: 1000 }, 1, () => area)).toEqual({ width: 1600, height: 1000 });
  });

  it('opens a window at the size picked now', () => {
    const setting = { current: (): InterfaceSize => 150 };
    expect(interfaceScale(setting).zoom()).toBe(1.5);
    expect(interfaceScale(setting).openingSize({ width: 780, height: 560 })).toEqual({ width: 1170, height: 840 });
  });

  it("puts a page's box in its window's pixels", () => {
    expect(scaledBox({ x: 10, y: 21, width: 101, height: 50 }, 1.25)).toEqual({ x: 13, y: 26, width: 126, height: 63 });
    expect(scaledBox({ x: 10, y: 21, width: 101, height: 50 }, 1)).toEqual({ x: 10, y: 21, width: 101, height: 50 });
  });

  it('grows a window under its minimum, on the display, and leaves one that is not', () => {
    const minimum = { width: 1240, height: 800 };
    expect(grownTo({ x: 100, y: 60, width: 1240, height: 800 }, minimum, area)).toBeUndefined();
    expect(grownTo({ x: 600, y: 300, width: 780, height: 560 }, minimum, area)).toEqual({ x: 200, y: 100, width: 1240, height: 800 });
    // Wide enough already, and partly off the display where it was put: only its height changes.
    expect(grownTo({ x: -300, y: 30, width: 1300, height: 560 }, minimum, area)).toEqual({ x: -300, y: 30, width: 1300, height: 800 });
  });
});

describe('a window kept at the setting', () => {
  function kept(start: InterfaceSize, bounds: Rectangle, minimum?: { width: number; height: number }) {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const on = (event: string, listener: (...args: unknown[]) => void) => listeners.set(event, listener);
    const window = {
      fullScreen: false,
      bounds,
      minimum: undefined as number[] | undefined,
      on,
      isDestroyed: () => false,
      isFullScreen: () => window.fullScreen,
      getBounds: () => window.bounds,
      setBounds: (next: Rectangle) => (window.bounds = next),
      getMinimumSize: () => window.minimum ?? [0, 0],
      setMinimumSize: (...size: number[]) => (window.minimum = size),
      setWindowButtonPosition: vi.fn(),
      webContents: { on, setZoomFactor: vi.fn() },
    };
    let size = start;
    const picks = new Set<(size: InterfaceSize) => void>();
    const drawn = vi.fn();
    const setting = { current: () => size, onChanged: (listener: (size: InterfaceSize) => void) => (picks.add(listener), () => picks.delete(listener)) };
    keepAtInterfaceSize(window as unknown as BrowserWindow, setting, { kind: 'settings', minimum, drawn });
    const pick = (next: InterfaceSize) => {
      size = next;
      for (const listener of picks) listener(next);
    };
    return { window, drawn, picks, pick, emit: (event: string, ...args: unknown[]) => listeners.get(event)!(...args) };
  }
  const minimum = { width: 620, height: 400 };
  const small = { x: 100, y: 60, width: 780, height: 560 };

  it('is drawn again at the size whenever its address changes, for what lies over the page too', () => {
    const { window, drawn, emit } = kept(150, small, minimum);
    emit('did-navigate');
    emit('did-navigate-in-page', {}, 'file:///x', true);
    emit('did-navigate-in-page', {}, 'file:///x', false);
    expect(window.webContents.setZoomFactor.mock.calls).toEqual([[1.5], [1.5]]);
    expect(drawn).toHaveBeenCalledTimes(2);
    expect(window.bounds).toEqual(small);
  });

  it('takes a pick at once: its zoom, its minimum, and its size when that is under it', () => {
    const { window, drawn, pick } = kept(100, small, minimum);
    pick(125);
    expect(window.minimum).toEqual([775, 500]);
    expect(window.bounds).toEqual(small);
    pick(200);
    expect(window.minimum).toEqual([1240, 800]);
    expect(window.bounds).toEqual({ x: 100, y: 60, width: 1240, height: 800 });
    expect(window.webContents.setZoomFactor).toHaveBeenLastCalledWith(2);
    expect(drawn).toHaveBeenCalledTimes(2);
    pick(100);
    expect(window.minimum).toEqual([620, 400]);
  });

  describe('its traffic lights', () => {
    const platform = process.platform;
    const on = (value: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value });
    afterEach(() => on(platform));

    it('move to their midline at each pick on macOS', () => {
      on('darwin');
      const { window, pick } = kept(100, small, minimum);
      pick(200);
      expect(window.setWindowButtonPosition.mock.calls).toEqual([[trafficLightsAt('settings', 2)]]);
      expect(trafficLightsAt('settings', 2)).not.toEqual(trafficLightsAt('settings', 1));
      pick(100);
      expect(window.setWindowButtonPosition).toHaveBeenLastCalledWith(trafficLightsAt('settings', 1));
    });

    it('are left alone where the frame is native', () => {
      on('linux');
      const { window, pick } = kept(100, small, minimum);
      pick(200);
      expect(window.setWindowButtonPosition).not.toHaveBeenCalled();
    });
  });

  it('fits a full-screen window only once it leaves full screen', () => {
    const { window, pick, emit } = kept(100, small, minimum);
    window.fullScreen = true;
    pick(200);
    expect(window.bounds).toEqual(small);
    window.fullScreen = false;
    emit('leave-full-screen');
    expect(window.bounds).toMatchObject({ width: 1240, height: 800 });
  });

  describe('moved to another display', () => {
    const laptop = electron.workArea;
    afterEach(() => (electron.workArea = laptop));

    it('takes the least size that display has room for, both ways', () => {
      electron.workArea = { x: 0, y: 25, width: 2560, height: 1415 };
      const { window, drawn, pick, emit } = kept(100, small, { width: 1000, height: 600 });
      pick(200);
      expect(window.minimum).toEqual([2000, 1200]);
      drawn.mockClear();
      electron.workArea = laptop;
      emit('move');
      expect(window.minimum).toEqual([1440, 875]);
      // Never made smaller by itself: it can now be.
      expect(window.bounds).toMatchObject({ width: 2000, height: 1200 });
      electron.workArea = { x: 0, y: 25, width: 2560, height: 1415 };
      emit('move');
      expect(window.minimum).toEqual([2000, 1200]);
      expect(drawn).not.toHaveBeenCalled();
    });
  });

  it('leaves the size of a window with no minimum, and stops as it closes', () => {
    const { window, picks, pick, emit } = kept(100, small);
    pick(200);
    expect(window.bounds).toEqual(small);
    expect(window.minimum).toBeUndefined();
    emit('closed');
    expect(picks.size).toBe(0);
  });
});

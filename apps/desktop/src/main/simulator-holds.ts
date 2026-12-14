/** One want of a simulator's screen, as the daemon holds it: the device and the holder on main's connection. */
export interface HeldScreen {
  udid: string;
  holder: string;
}

/**
 * The windows' wants of simulator screens. Main has one connection to the daemon for every window, so a tile's holder
 * is made the window's own (two windows showing one tile are two wants), and a window that closes or reloads lets go of
 * every want it still held, which its tiles can no longer do.
 */
export class SimulatorHolds {
  /** By window: each held want, keyed by its device and the window's own holder. */
  private readonly byWindow = new Map<number, Map<string, HeldScreen>>();

  /** The holder the daemon knows `holder` in window `window` by, now held. */
  hold(window: number, udid: string, holder: string): string {
    const held = this.byWindow.get(window) ?? new Map<string, HeldScreen>();
    this.byWindow.set(window, held);
    const key = keyOf(udid, holder);
    const screen = held.get(key) ?? { udid, holder: `window-${window}:${holder}` };
    held.set(key, screen);
    return screen.holder;
  }

  /** The holder the daemon knows `holder` in window `window` by, no longer held. */
  release(window: number, udid: string, holder: string): string {
    this.byWindow.get(window)?.delete(keyOf(udid, holder));
    return `window-${window}:${holder}`;
  }

  /** Window `window` closed or reloaded: the wants it still held, to let go of. */
  closed(window: number): HeldScreen[] {
    const held = [...(this.byWindow.get(window)?.values() ?? [])];
    this.byWindow.delete(window);
    return held;
  }
}

const keyOf = (udid: string, holder: string) => `${udid}\n${holder}`;

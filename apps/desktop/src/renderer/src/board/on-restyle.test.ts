import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onRestyle, restyleCount, RESTYLE_ATTRIBUTES, type RestyleSources } from './on-restyle';

describe('watching for the page restyling while a box keeps its size', () => {
  let observers: { callback: () => void; observed: { target: unknown; options: MutationObserverInit }[]; disconnected: boolean }[];

  beforeEach(() => {
    observers = [];
    vi.stubGlobal(
      'MutationObserver',
      class {
        entry: (typeof observers)[number];
        constructor(callback: () => void) {
          this.entry = { callback, observed: [], disconnected: false };
          observers.push(this.entry);
        }
        observe(target: unknown, options: MutationObserverInit) {
          this.entry.observed.push({ target, options });
        }
        disconnect() {
          this.entry.disconnected = true;
        }
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const sources = () => {
    let ready!: () => void;
    const listeners = new Set<() => void>();
    const fonts = {
      ready: new Promise<void>((resolve) => (ready = resolve)),
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    };
    const page = { root: { name: 'root' }, head: { name: 'head' }, fonts } as unknown as RestyleSources;
    return { page, ready: () => ready(), loadingDone: () => listeners.forEach((listener) => listener()), listeners };
  };

  it('watches only the root attributes that restyle (theme, design, technical), never its style or class, and the sheets in <head>', () => {
    const { page } = sources();
    onRestyle(() => {}, page);
    expect(observers[0]!.observed).toEqual([
      { target: page.root, options: { attributes: true, attributeFilter: RESTYLE_ATTRIBUTES } },
      { target: page.head, options: { childList: true } },
    ]);
    expect(RESTYLE_ATTRIBUTES).toEqual(['data-theme', 'data-design', 'data-technical']);
  });

  it('calls back when the root or <head> changes, when the fonts are ready, and when a font loads later', async () => {
    const { page, ready, loadingDone } = sources();
    const changed = vi.fn();
    onRestyle(changed, page);
    observers[0]!.callback();
    expect(changed).toHaveBeenCalledTimes(1);
    ready();
    await Promise.resolve();
    expect(changed).toHaveBeenCalledTimes(2);
    loadingDone();
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it('stops: it disconnects, drops its font listener, and a late "fonts ready" calls nothing', async () => {
    const { page, ready, listeners } = sources();
    const changed = vi.fn();
    const stop = onRestyle(changed, page);
    stop();
    expect(observers[0]!.disconnected).toBe(true);
    expect(listeners.size).toBe(0);
    ready();
    await Promise.resolve();
    expect(changed).not.toHaveBeenCalled();
  });

  it('counts the restyles for everyone subscribed, with one watch however many subscribe, stopped with the last', () => {
    const { page, loadingDone, listeners } = sources();
    const count = restyleCount(page);
    expect(count.snapshot()).toBe(0);
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = count.subscribe(first);
    const stopSecond = count.subscribe(second);
    expect(observers).toHaveLength(1);
    loadingDone();
    expect(count.snapshot()).toBe(1);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    stopFirst();
    observers[0]!.callback();
    expect(count.snapshot()).toBe(2);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    stopSecond();
    expect(observers[0]!.disconnected).toBe(true);
    expect(listeners.size).toBe(0);
    // Watched again for the next to subscribe.
    count.subscribe(first);
    expect(observers).toHaveLength(2);
  });

  it('counts the fonts being ready only when something was read, or is watched, while a font was loading', async () => {
    const { page, ready } = sources();
    const fonts = page.fonts as { status?: FontFaceSetLoadStatus };
    ready();
    // Mounted long after its fonts loaded: measured once, not again for fonts that were ready all along.
    fonts.status = 'loaded';
    const settled = restyleCount(page);
    settled.snapshot();
    settled.subscribe(() => {})();
    await Promise.resolve();
    expect(settled.snapshot()).toBe(0);
    // Read while a font was loading, and subscribed once it had: measured without it, so measured again.
    const late = restyleCount(page);
    fonts.status = 'loading';
    late.snapshot();
    fonts.status = 'loaded';
    late.subscribe(() => {});
    await Promise.resolve();
    expect(late.snapshot()).toBe(1);
  });

  it('counts the fonts being ready when a font started and finished loading between a read and the watch starting', async () => {
    const { page, ready } = sources();
    const fonts = page.fonts as { status?: FontFaceSetLoadStatus; ready: Promise<unknown> };
    ready();
    fonts.status = 'loaded';
    const count = restyleCount(page);
    count.snapshot();
    // A font loads in between: loaded before and after, but the set's ready is a new promise.
    fonts.ready = Promise.resolve();
    count.subscribe(() => {});
    await Promise.resolve();
    expect(count.snapshot()).toBe(1);
  });
});

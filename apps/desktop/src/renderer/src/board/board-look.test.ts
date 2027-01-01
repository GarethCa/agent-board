import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Appearance } from '../../../shared/appearance';
import { followBoardLook } from './board-look';
import { setCharacterStyle } from './characters';
import { setTileDesign } from './tile-design';

const LIGHT: Appearance = { mode: 'light', theme: 'agent-board' };
const DARK: Appearance = { mode: 'dark', theme: 'agent-board' };
/** Lets what main and the daemon answered be heard. */
const answered = () => new Promise((resolve) => setTimeout(resolve));

function source(set = vi.fn<(key: string, value: unknown) => Promise<unknown>>(() => Promise.resolve(null))) {
  let heard: ((appearance: Appearance) => void) | undefined;
  const appearance = {
    // What a reloaded window was first opened in, picked over since: never to be saved.
    initial: DARK,
    get: () => Promise.resolve(LIGHT),
    onChanged: (listener: (appearance: Appearance) => void) => {
      heard = listener;
      return () => (heard = undefined);
    },
  };
  return { set, pick: (next: Appearance) => heard?.(next), from: { appearance, view: { set } } };
}

describe('followBoardLook', () => {
  let stop = () => {};
  beforeEach(() => {
    vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
    const saved = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value), removeItem: (key: string) => saved.delete(key) });
    setTileDesign('shelf');
    setCharacterStyle('lamp');
  });
  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
  });

  it('saves the look main has now as it starts, not the one the window opened in, and again at each change of it', async () => {
    const { set, pick, from } = source();
    stop = followBoardLook(from);
    await answered();
    expect(set.mock.calls).toEqual([['boardLook', { tileDesign: 'shelf', characters: 'lamp', appearance: LIGHT }]]);
    setTileDesign('porthole');
    setCharacterStyle('bean');
    pick(DARK);
    expect(set).toHaveBeenCalledTimes(4);
    expect(set).toHaveBeenLastCalledWith('boardLook', { tileDesign: 'porthole', characters: 'bean', appearance: { mode: 'dark', theme: 'agent-board' } });
  });

  it('saves nothing when a pick is the one already saved, or once stopped', async () => {
    const { set, pick, from } = source();
    stop = followBoardLook(from);
    await answered();
    setTileDesign('shelf');
    pick({ ...LIGHT });
    stop();
    setTileDesign('porthole');
    expect(set).toHaveBeenCalledTimes(1);
  });

  it('saves again at the next change after one that did not reach the daemon', async () => {
    const { set, pick, from } = source(vi.fn<(key: string, value: unknown) => Promise<unknown>>(() => Promise.reject(new Error('gone'))));
    stop = followBoardLook(from);
    await answered();
    pick({ ...LIGHT });
    expect(set).toHaveBeenCalledTimes(2);
  });

  it('keeps a theme picked before main answered, and saves nothing if stopped before it did', async () => {
    const early = source();
    stop = followBoardLook(early.from);
    early.pick(DARK);
    await answered();
    expect(early.set.mock.calls.map(([, look]) => (look as { appearance: Appearance }).appearance)).toEqual([DARK]);
    stop();

    const late = source();
    followBoardLook(late.from)();
    await answered();
    expect(late.set).not.toHaveBeenCalled();
  });
});

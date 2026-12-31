import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VIEW_KEYS } from '../../../shared/view-saver';
import { followFootersMark, pickLevel, setPart } from './board-parts';
import { hiddenPartsFrom, isOwnMix, levelOf, myMixFrom, partsAt, partsShown, PART_GROUPS } from './parts-shown';
import { DEFAULT_VIEW_SETTINGS, restoreViewSettings, viewSettings } from './view-settings';

const dockSet = vi.fn(async () => {});
/** What was saved, by view state key. */
const saved = new Map<string, unknown>();

beforeEach(() => {
  dockSet.mockClear();
  saved.clear();
  vi.stubGlobal('window', { agentBoard: { view: { set: async (key: string, value: unknown) => void saved.set(key, structuredClone(value)) }, dock: { set: dockSet } } });
  restoreViewSettings(DEFAULT_VIEW_SETTINGS);
});

afterEach(() => vi.unstubAllGlobals());

const now = (dock: 'all' | 'pinned' | 'off' = 'all') => partsShown(viewSettings(), dock);

/** Starts again from the defaults and what was saved, as a reload does. */
function reload(): void {
  const read = (['hiddenParts', 'usageOnBoard', 'tethers', 'whiteboardMarks', 'myMix', 'fromLevel'] as const).filter((name) => saved.has(VIEW_KEYS[name]));
  restoreViewSettings(DEFAULT_VIEW_SETTINGS);
  restoreViewSettings(Object.fromEntries(read.map((name) => [name, saved.get(VIEW_KEYS[name])])));
}

describe('the parts of the board', () => {
  it('show as they always have to a new user: all but usage, tethers and marks, which is no level', () => {
    expect(Object.entries(now()).filter(([, on]) => on === false).map(([part]) => part)).toEqual(['usage', 'tethers', 'marks']);
    expect(levelOf(now())).toBeUndefined();
  });

  it('turn off and on one at a time, whichever setting each is kept in', () => {
    for (const { part } of PART_GROUPS.flatMap((group) => group.parts)) {
      if (part === 'dock' || part === 'captain') continue;
      const before = now();
      setPart(part, !before[part]);
      expect(now()).toEqual({ ...before, [part]: !before[part] });
      setPart(part, before[part]);
      expect(now()).toEqual(before);
    }
  });

  it('are each listed once', () => {
    const listed = PART_GROUPS.flatMap((group) => group.parts.map(({ part }) => part));
    expect(listed.toSorted()).toEqual([...Object.keys(now()), 'captain'].toSorted());
  });

  it('read back only names they know', () => {
    expect(hiddenPartsFrom(['minimap', 'captain', 'tools', 'tools'])).toEqual(['tools', 'minimap']);
    expect(hiddenPartsFrom('tools')).toEqual([]);
  });
});

describe('the levels', () => {
  it('put away in Calm all but the zone shortcuts and the dock', () => {
    pickLevel(now(), 'calm');
    expect(Object.entries(now()).filter(([, on]) => on !== false).map(([part]) => part)).toEqual(['zones', 'dock']);
    expect(levelOf(now())).toBe('calm');
  });

  it('keep the mix they replace, through both levels, and go back to it', () => {
    setPart('help', false);
    const mix = now();
    pickLevel(now(), 'calm');
    pickLevel(now(), 'everything');
    expect(levelOf(now())).toBe('everything');
    pickLevel(now(), 'mix');
    expect(now()).toEqual(mix);
  });

  it('leave the Captain as it is, on or off', () => {
    for (const on of [true, false]) {
      setPart('captain', on);
      for (const to of ['calm', 'everything', 'mix'] as const) {
        pickLevel(now(), to);
        expect(viewSettings().captain).toBe(on);
      }
    }
  });

  it('keep the mix when a part is changed at a level, and go back to it from there or from another level', () => {
    setPart('help', false);
    const mix = now();
    pickLevel(now(), 'calm');
    setPart('minimap', true);
    expect(levelOf(now())).toBeUndefined();
    expect(isOwnMix(now(), viewSettings())).toBe(false);
    pickLevel(now(), 'mix');
    expect(now()).toEqual(mix);
    expect(isOwnMix(now(), viewSettings())).toBe(true);

    pickLevel(now(), 'calm');
    setPart('minimap', true);
    pickLevel(now(), 'everything');
    pickLevel(now(), 'mix');
    expect(now()).toEqual(mix);
  });

  it('go back to the starting parts for a new user, without saving them as a mix', () => {
    const start = now();
    pickLevel(now(), 'calm');
    expect(viewSettings().myMix).toBeNull();
    pickLevel(now(), 'mix');
    expect(now()).toEqual(start);
    expect(isOwnMix(now(), viewSettings())).toBe(true);
  });

  it('keep what a new user builds up from a level as their mix, after a reload too', () => {
    pickLevel(now(), 'calm');
    setPart('minimap', true);
    setPart('zoom', true);
    const built = now();
    expect(isOwnMix(now(), viewSettings())).toBe(true);
    reload();
    pickLevel(now(), 'everything');
    reload();
    pickLevel(now(), 'mix');
    expect(now()).toEqual(built);

    // It is a mix they made now, so a part changed at a level leaves it alone.
    pickLevel(now(), 'calm');
    setPart('help', true);
    pickLevel(now(), 'everything');
    pickLevel(now(), 'mix');
    expect(now()).toEqual(built);
  });

  it('keep a mix changed back to the starting parts, once there is one to replace', () => {
    const start = now();
    setPart('help', false);
    pickLevel(now(), 'calm');
    pickLevel(now(), 'mix');
    setPart('help', true);
    pickLevel(now(), 'calm');
    pickLevel(now(), 'mix');
    expect(now()).toEqual(start);
  });

  it('take a mix changed after going back to it as the mix', () => {
    setPart('help', false);
    pickLevel(now(), 'calm');
    pickLevel(now(), 'mix');
    setPart('zoom', false);
    const mix = now();
    pickLevel(now(), 'mix');
    expect(now()).toEqual(mix);
    pickLevel(now(), 'everything');
    pickLevel(now(), 'mix');
    expect(now()).toEqual(mix);
  });

  it('leave a dock that is on as it is, bring one that is off back, and take it off again with the mix', () => {
    pickLevel(now('pinned'), 'calm');
    expect(dockSet).not.toHaveBeenCalled();
    restoreViewSettings(DEFAULT_VIEW_SETTINGS);
    pickLevel(now('off'), 'calm');
    expect(dockSet).toHaveBeenLastCalledWith('all');
    pickLevel(now('all'), 'mix');
    expect(dockSet).toHaveBeenLastCalledWith('off');
  });

  it('read a saved mix back whole or not at all', () => {
    const mix = partsAt('calm', 'pinned');
    expect(myMixFrom({ ...mix, extra: 1 })).toEqual(mix);
    expect(myMixFrom({ ...mix, help: undefined })).toBeNull();
    expect(myMixFrom({ ...mix, dock: 'left' })).toBeNull();
    expect(myMixFrom(null)).toBeNull();
  });
});

it('marks the page while tile footers are off', () => {
  const toggleAttribute = vi.fn();
  const stop = followFootersMark({ toggleAttribute });
  expect(toggleAttribute).toHaveBeenLastCalledWith('data-no-footers', false);
  setPart('footers', false);
  expect(toggleAttribute).toHaveBeenLastCalledWith('data-no-footers', true);
  stop();
});

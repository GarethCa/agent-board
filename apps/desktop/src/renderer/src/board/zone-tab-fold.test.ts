import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chipsToFold, foldedNext, restOfTab, toolsRoom, watchTab } from './zone-tab-fold';

const chips = [
  { key: 'tidy', width: 30 },
  { key: 'tracker', width: 60 },
  { key: 'shell', width: 50 },
];

describe('restOfTab', () => {
  // A name and New agent 100 wide with their gap, two tools of 50 and 60, and ⋯ of 20, with 7 between.
  it('is the same with the tools shown and at rest, so no chip folds or unfolds on hover', () => {
    const [atRest, shown] = [100, 100 + 57 + 67 + 27];
    expect(restOfTab({ tab: atRest, shown: 0, cut: 0, unseen: [20], gap: 7 })).toBe(127);
    expect(restOfTab({ tab: shown, shown: 57 + 67, cut: 0, unseen: [], gap: 7 })).toBe(127);
  });

  it('keeps room for ⋯ as the zone narrows: every chip folds before it would not fit', () => {
    // Without ⋯ the tab and `shell` take 154, but with it 178: `shell` folds at 177 to leave ⋯ its place.
    const rest = restOfTab({ tab: 100, shown: 0, cut: 0, unseen: [20], gap: 4 });
    expect(chipsToFold(178, rest, chips, 4)).toEqual(new Set(['tidy', 'tracker']));
    expect(chipsToFold(177, rest, chips, 4)).toEqual(new Set(['tidy', 'tracker', 'shell']));
  });

  it("counts a name cut short at its full width", () => {
    expect(restOfTab({ tab: 100, shown: 0, cut: 30, unseen: [], gap: 7 })).toBe(130);
  });
});

describe('toolsRoom', () => {
  it('is what showing the tools adds to the tab: each and the gap before it', () => {
    expect(toolsRoom([50.5, 60], 7)).toBe(124.5);
    expect(toolsRoom([], 7)).toBe(0);
  });
});

describe('chipsToFold', () => {
  it('folds nothing when everything fits', () => {
    // 100 + (30 + 4) + (60 + 4) + (50 + 4) = 252.
    expect(chipsToFold(252, 100, chips, 4)).toEqual(new Set());
  });

  it('folds the least needed chips first, only as many as it takes', () => {
    expect(chipsToFold(251, 100, chips, 4)).toEqual(new Set(['tidy']));
    expect(chipsToFold(218, 100, chips, 4)).toEqual(new Set(['tidy']));
    expect(chipsToFold(217, 100, chips, 4)).toEqual(new Set(['tidy', 'tracker']));
  });

  it('folds every chip when even then it does not fit, leaving the name to give way', () => {
    expect(chipsToFold(120, 100, chips, 4)).toEqual(new Set(['tidy', 'tracker', 'shell']));
    expect(chipsToFold(10, 100, chips, 4)).toEqual(new Set(['tidy', 'tracker', 'shell']));
  });

  it('folds nothing with no chips to fold', () => {
    expect(chipsToFold(10, 100, [], 4)).toEqual(new Set());
  });
});

describe('foldedNext', () => {
  it('folds as chipsToFold does when more has to fold', () => {
    expect(foldedNext(new Set(), 251, 100, chips, 4)).toEqual(new Set(['tidy']));
    expect(foldedNext(new Set(['tidy']), 217, 100, chips, 4)).toEqual(new Set(['tidy', 'tracker']));
  });

  it('leaves a tab that fits to the pixel as it is, whichever way it stands, instead of folding and unfolding a chip for ever', () => {
    // Everything on the tab takes 252 of 251: `tidy` folds. Measured again with it folded, the rest reads a pixel less.
    const folded = foldedNext(new Set(), 251, 100, chips, 4);
    expect(folded).toEqual(new Set(['tidy']));
    expect(foldedNext(folded, 251, 99, chips, 4)).toEqual(folded);
  });

  it('unfolds a chip once there is room to spare for it', () => {
    expect(foldedNext(new Set(['tidy']), 255, 100, chips, 4)).toEqual(new Set());
  });

  it('unfolds only as far as the room to spare goes', () => {
    // With `tidy` still folded the tab takes 218: `tracker` unfolds at 221, not at 220.
    expect(foldedNext(new Set(['tidy', 'tracker']), 221, 100, chips, 4)).toEqual(new Set(['tidy']));
    expect(foldedNext(new Set(['tidy', 'tracker']), 220, 100, chips, 4)).toEqual(new Set(['tidy', 'tracker']));
  });

  it('folds the chips that fold first by the order now, not the ones folded before it changed', () => {
    const raised = [chips[1]!, chips[2]!, chips[0]!];
    // `tidy` is folded, but by this order `tracker` goes first; they fit only with one folded, the same one whichever way it is held.
    expect(foldedNext(new Set(['tidy']), 217, 100, raised, 4)).toEqual(new Set(['tracker']));
  });

  it('drops a chip that is no longer on the tab', () => {
    // Everything fits at 252 but with no room to spare, which would keep one chip folded: it is not `gone`, which is not on the tab.
    expect(foldedNext(new Set(['gone']), 252, 100, chips, 4)).toEqual(new Set());
  });

  it('holds the tab that looped in the app: room 545, six chips, the rest reading 162 then 161', () => {
    const real = [['priority', 51], ['tidy', 54], ['tracker', 63], ['bind', 61], ['shell', 54], ['agent', 59]].map(([key, width]) => ({ key: key as string, width: width as number }));
    const folded = foldedNext(new Set(), 545, 162, real, 7);
    expect(folded).toEqual(new Set(['priority']));
    expect(foldedNext(folded, 545, 161, real, 7)).toEqual(folded);
  });
});

describe('watchTab', () => {
  type Seen = { callback: () => void; observed: unknown[][]; stopped: boolean };
  let sizes: Seen[];
  let contents: Seen[];

  beforeEach(() => {
    const standIn = (seen: Seen[]) =>
      class {
        entry: Seen;
        constructor(callback: () => void) {
          this.entry = { callback, observed: [], stopped: false };
          seen.push(this.entry);
        }
        observe(...target: unknown[]) {
          this.entry.observed.push(target);
        }
        disconnect() {
          this.entry.stopped = true;
        }
      };
    vi.stubGlobal('ResizeObserver', standIn((sizes = [])));
    vi.stubGlobal('MutationObserver', standIn((contents = [])));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const strip = { name: 'strip' } as unknown as Element;
  const tab = { name: 'tab' } as unknown as Element;

  it('hears a to-do badge come, go or count on, and the name become a field, at any depth on the tab', () => {
    const changed = vi.fn();
    watchTab(strip, tab, changed);
    expect(contents.flatMap((one) => one.observed)).toEqual([[tab, { childList: true, characterData: true, subtree: true }]]);
    contents[0]!.callback();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("hears the strip's size, and never the tab's own, which changes on every hover", () => {
    const changed = vi.fn();
    watchTab(strip, tab, changed);
    expect(sizes.flatMap((one) => one.observed)).toEqual([[strip]]);
    sizes[0]!.callback();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('stops both', () => {
    watchTab(strip, tab, () => {})();
    expect([...sizes, ...contents].map((one) => one.stopped)).toEqual([true, true]);
  });
});

describe('a tab whose tools just fit', () => {
  it('folds a chip when a to-do badge comes onto it, and shows it again once the badge goes', () => {
    const room = 252 + 3;
    expect(foldedNext(new Set(), room, 100, chips, 4)).toEqual(new Set());
    const withBadge = foldedNext(new Set(), room, 100 + 35, chips, 4);
    expect(withBadge.size).toBeGreaterThan(0);
    expect(foldedNext(withBadge, room, 100, chips, 4)).toEqual(new Set());
  });
});

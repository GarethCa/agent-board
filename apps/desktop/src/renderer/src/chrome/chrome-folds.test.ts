import { afterEach, describe, expect, it, vi } from 'vitest';
import { chromeFolds, fold, islandsWidth, onOwnRow, pickFolds, rowShift, toolbarShift, watchZone, type OwnRow, type TopRow } from './chrome-folds';

describe('the top row’s folds', () => {
  it('folds nothing in a wide window, then each step below its width', () => {
    expect(chromeFolds(1280)).toBe('');
    expect(chromeFolds(1240)).toBe('');
    expect(chromeFolds(1239)).toBe('1240');
    expect(chromeFolds(1099)).toBe('1240 1100');
    expect(chromeFolds(959)).toBe('1240 1100 960');
  });

  it('takes the islands’ width as the window’s, less the room the Captain’s pane takes beside the board', () => {
    expect(islandsWidth(1280, 1280, 1280)).toBe(1280);
    expect(islandsWidth(1280, 1280, 920)).toBe(920);
    expect(chromeFolds(islandsWidth(1280, 1280, 920))).toBe('1240 1100 960');
  });

  it('never counts a flow wider than the board as room', () => {
    expect(islandsWidth(1280, 1280, 1300)).toBe(1280);
  });

  it('keeps the toolbar in the board’s middle where it clears both islands', () => {
    expect(toolbarShift({ leftEnd: 300, rightStart: 1000, toolbar: 300, centre: 640 })).toBe(0);
  });

  it('moves the toolbar the least way that clears an island, keeping a gap either side', () => {
    // The board's middle puts the toolbar over the left island, so it moves right; over the right one, it moves left.
    expect(toolbarShift({ leftEnd: 300, rightStart: 720, toolbar: 390, centre: 460 })).toBe(300 + 8 - (460 - 195));
    expect(toolbarShift({ leftEnd: 100, rightStart: 600, toolbar: 300, centre: 500 })).toBe(600 - 8 - 300 - (500 - 150));
  });

  it('says the toolbar doesn’t fit where the islands leave it too little room, so the row folds further', () => {
    expect(toolbarShift({ leftEnd: 352, rightStart: 655, toolbar: 393, centre: 460 })).toBeUndefined();
    expect(toolbarShift({ leftEnd: 252, rightStart: 655, toolbar: 387, centre: 460 })).toBe(252 + 8 - (460 - 193.5));
  });

  it('keeps a wider least gap where it is asked to, as Classic asks for its islands’ inset', () => {
    // Fits with 8 px either side, but not with 14: Classic folds its drawing tools instead of letting the islands meet.
    expect(toolbarShift({ leftEnd: 261, rightStart: 806, toolbar: 529, centre: 550 })).toBe(261 + 8 - (550 - 264.5));
    expect(toolbarShift({ leftEnd: 261, rightStart: 806, toolbar: 529, centre: 550 }, 14)).toBeUndefined();
    expect(toolbarShift({ leftEnd: 261, rightStart: 806, toolbar: 435, centre: 550 }, 14)).toBe(0);
  });

  it('centres a toolbar on its own row under the islands, kept inside the board with the gap either side', () => {
    expect(rowShift({ toolbar: 300, centre: 320, start: 0, end: 640 }, 14)).toBe(0);
    // The Captain's pane narrows the board from the right: its middle moves, and the toolbar with it.
    expect(rowShift({ toolbar: 300, centre: 300, start: 0, end: 600 }, 14)).toBe(0);
    // Off-centre where the middle would put it past an edge.
    expect(rowShift({ toolbar: 600, centre: 200, start: 0, end: 640 }, 14)).toBe(14 - (200 - 300));
    expect(rowShift({ toolbar: 500, centre: 560, start: 100, end: 800 }, 14)).toBe(800 - 14 - 500 - (560 - 250));
    // Wider than the board less its gaps: from its start.
    expect(rowShift({ toolbar: 700, centre: 320, start: 0, end: 640 }, 14)).toBe(14 - (320 - 350));
  });
});

describe('which folds the top row takes', () => {
  /** What each fold saves, in px, from the left island, the toolbar or the right island. */
  const SAVES: Record<string, { left?: number; toolbar?: number; right?: number }> = {
    repo: { left: 50 },
    hint: { left: 10 },
    mark: { left: 20 },
    name: { left: 30 },
    title: { left: 40 },
    caret: { left: 10 },
    find: { left: 40 },
    'needs-word': { right: 90 },
    draw: { toolbar: 120 },
    'draw-word': { toolbar: 40 },
    words: { toolbar: 100 },
  };
  /** A 640 px board whose islands and toolbar, `widths` wide unfolded, narrow by what each fold in `folds` saves. */
  const measuring = (widths: { left: number; toolbar: number; right: number }) => (folds: string): TopRow & OwnRow => {
    const saved = (part: 'left' | 'toolbar' | 'right') => folds.split(' ').reduce((sum, token) => sum + (SAVES[token]?.[part] ?? 0), 0);
    return { leftEnd: widths.left - saved('left'), rightStart: 640 - widths.right + saved('right'), toolbar: widths.toolbar - saved('toolbar'), centre: 320, start: 0, end: 640 };
  };

  it('takes no fit fold where the toolbar fits between the islands', () => {
    expect(pickFolds('1240', measuring({ left: 100, toolbar: 300, right: 100 }), 14)).toEqual({ folds: '1240', shift: 0 });
  });

  it('takes as few fit folds as let the toolbar fit', () => {
    const picked = pickFolds('', measuring({ left: 320, toolbar: 330, right: 160 }), 14);
    expect(picked).toEqual({ folds: 'repo hint mark name title caret draw', shift: 0 });
  });

  it("moves the toolbar off the board's middle before the island gives anything up", () => {
    // Centred, the 260 px toolbar starts at 190, so the left island keeps its 14 px gap ending at 176; past that the
    // toolbar moves right, as far as its 14 px gap from the right island allows (it may start at 206).
    expect(pickFolds('', measuring({ left: 176, toolbar: 260, right: 160 }), 14)).toEqual({ folds: '', shift: 0 });
    expect(pickFolds('', measuring({ left: 192, toolbar: 260, right: 160 }), 14)).toEqual({ folds: '', shift: 16 });
  });

  it("gives up the repo chip first, then Find's hint, then the app's mark", () => {
    expect(pickFolds('', measuring({ left: 230, toolbar: 260, right: 160 }), 14)).toEqual({ folds: 'repo', shift: 4 });
    expect(pickFolds('', measuring({ left: 246, toolbar: 260, right: 160 }), 14)).toEqual({ folds: 'repo hint', shift: 10 });
    expect(pickFolds('', measuring({ left: 270, toolbar: 260, right: 160 }), 14)).toEqual({ folds: 'repo hint mark', shift: 14 });
  });

  it('cuts a long board name short before it folds the board to its dot', () => {
    expect(pickFolds('', measuring({ left: 290, toolbar: 260, right: 160 }), 14).folds).toBe('repo hint mark name');
    expect(pickFolds('', measuring({ left: 330, toolbar: 260, right: 160 }), 14).folds).toBe('repo hint mark name title');
  });

  it('keeps the caret beside the dot until the drawing tools are the next to go', () => {
    expect(pickFolds('', measuring({ left: 350, toolbar: 260, right: 160 }), 14).folds).toBe('repo hint mark name title caret');
    expect(pickFolds('', measuring({ left: 360, toolbar: 260, right: 160 }), 14).folds).toBe('repo hint mark name title caret draw');
  });

  it('keeps the toolbar where the right island at its widest puts it, so it stays put as something comes to need you', () => {
    // Centred, the toolbar would clear the right island as it is (it starts at 480), but not at its widest (450): it
    // moves 14 px left whatever the pill shows, with nothing needing you or with the pill's count narrower still.
    const widest = measuring({ left: 150, toolbar: 260, right: 190 });
    expect(pickFolds('', measuring({ left: 150, toolbar: 260, right: 160 }), 14, widest)).toEqual({ folds: '', shift: -14 });
    expect(pickFolds('', measuring({ left: 150, toolbar: 260, right: 120 }), 14, widest)).toEqual({ folds: '', shift: -14 });
  });

  it('folds no further for the right island at its widest: the toolbar moves with the island instead', () => {
    // At its widest the right island would take the hint; as it is, the toolbar fits beside the whole left island.
    const widest = measuring({ left: 186, toolbar: 260, right: 200 });
    expect(pickFolds('', measuring({ left: 186, toolbar: 260, right: 160 }), 14, widest)).toEqual({ folds: '', shift: 10 });
  });

  it('keeps the caret at 1100 px in Classic, where the right island at its widest would fold it and the drawing tools', () => {
    // As measured at 1100 px with nothing needing you: the left island ends at 369 unfolded, at 313 once the mark and
    // hint have gone, at 238 without the name and at 224 without the caret; the toolbar is 525 px (451 folded into
    // Draw); the right island starts at 807 as it is, and at about 760 at its widest.
    const ENDS: [string, number][] = [['caret', 224], ['title', 238], ['mark', 313], ['hint', 345], ['repo', 369]];
    const at1100 = (rightStart: number) => (folds: string): TopRow & OwnRow => {
      const tokens = folds.split(' ');
      const leftEnd = ENDS.find(([fold]) => tokens.includes(fold))?.[1] ?? 369;
      const toolbar = tokens.includes('draw') ? 451 : 525;
      return { leftEnd, rightStart, toolbar, centre: 550, start: 0, end: 1100 };
    };
    // Measured with the right island at its widest, as before, the caret went with room to spare: the bare dot.
    expect(pickFolds('1240', at1100(760), 14).folds).toBe('1240 repo hint mark name title caret draw');
    // As it is, the toolbar keeps its tools and moves left of the middle, clear of the right island; "(M) ▾" stays.
    expect(pickFolds('1240', at1100(807), 14, at1100(760))).toEqual({ folds: '1240 repo hint mark name title', shift: 807 - 14 - 525 - (550 - 262.5) });
  });

  it('puts the toolbar on its own row where no fold lets it fit between the islands, unfolding what its row has room for', () => {
    // As at 640 px with the traffic lights pushing the board menu in: every fold leaves the toolbar too little room. On
    // its own row the repo chip, the hint and the mark still go, as the islands would meet without them, but the
    // toolbar keeps its tools.
    const picked = pickFolds('1240 1100 960', measuring({ left: 400, toolbar: 560, right: 300 }), 14);
    expect(picked).toEqual({ folds: '1240 1100 960 repo hint mark row', shift: 0 });
  });

  it('on its own row, folds the islands only as far as keeps them clear of each other, and the toolbar as far as the board needs', () => {
    const picked = pickFolds('', measuring({ left: 500, toolbar: 700, right: 300 }), 14);
    // The menu's own folds leave the islands 330 and 340, closer than 14; Find's clears them. 700 is wider than the
    // board less its gaps (612), and Draw's fold brings it to 580.
    expect(picked.folds).toBe('repo hint mark name title caret find draw row');
    expect(picked.shift).toBe(0);
  });

  it('folds by width alone where the row has no islands to measure', () => {
    expect(pickFolds('1240', () => undefined, 14)).toEqual({ folds: '1240', shift: 0 });
  });

  it('says which folds put the toolbar on its own row', () => {
    expect(onOwnRow('1240 title row')).toBe(true);
    expect(onOwnRow('1240 title draw')).toBe(false);
  });
});

describe('the top row and the traffic lights’ safe zone', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('measures the board as it is, then with the right island at its widest, and moves the toolbar as the widest row asks', () => {
    // A board 1280 px wide: the right island starts at 1120 as it is and at 1090 at its widest (the pill's
    // widest words), where the 900 px toolbar, centred, would come within 8 px of it, the islands having no inset.
    vi.stubGlobal('window', { innerWidth: 1280 });
    vi.stubGlobal('document', { documentElement: {} });
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
    const style = new Map<string, string>();
    const seen: string[] = [];
    const board = {
      dataset: {} as DOMStringMap,
      clientWidth: 1280,
      getBoundingClientRect: () => ({ left: 0 }),
      style: { setProperty: (name: string, value: string) => style.set(name, value), removeProperty: (name: string) => style.delete(name) },
      querySelector: (selector: string) => islands[selector] ?? null,
    };
    const islands: Record<string, unknown> = {
      '.island-top-left': { getBoundingClientRect: () => ({ right: 150 }) },
      '.create-toolbar': { offsetWidth: 900 },
      '.island-top-right': {
        getBoundingClientRect: () => {
          seen.push(board.dataset.folds ?? '');
          return { left: board.dataset.folds?.split(' ').includes('widest') === true ? 1090 : 1120 };
        },
      },
    };
    fold(board as unknown as HTMLElement, null);
    expect(seen).toEqual(['', 'widest']);
    expect(board.dataset.folds).toBe('');
    expect(style.get('--toolbar-shift')).toBe('-8px');
  });

  it('folds again when the zone changes, as leaving full screen brings the lights back with nothing resized, and not for other style changes', () => {
    const properties = new Map<string, string>([['--traffic-lights-right', '0px']]);
    const root = { style: { getPropertyValue: (name: string) => properties.get(name) ?? '' } };
    let changed = () => {};
    const observed: unknown[] = [];
    vi.stubGlobal('document', { documentElement: root });
    vi.stubGlobal(
      'MutationObserver',
      class {
        constructor(callback: () => void) {
          changed = callback;
        }
        observe(target: unknown, options: unknown) {
          observed.push(target, options);
        }
        disconnect() {}
      },
    );
    const onChange = vi.fn();
    watchZone(onChange);
    expect(observed).toEqual([root, { attributes: true, attributeFilter: ['style'] }]);

    properties.set('--accent', 'red');
    changed();
    expect(onChange).not.toHaveBeenCalled();
    properties.set('--traffic-lights-right', '78px');
    changed();
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

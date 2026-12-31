import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followFootersMark, hidePart, setPart } from './board-parts';
import { awayKeyReaches, controlsAway, followControlsAway, setControlsAway } from './controls-away';
import { partsShown } from './parts-shown';
import { DEFAULT_VIEW_SETTINGS, restoreViewSettings, viewSettings } from './view-settings';

const viewSet = vi.fn(async () => {});
const dockSet = vi.fn(async () => {});

beforeEach(() => {
  vi.stubGlobal('window', { agentBoard: { view: { set: viewSet }, dock: { set: dockSet } } });
  restoreViewSettings(DEFAULT_VIEW_SETTINGS);
  viewSet.mockClear();
  dockSet.mockClear();
});

afterEach(() => {
  setControlsAway(false);
  vi.unstubAllGlobals();
});

const page = () => {
  const marks = new Set<string>();
  return { marks, toggleAttribute: (name: string, on: boolean) => (on ? marks.add(name) : marks.delete(name)) };
};

describe('what Hidden takes', () => {
  const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

  it('is what carries the mark, wherever it sits', () => {
    const css = readFileSync(new URL('../chrome/chrome.css', import.meta.url), 'utf8');
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/:root\[data-controls-away\][^{]*/g);
    expect(rules?.map((rule) => rule.trim())).toEqual([":root[data-controls-away] .board-control:not([data-testid='agent-popup'] *)"]);
  });

  it.each([
    'chrome/BoardMenu.tsx',
    'chrome/CreateToolbar.tsx',
    'chrome/ZoneJump.tsx',
    'chrome/ZoomControls.tsx',
    'chrome/PausedBar.tsx',
    'windows/SessionWindows.tsx',
    'flowboard/FlowToolbar.tsx',
    'flowboard/FlowBoard.tsx',
  ])('has the controls of %s', (file) => {
    expect(read(file)).toContain('board-control');
  });

  it.each(['chrome/NeedsYou.tsx', 'onboarding/SampleBoard.tsx', 'crews/PrefabBoard.tsx', 'board/HuddleBoard.tsx'])('leaves the bar of %s', (file) => {
    expect(read(file)).not.toContain('board-control');
  });
});

describe('the controls away', () => {
  it('mark the page, and save nothing', () => {
    const root = page();
    const stop = followControlsAway(root);
    expect(root.marks.size).toBe(0);
    setControlsAway(true);
    expect(controlsAway()).toBe(true);
    expect([...root.marks]).toEqual(['data-controls-away']);
    setControlsAway(false);
    expect(root.marks.size).toBe(0);
    stop();
    expect(viewSet).not.toHaveBeenCalled();
    expect(dockSet).not.toHaveBeenCalled();
    expect(viewSettings()).toEqual(DEFAULT_VIEW_SETTINGS);
  });

  it('take tile footers with them, and leave them as they were switched', () => {
    const root = page();
    const stop = followFootersMark(root);
    setControlsAway(true);
    expect(root.marks.has('data-no-footers')).toBe(true);
    setControlsAway(false);
    expect(root.marks.has('data-no-footers')).toBe(false);
    setPart('footers', false);
    setControlsAway(true);
    setControlsAway(false);
    expect(root.marks.has('data-no-footers')).toBe(true);
    stop();
  });
});

describe('⌘.', () => {
  const focusIn = (...within: string[]) => ({ closest: (selectors: string) => (selectors.split(',').some((one) => within.includes(one.trim())) ? ({} as Element) : null) });

  it('works from the board, a session and the island’s own popovers, and leaves other dialogs and menus their keys', () => {
    expect(awayKeyReaches(null)).toBe(true);
    expect(awayKeyReaches(focusIn('[role="dialog"]', '[data-testid="session-window"]'))).toBe(true);
    expect(awayKeyReaches(focusIn('[role="dialog"]', '.view-popover'))).toBe(true);
    expect(awayKeyReaches(focusIn('[role="dialog"]', '.needs-you-popover'))).toBe(true);
    expect(awayKeyReaches(focusIn('[role="dialog"]', '.elsewhere-popover'))).toBe(true);
    expect(awayKeyReaches(focusIn('[role="dialog"]'))).toBe(false);
    expect(awayKeyReaches(focusIn('[role="menu"]'))).toBe(false);
  });
});

describe('hiding one part', () => {
  it('gives back an undo', () => {
    const undo = hidePart('minimap', 'all');
    expect(partsShown(viewSettings(), 'all').minimap).toBe(false);
    undo();
    expect(partsShown(viewSettings(), 'all').minimap).toBe(true);
  });

  it('puts the dock back to what it held', () => {
    const undo = hidePart('dock', 'pinned');
    expect(dockSet).toHaveBeenLastCalledWith('off');
    undo();
    expect(dockSet).toHaveBeenLastCalledWith('pinned');
  });
});

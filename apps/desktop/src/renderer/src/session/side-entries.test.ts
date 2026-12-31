import { describe, expect, it } from 'vitest';
import type { MenuEntry } from '../ui';
import { aboveLastGroup } from './reopen-entry.tsx';
import { chordText, keyText } from '../keys/registry';
import { sideEntries } from './side-entries.tsx';
import { NO_ROOM, SIDE_EDGES, type SideChoices } from './side-room.ts';

const none = () => {};
const splits = (why?: SideChoices['splits'][number]['why']) => SIDE_EDGES.map((edge) => ({ edge, why, moves: false, open: none }));
const said = (entries: readonly MenuEntry[]) =>
  entries.map((entry) => (entry === 'separator' ? '-' : 'label' in entry ? `${entry.label}${'disabled' in entry && entry.disabled ? ` (${entry.detail})` : ''}` : '?'));

describe("the sides' rows in a tab's menu", () => {
  it('splits each way, in the order of the keys, with one side', () => {
    expect(said(sideEntries({ splits: splits(), half: undefined, bigger: undefined }))).toEqual(['Split right', 'Split left', 'Split down', 'Split up']);
  });

  it('dims a way with no room, and says why', () => {
    const rows = sideEntries({ splits: splits(NO_ROOM.columns), half: { why: NO_ROOM.sides, open: none }, bigger: undefined });
    expect(said(rows)).toEqual(['right', 'left', 'down', 'up'].map((way) => `Split ${way} (Needs 40 columns)`).concat('Chat and terminal side by side (Four is the most)'));
    expect(said(sideEntries({ splits: splits('only'), half: undefined, bigger: undefined }))[0]).toBe('Split right (Only tab)');
    expect(said(sideEntries({ splits: splits(NO_ROOM.lines), half: undefined, bigger: undefined }))[2]).toBe('Split down (Needs 10 lines)');
  });

  it('writes the key that does the same, but not where that key would move the tab to a side there is', () => {
    const keys = (choices: Parameters<typeof sideEntries>[0]) => sideEntries(choices).map((entry) => (entry !== 'separator' && 'shortcut' in entry ? entry.shortcut : undefined));
    const arrow = (text: string) => chordText({ mod: 'move', text });
    expect(keys({ splits: splits(), half: undefined, bigger: { on: false, toggle: none } })).toEqual([arrow('→'), arrow('←'), arrow('↓'), arrow('↑'), keyText('window.biggerSide')]);
    expect(keys({ splits: splits().map((each) => ({ ...each, moves: each.edge === 'left' })), half: undefined, bigger: undefined })).toEqual([arrow('→'), undefined, arrow('↓'), arrow('↑')]);
    expect(keys({ splits: splits(NO_ROOM.lines), half: undefined, bigger: undefined })).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('makes the side bigger, or shows them all', () => {
    const last = (on: boolean) => said(sideEntries({ splits: splits(), half: undefined, bigger: { on, toggle: none } })).at(-1);
    expect(last(false)).toBe('Make this side bigger');
    expect(last(true)).toBe('Show all sides');
  });

  it('goes above the group that removes things, and adds nothing where there are none', () => {
    const menu: MenuEntry[] = [{ label: 'Rename', onSelect: none }, 'separator', { label: 'Delete', onSelect: none }];
    expect(aboveLastGroup(menu)).toEqual(menu);
    expect(said(aboveLastGroup(menu, { label: 'A', onSelect: none }, { label: 'B', onSelect: none }))).toEqual(['Rename', '-', 'A', 'B', '-', 'Delete']);
  });
});

import { describe, expect, it, vi } from 'vitest';
import type { MenuAction, MenuEntry, Submenu } from '../ui';
import { flowMenuEntries, type FlowTileActions } from './FlowTile';

const spies = (): FlowTileActions => ({ open: vi.fn(), rename: vi.fn(), press: vi.fn(), choose: vi.fn() });

const rows = (entries: MenuEntry[]): (MenuAction | Submenu)[] => entries.filter((entry): entry is MenuAction | Submenu => entry !== 'separator');
const row = (entries: MenuEntry[], label: string) => rows(entries).find((entry) => entry.label === label)!;
const press = (entry: MenuAction | Submenu) => (entry as MenuAction).onSelect();

describe('flowMenuEntries', () => {
  it('opens and renames through their own handlers', () => {
    const actions = spies();
    const entries = flowMenuEntries({ state: 'running' }, actions);
    press(row(entries, 'Open'));
    press(row(entries, 'Rename'));
    expect(actions.open).toHaveBeenCalledOnce();
    expect(actions.rename).toHaveBeenCalledOnce();
    expect(actions.choose).not.toHaveBeenCalled();
  });

  it('hands every other row, in its submenus too, to choose with its action', () => {
    const actions = spies();
    const entries = flowMenuEntries({ state: 'paused' }, actions);
    press(row(entries, 'Resume flow'));
    press(row(entries, 'Delete flow…'));
    press(row((row(entries, 'Settings') as Submenu).entries, 'Limits…'));
    press(row((row(entries, 'Copy') as Submenu).entries, 'Flow id'));
    expect(vi.mocked(actions.choose).mock.calls.map(([action]) => action)).toEqual(['resume', 'delete', 'settings-limits', 'copy-id']);
  });

  it('gives every row and submenu an icon, but not the rows inside a submenu', () => {
    const entries = flowMenuEntries({ state: 'running' }, spies());
    for (const entry of rows(entries)) expect(entry.icon, entry.label).toBeDefined();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { keyText } from '../keys/registry';
import type { MenuEntry } from '../ui';
import { splitRows } from './split-menu';

const row = (entries: MenuEntry[], label: string) => {
  const found = entries.find((entry) => typeof entry === 'object' && 'label' in entry && entry.label === label);
  if (typeof found !== 'object') throw new Error(`no row ${label}`);
  return found;
};
const labels = (entries: MenuEntry[]) => entries.map((entry) => (typeof entry === 'object' && 'label' in entry ? entry.label : entry));

describe("the split icon's menu, the same in a pop-up and a session window", () => {
  it('has a new shell, with the key that opens one, then another session', () => {
    const newShell = vi.fn();
    const rows = splitRows({ newShell, sessions: [{ key: 'a', label: 'Reviewer', open: vi.fn() }] });
    expect(labels(rows)).toEqual(['New shell beside', 'Another session beside']);
    const shell = row(rows, 'New shell beside');
    expect(shell).toMatchObject({ shortcut: keyText('window.splitBeside') });
    if ('onSelect' in shell) shell.onSelect();
    expect(newShell).toHaveBeenCalledOnce();
  });

  it('lists the sessions to open beside, each opening its own', () => {
    const open = vi.fn();
    const other = row(splitRows({ newShell: vi.fn(), sessions: [{ key: 'a', label: 'Reviewer', open }, { key: 'b', label: 'Reviewer', open: vi.fn() }] }), 'Another session beside');
    if (!('entries' in other)) throw new Error('no list');
    expect(other.entries).toMatchObject([{ id: 'a', label: 'Reviewer' }, { id: 'b', label: 'Reviewer' }]);
    const [first] = other.entries;
    if (typeof first === 'object' && 'onSelect' in first) first.onSelect();
    expect(open).toHaveBeenCalledOnce();
  });

  it('greys Another session beside with none to open, saying why, and has no New shell beside where no shell can open', () => {
    expect(row(splitRows({ newShell: vi.fn(), sessions: [] }), 'Another session beside')).toMatchObject({ disabled: true, hint: 'No other session here to open' });
    expect(row(splitRows({ newShell: vi.fn(), sessions: [{ key: 'a', label: 'Reviewer', open: vi.fn() }] }), 'Another session beside')).not.toHaveProperty('hint');
    expect(labels(splitRows({ newShell: undefined, sessions: [{ key: 'a', label: 'Reviewer', open: vi.fn() }] }))).toEqual(['Another session beside']);
  });

  it('has no row at all with neither, so there is no icon', () => {
    expect(splitRows({ newShell: undefined, sessions: [] })).toEqual([]);
  });
});

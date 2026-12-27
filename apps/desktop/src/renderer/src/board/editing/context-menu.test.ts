import { SquareDashed, SquareDashedMousePointer } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import type { MenuEntry } from '../../ui';
import { boardEntries, type ContextActions } from './context-menu';

/** Every action a spy, so a row pressed says which it called. */
const spies = () => {
  const calls: string[] = [];
  const actions = new Proxy({ grid: false } as unknown as ContextActions, {
    get: (target, key: string) => (key === 'grid' ? target.grid : vi.fn(() => calls.push(key))),
  });
  return { actions, calls };
};

const labelOf = (entry: MenuEntry): string => (entry === 'separator' ? '—' : 'label' in entry ? (entry.label as string) : '?');

const rowOf = (entries: MenuEntry[], label: string) => {
  const row = entries.find((entry) => labelOf(entry) === label);
  if (row === undefined || row === 'separator') throw new Error(`no row ${label}`);
  return row;
};

const press = (entries: MenuEntry[], label: string) => {
  const row = rowOf(entries, label);
  if (!('onSelect' in row)) throw new Error(`${label} does nothing`);
  row.onSelect();
};

const under = (entries: MenuEntry[], label: string): MenuEntry[] => {
  const row = rowOf(entries, label);
  if (!('entries' in row)) throw new Error(`${label} opens nothing`);
  return row.entries;
};

describe('the menu on empty board', () => {
  it('leads with what a board is made of, then More, paste and select, and the tidying', () => {
    expect(boardEntries(spies().actions).map(labelOf)).toEqual([
      'New agent',
      'New shell',
      'New note',
      'New zone',
      'More',
      '—',
      'Paste',
      'Select all',
      '—',
      'Snap to the grid',
      'Tidy loose tiles',
      'Tidy the board',
    ]);
  });

  it('keeps the rest of what can be made under More, each called New', () => {
    expect(under(boardEntries(spies().actions), 'More').map(labelOf)).toEqual(['New steps', 'New clock', 'New queue', 'New to-do list', 'New whiteboard', 'New crew']);
  });

  it('gives a zone and selecting the icons the toolbar gives Zone and Box select', () => {
    const entries = boardEntries(spies().actions);
    expect(rowOf(entries, 'New zone')).toMatchObject({ icon: { type: SquareDashedMousePointer } });
    expect(rowOf(entries, 'Select all')).toMatchObject({ icon: { type: SquareDashed } });
  });

  it('makes what each row says', () => {
    const { actions, calls } = spies();
    const entries = boardEntries(actions);
    for (const label of ['New agent', 'New shell', 'New note', 'New zone', 'Paste', 'Select all']) press(entries, label);
    for (const label of ['New steps', 'New clock', 'New queue', 'New to-do list', 'New whiteboard']) press(under(entries, 'More'), label);
    expect(calls).toEqual(['addAgent', 'addShell', 'addNote', 'addZone', 'pasteHere', 'selectAll', 'addSteps', 'addClock', 'addQueue', 'addTodo', 'addWhiteboard']);
  });
});

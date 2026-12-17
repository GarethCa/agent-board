import { describe, expect, it, vi } from 'vitest';
import type { MenuEntry } from '../ui';
import { sessionWindowMenu } from './SessionWindow';

const rows = (entries: MenuEntry[]) => entries.map((entry) => (typeof entry === 'object' && 'label' in entry ? entry.label : undefined));

describe("a session window's ⋯", () => {
  it('holds Delete on the board, in the danger colour, named for what it deletes', () => {
    const onDelete = vi.fn();
    const [row, ...rest] = sessionWindowMenu({ kind: 'shell', placement: 'board', onDelete, onClose: vi.fn() });
    expect(row).toMatchObject({ label: 'Delete shell', danger: true });
    expect(rest).toEqual([]);
    (row as { onSelect(): void }).onSelect();
    expect(onDelete).toHaveBeenCalledOnce();
    expect(rows(sessionWindowMenu({ kind: 'session', placement: 'board', onDelete, onClose: vi.fn() }))).toEqual(['Delete agent']);
  });

  it('has nothing for a window of joined tabs, which is no one session to delete, nor where nothing can be deleted', () => {
    expect(sessionWindowMenu({ kind: 'tabs', placement: 'board', onDelete: vi.fn(), onClose: vi.fn() })).toEqual([]);
    expect(sessionWindowMenu({ kind: 'shell', placement: 'board', onClose: vi.fn() })).toEqual([]);
  });

  it('holds Close window in a window of its own, and no Delete', () => {
    expect(rows(sessionWindowMenu({ kind: 'shell', placement: 'own-window', onDelete: vi.fn(), onClose: vi.fn() }))).toEqual(['Close window']);
  });
});

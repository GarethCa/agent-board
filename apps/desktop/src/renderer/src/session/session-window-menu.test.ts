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

  it('holds Pop out first, as an agent\'s does, then Minimise, then Delete, each doing its own', () => {
    const does = { onPopOut: vi.fn(), onMinimise: vi.fn(), onDelete: vi.fn(), onClose: vi.fn() };
    const entries = sessionWindowMenu({ kind: 'shell', placement: 'board', minimiseTip: 'To the dock; it keeps running', ...does });
    expect(entries.map((entry) => (typeof entry === 'object' && 'label' in entry ? entry.label : entry))).toEqual(['Pop out', 'separator', 'Minimise', 'separator', 'Delete shell']);
    expect(entries[2]).toMatchObject({ hint: 'To the dock; it keeps running' });
    (entries[0] as { onSelect(): void }).onSelect();
    (entries[2] as { onSelect(): void }).onSelect();
    expect([does.onPopOut, does.onMinimise, does.onDelete, does.onClose].map((each) => each.mock.calls.length)).toEqual([1, 1, 0, 0]);
  });

  it('holds Pop out and Minimise for a window of joined tabs too', () => {
    expect(rows(sessionWindowMenu({ kind: 'tabs', placement: 'board', onPopOut: vi.fn(), onMinimise: vi.fn(), onDelete: vi.fn(), onClose: vi.fn() }))).toEqual(['Pop out', undefined, 'Minimise']);
  });

  it('has no Delete for a window of joined tabs, which is no one session to delete, nor where nothing can be deleted', () => {
    expect(sessionWindowMenu({ kind: 'tabs', placement: 'board', onDelete: vi.fn(), onClose: vi.fn() })).toEqual([]);
    expect(sessionWindowMenu({ kind: 'shell', placement: 'board', onClose: vi.fn() })).toEqual([]);
  });

  it('holds Close window in a window of its own, and no Delete', () => {
    expect(rows(sessionWindowMenu({ kind: 'shell', placement: 'own-window', onDelete: vi.fn(), onClose: vi.fn() }))).toEqual(['Close window']);
  });
});

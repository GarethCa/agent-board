import { describe, expect, it, vi } from 'vitest';
import type { Board, MoveToBoardResult } from '@agent-board/daemon/protocol';
import { galleryAgent } from './TileGallery';
import type { BoardNode } from './tiles';
import type { ModelEntry } from './menu-model';
import { moveConfirmation, movedMessage, moveRequestOf, moveToBoardRow, undoToast } from './move-to-board';

/** The submenu a row opens, or a failure if it opens none. */
function submenu(entry: ModelEntry) {
  if (typeof entry === 'string' || !('entries' in entry)) throw new Error('a submenu');
  return entry;
}

const board = (id: string, name: string, paused = false): Board => ({
  kind: 'board',
  id,
  name,
  icon: null,
  color: '#3b82f6',
  defaultRepo: null,
  defaultFolder: null,
  position: 0,
  pausedAt: paused ? '2026-12-01T00:00:00Z' : null,
  createdAt: '2026-12-01T00:00:00Z',
  lastOpenedAt: null,
  owner: 'me',
  muted: false,
});

const dry = (over: Partial<MoveToBoardResult> = {}): MoveToBoardResult => ({ to: board('side', 'Side'), moved: 1, crew: [], pruned: { connectors: [], edges: [] }, undo: null, ...over });

describe('Move to board ▸', () => {
  const boards = [board('main', 'Main'), board('site', 'Website'), board('ops', 'Ops', true)];

  it('lists the other boards, a paused one saying so, then New board…', () => {
    const row = submenu(moveToBoardRow(boards, 'main', () => {}));
    expect(row.label).toBe('Move to board');
    expect(row.entries.map((entry) => (entry === 'separator' ? '—' : 'label' in entry ? [entry.label, 'detail' in entry ? entry.detail : undefined] : '?'))).toEqual([
      ['Website', undefined],
      ['Ops', 'Paused'],
      '—',
      ['New board…', undefined],
    ]);
  });

  it('picks the board, or a new one', () => {
    const pick = vi.fn();
    const row = submenu(moveToBoardRow(boards, 'main', pick));
    const [website, , , fresh] = row.entries;
    (website as { onSelect(): void }).onSelect();
    (fresh as { onSelect(): void }).onSelect();
    expect(pick.mock.calls).toEqual([[boards[1]], ['new']]);
  });
});

describe('the confirmation before a move', () => {
  it('is not asked when nothing goes along and no line is removed', () => {
    expect(moveConfirmation({ name: 'notes', to: 'Website', agents: 0, dry: dry() })).toBeUndefined();
  });

  it("names the tile, says it keeps running, that its crew goes with it, and how many lines it leaves", () => {
    const asked = moveConfirmation({
      name: 'clocks',
      to: 'Website',
      agents: 1,
      crewNames: ['clocks review'],
      dry: dry({ moved: 2, crew: ['r1'], pruned: { connectors: ['c1'], edges: ['e1'] } }),
    });
    expect(asked).toEqual({
      title: 'Move "clocks" to Website?',
      lines: ['It keeps running, with the same worktree, branch and chat. Its crew goes with it: clocks review.', '2 connections to tiles staying here will be removed.'],
      confirm: 'Move with its crew',
    });
  });

  it('says one line in the singular, and of several things moving, that their agents keep running', () => {
    const asked = moveConfirmation({ name: undefined, to: 'Ops', agents: 2, dry: dry({ moved: 3, pruned: { connectors: [], edges: ['e1'] } }) });
    expect(asked).toEqual({
      title: 'Move 3 to Ops?',
      lines: ['Their agents keep running, with the same worktrees, branches and chats.', 'One connection to a tile staying here will be removed.'],
      confirm: 'Move',
    });
  });

  it('of a tile with no agent, says nothing of running', () => {
    expect(moveConfirmation({ name: 'plan', to: 'Ops', agents: 0, dry: dry({ pruned: { connectors: ['c1'], edges: [] } }) })?.lines).toEqual([
      'One connection to a tile staying here will be removed.',
    ]);
  });
});

describe('the toast after a move', () => {
  it('says how many moved, and where', () => {
    expect(movedMessage(3, 'Website')).toBe('Moved 3 to Website');
    expect(movedMessage(1, 'Ops')).toBe('Moved 1 to Ops');
  });
});

describe('what a move takes, from the nodes picked', () => {
  const node = (id: string, type: string, data: object) => ({ id, type, position: { x: 0, y: 0 }, data }) as unknown as BoardNode;
  const agent = { ...galleryAgent('running'), sessionId: 'a1', name: 'clocks' };
  const zone = node('z1', 'zone', { zone: { id: 'z1', name: 'web' } });
  const agentTile = node('agent:a1', 'tile', { label: 'clocks', agent });
  const shellTile = node('shell:s1', 'tile', { label: 'zsh', shell: { id: 's1', name: 'zsh' } });
  const note = node('item:i1', 'item', { item: { id: 'i1', kind: 'sticky' } });

  it('names the one thing picked', () => {
    expect(moveRequestOf([zone])).toEqual({ zones: ['z1'], name: 'web' });
    expect(moveRequestOf([agentTile])).toEqual({ agents: ['a1'], name: 'clocks' });
    expect(moveRequestOf([shellTile])).toEqual({ shells: ['s1'], name: 'zsh' });
    expect(moveRequestOf([note])).toEqual({ items: ['i1'], name: 'sticky note' });
  });

  it('takes several without a name', () => {
    expect(moveRequestOf([zone, agentTile, note])).toEqual({ zones: ['z1'], agents: ['a1'], items: ['i1'] });
  });

  it("takes nothing that can't change board: a session started outside the app, an agent still starting, or a helper its huddle holds", () => {
    const external = node('external:e1', 'tile', { label: 'ext', external: { id: 'e1' } });
    const starting = node('start:x', 'tile', { label: 'new', start: {} });
    const helper = node('agent:h1', 'tile', { label: 'helper', agent: { ...agent, sessionId: 'h1', huddle: 'a1' } });
    expect(moveRequestOf([external, starting, helper])).toBeUndefined();
    expect(moveRequestOf([external, agentTile])).toEqual({ agents: ['a1'], name: 'clocks' });
  });
});

describe('the toast after an Undo of a move', () => {
  const retry = { label: 'Undo', onClick: () => {} };

  it('says it went back', () => {
    expect(undoToast({ status: 'restored', restored: 2 }, retry)).toEqual({ tone: 'success', message: 'Put back' });
  });

  it('offers Undo again for a refusal a later try may get past, as a line drawn since', () => {
    expect(undoToast({ status: 'failed', message: 'a line drawn since the move would join two boards' }, retry)).toMatchObject({
      tone: 'error',
      message: 'Could not put it back: a line drawn since the move would join two boards',
      action: retry,
    });
  });

  it('offers no Undo once the move is too old to put back or already was, as another try fails the same way', () => {
    const toast = undoToast({ status: 'gone', message: 'that move is too old to put back, or already was' }, retry);
    expect(toast).toMatchObject({ tone: 'error', message: 'Could not put it back: that move is too old to put back, or already was' });
    expect(toast).not.toHaveProperty('action');
  });
});

import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { BOARD_LOOK_VIEW_KEY, boardLookFrom, createBoardLook } from './board-look.ts';
import type { DaemonEvent } from './protocol.ts';
import { viewStateHandlers, viewStateReader } from './view-state.ts';

function board() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE view_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const events: DaemonEvent[] = [];
  const host = createBoardLook(viewStateReader(db), (event) => events.push(event));
  const handlers = { ...viewStateHandlers<null>(db, host.viewSaved), ...host.handlers<null>() };
  return { events, look: () => handlers['look.get'](undefined, null), save: (key: string, value: unknown) => handlers['view.set']({ key, value }, null) };
}

describe('boardLookFrom', () => {
  it('is empty before the app has saved anything', () => {
    expect(boardLookFrom({ look: null, sizes: null, unfolded: null })).toEqual({ tileSizes: [], unfolded: [] });
  });

  it('tells only what is well formed, whatever was saved', () => {
    const look = {
      tileDesign: '/a/secret/path',
      characters: ['bean'],
      appearance: { mode: 'dim', theme: 'agent-board' },
      token: 'secret',
    };
    const sizes = { 'agent:a': { width: 300, height: 200, note: 'secret' }, 'agent:b': { width: '300', height: 200 }, 'agent:c': { width: -1, height: 2 }, '/a/path': { width: 300, height: 200 } };
    expect(boardLookFrom({ look, sizes, unfolded: ['agent:a', 3, '/a/path'] })).toEqual({ tileSizes: [{ tile: 'agent:a', width: 300, height: 200 }], unfolded: ['agent:a'] });
    expect(boardLookFrom({ look: 'text', sizes: [1], unfolded: {} })).toEqual({ tileSizes: [], unfolded: [] });
  });
});

describe('a tile id', () => {
  const told = (id: string) => boardLookFrom({ look: null, sizes: { [id]: { width: 300, height: 200 } }, unfolded: [id] });

  it.each(['agent:0b0e7a52-6c1d-4f7e-9d53-0a4c2f1e8b11', 'shell:0b0e7a52', 'external:claude:0b0e7a52', 'external:codex:a_b'])('is told whole: %s', (id) => {
    expect(told(id)).toEqual({ tileSizes: [{ tile: id, width: 300, height: 200 }], unfolded: [id] });
  });

  it.each(['agent:', 'agent:/a/secret/path', 'agent:a b', 'agent:<b>a</b>', 'agent:a\n', 'agent:a\u0000', 'shell:é', 'zone:a', ' agent:a', `agent:${'a'.repeat(128)}`])('is left out unless all of it is one: %j', (id) => {
    expect(told(id)).toEqual({ tileSizes: [], unfolded: [] });
  });
});

describe('createBoardLook', () => {
  it('gives the picks, sizes and unfolded agents the app saved', async () => {
    const { save, look } = board();
    await save(BOARD_LOOK_VIEW_KEY, { tileDesign: 'shelf', characters: 'lamp', appearance: { mode: 'dark', theme: 'catppuccin' } });
    await save('tileSizes', { 'agent:a': { width: 300, height: 200 } });
    await save('unfoldedTiles', ['agent:b']);
    expect(await look()).toEqual({
      tileDesign: 'shelf',
      characters: 'lamp',
      appearance: { mode: 'dark', theme: 'catppuccin' },
      tileSizes: [{ tile: 'agent:a', width: 300, height: 200 }],
      unfolded: ['agent:b'],
    });
  });

  it('tells every client when the look changes, and only then', async () => {
    const { save, events } = board();
    await save(BOARD_LOOK_VIEW_KEY, { tileDesign: 'shelf' });
    expect(events).toEqual([{ type: 'boardLook.updated', look: { tileDesign: 'shelf', tileSizes: [], unfolded: [] } }]);
    await save(BOARD_LOOK_VIEW_KEY, { tileDesign: 'shelf' });
    await save('windows', { open: ['a'] });
    expect(events).toHaveLength(1);
    await save(BOARD_LOOK_VIEW_KEY, null);
    expect(events).toHaveLength(2);
  });

  it('says nothing of a save it refused', async () => {
    const { save, events } = board();
    await expect(async () => save('tileSizes', undefined)).rejects.toThrow();
    expect(events).toEqual([]);
  });
});

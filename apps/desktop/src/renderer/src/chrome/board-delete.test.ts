import { describe, expect, it } from 'vitest';
import { BOARD_DELETE_UNDO_MS, lastUsedBoard, type Agent, type BoardItem, type Shell, type Zone } from '@agent-board/daemon/protocol';
import type { MenuAction } from '../ui';
import { asksMoveOrClose, boardContents, DELETE_UNDO_SHOWN_MS, deleteLiveSentence, deletePlainSentence, deleteToastId, type BoardContents } from './board-delete';
import { boardEntries, ONLY_BOARD } from './board-entries';

const agent = (sessionId: string, extra: Partial<Agent> = {}): Agent => ({ sessionId, boardId: 'recipes', state: 'idle', endedAt: null, ...extra }) as unknown as Agent;
const shell = (id: string, extra: Partial<Shell> = {}): Shell => ({ id, boardId: 'recipes', owner: null, ...extra }) as unknown as Shell;
const zone = (id: string, boardId = 'recipes'): Zone => ({ id, boardId }) as unknown as Zone;
const item = (id: string, extra: Partial<BoardItem> = {}): BoardItem => ({ id, kind: 'sticky', boardId: 'recipes', huddle: null, ...extra }) as unknown as BoardItem;

const on = (extra: Partial<BoardContents>): BoardContents => ({ agents: 0, live: 0, shells: 0, zones: 0, items: 0, notesOnly: true, ...extra });

describe("a board's contents", () => {
  it('counts its own agents, live ones, shell tiles, zones and main-board items', () => {
    const contents = boardContents('recipes', {
      agents: [agent('a'), agent('b', { endedAt: '2026-12-01T00:00:00Z' }), agent('c', { endedAt: '2026-12-01T00:00:00Z', state: 'hibernated' }), agent('d', { boardId: 'other' })],
      shells: [shell('tile'), shell('tab', { owner: { kind: 'shell', id: 'tile' } } as Partial<Shell>), shell('elsewhere', { boardId: 'other' })],
      zones: [zone('z'), zone('y', 'other')],
      items: [item('note'), item('doc', { kind: 'document' } as Partial<BoardItem>), item('huddled', { huddle: 'a' }), item('other', { boardId: 'other' })],
    });
    expect(contents).toEqual({ agents: 3, live: 2, shells: 1, zones: 1, items: 2, notesOnly: false });
  });

  it('asks to move or close only when an agent or a shell is on it', () => {
    expect(asksMoveOrClose(on({ zones: 2, items: 4 }))).toBe(false);
    expect(asksMoveOrClose(on({ agents: 1 }))).toBe(true);
    expect(asksMoveOrClose(on({ shells: 1 }))).toBe(true);
  });
});

describe("the confirm's line", () => {
  it('names the live agents first, then the rest', () => {
    expect(deleteLiveSentence(on({ agents: 3, live: 3, shells: 1, items: 5 }))).toEqual({ before: 'It has ', strong: '3 live agents', rest: ', 1 shell and 5 notes.' });
    expect(deleteLiveSentence(on({ agents: 1, live: 1 }))).toEqual({ before: 'It has ', strong: '1 live agent', rest: '.' });
    expect(deleteLiveSentence(on({ agents: 2, live: 1, zones: 1 }))).toEqual({ before: 'It has ', strong: '2 agents', rest: ' and 1 zone.' });
  });

  it('names the shells first when no agent is on it', () => {
    expect(deleteLiveSentence(on({ shells: 2, items: 1, notesOnly: false }))).toEqual({ before: 'It has ', strong: '2 shells', rest: ' and 1 item.' });
  });

  it('says what goes with a board with no agents', () => {
    expect(deletePlainSentence(on({ items: 4 }))).toBe('No live agents. Its 4 notes go too.');
    expect(deletePlainSentence(on({ items: 1 }))).toBe('No live agents. Its 1 note goes too.');
    expect(deletePlainSentence(on({ zones: 2, items: 3, notesOnly: false }))).toBe('No live agents. Its 2 zones and 3 items go too.');
    expect(deletePlainSentence(on({}))).toBe('Nothing is on it.');
  });
});

describe("a delete's toast", () => {
  it('is one per board, so a second delete keeps the first one’s Undo', () => {
    expect(deleteToastId('scratch')).not.toBe(deleteToastId('notes'));
    expect(deleteToastId('scratch')).toBe(deleteToastId('scratch'));
  });

  it('stops showing Undo before the daemon removes the board', () => {
    expect(DELETE_UNDO_SHOWN_MS).toBeLessThan(BOARD_DELETE_UNDO_MS);
    expect(DELETE_UNDO_SHOWN_MS).toBeGreaterThan(0);
  });
});

describe('the board used last', () => {
  const board = (id: string, lastOpenedAt: string | null) => ({ id, lastOpenedAt });

  it('is the one opened latest, other than the one left out', () => {
    const boards = [board('a', null), board('b', '2026-12-02T00:00:00Z'), board('c', '2026-12-03T00:00:00Z')];
    expect(lastUsedBoard(boards, 'c')?.id).toBe('b');
    expect(lastUsedBoard(boards, 'a')?.id).toBe('c');
  });

  it('is the first when none other was opened, and none when it is the only board', () => {
    expect(lastUsedBoard([board('a', null), board('b', null), board('c', '2026-12-03T00:00:00Z')], 'c')?.id).toBe('a');
    expect(lastUsedBoard([board('a', null)], 'a')).toBeUndefined();
  });
});

describe("a board's Delete…", () => {
  const act = { rename: () => undefined, mute: () => undefined, pause: () => undefined, settings: () => undefined, delete: () => 'asked' };
  const deleteOf = (only: boolean) => boardEntries({ id: 'recipes', muted: false } as never, only, act).find((entry): entry is MenuAction => typeof entry === 'object' && 'label' in entry && entry.label === 'Delete…')!;

  it('asks to delete any board but the only one', () => {
    expect(deleteOf(false)).toMatchObject({ danger: true, onSelect: act.delete });
    expect(deleteOf(false).disabled).toBeFalsy();
  });

  it('is greyed on the only board, saying why', () => {
    expect(deleteOf(true)).toMatchObject({ disabled: true, hint: ONLY_BOARD });
    expect(ONLY_BOARD).toBe('You need at least one board');
  });
});

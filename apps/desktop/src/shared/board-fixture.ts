import type { Board } from '@agent-board/daemon/protocol';

/** A whole board for a test, at `position` in the list, but for `fields`. */
export const boardFixture = (id: string, position = 0, fields: Partial<Board> = {}): Board => ({
  kind: 'board',
  id,
  name: id,
  icon: null,
  color: '#4f7cff',
  defaultRepo: null,
  defaultFolder: null,
  position,
  pausedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  lastOpenedAt: null,
  owner: 'install-1',
  muted: false,
  ...fields,
});

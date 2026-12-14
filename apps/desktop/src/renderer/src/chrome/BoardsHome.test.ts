import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Agent, Board } from '@agent-board/daemon/protocol';
import { ToastProvider } from '../ui';
import { BoardsHome, type BoardsHomeProps } from './BoardsHome';

// The frame reads the focus as it opens, to give it back on closing; drawn here there is none.
vi.stubGlobal('document', { activeElement: null });
vi.stubGlobal('HTMLElement', class {});

const board = (id: string, position: number, extra: Partial<Board> = {}): Board => ({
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
  ...extra,
});

/** An agent waiting on you, loose on `boardId`. */
const asking = (sessionId: string, boardId: string): Agent =>
  ({ sessionId, zoneId: null, boardId, position: { x: 0, y: 0, z: null }, state: 'waiting', endedAt: null, flag: { to: 'user' }, seen: false, huddle: null, huddleChat: false, permissions: [], startup: null, undelivered: [], trustFolder: null, untypedPrompt: null, unsent: null, hooksSilent: false, shellSessionId: null, shellHarness: null }) as unknown as Agent;

const noop = () => undefined;
const boards = [board('Live', 0), board('Paused', 1, { pausedAt: '2026-12-01T00:00:00.000Z' }), board('Hushed', 2, { pausedAt: '2026-12-01T00:00:00.000Z', muted: true })];
const props: BoardsHomeProps = {
  boards,
  current: boards[0],
  counts: new Map([['Live', 1]]),
  agents: [asking('a', 'Live'), asking('b', 'Paused')],
  shells: [],
  zones: [],
  shows: 'explicit',
  onOpen: noop,
  onSettings: noop,
  onPause: noop,
  onDelete: noop,
  onNew: noop,
  onClose: noop,
  inline: true,
};

/** The markup of each card, by its board's id. */
const cards = (): Map<string, string> => {
  const html = renderToStaticMarkup(createElement(ToastProvider, null, createElement(BoardsHome, props)));
  return new Map([...html.matchAll(/<li class="boards-home-card"[^>]*data-id="([^"]+)"[\s\S]*?<\/li>/g)].map((match) => [match[1]!, match[0]]));
};

describe('the Boards home’s cards', () => {
  it('rings the tile waiting on you on a running board, and none on a paused one, which offers Resume in place of a count', () => {
    const drawn = cards();
    expect(drawn.get('Live')).toContain('data-waiting="true"');
    expect(drawn.get('Paused')).toContain('boards-home-map-tile');
    expect(drawn.get('Paused')).not.toContain('data-waiting');
    expect(drawn.get('Paused')).toContain('Paused · 1 resting');
    expect(drawn.get('Paused')).toMatch(/<button[^>]*class="[^"]*boards-home-resume[^"]*"[^>]*aria-label="Resume Paused"/);
    expect(drawn.get('Paused')).toMatch(/boards-home-tally">Paused \d+ days? ago</);
    expect(drawn.get('Paused')).not.toContain('need you');
    expect(drawn.get('Live')).not.toContain('boards-home-resume');
  });

  it('keeps a muted board’s mark on its line while it is paused', () => {
    expect(cards().get('Hushed')).toMatch(/boards-home-tally">Muted · Paused \d+ days? ago</);
  });

  it('names a card’s button by what it shows, its count and line included, with no label over them', () => {
    const button = cards().get('Live')!.match(/<button type="button" class="boards-home-open"[^>]*>/)![0];
    expect(button).not.toContain('aria-label');
    expect(cards().get('Live')).toContain('aria-label="1 needs you"');
  });
});

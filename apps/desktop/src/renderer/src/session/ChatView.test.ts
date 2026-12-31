import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { ChatPlace } from './chat-place';
import { keptReading } from './chat-reading';
import { ChatView } from './ChatView';

vi.mock('./chat-place', async (actual) => {
  const real = await actual<typeof import('./chat-place')>();
  return { ...real, ChatPlace: vi.fn(real.ChatPlace) };
});
vi.mock('./chat-reading', async (actual) => {
  const real = await actual<typeof import('./chat-reading')>();
  return { ...real, keptReading: vi.fn(real.keptReading) };
});
vi.mock('./sent-messages', async (actual) => ({ ...(await actual<typeof import('./sent-messages')>()), useSentMessages: () => [] }));

const agent = { sessionId: 'a', harness: 'claude', name: 'Fern', state: 'idle', permissions: [], shells: [], workflows: [], subagents: [] } as unknown as Agent;
const draw = (keeps?: boolean) =>
  renderToStaticMarkup(createElement(ChatView, { agent, widthPlace: 'board', active: true, onShowTerminal: () => {}, runs: { mode: 'auto', at: 0 }, onOpenLink: () => {}, keeps }));

afterEach(() => vi.clearAllMocks());

describe('the place of the reader in a chat', () => {
  it('is kept for the next chat drawn, in an agent’s own screen', () => {
    draw(true);
    expect(keptReading).toHaveBeenCalledWith('a');
    expect(ChatPlace).toHaveBeenCalledWith(vi.mocked(keptReading).mock.results[0]!.value);
  });

  it('is its own anywhere else, as in the Captain’s panel, which can show beside the Captain’s pop-up', () => {
    draw();
    expect(ChatPlace).toHaveBeenCalledWith(undefined);
    expect(keptReading).not.toHaveBeenCalled();
  });
});

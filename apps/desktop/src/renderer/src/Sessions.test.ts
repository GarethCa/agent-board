import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { Sessions } from './Sessions';
import { ToastProvider } from './ui';

vi.mock('./board/commands', () => ({ useBoardCommands: () => ({}) }));
vi.mock('./windows/SessionWindows', () => ({ useSessionWindows: () => ({}) }));
vi.mock('./needs-you-setting', () => ({ useNeedsYouShows: () => () => true }));

const noop = () => undefined;
const agent = (sessionId: string) => ({ sessionId, name: sessionId, harness: 'claude', state: 'idle' }) as unknown as Agent;

/** The closed section's words, its tags left out. */
const heading = (agents: readonly Agent[]) =>
  renderToStaticMarkup(createElement(ToastProvider, null, createElement(Sessions, { agents, shells: [], open: false, onOpenChange: noop, onOpenAgent: noop, onOpenShell: noop }))).replace(/<[^>]*>/g, '|').replace(/\|+/g, '|');

describe("the board menu's agents and shells", () => {
  it('says how many run once, at the right of its heading', () => {
    expect(heading([agent('a'), agent('b')])).toBe('|Agents and shells|2 agents · 0 shells|');
  });

  it('says None with nothing running, as Zones does', () => {
    expect(heading([])).toBe('|Agents and shells|None|');
  });
});

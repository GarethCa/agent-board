import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Agent } from '@agent-board/daemon/protocol';
import { TooltipProvider } from '../ui';
import { agentStartLines, spareOverflows, StartTile, stepLine } from './StartTile';
import { START } from './TileGallery';

const agent = (fields: Partial<Agent>) =>
  ({ harness: 'claude', branch: 'pick-a-cache', worktree: '/worktrees/pick-a-cache', ownsWorktree: true, exitCode: null, startup: null, ...fields }) as Agent;

describe('a starting tile', () => {
  it('reads each step as it goes, then as what it made', () => {
    expect(stepLine({ kind: 'issue', state: 'now', detail: null }, 'claude')).toEqual({ state: 'now', text: 'reading the issue…' });
    expect(stepLine({ kind: 'issue', state: 'done', detail: '#34' }, 'claude')).toEqual({ state: 'done', text: 'issue #34' });
    expect(stepLine({ kind: 'worktree', state: 'now', detail: null }, 'claude').text).toBe('creating worktree…');
    expect(stepLine({ kind: 'worktree', state: 'done', detail: 'pick-a-cache' }, 'claude').text).toBe('worktree pick-a-cache');
    expect(stepLine({ kind: 'worktree', state: 'failed', detail: null }, 'claude').text).toBe('creating worktree');
    expect(stepLine({ kind: 'launch', state: 'now', detail: null }, 'codex').text).toBe('starting Codex…');
    expect(stepLine({ kind: 'launch', state: 'failed', detail: null }, 'claude').text).toBe("couldn't start Claude");
  });

  it("lists a started agent's worktree, then its harness starting or how it exited before it came up", () => {
    expect(agentStartLines(agent({ startup: { output: null, failed: false } }))).toEqual([
      { state: 'done', text: 'worktree pick-a-cache' },
      { state: 'now', text: 'starting Claude…' },
    ]);
    expect(agentStartLines(agent({ exitCode: 1, startup: { output: 'ANTHROPIC_API_KEY not set', failed: true } }))).toEqual([
      { state: 'done', text: 'worktree pick-a-cache' },
      { state: 'failed', text: 'claude exited (code 1)' },
    ]);
    // A reviewer's detached checkout has no branch of its own: its folder names it; a folder it was put in, nothing.
    expect(agentStartLines(agent({ branch: '', startup: { output: null, failed: false } }))[0]!.text).toBe('worktree pick-a-cache');
    expect(agentStartLines(agent({ ownsWorktree: false, startup: { output: null, failed: false } }))).toEqual([{ state: 'now', text: 'starting Claude…' }]);
  });
});

describe("a huddle's start tile", () => {
  const drawn = (huddleChat: boolean) =>
    renderToStaticMarkup(createElement(TooltipProvider, null, createElement(StartTile, { id: `start:${START.sessionId}`, start: { ...START, huddleChat } })));
  it('is its huddle’s tile from the moment it is asked for, before its agent is made; any other start is a plain one', () => {
    expect(drawn(true)).toContain('data-huddle=""');
    expect(drawn(false)).not.toContain('data-huddle');
  });
});

describe("a start's spare steps", () => {
  const footer = (top: number, bottom: number) => ({ top, bottom });
  it('go when the footer ends past the tile, wherever the tile is on the page', () => {
    expect(spareOverflows({ footer: footer(90, 120), inside: 100, above: 86 })).toBe(true);
    expect(spareOverflows({ footer: footer(-330, -300), inside: -320, above: -334 })).toBe(true);
    expect(spareOverflows({ footer: footer(70, 100.4), inside: 100, above: 66 })).toBe(false);
    expect(spareOverflows({ footer: footer(1570, 1600), inside: 1607, above: 1566 })).toBe(false);
  });
  it("go when an agent's tile keeps its footer inside but the error under them runs down over its buttons", () => {
    // A failed agent's tile in the gallery: the footer sits at the tile's foot, the error's second line under Retry.
    expect(spareOverflows({ footer: footer(197, 223), inside: 225, above: 209 })).toBe(true);
    // The same tile once the done step is gone: the error ends above the buttons.
    expect(spareOverflows({ footer: footer(197, 223), inside: 225, above: 193 })).toBe(false);
  });
  it('stay when the tile has no footer, above the page or below it', () => {
    expect(spareOverflows({ footer: undefined, inside: -322, above: -300 })).toBe(false);
    expect(spareOverflows({ footer: undefined, inside: 1607, above: 1700 })).toBe(false);
  });
});

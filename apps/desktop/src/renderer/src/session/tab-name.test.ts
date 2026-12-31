import { describe, expect, it } from 'vitest';
import type { PaneLayout } from '@agent-board/daemon/pane-layout';
import type { Agent, Shell } from '@agent-board/daemon/protocol';
import type { Surface } from '@agent-board/daemon/window-layout';
import { hasOwnName, tabName, type TabName } from './tab-name';
import { windowSurfaces, type TabOwner } from './tabs';

const agent = { sessionId: 'agent-1', harness: 'claude', name: 'Fix the login' } as Agent;
const other = { sessionId: 'agent-2', harness: 'claude', name: 'Review it' } as Agent;
const byAgent: TabOwner = { kind: 'agent', agent };
const pane = (sessionId: string, name?: string): PaneLayout => ({ type: 'pane', sessionId, ...(name === undefined ? {} : { name }) });
const split = (first: PaneLayout, second: PaneLayout): PaneLayout => ({ type: 'split', id: 's', direction: 'horizontal', ratio: 0.5, first, second });
const shell = (id: string, layout: PaneLayout, owner: Shell['owner'] = { kind: 'agent', id: 'agent-1' }) => ({ id, name: id, layout, owner, endedPanes: [], stoppedPanes: [], exitCodes: {}, busyPanes: [], panePorts: {}, failedCommands: {} }) as unknown as Shell;

/** What each tab of the agent's window is renamed as, by the tab's key. */
const names = (shells: Shell[], shown: Surface[] = [], tiles: Shell[] = []) =>
  Object.fromEntries(windowSurfaces(byAgent, shells, shown, { agents: [agent, other], tiles }).map((surface) => [surface.key, tabName(surface, agent)]));

describe('what renaming a tab changes', () => {
  it("is the agent's own name on its own tab, and on a tab showing another agent, never blank", () => {
    const named = names([], [{ kind: 'session', target: { kind: 'agent', id: 'agent-2' } }]);
    expect(named['own']).toEqual({ field: 'Agent name', value: 'Fix the login', target: { kind: 'agent', sessionId: 'agent-1' } });
    expect(named['session:agent:agent-2']).toEqual({ field: 'Agent name', value: 'Review it', target: { kind: 'agent', sessionId: 'agent-2' } });
  });

  it("is the agent's own name on both its chat's tab and its terminal's, in two sides", () => {
    const named = names([], [{ kind: 'own-view', view: 'terminal' }]);
    expect(named['own-view']).toEqual({ field: 'Agent name', value: 'Fix the login', target: { kind: 'agent', sessionId: 'agent-1' } });
    expect(named['own-view']).toEqual(named['own']);
  });

  it("is a shell tab's pane's name, a blank one going back to the shell's", () => {
    const named = names([shell('zsh', pane('p1')), shell('zsh 2', pane('p2', 'logs'))]);
    expect(named['shell:zsh']).toEqual({ field: 'Shell name', value: 'zsh', automatic: 'zsh', target: { kind: 'pane', shellId: 'zsh', sessionId: 'p1' } });
    expect(named['shell:zsh 2']).toEqual({ field: 'Shell name', value: 'logs', automatic: 'zsh 2', target: { kind: 'pane', shellId: 'zsh 2', sessionId: 'p2' } });
  });

  it("is the shell's own name on a tab of several panes, and on another shell tile's tab", () => {
    const tile = shell('build', pane('p3'), null);
    const named = names([shell('zsh', split(pane('p1', 'dev'), pane('p2')))], [{ kind: 'session', target: { kind: 'shell', id: 'build' } }], [tile]);
    expect(named['shell:zsh']).toEqual({ field: 'Shell name', value: 'zsh', target: { kind: 'shell', shellId: 'zsh' } });
    expect(named['session:shell:build']).toEqual({ field: 'Shell name', value: 'build', target: { kind: 'shell', shellId: 'build' } });
  });

  it("is the tile's name on a shell tile's own tab", () => {
    const tile = shell('build', pane('p3'), null);
    const [own] = windowSurfaces({ kind: 'shell', shell: tile }, [], [], { agents: [], tiles: [] });
    expect(tabName(own!, undefined)).toEqual({ field: 'Shell name', value: 'build', target: { kind: 'shell', shellId: 'build' } });
  });

  it("is a web page's tab's own name, a blank one going back to the page's host", () => {
    const named = names([], [{ kind: 'web', id: 'w1', url: 'http://localhost:5173/app' }, { kind: 'web', id: 'w2', url: 'http://localhost:5173/', name: 'Preview' }]);
    expect(named['web:w1']).toEqual({ field: 'Tab name', value: 'localhost:5173', automatic: 'localhost:5173', target: { kind: 'web', id: 'w1' } });
    expect(named['web:w2']).toEqual({ field: 'Tab name', value: 'Preview', automatic: 'localhost:5173', target: { kind: 'web', id: 'w2' } });
  });

  it('is nothing on a pull request, a to-do list or a review, which keep their names', () => {
    const named = names([], [{ kind: 'pr', repo: 'acme/app', number: 41 }, { kind: 'todo', sessionId: 'agent-2' }, { kind: 'review', sessionId: 'agent-2' }]);
    expect(Object.entries(named).filter(([key]) => key !== 'own')).toEqual([
      ['pr:acme/app#41', undefined],
      ['todo:agent-2', undefined],
      ['review:agent-2', undefined],
    ]);
  });
});

describe('whether a shell was given a name', () => {
  const named = (value: string, target: TabName['target'], automatic?: string) => hasOwnName({ field: 'Shell name', value, target, ...(automatic === undefined ? {} : { automatic }) });

  it("is so for a pane's name other than its shell's", () => {
    const target = { kind: 'pane', shellId: 's', sessionId: 'p' } as const;
    expect(named('logs', target, 'zsh')).toBe(true);
    expect(named('zsh', target, 'zsh')).toBe(false);
  });

  it('is so for a shell of several panes called anything but the program it runs, numbered or not', () => {
    const target = { kind: 'shell', shellId: 's' } as const;
    expect(named('servers', target)).toBe(true);
    expect(named('zsh', target)).toBe(false);
    expect(named('fish', target)).toBe(false);
    expect(named('zsh 2', target)).toBe(false);
  });
});

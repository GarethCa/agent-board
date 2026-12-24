import { describe, expect, it } from 'vitest';
import type { PaneLayout } from '@agent-board/daemon/pane-layout';
import type { Agent, Shell, SimulatorDevice } from '@agent-board/daemon/protocol';
import type { Surface } from '@agent-board/daemon/window-layout';
import { isBesideOwn, liveShellCount, localServersOf, OWN_TAB, pullRequestChoices, sessionChoices, shellsChipLabel, surfaceAgentIds, tabAtDigit, tabKey, tabLiveShells, tabWindowTitle, todoChoice, windowShells, windowSurfaces, windowTabs, wordedTabLabel, type TabOwner } from './tabs';

const agent = { sessionId: 'agent-1', harness: 'claude' } as Agent;
const byAgent: TabOwner = { kind: 'agent', agent };

const pane = (sessionId: string, name?: string): PaneLayout => ({ type: 'pane', sessionId, ...(name === undefined ? {} : { name }) });
const split = (first: PaneLayout, second: PaneLayout): PaneLayout => ({ type: 'split', id: 's', direction: 'horizontal', ratio: 0.5, first, second });

const shell = (id: string, layout: PaneLayout, fields: Partial<Shell> = {}): Shell =>
  ({
    id,
    name: id,
    layout,
    endedPanes: [],
    stoppedPanes: [],
    exitCodes: {},
    busyPanes: [],
    panePorts: {},
    failedCommands: {},
    owner: { kind: 'agent', id: agent.sessionId },
    ...fields,
  }) as Shell;

describe("an agent's tabs", () => {
  it('is only the agent’s own tab, one pane, before it has any shells', () => {
    const tile = shell('tile', pane('x'), { owner: null });
    expect(windowTabs(byAgent, [tile])).toEqual([{ id: OWN_TAB, shell: undefined, layout: pane('agent-1'), label: 'claude' }]);
  });

  it("puts the agent's own tab first, then its shell tabs in the order they were made, and none of another's", () => {
    const zsh = shell('zsh', pane('p1'));
    const dev = shell('pnpm dev', pane('p2'));
    const others = shell('other', pane('p3'), { owner: { kind: 'agent', id: 'agent-2' } });
    const own = shell('own', split(pane('agent-1'), pane('p4')), { name: 'zsh 2' });

    const tabs = windowTabs(byAgent, [zsh, others, own, dev]);

    expect(tabs.map((tab) => tab.id)).toEqual([OWN_TAB, 'zsh', 'pnpm dev']);
    expect(tabs[0]).toMatchObject({ shell: own, layout: own.layout });
  });

  it('puts a tab moved in after the others, by its order, those made before tabs could move first', () => {
    const moved = shell('moved', pane('p1'), { tabOrder: 9 });
    const old = shell('old', pane('p2'), { tabOrder: null });
    const made = shell('made', pane('p3'), { tabOrder: 3 });

    expect(windowTabs(byAgent, [moved, made, old]).map((tab) => tab.id)).toEqual([OWN_TAB, 'old', 'made', 'moved']);
  });

  it('names a split own tab after every pane in it, the agent first', () => {
    const own = shell('own', split(pane('agent-1'), split(pane('p1', 'dev'), pane('p2'))), { name: 'zsh' });
    expect(windowTabs({ kind: 'agent', agent: { ...agent, harness: 'codex' } }, [own])[0]!.label).toBe('codex │ dev │ zsh');
  });
});

describe("an agent's shells", () => {
  it('lists every shell pane of its tabs, never the agent, with how each is doing', () => {
    const own = shell('own', split(pane('agent-1'), pane('p1')), { name: 'zsh', busyPanes: ['p1'] });
    const failed = shell('zsh 2', pane('p2'), { endedPanes: ['p2'], exitCodes: { p2: 1 } });
    const clean = shell('zsh 3', split(pane('p3', 'logs'), pane('p4')), { endedPanes: ['p3'], exitCodes: { p3: 0 } });
    const restarted = shell('zsh 4', pane('p5'), { endedPanes: ['p5'], stoppedPanes: ['p5'], exitCodes: { p5: null } });

    expect(windowShells(byAgent, [own, failed, clean, restarted])).toEqual([
      { tab: OWN_TAB, sessionId: 'p1', label: 'zsh', state: 'running' },
      { tab: 'zsh 2', sessionId: 'p2', label: 'zsh 2', state: 'failed', exitCode: 1 },
      { tab: 'zsh 3', sessionId: 'p3', label: 'logs', state: 'idle', exitCode: 0 },
      { tab: 'zsh 3', sessionId: 'p4', label: 'zsh 3', state: 'idle' },
      { tab: 'zsh 4', sessionId: 'p5', label: 'zsh 4', state: 'idle' },
    ]);
  });

  it("tells a running shell's ports, and calls one whose last command failed failed, with its status", () => {
    const dev = shell('dev', pane('p1'), { busyPanes: ['p1'], panePorts: { p1: [5173] } });
    const tests = shell('tests', pane('p2'), { failedCommands: { p2: 1 } });
    const rerun = shell('rerun', pane('p3'), { busyPanes: ['p3'], failedCommands: { p3: 1 } });

    expect(windowShells(byAgent, [dev, tests, rerun])).toEqual([
      { tab: 'dev', sessionId: 'p1', label: 'dev', state: 'running', ports: [5173] },
      { tab: 'tests', sessionId: 'p2', label: 'tests', state: 'failed', failedCommand: 1 },
      // Running again, it is running: the failure was the command before.
      { tab: 'rerun', sessionId: 'p3', label: 'rerun', state: 'running' },
    ]);
  });

  it('offers each port its shells listen on once, as a local address, with the shell that runs it', () => {
    const dev = shell('dev', split(pane('p1'), pane('p2', 'api')), { busyPanes: ['p1', 'p2'], panePorts: { p1: [5173], p2: [3000, 5173] } });
    const idle = shell('idle', pane('p3'));

    expect(localServersOf(windowShells(byAgent, [dev, idle]))).toEqual([
      { port: 5173, url: 'http://localhost:5173/', shell: 'dev' },
      { port: 3000, url: 'http://localhost:3000/', shell: 'api' },
    ]);
    expect(localServersOf(windowShells(byAgent, [idle]))).toEqual([]);
  });

  it('calls a shell ended by a signal failed', () => {
    const killed = shell('zsh', pane('p1'), { endedPanes: ['p1'], exitCodes: { p1: null } });
    expect(windowShells(byAgent, [killed])[0]).toMatchObject({ state: 'failed', exitCode: null });
  });

  it('counts the ones still running, never the agent: what its delete ends', () => {
    const own = shell('own', split(pane('agent-1'), pane('p1')));
    const ended = shell('zsh', split(pane('p2'), pane('p3')), { endedPanes: ['p3'] });
    expect(liveShellCount(byAgent, [own, ended])).toBe(2);
    expect(liveShellCount(byAgent, [])).toBe(0);
  });

  it('counts the ones still running in one tab: what closing it ends, and asks about first', () => {
    const [, ended, live] = windowTabs(byAgent, [shell('zsh', split(pane('p1'), pane('p2')), { endedPanes: ['p1', 'p2'] }), shell('dev', split(pane('p3'), pane('p4')), { endedPanes: ['p4'] })]);
    expect([tabLiveShells(ended!), tabLiveShells(live!)]).toEqual([0, 1]);
  });

  it('counts them on the chip, one in the singular', () => {
    expect([shellsChipLabel(1), shellsChipLabel(3)]).toEqual(['1 shell', '3 shells']);
  });
});

describe("a shell tile's tabs", () => {
  const tile = shell('tile', split(pane('t1'), pane('t2')), { name: 'Shell 1', owner: null, busyPanes: ['t2'] });
  const byTile: TabOwner = { kind: 'shell', shell: tile };
  const owned = (id: string, layout: PaneLayout, fields: Partial<Shell> = {}) => shell(id, layout, { owner: { kind: 'shell', id: 'tile' }, ...fields });

  it("is the tile's own panes first, named after the tile, then its tabs, and none of another tile's or agent's", () => {
    const zsh = owned('zsh', pane('p1'));
    const theirs = owned('theirs', pane('p2'), { owner: { kind: 'shell', id: 'tile-2' } });
    const agents = shell('agents', pane('p3'), { owner: { kind: 'agent', id: 'tile' } });

    expect(windowTabs(byTile, [tile, zsh, theirs, agents])).toEqual([
      { id: OWN_TAB, shell: tile, layout: tile.layout, label: 'Shell 1' },
      { id: 'zsh', shell: zsh, layout: zsh.layout, label: 'zsh' },
    ]);
  });

  it('lists every pane of every tab as a shell, its own included, and counts the live ones: what deleting the tile ends', () => {
    const dev = owned('dev', split(pane('p1'), pane('p2')), { endedPanes: ['p2'], exitCodes: { p2: 2 } });

    expect(windowShells(byTile, [tile, dev])).toEqual([
      { tab: OWN_TAB, sessionId: 't1', label: 'Shell 1', state: 'idle' },
      { tab: OWN_TAB, sessionId: 't2', label: 'Shell 1', state: 'running' },
      { tab: 'dev', sessionId: 'p1', label: 'dev', state: 'idle' },
      { tab: 'dev', sessionId: 'p2', label: 'dev', state: 'failed', exitCode: 2 },
    ]);
    expect(liveShellCount(byTile, [tile, dev])).toBe(3);
  });
});

describe('⌘1–9', () => {
  const tabs = ['a', 'b', 'c'];
  it('picks the tab by its place, 9 the last as in a browser, and none past the end', () => {
    expect([tabAtDigit(tabs, 1), tabAtDigit(tabs, 3), tabAtDigit(tabs, 9), tabAtDigit(tabs, 4)]).toEqual(['a', 'c', 'c', undefined]);
  });
});

describe("a window's surfaces", () => {
  const other = { sessionId: 'agent-2', harness: 'codex', name: 'impl-auth' } as Agent;
  const tile = shell('tile', pane('t1'), { name: 'Shell 1', owner: null });
  const tabbedTile = shell('tabbed', pane('t2'), { name: 'Shell 2' });
  const targets = { agents: [agent, other], tiles: [tile, tabbedTile] };
  const session = (kind: 'agent' | 'shell', id: string): Surface => ({ kind: 'session', target: { kind, id } });

  it('is its own, then its shell tabs, then the other sessions its layout shows that are still there, each named', () => {
    const zsh = shell('zsh', pane('p1'));
    const shown = [session('agent', 'agent-2'), session('shell', 'tile'), session('agent', 'gone'), session('shell', 'tabbed')];

    const surfaces = windowSurfaces(byAgent, [zsh, tile], shown, targets);

    expect(surfaces.map((each) => [each.key, each.label, each.kind])).toEqual([
      ['own', 'claude', 'tab'],
      ['shell:zsh', 'zsh', 'tab'],
      ['session:agent:agent-2', 'impl-auth', 'agent'],
      ['session:shell:tile', 'Shell 1', 'tile'],
    ]);
    expect(surfaces.map((each) => each.surface)).toEqual([{ kind: 'own' }, { kind: 'shell', shellId: 'zsh' }, session('agent', 'agent-2'), session('shell', 'tile')]);
  });

  it('shows the pull requests its layout holds, each as PR and its number', () => {
    const pr: Surface = { kind: 'pr', repo: 'acme/app', number: 41 };
    const surfaces = windowSurfaces(byAgent, [], [pr, session('agent', 'agent-2')], targets);
    expect(surfaces.map((each) => [each.key, each.label, each.kind])).toEqual([
      ['own', 'claude', 'tab'],
      ['session:agent:agent-2', 'impl-auth', 'agent'],
      ['pr:acme/app#41', 'PR #41', 'pr'],
    ]);
  });

  it("shows an agent's to-do list as To do in its own window, after its agent elsewhere, and none once the agent has gone", () => {
    const shown: Surface[] = [{ kind: 'todo', sessionId: agent.sessionId }, { kind: 'todo', sessionId: 'agent-2' }, { kind: 'todo', sessionId: 'gone' }];
    expect(windowSurfaces(byAgent, [], shown, targets).map((each) => [each.key, each.label, each.kind])).toEqual([
      ['own', 'claude', 'tab'],
      [`todo:${agent.sessionId}`, 'To do', 'todo'],
      ['todo:agent-2', 'To do · impl-auth', 'todo'],
    ]);
  });

  it('names two simulators of one name by their iOS versions too, while both have a tab and are on', () => {
    const device = (udid: string, runtime: string, state: SimulatorDevice['state'] = 'booted') => ({ udid, name: 'iPhone 17 Pro', runtime, state }) as SimulatorDevice;
    const labels = (open: string[], devices: SimulatorDevice[]) =>
      windowSurfaces(byAgent, [], open.map((udid) => ({ kind: 'simulator', udid })), { ...targets, simulators: { xcode: 'installed', devices } })
        .filter((each) => each.kind === 'simulator')
        .map((each) => each.label);
    const [older, newer] = [device('older', 'iOS 18.6'), device('newer', 'iOS 26.1')];
    expect(labels(['older', 'newer'], [older, newer])).toEqual(['iPhone 17 Pro · iOS 18.6', 'iPhone 17 Pro · iOS 26.1']);
    expect(labels(['newer'], [older, newer])).toEqual(['iPhone 17 Pro']);
    expect(labels(['older', 'newer'], [device('older', 'iOS 18.6', 'shutdown'), newer])).toEqual(['iPhone 17 Pro']);
  });

  it("takes a simulator as beside the chat only in a pane the chat isn't in", () => {
    const pane = (...keys: string[]) => ({ surfaces: keys.map((key) => ({ key })) });
    expect(isBesideOwn([pane('own'), pane('simulator:pro')], 'simulator:pro')).toBe(true);
    expect(isBesideOwn([pane('own', 'simulator:pro')], 'simulator:pro')).toBe(false);
    // A shell is what is split; the phone is still a tab over the chat.
    expect(isBesideOwn([pane('own', 'simulator:pro'), pane('shell-1')], 'simulator:pro')).toBe(false);
  });

  it('keeps the tab of a simulator that is on the board while its device is off', () => {
    const devices = [{ udid: 'phone', name: 'iPhone 17 Pro', state: 'shutdown' } as SimulatorDevice];
    const shown = (onBoard: string[]) => windowSurfaces(byAgent, [], [{ kind: 'simulator', udid: 'phone' }], { ...targets, simulators: { xcode: 'installed', devices }, onBoard }).filter((each) => each.kind === 'simulator');
    expect(shown(['phone'])).toMatchObject([{ label: 'iPhone 17 Pro', away: true }]);
    expect(shown([])).toEqual([]);
  });

  it('shows a simulator by its device, for as long as that is on', () => {
    const shown: Surface[] = [{ kind: 'simulator', udid: 'phone' }, { kind: 'simulator', udid: 'pad' }, { kind: 'simulator', udid: 'gone' }];
    const device = (udid: string, name: string, state: SimulatorDevice['state']) => ({ udid, name, state }) as SimulatorDevice;
    const named = (simulators: SimulatorDevice[] | null) =>
      windowSurfaces(byAgent, [], shown, { ...targets, simulators: simulators === null ? null : { xcode: 'installed', devices: simulators } }).map((each) => [each.key, each.label, each.kind]);
    expect(named([device('phone', 'iPhone 17 Pro', 'booted'), device('pad', 'iPad Air', 'shutting-down')])).toEqual([
      ['own', 'claude', 'tab'],
      ['simulator:phone', 'iPhone 17 Pro', 'simulator'],
    ]);
    // Before the first list comes nothing says a device is off, so no tab is dropped from what the window keeps.
    expect(named(null)).toEqual([
      ['own', 'claude', 'tab'],
      ['simulator:phone', 'Simulator', 'simulator'],
      ['simulator:pad', 'Simulator', 'simulator'],
      ['simulator:gone', 'Simulator', 'simulator'],
    ]);
  });

  it("shows an agent's review page as Review and its pull request's number, after its agent elsewhere, and none once the agent has gone", () => {
    const page = (sessionId: string): Surface => ({ kind: 'review-page', sessionId, repo: 'acme/app', number: 41 });
    const surfaces = windowSurfaces(byAgent, [], [page(agent.sessionId), page('agent-2'), page('gone')], targets);
    expect(surfaces.map((each) => [each.key, each.label, each.kind])).toEqual([
      ['own', 'claude', 'tab'],
      ['review-page:agent-1:acme/app#41', 'Review #41', 'review-page'],
      ['review-page:agent-2:acme/app#41', 'Review #41 · impl-auth', 'review-page'],
    ]);
    expect(surfaceAgentIds(byAgent, [page('agent-2')])).toEqual(['agent-1', 'agent-2']);
    expect(tabWindowTitle(page('agent-2'))).toBe('Review #41');
  });

  it("shows an implementer's review rounds as Review in its own window, after its agent elsewhere, and none once the agent has gone", () => {
    const shown: Surface[] = [{ kind: 'review', sessionId: agent.sessionId }, { kind: 'review', sessionId: 'agent-2' }, { kind: 'review', sessionId: 'gone' }];
    expect(windowSurfaces(byAgent, [], shown, targets).map((each) => [each.key, each.label, each.kind])).toEqual([
      ['own', 'claude', 'tab'],
      [`review:${agent.sessionId}`, 'Review', 'review'],
      ['review:agent-2', 'Review · impl-auth', 'review'],
    ]);
    expect(surfaceAgentIds(byAgent, [{ kind: 'review', sessionId: 'agent-2' }])).toEqual(['agent-1', 'agent-2']);
    expect(tabWindowTitle({ kind: 'review', sessionId: 'agent-2' })).toBe('Review');
  });

  it("offers its agent's to-do list until it is shown, and none in a tab window", () => {
    expect(todoChoice(byAgent, [])).toEqual({ kind: 'todo', sessionId: agent.sessionId });
    expect(todoChoice(byAgent, [{ kind: 'todo', sessionId: 'agent-2' }])).toEqual({ kind: 'todo', sessionId: agent.sessionId });
    expect(todoChoice(byAgent, [{ kind: 'todo', sessionId: agent.sessionId }])).toBeUndefined();
    expect(todoChoice({ kind: 'tabs', id: 'popped' }, [])).toBeUndefined();
  });

  it('shows the web pages its layout holds among its pull requests, in their order, each named by its host', () => {
    const pr: Surface = { kind: 'pr', repo: 'acme/app', number: 41 };
    const web: Surface = { kind: 'web', id: 'w1', url: 'http://localhost:5173/app' };
    const surfaces = windowSurfaces(byAgent, [], [web, pr], targets);
    expect(surfaces.map((each) => [each.key, each.label, each.kind])).toEqual([
      ['own', 'claude', 'tab'],
      ['web:w1', 'localhost:5173', 'web'],
      ['pr:acme/app#41', 'PR #41', 'pr'],
    ]);
  });

  it("offers the agent's pull requests not shown yet, newest first, as their number and title", () => {
    const pullRequests = [
      { number: 42, title: 'Add the dock', url: 'https://github.com/acme/app/pull/42', state: 'open', checks: 'passing' },
      { number: 41, title: 'Fix the login', url: 'https://github.com/acme/app/pull/41', state: 'merged', checks: 'none' },
      { number: 40, title: 'Not on GitHub', url: 'https://example.com/pull/40', state: 'open', checks: 'none' },
    ] as const;
    expect(pullRequestChoices(pullRequests, [{ kind: 'pr', repo: 'acme/app', number: 41 }])).toEqual([{ label: '#42 Add the dock', surface: { kind: 'pr', repo: 'acme/app', number: 42 } }]);
  });

  it("is only what a tab window's layout holds, and its own and shell tabs are none of it (slice 4)", () => {
    const tabs: TabOwner = { kind: 'tabs', id: 'popped' };
    const pr: Surface = { kind: 'pr', repo: 'acme/app', number: 41 };
    const zsh = shell('zsh', pane('p1'));
    const surfaces = windowSurfaces(tabs, [zsh], [pr, session('agent', 'agent-1'), { kind: 'own' }], targets);
    expect(surfaces.map((each) => [each.key, each.kind])).toEqual([
      ['session:agent:agent-1', 'agent'],
      ['pr:acme/app#41', 'pr'],
    ]);
    expect(windowTabs(tabs, [zsh])).toEqual([]);
  });

  it('never shows the window its own session as another', () => {
    expect(windowSurfaces(byAgent, [], [session('agent', 'agent-1')], targets).map((each) => each.key)).toEqual(['own']);
  });

  it('keys a tab as the layout does', () => {
    expect([tabKey(OWN_TAB), tabKey('zsh')]).toEqual(['own', 'shell:zsh']);
  });

  it('offers the other agents and shell tiles not shown yet, never itself or a tab', () => {
    const choices = sessionChoices(byAgent, [session('shell', 'tile')], { ...targets, tiles: [tile, tabbedTile, shell('more', pane('t3'), { name: 'Shell 3', owner: null })] });
    expect(choices.map((choice) => [choice.label, choice.surface])).toEqual([
      ['impl-auth', session('agent', 'agent-2')],
      ['Shell 3', session('shell', 'more')],
    ]);
  });
});

describe('worded tab labels', () => {
  const surfaces = (shown: Surface[] = []) => windowSurfaces(byAgent, [shell('zsh', pane('p1'))], shown, { agents: [], tiles: [] });
  const labels = (shown?: Surface[]) => surfaces(shown).map((surface) => wordedTabLabel(surface, agent));

  it("names the agent's own tab Chat, never for the command it runs", () => {
    expect(labels()[0]).toBe('Chat');
  });

  it('keeps the names of the panes split beside the own tab', () => {
    const own = shell('own', split(pane('agent-1'), pane('p4', 'tests')), { name: 'zsh 2' });
    const [first] = windowSurfaces(byAgent, [own], [], { agents: [], tiles: [] });
    expect(first!.label).toBe('claude │ tests');
    expect(wordedTabLabel(first!, agent)).toBe('Chat │ tests');
  });

  it("leaves a shell tile's own tab to the name it has", () => {
    const tile = shell('build', pane('x'), { owner: null });
    const [first] = windowSurfaces({ kind: 'shell', shell: tile }, [], [], { agents: [], tiles: [] });
    expect(wordedTabLabel(first!, undefined)).toBe('build');
  });

  it('leaves a shell tab to the name it has', () => {
    expect(labels()[1]).toBe('zsh');
  });

  it('spells a pull request out', () => {
    const shown: Surface[] = [{ kind: 'pr', repo: 'acme/web', number: 214 } as Surface];
    expect(labels(shown)).toEqual(['Chat', 'zsh', 'Pull request #214']);
  });

  it("leaves a codex agent's own tab as worded as a claude one's", () => {
    const codex = { sessionId: 'agent-1', harness: 'codex' } as Agent;
    const [first] = windowSurfaces({ kind: 'agent', agent: codex }, [], [], { agents: [], tiles: [] });
    expect(wordedTabLabel(first!, codex)).toBe('Chat');
  });
});

describe('the agents a window renders every change of', () => {
  it('are its own and those its tabs show, sorted and once each', () => {
    const owner: TabOwner = { kind: 'agent', agent: { sessionId: 'own', harness: 'claude' } };
    const shown: Surface[] = [
      { kind: 'own' },
      { kind: 'session', target: { kind: 'agent', id: 'b' } },
      { kind: 'session', target: { kind: 'shell', id: 'tile' } },
      { kind: 'gate', sessionId: 'a' },
      { kind: 'doc', sessionId: 'b', path: '/x.md' },
      { kind: 'todo', sessionId: 'c' },
      { kind: 'web', id: 'w', url: 'https://example.com' },
    ];
    expect(surfaceAgentIds(owner, shown)).toEqual(['a', 'b', 'c', 'own']);
    expect(surfaceAgentIds(undefined, [])).toEqual([]);
  });
});

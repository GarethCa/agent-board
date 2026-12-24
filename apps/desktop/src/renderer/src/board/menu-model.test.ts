import { describe, expect, it, vi } from 'vitest';
import { Check } from 'lucide-react';
import { FIXED_MODELS, ZONE_COLORS, type Agent, type ExternalSession, type GateRun, type LibraryPrefab, type ReviewRound, type Shell, type SimulatorDevice, type SimulatorsState, type Zone } from '@agent-board/daemon/protocol';
import { refreshHarnessModels } from '../harness-models';
import { keyText } from '../keys/registry';
import { runGateShortcut } from '../session/window-keys';
import { TAB_FOLD_ORDER, agentMenu, agentTileMenu, popUpAgentMenu, type PopUpAgentMenuInput, menuBarAgentEntries, stateTileMenu, bindEntries, chipMenu, externalMenu, menuIds, newAgentMenu, projectContextMenu, projectMenu, pullRequestEntries, shellMenu, simulatorEntries, tidyMenu, zoneMenu, zoneTabEntries, zoneTabRows, type ZoneBindingActions, type AgentMenuInput, type AgentTileMenuInput, type ModelEntry, type ProjectContextMenuInput, type ZoneMenuInput, type ZoneTabChip, type ShellMenuInput, type TileBoardActions } from './menu-model';
import { galleryAgent } from './TileGallery';
import type { MenuBarRow } from '../../../shared/menu-bar';
import { menuBarRows, runRow } from '../keys/menu-bar';

const AT = '2026-10-22T12:00:00.000Z';

/** Handlers that remember what was called, with what. */
const library = vi.hoisted(() => ({ current: [] as readonly unknown[] }));
vi.mock('../crews/prefab-store', async (original) => ({
  ...(await original<object>()),
  currentPrefabs: () => library.current as LibraryPrefab[],
}));

function spies<T>(): T & { calls: [string, unknown[]][] } {
  const calls: [string, unknown[]][] = [];
  return new Proxy({ calls } as T & { calls: [string, unknown[]][] }, {
    // A question a menu asks is no call made: a Clean up has nothing to undo unless a test says so.
    get: (target, name) =>
      name === 'calls' ? calls : name === 'cleanUpUndoable' ? () => false : (...args: unknown[]) => void calls.push([String(name), args]),
  });
}

function agentInput(agent: Agent, more: Partial<AgentMenuInput> = {}): AgentMenuInput {
  return { nodeId: 'n1', agent, clickOpens: 'window', gate: undefined, rounds: [], rename: () => {}, actions: spies(), ...more };
}

const round = (status: ReviewRound['status'], number = 1): ReviewRound => ({
  id: `r${number}`,
  implementer: 'gallery-running',
  round: number,
  reviewer: null,
  head: null,
  status,
  doc: null,
  failedBecause: null,
  createdAt: AT,
  finishedAt: null,
  sentAt: null,
  dismissedAt: null,
});

/** The row with this id, wherever it is in the menu. */
function row(entries: readonly ModelEntry[], id: string): ModelEntry & { label: string } {
  for (const entry of entries) {
    if (entry === 'separator' || 'heading' in entry) continue;
    if (entry.id === id) return entry;
  }
  throw new Error(`no row ${id}`);
}

const running = galleryAgent('running');
const ended: Agent = { ...galleryAgent('done'), endedAt: AT };

describe("an agent's menu", () => {
  it("lists a running agent's rows, in order", () => {
    expect(menuIds(agentMenu(agentInput(running)))).toEqual([
      'expand', 'pop-out', 'pause', 'rename', 'schedule', 'link-issue', 'mute',
      'reasoning', 'reasoning/default', 'reasoning/low', 'reasoning/medium', 'reasoning/high', 'reasoning/xhigh', 'reasoning/max',
      'role', 'role/none', 'role/orchestrator', 'role/implementer', 'role/reviewer', 'role/follow-up-reviewer',
      'role/with-template', 'role/with-template/send-orchestrator', 'role/with-template/send-implementer', 'role/with-template/send-reviewer', 'role/with-template/send-follow-up-reviewer',
      'restart-with', 'start-review', 'run-gate', 'delete',
    ]);
  });

  it('restarts with new launch settings any agent that restarts in place, not a reviewer', () => {
    const actions = spies<AgentMenuInput['actions']>();
    (row(agentMenu(agentInput(running, { actions })), 'restart-with') as { onSelect(): void }).onSelect();
    expect(actions.calls).toEqual([['restartWith', [running]]]);
    expect(menuIds(agentMenu(agentInput(ended)))).toContain('restart-with');
    expect(menuIds(agentMenu(agentInput({ ...running, reviewOf: 'impl' })))).not.toContain('restart-with');
  });

  it("puts Restart with… in a tile's Settings rows, in both tile menus, for any agent that restarts in place", () => {
    const settingsOf = (entries: ModelEntry[], group: string) => menuIds((row(entries, group) as { entries: ModelEntry[] }).entries);
    expect(settingsOf(agentTileMenu(tileInput(running)), 'settings')).toContain('restart-with');
    expect(settingsOf(stateTileMenu(tileInput(running)), 'agent')).toContain('restart-with');
    for (const agent of [{ ...running, reviewOf: 'impl' }, { ...running, shellHarness: 'claude' as const }]) {
      expect(settingsOf(agentTileMenu(tileInput(agent)), 'settings')).not.toContain('restart-with');
      expect(settingsOf(stateTileMenu(tileInput(agent)), 'agent')).not.toContain('restart-with');
    }
  });

  it("offers the reasoning levels its harness takes, its own ticked, and says when it takes a new one", () => {
    const claude = row(agentMenu(agentInput({ ...running, harness: 'claude', effort: 'high' })), 'reasoning') as Extract<ModelEntry, { entries: unknown }>;
    expect(claude).toMatchObject({ label: 'Reasoning', detail: 'High' });
    expect(claude.entries[0]).toEqual({ heading: 'Typed at its prompt between turns' });
    // No harness can be told its own default live: it waits for a restart, and says so.
    expect(claude.entries[1]).toMatchObject({ label: 'Default', hint: 'Applies when the agent restarts' });
    expect(claude.entries.at(-1)).toMatchObject({ label: 'Max', hint: 'Slowest, most usage' });
    const codex = row(agentMenu(agentInput({ ...running, harness: 'codex' })), 'reasoning') as Extract<ModelEntry, { entries: unknown }>;
    expect(codex).toMatchObject({ detail: 'Default', entries: [{ heading: 'Applies when the agent restarts' }, ...['Default', 'Low', 'Medium', 'High', 'Extra high'].map((label) => ({ label }))] });
    expect(menuIds(agentMenu(agentInput(ended)))).toContain('reasoning');
    const actions = spies<AgentMenuInput['actions']>();
    ((row(agentMenu(agentInput(running, { actions })), 'reasoning') as Extract<ModelEntry, { entries: unknown }>).entries as { id?: string; onSelect?(): void }[]).find((entry) => entry.id === 'max')!.onSelect!();
    expect(actions.calls).toEqual([['setEffort', [running.sessionId, 'max']]]);
  });

  it('offers a Codex agent the levels its own model takes, as Codex lists them', async () => {
    const codex = { models: [{ name: 'gpt-deep', efforts: ['low', 'max', 'ultra'] }], efforts: ['low'] };
    const levels = (model: string | null) =>
      menuIds(agentMenu(agentInput({ ...running, harness: 'codex', model }))).filter((id) => id.startsWith('reasoning/'));
    const read = async (models: unknown) => {
      vi.stubGlobal('window', { agentBoard: { agents: { models: async () => models } } });
      await refreshHarnessModels().finally(() => vi.unstubAllGlobals());
    };
    await read({ ...FIXED_MODELS, codex });
    try {
      expect(levels('gpt-deep')).toEqual(['reasoning/default', 'reasoning/low', 'reasoning/max', 'reasoning/ultra']);
      expect(levels(null)).toEqual(['reasoning/default', 'reasoning/low']);
    } finally {
      await read(FIXED_MODELS);
    }
  });

  it('gives a running agent a role, its own ticked, a custom one among them', () => {
    type Sub = Extract<ModelEntry, { entries: unknown }>;
    const roleRow = (agent: Agent, actions = spies<AgentMenuInput['actions']>()) => row(agentMenu(agentInput(agent, { actions })), 'role') as Sub;
    const ticked = (sub: Sub) => (sub.entries as { label?: string; icon?: { type: unknown } }[]).filter((entry) => entry.icon?.type === Check).map((entry) => entry.label);
    const none = roleRow({ ...running, role: null, roleName: null });
    expect(none).toMatchObject({ label: 'Role', detail: 'None', entries: [{ heading: 'Only its role changes; it carries on' }, ...['None', 'Orchestrator', 'Implementer', 'Reviewer', 'Follow-up reviewer'].map((label) => ({ label })), 'separator', { label: 'With its template' }] });
    expect(ticked(none)).toEqual(['None']);
    expect(ticked(roleRow({ ...running, role: 'reviewer', roleName: null }))).toEqual(['Reviewer']);
    const lead = roleRow({ ...running, role: 'custom', roleName: 'orchestrator' });
    expect(lead.detail).toBe('orchestrator');
    expect(ticked(lead)).toEqual(['Orchestrator']);
    // Its own custom role stays offered, so a change can be undone from the same menu.
    const designer = roleRow({ ...running, role: 'custom', roleName: 'designer' });
    expect(ticked(designer)).toEqual(['designer']);
    // Orchestrator is a role like the rest: every agent may already start, message and close agents.
    const hintOf = (agent: Agent) => (roleRow(agent).entries as { id?: string; hint?: string }[]).find((entry) => entry.id === 'orchestrator')!.hint;
    expect(hintOf(running)).toBeUndefined();
    expect(menuIds(agentMenu(agentInput(ended)))).toContain('role');
    const actions = spies<AgentMenuInput['actions']>();
    for (const id of ['orchestrator', 'none', 'follow-up-reviewer']) ((roleRow(running, actions).entries as { id?: string; onSelect?(): void }[]).find((entry) => entry.id === id)!.onSelect!());
    expect(actions.calls).toEqual([
      ['setRole', [running.sessionId, 'orchestrator']],
      ['setRole', [running.sessionId, null]],
      ['setRole', [running.sessionId, 'follow-up-reviewer']],
    ]);
    // With its template ▸ gives the same roles, its own custom one too, and asks for the template to be sent; None has none to send.
    type Row = { id?: string; label?: string; onSelect?(): void; entries?: Row[] };
    const withTemplate = (agent: Agent, spy = spies<AgentMenuInput['actions']>()) => (roleRow(agent, spy).entries as Row[]).find((entry) => entry.id === 'with-template')!.entries!;
    expect(withTemplate({ ...running, role: 'custom', roleName: 'designer' }).flatMap((entry) => (entry.id === undefined ? [] : [entry.label]))).toEqual(['Orchestrator', 'Implementer', 'Reviewer', 'Follow-up reviewer', 'designer']);
    const sends = spies<AgentMenuInput['actions']>();
    for (const id of ['send-orchestrator', 'send-implementer']) withTemplate(running, sends).find((entry) => entry.id === id)!.onSelect!();
    expect(sends.calls).toEqual([
      ['setRole', [running.sessionId, 'orchestrator', true]],
      ['setRole', [running.sessionId, 'implementer', true]],
    ]);
  });

  it('offers to open its window when a click expands it, and the other way round', () => {
    expect(menuIds(agentMenu(agentInput(running, { clickOpens: 'expand' })))[0]).toBe('open-window');
    expect(menuIds(agentMenu(agentInput(running, { clickOpens: 'maximised' })))[0]).toBe('expand');
  });

  it('opens its pop-up from Open while a click opens the pop-up', () => {
    const actions = spies<AgentMenuInput['actions']>();
    const open = row(agentMenu(agentInput(running, { clickOpens: 'popup', actions })), 'open') as { label: string; onSelect(): void };
    expect(open.label).toBe('Open');
    open.onSelect();
    const tileActions = spies<AgentTileMenuInput['actions']>();
    (row(agentTileMenu(tileInput(running, { clickOpens: 'popup', actions: tileActions })), 'open') as { onSelect(): void }).onSelect();
    (row(stateTileMenu(tileInput(running, { clickOpens: 'popup', actions: tileActions })), 'open') as { onSelect(): void }).onSelect();
    expect([...actions.calls, ...tileActions.calls].map(([name]) => name)).toEqual(['popUp', 'popUp', 'popUp']);
  });

  it('folds and wakes an ended agent, with nothing to pause', () => {
    const ids = menuIds(agentMenu(agentInput(ended)));
    expect(ids.slice(0, 4)).toEqual(['expand', 'pop-out', 'fold', 'wake']);
    expect(row(agentMenu(agentInput(ended)), 'wake')).toMatchObject({ label: 'Wake' });
    expect(ids).not.toContain('restart');
    expect(ids).not.toContain('pause');
  });

  it('wakes an agent stopped by a restart, as it wakes a paused one', () => {
    const stopped = menuIds(agentMenu(agentInput({ ...galleryAgent('stopped-by-restart'), endedAt: AT })));
    expect(stopped).toContain('wake');
    expect(stopped).not.toContain('resume');
    expect(menuIds(agentMenu(agentInput({ ...galleryAgent('hibernated'), endedAt: AT })))).toContain('wake');
  });

  it('continues a rate-limited Claude agent on credits', () => {
    expect(menuIds(agentMenu(agentInput({ ...galleryAgent('rate-limited'), harness: 'claude' })))).toContain('continue-on-credits');
  });

  it('runs no gate without a worktree of its own, and none while one runs', () => {
    expect(menuIds(agentMenu(agentInput({ ...running, ownsWorktree: false })))).not.toContain('run-gate');
    const gate = row(agentMenu(agentInput(running, { gate: { status: 'running' } as GateRun })), 'run-gate');
    expect(gate).toMatchObject({ disabled: true, hint: 'It is running: its Gate tab shows it' });
  });

  it("opens a reviewer's review, and starts an implementer's next round", () => {
    expect(menuIds(agentMenu(agentInput({ ...running, reviewOf: 'impl' })))).toContain('open-review');
    expect(menuIds(agentMenu(agentInput({ ...running, reviewOf: 'impl' })))).not.toContain('start-review');
    const entries = agentMenu(agentInput(running, { rounds: [round('ready')] }));
    expect(menuIds(entries)).toContain('open-review');
    expect(row(entries, 'start-review')).toMatchObject({ label: 'Start review round 2', disabled: false });
    expect(row(agentMenu(agentInput(running, { rounds: [round('reviewing')] })), 'start-review')).toMatchObject({ disabled: true, hint: 'Round 1 is still under review.' });
  });

  it('says what its rows change to once set', () => {
    const entries = agentMenu(agentInput({ ...running, muted: true, issue: { id: 'X-1' } as Agent['issue'], schedule: {} as Agent['schedule'] }));
    expect(row(entries, 'mute').label).toBe('Unmute notifications');
    expect(row(entries, 'link-issue').label).toBe('Change issue…');
    expect(row(entries, 'schedule').label).toBe('Edit its clock…');
    expect(row(entries, 'delete')).toMatchObject({ label: 'Delete agent', danger: true });
  });

  it('calls the handler it was given', () => {
    const actions = spies<AgentMenuInput['actions']>();
    const entries = agentMenu(agentInput(running, { actions }));
    for (const id of ['expand', 'mute', 'delete']) (row(entries, id) as { onSelect(): void }).onSelect();
    expect(actions.calls).toEqual([
      ['expand', ['n1']],
      ['setMuted', [running.sessionId, true]],
      ['deleteAgent', [running.sessionId]],
    ]);
  });
});

/** A tile's board handlers, remembering what was called into `calls`: none to connect or pin it unless given. */
function boardSpies(calls: [string, unknown[]][] = [], more: Partial<TileBoardActions> = {}): TileBoardActions {
  const remember = (name: string) => (...args: unknown[]) => void calls.push([name, args]);
  return { askClaude: remember('askClaude'), restack: remember('restack'), copy: remember('copy'), show: remember('show'), ...more };
}

function tileInput(agent: Agent, more: Partial<AgentTileMenuInput> = {}): AgentTileMenuInput {
  return { ...agentInput(agent), actions: spies(), board: boardSpies(), related: [], review: undefined, shows: 'explicit', ...more };
}

/** The ids of a menu's top level alone. */
const topIds = (entries: readonly ModelEntry[]) => entries.flatMap((entry) => (entry === 'separator' || 'heading' in entry ? [] : [entry.id]));

describe("an agent's menu in its pop-up: its tab's ⋯, and a lone agent's header ⋯", () => {
  const popUpInput = (agent: Agent, more: Partial<PopUpAgentMenuInput> = {}): PopUpAgentMenuInput => ({ ...agentInput(agent), actions: spies(), ...more });
  const labels = (entries: readonly ModelEntry[]) => entries.map((entry) => (entry === 'separator' ? '---' : 'heading' in entry ? `# ${entry.heading}` : entry.label));

  it('names the agent, runs it first, then the session, and Delete agent comes last', () => {
    const gatedAgent: Agent = { ...galleryAgent('running'), worktree: '/w/builder', name: 'Builder' };
    expect(labels(popUpAgentMenu(popUpInput(gatedAgent, { rounds: [round('ready')], openBeside: [{ id: 'b2', label: 'Reviewer', onSelect: () => {} }] })))).toEqual([
      '# Builder',
      'Pause',
      'Run gate',
      'Open beside…',
      'Open review',
      'Pop out',
      '---',
      'Interrupt',
      'Rename',
      'Restart agent',
      'Restart with…',
      'Stop session',
      '---',
      'Schedule…',
      'Link issue…',
      'Mute notifications',
      'Reasoning',
      'Role',
      'Start review round 2',
      '---',
      'Delete agent',
    ]);
  });

  it('has no Open beside where the pop-up cannot split, Fold for a closed one, and Restart for one that restarts in place', () => {
    // Closed: ended, not by a restart, and no shell's.
    const closed: Agent = { ...ended, name: 'Done one', state: 'idle', shellSessionId: null, shellHarness: null };
    const rows = menuIds(popUpAgentMenu(popUpInput(closed)));
    expect(rows).not.toContain('open-beside');
    expect(rows).not.toContain('interrupt');
    expect(rows).not.toContain('stop');
    expect(rows.indexOf('wake')).toBeLessThan(rows.indexOf('pop-out'));
    // Wake in a new conversation right under Wake, and once.
    expect(rows.indexOf('wake-fresh')).toBe(rows.indexOf('wake') + 1);
    expect(rows.filter((id) => id === 'wake-fresh')).toHaveLength(1);
    expect(menuIds(popUpAgentMenu(popUpInput(running)))).not.toContain('wake-fresh');
    expect(rows).toContain('fold');
    expect(rows.indexOf('fold')).toBeGreaterThan(rows.indexOf('pop-out'));
    expect(rows.at(-1)).toBe('delete');
    // Restarts in place: running, no review's, no shell's.
    const restarts = menuIds(popUpAgentMenu(popUpInput({ ...running, harness: 'claude', claudeSessionId: 'c1', endedAt: null, reviewOf: null, shellHarness: null } as Agent)));
    expect(restarts).toContain('restart');
    expect(restarts.indexOf('restart')).toBe(restarts.indexOf('rename') + 1);
  });

  it('wires each row, Rename and Open beside to what the pop-up gave it', () => {
    const actions = spies<PopUpAgentMenuInput['actions']>();
    const rename = () => void actions.calls.push(['rename', []]);
    const openBeside = [{ id: 'b2', label: 'Reviewer', onSelect: () => void actions.calls.push(['openBeside', ['b2']]) }];
    const agent = { ...galleryAgent('running'), sessionId: 'a1', worktree: '/w/a1' };
    const wired = wiring(popUpAgentMenu(popUpInput(agent, { actions, rename, openBeside })), actions.calls);
    expect(wired).toContain('open-beside/beside-b2 → openBeside("b2")');
    expect(wired).toContain('rename → rename()');
    expect(wired).toContain('interrupt → interruptAgent("a1")');
    expect(wired).toContain('stop → stopAgent("a1")');
    expect(wired).toContain('delete → deleteAgent("a1")');
    const ids = menuIds(popUpAgentMenu(popUpInput(agent, { actions, rename, openBeside })));
    expect(ids.length).toBe(new Set(ids).size);
  });
});

describe("an agent's menu in its pop-up split", () => {
  const popUpInput = (agent: Agent, more: Partial<PopUpAgentMenuInput> = {}): PopUpAgentMenuInput => ({ ...agentInput(agent), actions: spies(), ...more });

  it('lists the agents Open beside… offers, in the order given', () => {
    const agent = { ...galleryAgent('running'), sessionId: 'a1', worktree: '/w/a1' };
    const entries = popUpAgentMenu(popUpInput(agent, { openBeside: [{ id: 'h1', label: 'Reviewer', onSelect: () => {} }, { id: 'z1', label: 'Other', onSelect: () => {} }] }));
    const beside = entries.find((entry) => entry !== 'separator' && 'id' in entry && entry.id === 'open-beside');
    expect(beside !== undefined && beside !== 'separator' && 'entries' in beside ? beside.entries.map((each) => (each !== 'separator' && 'label' in each ? each.label : '')) : []).toEqual(['Reviewer', 'Other']);
  });

  it('has Close this side in place of Open beside… on a side of the split', () => {
    const actions = spies<PopUpAgentMenuInput['actions']>();
    const agent = { ...galleryAgent('running'), sessionId: 'a1', worktree: '/w/a1' };
    const closeSide = () => void actions.calls.push(['closeSide', []]);
    const entries = popUpAgentMenu(popUpInput(agent, { actions, closeSide, openBeside: [{ id: 'h1', label: 'Reviewer', onSelect: () => {} }] }));
    expect(menuIds(entries)).not.toContain('open-beside');
    expect(wiring(entries, actions.calls)).toContain('close-side → closeSide()');
  });

  it("has Open beside on another agent's tab, opening that one on the right", () => {
    const actions = spies<PopUpAgentMenuInput['actions']>();
    const agent = { ...galleryAgent('running'), sessionId: 'h1', worktree: '/w/h1' };
    const openBesideThis = () => void actions.calls.push(['openBesideThis', []]);
    const entries = popUpAgentMenu(popUpInput(agent, { actions, openBesideThis }));
    const row = entries.find((entry) => entry !== 'separator' && 'id' in entry && entry.id === 'open-beside');
    expect(row !== undefined && row !== 'separator' && 'label' in row ? row.label : '').toBe('Open beside');
    expect(wiring(entries, actions.calls)).toContain('open-beside → openBesideThis()');
  });
});

describe("an agent tile's menu, grouped", () => {
  it("leads with how to open it, then groups its rows: run, settings, review and gate, arrange, ask, copy, delete", () => {
    const entries = agentTileMenu(tileInput(running));
    expect(topIds(entries)).toEqual(['expand', 'pop-out', 'run', 'settings', 'review', 'arrange', 'ask', 'copy', 'delete']);
    expect(menuIds(entries)).toEqual([
      'expand', 'pop-out',
      'run', 'run/interrupt', 'run/pause', 'run/stop',
      'settings', 'settings/rename', 'settings/schedule', 'settings/link-issue', 'settings/mute',
      'settings/reasoning', 'settings/reasoning/default', 'settings/reasoning/low', 'settings/reasoning/medium', 'settings/reasoning/high', 'settings/reasoning/xhigh', 'settings/reasoning/max',
      'settings/role', 'settings/role/none', 'settings/role/orchestrator', 'settings/role/implementer', 'settings/role/reviewer', 'settings/role/follow-up-reviewer',
      'settings/role/with-template', 'settings/role/with-template/send-orchestrator', 'settings/role/with-template/send-implementer', 'settings/role/with-template/send-reviewer',
      'settings/role/with-template/send-follow-up-reviewer',
      'settings/restart-with',
      'review', 'review/open-pr', 'review/start-review', 'review/run-gate',
      'arrange', 'arrange/front', 'arrange/forward', 'arrange/backward', 'arrange/back', 'arrange/align', 'arrange/pin-expanded',
      'ask',
      'copy', 'copy/branch', 'copy/worktree', 'copy/session-id', 'copy/save-prefab',
      'delete',
    ]);
  });

  /** The rows of the submenu with this id. */
  const sub = (entries: readonly ModelEntry[], id: string) => (row(entries, id) as Extract<ModelEntry, { entries: unknown }>).entries;
  const paused: Agent = { ...galleryAgent('hibernated'), endedAt: AT };
  const asking: Agent = { ...galleryAgent('waiting'), ask: {} as Agent['ask'] };
  const reviewer: Agent = { ...galleryAgent('idle'), reviewOf: 'impl', pullRequests: [] };

  it('leads with its next step: where to answer its question, Wake while paused, a review once its doc is in', () => {
    expect(topIds(agentTileMenu(tileInput(asking)))[0]).toBe('go-to-question');
    expect(topIds(agentTileMenu(tileInput({ ...galleryAgent('needs-permission'), permissions: [{}] as Agent['permissions'] })))[0]).toBe('go-to-question');
    expect(topIds(agentTileMenu(tileInput(paused)))[0]).toBe('wake');
    expect(topIds(agentTileMenu(tileInput(reviewer, { review: { ...round('ready'), reviewer: reviewer.sessionId } })))[0]).toBe('open-review');
    // A paused reviewer with its doc in is woken first.
    expect(topIds(agentTileMenu(tileInput({ ...paused, reviewOf: 'impl' }, { review: round('ready') })))[0]).toBe('wake');
  });

  it('has no next step when nothing waits on the user: a turn that has ended, a review still being written', () => {
    expect(topIds(agentTileMenu(tileInput(galleryAgent('waiting'))))[0]).toBe('expand');
    expect(topIds(agentTileMenu(tileInput(running)))[0]).toBe('expand');
    expect(topIds(agentTileMenu(tileInput(reviewer, { review: round('reviewing') })))[0]).toBe('expand');
  });

  it('goes to its question in its pop-up while a click opens the pop-up', () => {
    const actions = spies<AgentTileMenuInput['actions']>();
    (row(agentTileMenu(tileInput(asking, { actions, clickOpens: 'popup' })), 'go-to-question') as { onSelect(): void }).onSelect();
    expect(actions.calls.map(([name]) => name)).toEqual(['popUp']);
  });

  it('only opens the place to answer its question, the way a click on the tile does', () => {
    const actions = spies<AgentTileMenuInput['actions']>();
    (row(agentTileMenu(tileInput(asking, { actions })), 'go-to-question') as { onSelect(): void }).onSelect();
    (row(agentTileMenu(tileInput(asking, { actions, clickOpens: 'expand' })), 'go-to-question') as { onSelect(): void }).onSelect();
    expect(actions.calls.map(([name]) => name)).toEqual(['openAgent', 'expand']);
  });

  it('interrupts only mid-turn, and stops its session apart from the rest, as its window does', () => {
    expect(sub(agentTileMenu(tileInput(running)), 'run')).toMatchObject([
      { id: 'interrupt', label: 'Interrupt', disabled: false, hint: 'Interrupt what it is doing (Ctrl-C)' },
      { id: 'pause', label: 'Pause', disabled: true },
      'separator',
      { id: 'stop', label: 'Stop session', hint: 'End its session; its worktree and branch stay' },
    ]);
    expect(row(sub(agentTileMenu(tileInput(galleryAgent('idle'))), 'run'), 'interrupt')).toMatchObject({ disabled: true, hint: 'It has no turn under way to interrupt' });
  });

  it('stops a paused agent as it is, and carries an ended one on, with nothing to interrupt or stop', () => {
    expect(sub(agentTileMenu(tileInput(paused)), 'run')).toMatchObject([{ id: 'wake-fresh' }, 'separator', { id: 'stop', hint: 'Close it as it is, no longer paused: its worktree and branch stay' }]);
    // An ended agent's Wake leads the menu, as a paused one's does: Run has only Wake in a new conversation left for either.
    expect(topIds(agentTileMenu(tileInput(ended)))[0]).toBe('wake');
    expect(topIds(agentTileMenu(tileInput(ended)))).not.toContain('wake-fresh');
    expect(menuIds(sub(agentTileMenu(tileInput(ended)), 'run'))).toEqual(['wake-fresh']);
    expect(menuIds(sub(agentTileMenu(tileInput({ ...galleryAgent('stopped-by-restart'), endedAt: AT })), 'run'))).toEqual(['wake-fresh']);
    expect(menuIds(sub(agentTileMenu(tileInput({ ...galleryAgent('rate-limited'), harness: 'claude' })), 'run'))).toContain('continue-on-credits');
  });

  it("has no Run for an ended reviewer, whose round ended with it, so no Wake in a new conversation either", () => {
    const reviewer = { ...ended, reviewOf: 'impl' };
    expect(topIds(agentTileMenu(tileInput(reviewer)))).not.toContain('run');
    expect(menuIds(stateTileMenu(tileInput(reviewer)))).not.toContain('wake-fresh');
    expect(menuIds(agentMenu(agentInput(reviewer)))).not.toContain('wake-fresh');
    expect(menuIds(agentMenu(agentInput(reviewer)))).not.toContain('wake');
  });

  it('has no Wake in a new conversation for a reviewer in its round on a clock, which a fresh start would end', () => {
    const reviewer = { ...galleryAgent('scheduled'), reviewOf: 'impl', endedAt: null };
    expect(menuIds(agentMenu(agentInput(reviewer)))).toContain('wake-now');
    expect(menuIds(agentMenu(agentInput(reviewer)))).not.toContain('wake-fresh');
    expect(menuIds(stateTileMenu(tileInput(reviewer)))).not.toContain('wake-fresh');
  });

  it('opens its own pull request, never one its work only went into', () => {
    const own = { number: 7, title: 'Fix the flake', url: '', state: 'open', checks: 'passing' } as Agent['pullRequests'][number];
    expect(row(sub(agentTileMenu(tileInput({ ...running, pullRequests: [own] })), 'review'), 'open-pr')).toMatchObject({ label: 'Open pull request #7', hint: 'Fix the flake' });
    expect(menuIds(sub(agentTileMenu(tileInput({ ...running, pullRequests: [], pushedPullRequests: [own] })), 'review'))).not.toContain('open-pr');
  });

  it('shows the tiles it is linked to', () => {
    const calls: [string, unknown[]][] = [];
    const entries = sub(
      agentTileMenu(tileInput(reviewer, { board: boardSpies(calls), related: [{ sessionId: 'impl', label: 'Show checkout-fix' }] })),
      'review',
    );
    expect(entries).toMatchObject([{ id: 'open-review' }, { id: 'show-impl', label: 'Show checkout-fix' }, 'separator', { id: 'run-gate' }]);
    (row(entries, 'show-impl') as { onSelect(): void }).onSelect();
    expect(calls).toEqual([['show', ['impl']]]);
  });

  it('pins the tile expanded from Arrange, or unpins it; a closed agent has none to pin', () => {
    const calls: [string, unknown[]][] = [];
    const actions = { ...tileInput(running).actions, setPinnedExpanded: (...args: unknown[]) => void calls.push(['setPinnedExpanded', args]) };
    const pin = row(sub(agentTileMenu(tileInput(running, { actions })), 'arrange'), 'pin-expanded') as ModelEntry & { onSelect(): void };
    expect(pin).toMatchObject({ label: 'Keep open', hint: 'It stays open where it is, at its size' });
    pin.onSelect();
    const unpin = row(sub(agentTileMenu(tileInput({ ...running, pinnedExpanded: true }, { actions })), 'arrange'), 'pin-expanded') as ModelEntry & { onSelect(): void };
    expect(unpin).toMatchObject({ label: 'Unpin', hint: 'Then it can be collapsed, moved and resized' });
    unpin.onSelect();
    expect(calls).toEqual([['setPinnedExpanded', [running.sessionId, true]], ['setPinnedExpanded', [running.sessionId, false]]]);
    expect(menuIds(sub(agentTileMenu(tileInput(ended)), 'arrange'))).not.toContain('pin-expanded');
  });

  it('arranges the tile: its z-order, Align for two or more, and where it sits', () => {
    const arrange = sub(agentTileMenu(tileInput(running)), 'arrange');
    expect(row(arrange, 'front')).toMatchObject({ label: 'Bring to front', shortcut: keyText('edit.front') });
    expect(row(arrange, 'align')).toMatchObject({ disabled: true, hint: 'Select two or more to line them up' });
    const placed = sub(agentTileMenu(tileInput(ended, { board: boardSpies([], { connect: () => {}, leadPin: { pinned: true, toggle: () => {} } }) })), 'arrange');
    expect(menuIds(placed).slice(-3)).toEqual(['fold', 'lead-pin', 'connect']);
    expect(row(placed, 'lead-pin').label).toBe('Free from top-left');
    expect(menuIds(sub(agentTileMenu(tileInput(running)), 'arrange'))).not.toContain('follow-rule');
    const calls: [string, unknown[]][] = [];
    const byHand = sub(agentTileMenu(tileInput(running, { board: boardSpies([], { backUnderRule: () => calls.push(['backUnderRule', []]) }) })), 'arrange');
    expect(row(byHand, 'follow-rule')).toMatchObject({ label: 'Put back in place', hint: "The zone's rule lays it out again" });
    (row(byHand, 'follow-rule') as { onSelect(): void }).onSelect();
    expect(calls).toEqual([['backUnderRule', []]]);
    expect(menuIds(sub(agentTileMenu(tileInput(ended)), 'arrange'))).not.toContain('move-to-done');
    const toDone = sub(agentTileMenu(tileInput(ended, { board: boardSpies([], { moveToDone: () => calls.push(['moveToDone', []]) }) })), 'arrange');
    expect(row(toDone, 'move-to-done')).toMatchObject({ label: 'Move to Done', hint: "Folds its finished ticket into the zone's Done line" });
    (row(toDone, 'move-to-done') as { onSelect(): void }).onSelect();
    expect(calls).toEqual([['backUnderRule', []], ['moveToDone', []]]);
  });

  it('moves the tile to another board from where it sits, in both tile menus', () => {
    const moveToBoard: ModelEntry = { id: 'move-to-board', label: 'Move to board', entries: [{ id: 'new-board', label: 'New board…', onSelect: () => {} }] };
    expect(menuIds(sub(agentTileMenu(tileInput(running)), 'arrange'))).not.toContain('move-to-board');
    const input = tileInput(running, { board: boardSpies([], { connect: () => {}, moveToBoard }) });
    expect(menuIds(sub(agentTileMenu(input), 'arrange')).slice(-3)).toEqual(['connect', 'move-to-board', 'move-to-board/new-board']);
    expect(menuIds(sub(stateTileMenu(input), 'board')).slice(-2)).toEqual(['move-to-board', 'move-to-board/new-board']);
  });

  it('copies its branch name, worktree path and session id, and says when it has none, then saves it as a prefab', () => {
    const copy = sub(agentTileMenu(tileInput({ ...running, branch: '', worktree: '/w/fix' })), 'copy');
    expect(copy).toMatchObject([
      { label: 'Branch name', disabled: true, hint: 'It has none' },
      { label: 'Worktree path', detail: '/w/fix' },
      { label: 'Session id', detail: running.sessionId },
      'separator',
      { label: 'Save as prefab…' },
    ]);
  });

  it.each([
    ['running', running],
    ['asking', asking],
    ['paused', paused],
    ['ended', ended],
    ['an ended reviewer with its doc in', { ...ended, reviewOf: 'impl' }],
    ['a rate-limited Claude agent', { ...galleryAgent('rate-limited'), harness: 'claude' } as Agent],
  ])('has ten rows at most when %s', (_name, agent) => {
    const entries = agentTileMenu(tileInput(agent, { review: round('ready'), rounds: [round('ready')], related: [{ sessionId: 'x', label: 'Show x' }] }));
    expect(topIds(entries).length).toBeLessThanOrEqual(10);
    const ids = menuIds(entries);
    expect(ids.length).toBe(new Set(ids).size);
  });
});

describe("a shell's and an external session's menus", () => {
  it("lists a shell's rows", () => {
    const shell = { id: 's1' } as Shell;
    expect(menuIds(shellMenu({ nodeId: 'n1', shell, clickOpens: 'window', rename: () => {}, actions: spies() }))).toEqual(['expand', 'pop-out', 'rename', 'delete']);
  });

  it('moves a shell to another board, under Pop out', () => {
    const shell = { id: 's1' } as Shell;
    const moveToBoard: ModelEntry = { id: 'move-to-board', label: 'Move to board', entries: [{ id: 'new-board', label: 'New board…', onSelect: () => {} }] };
    expect(menuIds(shellMenu({ nodeId: 'n1', shell, clickOpens: 'window', rename: () => {}, actions: spies(), moveToBoard }))).toEqual(['expand', 'pop-out', 'move-to-board', 'move-to-board/new-board', 'rename', 'delete']);
  });

  it("lists an external session's rows", () => {
    expect(menuIds(externalMenu({ id: 'e1' } as ExternalSession, spies()))).toEqual(['resume', 'delete']);
  });
});

const repoZone: Zone = {
  id: 'z1',
  boardId: 'brd_test',
  kind: 'repo',
  repoRoot: '/code/acme',
  folder: '',
  name: 'acme',
  color: ZONE_COLORS[2]!,
  fillOpacity: null,
  x: 0,
  y: 0,
  width: 800,
  height: 600,
  codexBypassHookTrust: false,
  trustsFolder: false,
  boardMcp: true,
  claudeAccount: 'claude',
  codexAccount: 'codex',
  gateCommand: null,
  tracker: null,
  spacing: 'normal',
  layoutMode: 'free',
  layoutRule: 'off',
  lanes: null,
  handPlaced: [], free: [], placements: {}, clusterPlaces: { islands: { at: {}, slots: {}, order: {} }, grid: { at: {}, slots: {}, order: {} } },
  folded: false,
  sizedByHand: false,
  clone: null,
  managedClone: false,
  defaultRepo: null,
  groupFolder: null,
  userFolder: false,
  createdAt: AT,
};
const group: Zone = { ...repoZone, kind: 'unbound', repoRoot: null };

/** The ids of Arrange items ▸: a row per kind, and in each its four places. */
const PLACE_KINDS = ['notes', 'files', 'clocks', 'todos', 'queues', 'steps', 'stickies', 'shapes', 'text'];
const placeIds = (kind: string) => [`place-${kind}`, ...['cluster', 'sidebar', 'top', 'stay'].map((place) => `place-${kind}/place-${kind}-${place}`)];
const PLACEMENT_IDS = ['placements', ...PLACE_KINDS.flatMap(placeIds).map((id) => `placements/${id}`)];

function zoneInput(zone: Zone, more: Partial<ZoneMenuInput> = {}): ZoneMenuInput {
  return { zone, tabRows: [], themeFill: 8, rename: () => {}, actions: spies(), ...more };
}

describe("a zone's ⋯ menu", () => {
  it("lists a repo zone's rows, in order", () => {
    expect(menuIds(zoneMenu(zoneInput(repoZone)))).toEqual([
      'tidy',
      'crew',
      'crew/new-huddle',
      'crew/crew-library',
      'simulator',
      'simulator/simulators-loading',
      'spacing',
      'spacing/layout-free',
      'spacing/layout-spine',
      'spacing/layout-lanes',
      'spacing/layout-shelves',
      'spacing/layout-clusters',
      'spacing/spacing-compact',
      'spacing/spacing-normal',
      'spacing/spacing-roomy',
      ...PLACEMENT_IDS,
      'stage-board',
      'fold',
      'rename',
      'colour',
      'fill-opacity',
      'unbind',
      'trust-folder',
      'board-mcp',
      'gate-command',
      'role-templates',
      'delete',
    ]);
  });

  it('moves the zone, with everything in it, to another board, above Rename', () => {
    const moveToBoard: ModelEntry = { id: 'move-to-board', label: 'Move to board', entries: [{ id: 'new-board', label: 'New board…', onSelect: () => {} }] };
    const ids = menuIds(zoneMenu({ ...zoneInput(repoZone), moveToBoard }));
    expect(ids.slice(ids.indexOf('fold'), ids.indexOf('rename') + 1)).toEqual(['fold', 'move-to-board', 'move-to-board/new-board', 'rename']);
  });

  it("gives a group a default repo in place of Unbind, and a user's folder git init, with no folder to trust", () => {
    const ids = menuIds(zoneMenu(zoneInput({ ...group, userFolder: true })));
    expect(ids).toContain('default-repo');
    expect(ids).toContain('init-repo');
    expect(ids).not.toContain('unbind');
    expect(ids).not.toContain('trust-folder');
  });

  it('leads with Clean up, then its tab\'s rows', () => {
    const tabRows: ModelEntry[] = [{ id: 'tab-new-agent', label: 'New agent', onSelect: () => {} }];
    const entries = zoneMenu(zoneInput(repoZone, { tabRows }));
    expect(menuIds(entries).slice(0, 7)).toEqual(['tidy', 'tab-new-agent', 'crew', 'crew/new-huddle', 'crew/crew-library', 'simulator', 'simulator/simulators-loading']);
    expect(entries[1]).toBe('separator');
    expect(entries[5]).toBe('separator');
  });

  it('offers to undo a Clean up while it is the step an undo would take back', () => {
    const actions = spies<ProjectContextMenuInput['actions']>();
    const undoable = new Proxy(actions, { get: (target, name) => (name === 'cleanUpUndoable' ? () => true : Reflect.get(target, name)) });
    const entries = zoneMenu(zoneInput(repoZone, { actions: undoable }));
    expect(menuIds(entries).slice(0, 2)).toEqual(['tidy', 'undo-clean-up']);
    (row(entries, 'undo-clean-up') as { onSelect(): void }).onSelect();
    expect(actions.calls).toEqual([['undo', []]]);
    expect(menuIds(zoneMenu(zoneInput(repoZone)))).not.toContain('undo-clean-up');
  });

  it('offers a crew from each prefab in the library, yours first, and the library itself', () => {
    library.current = [
      { name: 'Plain agent', icon: 'agent', builtIn: true, members: [] },
      { name: 'Docs pass', icon: 'review', builtIn: false, members: [] },
    ] as unknown as LibraryPrefab[];
    const actions = spies<ProjectContextMenuInput['actions']>();
    const crew = row(zoneMenu(zoneInput(repoZone, { actions })), 'crew') as { entries: ModelEntry[] };
    library.current = [];
    expect(menuIds(crew.entries)).toEqual(['new-huddle', 'crew-Docs pass', 'crew-Plain agent', 'crew-library']);
    // A line after a new huddle, between yours and the built-ins, and before the library.
    expect(crew.entries.filter((entry) => entry === 'separator')).toHaveLength(3);
    expect(crew.entries.filter((entry) => entry !== 'separator' && 'heading' in entry)).toEqual([{ heading: 'Your prefabs' }, { heading: 'Built in' }]);
    (row(crew.entries, 'crew-Docs pass') as { onSelect(): void }).onSelect();
    (row(crew.entries, 'crew-library') as { onSelect(): void }).onSelect();
    expect(actions.calls).toEqual([
      ['startCrew', ['Docs pass', repoZone]],
      ['crewLibrary', [repoZone]],
    ]);
  });

  it("holds only its tab's rows while it clones", () => {
    const tabRows: ModelEntry[] = [{ id: 'tab-cancel-clone', label: 'Cancel clone', onSelect: () => {} }];
    expect(zoneMenu(zoneInput({ ...repoZone, clone: {} as Zone['clone'] }, { tabRows }))).toEqual(tabRows);
  });

  it('fills from the theme until it has a fill of its own', () => {
    expect(row(zoneMenu(zoneInput(repoZone)), 'fill-opacity')).toMatchObject({ value: 8 });
    expect(row(zoneMenu(zoneInput({ ...repoZone, fillOpacity: 30 })), 'fill-opacity')).toMatchObject({ value: 30 });
  });

  it('calls the handler it was given', () => {
    const actions = spies<ProjectContextMenuInput['actions']>();
    const entries = zoneMenu(zoneInput(repoZone, { actions }));
    for (const id of ['tidy', 'board-mcp', 'delete']) (row(entries, id) as { onSelect(): void }).onSelect();
    expect(actions.calls).toEqual([
      ['tidy', [repoZone]],
      ['setBoardMcp', [repoZone, false]],
      ['deleteZone', [repoZone]],
    ]);
  });
});

describe("a zone's tab chips, folded into ⋯", () => {
  const ids = (zone: Zone) =>
    Object.entries(zoneTabEntries(zone, undefined, spies()))
      .filter(([, entry]) => entry !== undefined)
      .map(([chip]) => chip);

  it("offers a repo zone's tracker, new agent and shell, with Tidy left to ⋯", () => {
    expect(ids(repoZone)).toEqual(['tracker', 'agent', 'shell']);
  });

  it("offers a group's binding, a tracker's issues, and a clone's Cancel and Tidy, with a group's default repo left to ⋯ until it clones", () => {
    expect(ids({ ...group, defaultRepo: '/code/web' })).toEqual(['tracker', 'bind', 'agent', 'shell']);
    expect(ids({ ...group, defaultRepo: '/code/web', clone: {} as Zone['clone'] })).toEqual(['default-repo', 'cancel-clone', 'tracker', 'agent', 'shell', 'tidy']);
    expect(ids({ ...repoZone, tracker: { provider: 'github', scope: 'acme/web' } as Zone['tracker'] })).toContain('issue');
    expect(ids({ ...repoZone, clone: {} as Zone['clone'] })).toEqual(['cancel-clone', 'tracker', 'agent', 'shell', 'tidy']);
  });

  const rows = (zone: Zone, folded: ZoneTabChip[] = []) => menuIds(zoneTabRows(zoneTabEntries(zone, undefined, spies()), new Set(folded))).filter((id) => !id.includes('/'));
  const tracked = { provider: 'github', scope: 'acme/web' } as Zone['tracker'];

  it('always has a row for each tool the tab hides at rest, folded or not', () => {
    expect(rows(repoZone)).toEqual(['tab-new-shell', 'tab-tracker']);
    expect(rows({ ...repoZone, tracker: tracked })).toEqual(['tab-new-shell', 'tab-tracker', 'tab-add-issue']);
    expect(rows({ ...group, defaultRepo: '/code/web' })).toEqual(['tab-new-shell', 'tab-bind', 'tab-tracker']);
    expect(rows({ ...repoZone, clone: {} as Zone['clone'] })).toEqual(['tab-new-shell', 'tab-tracker', 'tab-tidy']);
  });

  it("has a row for what the tab shows at rest, New agent and a clone's Cancel, only once it folds", () => {
    expect(rows(repoZone, ['fold', 'tidy', 'tracker', 'shell', 'agent'])).toEqual(['tab-new-agent', 'tab-new-shell', 'tab-tracker']);
    expect(rows({ ...repoZone, clone: {} as Zone['clone'] }, ['agent', 'cancel-clone'])).toEqual(['tab-cancel-clone', 'tab-new-agent', 'tab-new-shell', 'tab-tracker', 'tab-tidy']);
  });

  it('has no two rows in ⋯ that do the same thing, with every chip folded', () => {
    for (const zone of [repoZone, { ...repoZone, tracker: tracked }, group, { ...group, defaultRepo: '/code/web' }, { ...group, defaultRepo: '/code/web', clone: {} as Zone['clone'] }]) {
      const { actions, rename } = recording();
      const tabRows = zoneTabRows(zoneTabEntries(zone, undefined, actions), new Set(TAB_FOLD_ORDER));
      // Its own rows, not its submenus': Bind… › a tracker opens the picker Issues does, from a list of what to bind.
      const done = wiring(zoneMenu({ zone, tabRows, themeFill: 8, rename, actions }), actions.calls)
        .filter((line) => !line.split(' → ')[0]!.includes('/'))
        .map((line) => line.split(' → ')[1]);
      expect(done).toContain(`newShell(#${zone.id})`);
      expect(done.filter((made, at) => done.indexOf(made) !== at)).toEqual([]);
    }
  });

  it("says why a zone can't start agents", () => {
    expect(zoneTabEntries(repoZone, 'Still cloning', spies()).agent).toMatchObject({ disabled: true, hint: 'Still cloning' });
  });
});

describe("a zone's Add stage board", () => {
  it('adds one, and is there but not to choose while the zone has one', () => {
    const actions = spies<ZoneMenuInput['actions']>();
    const add = row(zoneMenu(zoneInput(repoZone, { actions })), 'stage-board') as { disabled: boolean; onSelect(): void };
    expect(add).toMatchObject({ label: 'Add stage board', disabled: false });
    add.onSelect();
    expect(actions.calls).toEqual([['addStageBoard', [repoZone]]]);
    expect(row(zoneMenu({ ...zoneInput(repoZone), stageBoard: true }), 'stage-board')).toMatchObject({ disabled: true, hint: expect.stringMatching(/has one already/) });
  });

  it('is not offered in a zone laid out by status, whose shelves say the same', () => {
    for (const layoutMode of ['shelves', 'clusters'] as const) expect(menuIds(zoneMenu(zoneInput({ ...repoZone, layoutMode })))).not.toContain('stage-board');
  });
});

describe("a zone's tab menus", () => {
  it('disables every Tidy on status shelves, saying why: it would move the tiles folded into stacks; in clusters it lays them out afresh', () => {
    const shelved = { ...repoZone, layoutMode: 'shelves' as const };
    const why = { disabled: true, hint: expect.stringMatching(/folded into stacks/) };
    expect(row(tidyMenu(shelved, undefined, spies()), 'tidy')).toMatchObject(why);
    expect(row(zoneMenu(zoneInput(shelved)), 'tidy')).toMatchObject(why);
    const clustersTidy = row(tidyMenu({ ...repoZone, layoutMode: 'clusters' }, undefined, spies()), 'tidy');
    expect(clustersTidy).toMatchObject({ hint: expect.stringMatching(/clusters laid out afresh/) });
    expect(clustersTidy).not.toHaveProperty('disabled');
    expect(row(tidyMenu(repoZone, undefined, spies()), 'tidy')).not.toHaveProperty('disabled');
    const ruled = { ...repoZone, layoutRule: 'lanes' as const };
    expect(row(tidyMenu(ruled, undefined, spies()), 'tidy')).toMatchObject({ disabled: true, hint: 'The zone lays its tiles out by its rule' });
    expect(row(zoneMenu(zoneInput(ruled)), 'tidy')).toMatchObject({ disabled: true });
    // Spine keeps where each band went: Tidy lays them out afresh.
    expect(row(tidyMenu({ ...repoZone, layoutRule: 'spine' }, undefined, spies()), 'tidy')).not.toHaveProperty('disabled');
  });

  it('offers the rule and the views in one Layout list, the one in use ticked', () => {
    const layouts = (zone: Zone) => tidyMenu(zone, undefined, spies()).filter((entry) => typeof entry === 'object' && 'id' in entry && entry.id.startsWith('layout-'));
    expect(layouts(repoZone)).toMatchObject([
      { id: 'layout-free', label: 'Free', checked: true },
      { id: 'layout-spine', label: 'Spine', hint: 'The lead at the left, a band per ticket in columns beside it', checked: false },
      { id: 'layout-lanes', label: 'Lanes by ticket', hint: 'A lane per ticket, kept as work comes and goes', checked: false },
      { id: 'layout-shelves', label: 'Status shelves', checked: false },
      { id: 'layout-clusters', label: 'Clusters', checked: false },
    ]);
    expect(layouts({ ...repoZone, layoutRule: 'lanes' }).map((entry) => (entry as { checked: boolean }).checked)).toEqual([false, false, true, false, false]);
    expect(layouts({ ...repoZone, layoutRule: 'spine' }).map((entry) => (entry as { checked: boolean }).checked)).toEqual([false, true, false, false, false]);
  });

  it("offers where an arrange places each kind of the zone's items, the zone's own ticked, and keeps a pick as the zone's", () => {
    const actions = spies<ZoneMenuInput['actions']>();
    const placed = { ...repoZone, placements: { todos: 'sidebar' as const } };
    const items = row(zoneMenu(zoneInput(placed, { actions })), 'placements') as { label: string; entries: ModelEntry[] };
    expect(items.label).toBe('Arrange items');
    expect(menuIds(items.entries)).toEqual(PLACE_KINDS.flatMap(placeIds));
    // Each kind says where it goes now: the zone's own pick, else where every zone puts it.
    expect(row(items.entries, 'place-notes')).toMatchObject({ label: 'Agent notes', detail: 'Beside its agent' });
    expect(row(items.entries, 'place-todos')).toMatchObject({ label: 'To-dos', detail: 'Down the side' });
    expect(row(items.entries, 'place-clocks')).toMatchObject({ label: 'Clocks', detail: 'Under the top row' });
    expect(row(items.entries, 'place-stickies')).toMatchObject({ label: 'Stickies', detail: 'Where it is' });
    const todos = (row(items.entries, 'place-todos') as { entries: ModelEntry[] }).entries;
    expect(todos.map((entry) => (entry as { checked: boolean }).checked)).toEqual([false, true, false, false]);
    (row(todos, 'place-todos-top') as { onSelect(): void }).onSelect();
    expect(actions.calls).toEqual([['setPlacement', [placed, 'todos', 'top']]]);
  });

  it('lists Tidy ▾: Tidy now, its layouts, its spacings, and the spacing for new zones', () => {
    expect(menuIds(tidyMenu(repoZone, undefined, spies()))).toEqual(['tidy', 'layout-free', 'layout-spine', 'layout-lanes', 'layout-shelves', 'layout-clusters', 'spacing-compact', 'spacing-normal', 'spacing-roomy', 'new-zone-spacing']);
    expect(row(tidyMenu(repoZone, 'roomy', spies()), 'new-zone-spacing')).toMatchObject({ detail: 'Roomy · Settings' });
  });

  it("lists a group's ways to be bound, in the tab's Bind… and its folded row alike", () => {
    expect(menuIds(bindEntries(group, spies()))).toEqual(['repo', 'project', 'tracker']);
    expect(menuIds([zoneTabEntries(group, undefined, spies()).bind!])).toEqual(['tab-bind', 'tab-bind/repo', 'tab-bind/project', 'tab-bind/tracker']);
  });

  it("offers a blank agent first beside + agent, then yours newest first, the built-ins, and a way to make one, describe one or open the library", () => {
    const now = Date.parse('2026-11-16T12:00:00Z');
    const one = { harness: 'claude', model: 'opus', starts: 'prompt' };
    library.current = [
      { name: 'Huddle', icon: 'ticket', builtIn: true, editedAt: null, members: [one] },
      { name: 'Builder', icon: 'agent', builtIn: false, editedAt: '2026-11-01T00:00:00Z', members: [one] },
      { name: 'Reviewer', icon: 'review', builtIn: false, editedAt: '2026-11-16T09:00:00Z', members: [{ ...one, model: null }, one] },
    ] as unknown as LibraryPrefab[];
    const actions = spies<ZoneBindingActions & { newAgent(zone: Zone): void }>();
    const entries = newAgentMenu(repoZone, undefined, actions, now);
    library.current = [];
    expect(menuIds(entries)).toEqual(['new-agent', 'crew-Reviewer', 'crew-Builder', 'crew-Huddle', 'make-prefab', 'describe-crew', 'crew-library']);
    expect(row(entries, 'describe-crew')).toMatchObject({ label: 'Describe a crew…' });
    expect(row(entries, 'new-agent')).toMatchObject({ label: 'Blank huddle', shortcut: '⏎' });
    expect(entries.filter((entry) => typeof entry === 'object' && 'heading' in entry)).toEqual([{ heading: 'Your prefabs' }, { heading: 'Built in' }]);
    // Saved in the last day is new; each is one line, its count of agents at the end.
    expect(row(entries, 'crew-Reviewer')).toMatchObject({ badge: 'new', detail: '2 agents', aside: { label: 'Change Reviewer' } });
    expect(row(entries, 'crew-Builder')).toMatchObject({ detail: '1 agent' });
    for (const id of ['crew-Reviewer', 'crew-Builder', 'crew-Huddle']) expect(row(entries, id)).not.toHaveProperty('hint');
    expect(row(entries, 'crew-Builder')).not.toHaveProperty('badge');
    expect(row(entries, 'crew-Huddle')).toMatchObject({ aside: { label: 'Duplicate Huddle to change it' } });
    expect(row(entries, 'crew-library')).toMatchObject({ label: 'Crew library…' });
    for (const id of ['new-agent', 'crew-Reviewer', 'crew-Huddle', 'make-prefab', 'describe-crew', 'crew-library']) (row(entries, id) as { onSelect(): void }).onSelect();
    for (const id of ['crew-Builder', 'crew-Huddle']) (row(entries, id) as { aside: { onSelect(): void } }).aside.onSelect();
    expect(actions.calls).toEqual([
      ['newAgent', [repoZone]],
      ['startCrew', ['Reviewer', repoZone]],
      ['startCrew', ['Huddle', repoZone]],
      ['editPrefab', [null]],
      ['describeCrew', [repoZone]],
      ['crewLibrary', [repoZone]],
      ['editPrefab', [expect.objectContaining({ name: 'Builder' })]],
      ['editPrefab', [expect.objectContaining({ name: 'Huddle' })]],
    ]);
  });

  it('greys the blank agent and every prefab, saying why, where the zone can start no agent', () => {
    library.current = [{ name: 'Plain agent', icon: 'agent', builtIn: true, members: [] }] as unknown as LibraryPrefab[];
    const entries = newAgentMenu(repoZone, 'Still cloning', spies());
    library.current = [];
    expect(row(entries, 'new-agent')).toMatchObject({ disabled: true, hint: 'Still cloning' });
    expect(row(entries, 'crew-Plain agent')).toMatchObject({ disabled: true, hint: 'Still cloning' });
    expect(row(entries, 'crew-library')).not.toHaveProperty('disabled');
  });
});

/** The key a shortcut is, by its id in the key registry: the same on every platform. */
const SHORTCUTS = new Map([
  [keyText('tile.rename'), 'tile.rename'],
  [runGateShortcut(), 'window.runGate'],
]);

/**
 * What each row says and how it is drawn, without its icon or handler: its id and label, and its shortcut, enabled
 * rule, danger flag, hint, choice and detail where it has them. Submenus are shown in full.
 */
/**
 * The rows under Arrange items ▸ with only its first kind: every kind's row is the same but for its name, so one stands
 * for them in a whole menu's pins (the kinds and their ids are pinned in `PLACEMENT_IDS`, every kind's handler below).
 */
const firstKind = (entry: Extract<ModelEntry, { entries: readonly ModelEntry[] }>) => (entry.id === 'placements' ? entry.entries.slice(0, 1) : entry.entries);

function fields(entries: readonly ModelEntry[]): unknown[] {
  return entries.map((entry) => {
    if (entry === 'separator' || 'heading' in entry) return entry;
    const shown: Record<string, unknown> = { id: entry.id, label: entry.label };
    if ('shortcut' in entry && entry.shortcut !== undefined) shown.shortcut = SHORTCUTS.get(entry.shortcut) ?? entry.shortcut;
    for (const key of ['disabled', 'danger', 'hint', 'checked', 'detail'] as const) {
      if (key in entry && (entry as Record<string, unknown>)[key] !== undefined) shown[key] = (entry as Record<string, unknown>)[key];
    }
    if ('entries' in entry) shown.entries = fields(firstKind(entry));
    if ('swatches' in entry) shown.swatches = { count: entry.swatches.length, pressed: entry.swatches.filter((swatch) => swatch.pressed).map((swatch) => swatch.name) };
    if ('onCommit' in entry) shown.slider = { value: entry.value, min: entry.min, max: entry.max, step: entry.step, shown: entry.format(entry.value) };
    return shown;
  });
}

/** The zone's ⋯ with every chip of its tab folded into it, the most needed first, as the tab folds them. */
function foldedZoneMenu(zone: Zone): ModelEntry[] {
  const tab = zoneTabEntries(zone, undefined, spies());
  return zoneMenu(zoneInput(zone, { tabRows: zoneTabRows(tab, new Set(TAB_FOLD_ORDER)) }));
}

describe("every row's fields", () => {
  it("pins a running agent's menu", () => {
    expect(fields(agentMenu(agentInput(running)))).toMatchInlineSnapshot(`
      [
        {
          "id": "expand",
          "label": "Expand in place",
        },
        {
          "id": "pop-out",
          "label": "Pop out",
        },
        {
          "disabled": true,
          "hint": "It is mid-turn: finish its turn first",
          "id": "pause",
          "label": "Pause",
        },
        "separator",
        {
          "id": "rename",
          "label": "Rename",
          "shortcut": "tile.rename",
        },
        {
          "id": "schedule",
          "label": "Schedule…",
        },
        {
          "id": "link-issue",
          "label": "Link issue…",
        },
        {
          "id": "mute",
          "label": "Mute notifications",
        },
        {
          "detail": "Default",
          "entries": [
            {
              "heading": "Typed at its prompt between turns",
            },
            {
              "hint": "Applies when the agent restarts",
              "id": "default",
              "label": "Default",
            },
            {
              "hint": "Fastest, least usage",
              "id": "low",
              "label": "Low",
            },
            {
              "id": "medium",
              "label": "Medium",
            },
            {
              "id": "high",
              "label": "High",
            },
            {
              "id": "xhigh",
              "label": "Extra high",
            },
            {
              "hint": "Slowest, most usage",
              "id": "max",
              "label": "Max",
            },
          ],
          "id": "reasoning",
          "label": "Reasoning",
        },
        {
          "detail": "None",
          "entries": [
            {
              "heading": "Only its role changes; it carries on",
            },
            {
              "id": "none",
              "label": "None",
            },
            {
              "id": "orchestrator",
              "label": "Orchestrator",
            },
            {
              "id": "implementer",
              "label": "Implementer",
            },
            {
              "id": "reviewer",
              "label": "Reviewer",
            },
            {
              "id": "follow-up-reviewer",
              "label": "Follow-up reviewer",
            },
            "separator",
            {
              "entries": [
                {
                  "heading": "Gives the role and sends the role's template as a message",
                },
                {
                  "id": "send-orchestrator",
                  "label": "Orchestrator",
                },
                {
                  "id": "send-implementer",
                  "label": "Implementer",
                },
                {
                  "id": "send-reviewer",
                  "label": "Reviewer",
                },
                {
                  "id": "send-follow-up-reviewer",
                  "label": "Follow-up reviewer",
                },
              ],
              "id": "with-template",
              "label": "With its template",
            },
          ],
          "id": "role",
          "label": "Role",
        },
        {
          "hint": "Env vars it starts with; carries on its conversation",
          "id": "restart-with",
          "label": "Restart with…",
        },
        "separator",
        {
          "disabled": false,
          "id": "start-review",
          "label": "Review its work",
        },
        {
          "disabled": false,
          "hint": "Run its zone's gate command in its worktree",
          "id": "run-gate",
          "label": "Run gate",
          "shortcut": "window.runGate",
        },
        "separator",
        {
          "danger": true,
          "id": "delete",
          "label": "Delete agent",
        },
      ]
    `);
  });

  it("pins an idle agent's menu, with a gate running", () => {
    expect(fields(agentMenu(agentInput(galleryAgent('idle'), { gate: { status: 'running' } as GateRun, rounds: [round('ready')] })))).toMatchInlineSnapshot(`
      [
        {
          "id": "expand",
          "label": "Expand in place",
        },
        {
          "id": "pop-out",
          "label": "Pop out",
        },
        {
          "disabled": false,
          "hint": "Hibernate it to free its memory: Wake, or a message, starts it again in its conversation",
          "id": "pause",
          "label": "Pause",
        },
        "separator",
        {
          "id": "rename",
          "label": "Rename",
          "shortcut": "tile.rename",
        },
        {
          "id": "schedule",
          "label": "Schedule…",
        },
        {
          "id": "link-issue",
          "label": "Link issue…",
        },
        {
          "id": "mute",
          "label": "Mute notifications",
        },
        {
          "detail": "Default",
          "entries": [
            {
              "heading": "Applies when the agent restarts",
            },
            {
              "id": "default",
              "label": "Default",
            },
            {
              "hint": "Fastest, least usage",
              "id": "low",
              "label": "Low",
            },
            {
              "id": "medium",
              "label": "Medium",
            },
            {
              "id": "high",
              "label": "High",
            },
            {
              "id": "xhigh",
              "label": "Extra high",
            },
          ],
          "id": "reasoning",
          "label": "Reasoning",
        },
        {
          "detail": "None",
          "entries": [
            {
              "heading": "Only its role changes; it carries on",
            },
            {
              "id": "none",
              "label": "None",
            },
            {
              "id": "orchestrator",
              "label": "Orchestrator",
            },
            {
              "id": "implementer",
              "label": "Implementer",
            },
            {
              "id": "reviewer",
              "label": "Reviewer",
            },
            {
              "id": "follow-up-reviewer",
              "label": "Follow-up reviewer",
            },
            "separator",
            {
              "entries": [
                {
                  "heading": "Gives the role and sends the role's template as a message",
                },
                {
                  "id": "send-orchestrator",
                  "label": "Orchestrator",
                },
                {
                  "id": "send-implementer",
                  "label": "Implementer",
                },
                {
                  "id": "send-reviewer",
                  "label": "Reviewer",
                },
                {
                  "id": "send-follow-up-reviewer",
                  "label": "Follow-up reviewer",
                },
              ],
              "id": "with-template",
              "label": "With its template",
            },
          ],
          "id": "role",
          "label": "Role",
        },
        {
          "hint": "Env vars it starts with; carries on its conversation",
          "id": "restart-with",
          "label": "Restart with…",
        },
        "separator",
        {
          "id": "open-review",
          "label": "Open review",
        },
        {
          "disabled": false,
          "id": "start-review",
          "label": "Start review round 2",
        },
        {
          "disabled": true,
          "hint": "It is running: its Gate tab shows it",
          "id": "run-gate",
          "label": "Run gate",
          "shortcut": "window.runGate",
        },
        "separator",
        {
          "danger": true,
          "id": "delete",
          "label": "Delete agent",
        },
      ]
    `);
  });

  it("pins an ended agent's menu, and a paused one's", () => {
    expect(fields(agentMenu(agentInput(ended)))).toMatchInlineSnapshot(`
      [
        {
          "id": "expand",
          "label": "Expand in place",
        },
        {
          "id": "pop-out",
          "label": "Pop out",
        },
        {
          "id": "fold",
          "label": "Fold",
        },
        {
          "hint": "Start it again in its worktree, carrying on its conversation",
          "id": "wake",
          "label": "Wake",
        },
        {
          "id": "wake-fresh",
          "label": "Wake in a new conversation",
        },
        "separator",
        {
          "id": "rename",
          "label": "Rename",
          "shortcut": "tile.rename",
        },
        {
          "id": "schedule",
          "label": "Schedule…",
        },
        {
          "id": "link-issue",
          "label": "Link issue…",
        },
        {
          "id": "mute",
          "label": "Mute notifications",
        },
        {
          "detail": "Default",
          "entries": [
            {
              "heading": "Applies when the agent restarts",
            },
            {
              "id": "default",
              "label": "Default",
            },
            {
              "hint": "Fastest, least usage",
              "id": "low",
              "label": "Low",
            },
            {
              "id": "medium",
              "label": "Medium",
            },
            {
              "id": "high",
              "label": "High",
            },
            {
              "id": "xhigh",
              "label": "Extra high",
            },
            {
              "hint": "Slowest, most usage",
              "id": "max",
              "label": "Max",
            },
          ],
          "id": "reasoning",
          "label": "Reasoning",
        },
        {
          "detail": "None",
          "entries": [
            {
              "heading": "Only its role changes; it carries on",
            },
            {
              "id": "none",
              "label": "None",
            },
            {
              "id": "orchestrator",
              "label": "Orchestrator",
            },
            {
              "id": "implementer",
              "label": "Implementer",
            },
            {
              "id": "reviewer",
              "label": "Reviewer",
            },
            {
              "id": "follow-up-reviewer",
              "label": "Follow-up reviewer",
            },
            "separator",
            {
              "entries": [
                {
                  "heading": "Gives the role and sends the role's template as a message",
                },
                {
                  "id": "send-orchestrator",
                  "label": "Orchestrator",
                },
                {
                  "id": "send-implementer",
                  "label": "Implementer",
                },
                {
                  "id": "send-reviewer",
                  "label": "Reviewer",
                },
                {
                  "id": "send-follow-up-reviewer",
                  "label": "Follow-up reviewer",
                },
              ],
              "id": "with-template",
              "label": "With its template",
            },
          ],
          "id": "role",
          "label": "Role",
        },
        {
          "hint": "Env vars it starts with; carries on its conversation",
          "id": "restart-with",
          "label": "Restart with…",
        },
        "separator",
        {
          "disabled": false,
          "id": "start-review",
          "label": "Review its work",
        },
        {
          "disabled": false,
          "hint": "Run its zone's gate command in its worktree",
          "id": "run-gate",
          "label": "Run gate",
          "shortcut": "window.runGate",
        },
        "separator",
        {
          "danger": true,
          "id": "delete",
          "label": "Delete agent",
        },
      ]
    `);
    expect(fields(agentMenu(agentInput({ ...galleryAgent('hibernated'), endedAt: AT })))).toMatchInlineSnapshot(`
      [
        {
          "id": "expand",
          "label": "Expand in place",
        },
        {
          "id": "pop-out",
          "label": "Pop out",
        },
        {
          "hint": "Start it again, carrying on its conversation",
          "id": "wake",
          "label": "Wake",
        },
        {
          "id": "wake-fresh",
          "label": "Wake in a new conversation",
        },
        "separator",
        {
          "id": "rename",
          "label": "Rename",
          "shortcut": "tile.rename",
        },
        {
          "id": "schedule",
          "label": "Schedule…",
        },
        {
          "id": "link-issue",
          "label": "Link issue…",
        },
        {
          "id": "mute",
          "label": "Mute notifications",
        },
        {
          "detail": "Default",
          "entries": [
            {
              "heading": "Applies when the agent restarts",
            },
            {
              "id": "default",
              "label": "Default",
            },
            {
              "hint": "Fastest, least usage",
              "id": "low",
              "label": "Low",
            },
            {
              "id": "medium",
              "label": "Medium",
            },
            {
              "id": "high",
              "label": "High",
            },
            {
              "id": "xhigh",
              "label": "Extra high",
            },
            {
              "hint": "Slowest, most usage",
              "id": "max",
              "label": "Max",
            },
          ],
          "id": "reasoning",
          "label": "Reasoning",
        },
        {
          "detail": "None",
          "entries": [
            {
              "heading": "Only its role changes; it carries on",
            },
            {
              "id": "none",
              "label": "None",
            },
            {
              "id": "orchestrator",
              "label": "Orchestrator",
            },
            {
              "id": "implementer",
              "label": "Implementer",
            },
            {
              "id": "reviewer",
              "label": "Reviewer",
            },
            {
              "id": "follow-up-reviewer",
              "label": "Follow-up reviewer",
            },
            "separator",
            {
              "entries": [
                {
                  "heading": "Gives the role and sends the role's template as a message",
                },
                {
                  "id": "send-orchestrator",
                  "label": "Orchestrator",
                },
                {
                  "id": "send-implementer",
                  "label": "Implementer",
                },
                {
                  "id": "send-reviewer",
                  "label": "Reviewer",
                },
                {
                  "id": "send-follow-up-reviewer",
                  "label": "Follow-up reviewer",
                },
              ],
              "id": "with-template",
              "label": "With its template",
            },
          ],
          "id": "role",
          "label": "Role",
        },
        {
          "hint": "Env vars it starts with; carries on its conversation",
          "id": "restart-with",
          "label": "Restart with…",
        },
        "separator",
        {
          "disabled": false,
          "id": "start-review",
          "label": "Review its work",
        },
        {
          "disabled": false,
          "hint": "Run its zone's gate command in its worktree",
          "id": "run-gate",
          "label": "Run gate",
          "shortcut": "window.runGate",
        },
        "separator",
        {
          "danger": true,
          "id": "delete",
          "label": "Delete agent",
        },
      ]
    `);
  });

  it("pins a shell's and an external session's menus", () => {
    expect(fields(shellMenu({ nodeId: 'n1', shell: { id: 's1' } as Shell, clickOpens: 'expand', rename: () => {}, actions: spies() }))).toMatchInlineSnapshot(`
      [
        {
          "id": "open-window",
          "label": "Open window",
        },
        {
          "id": "pop-out",
          "label": "Pop out",
        },
        "separator",
        {
          "id": "rename",
          "label": "Rename",
          "shortcut": "tile.rename",
        },
        "separator",
        {
          "danger": true,
          "id": "delete",
          "label": "Delete shell",
        },
      ]
    `);
    expect(fields(externalMenu({ id: 'e1' } as ExternalSession, spies()))).toMatchInlineSnapshot(`
      [
        {
          "id": "resume",
          "label": "Resume in agent-board…",
        },
        "separator",
        {
          "danger": true,
          "id": "delete",
          "label": "Remove from board",
        },
      ]
    `);
  });

  it("pins a repo zone's ⋯, everything on its tab folded in", () => {
    expect(fields(foldedZoneMenu({ ...repoZone, tracker: { provider: 'github', scope: 'acme/web' } as Zone['tracker'], gateCommand: 'pnpm check', trustsFolder: true }))).toMatchInlineSnapshot(`
      [
        {
          "hint": "Its tiles in rows, in reading order",
          "id": "tidy",
          "label": "Clean up",
          "shortcut": "⌘⌥K",
        },
        "separator",
        {
          "disabled": false,
          "id": "tab-new-agent",
          "label": "New agent",
        },
        {
          "id": "tab-new-shell",
          "label": "New shell",
        },
        {
          "entries": [
            {
              "id": "new-huddle",
              "label": "New huddle…",
            },
            "separator",
            {
              "id": "crew-library",
              "label": "Library…",
            },
          ],
          "id": "crew",
          "label": "New crew",
        },
        {
          "entries": [
            {
              "disabled": true,
              "id": "simulators-loading",
              "label": "Looking for Xcode…",
            },
          ],
          "id": "simulator",
          "label": "New simulator",
        },
        {
          "id": "tab-tracker",
          "label": "Issues from acme/web…",
        },
        {
          "id": "tab-add-issue",
          "label": "Add issue…",
        },
        "separator",
        {
          "entries": [
            {
              "heading": "Layout",
            },
            {
              "checked": true,
              "hint": "Each tile where you put it",
              "id": "layout-free",
              "label": "Free",
            },
            {
              "checked": false,
              "hint": "The lead at the left, a band per ticket in columns beside it",
              "id": "layout-spine",
              "label": "Spine",
            },
            {
              "checked": false,
              "hint": "A lane per ticket, kept as work comes and goes",
              "id": "layout-lanes",
              "label": "Lanes by ticket",
            },
            {
              "checked": false,
              "hint": "Shelves by status, a stack per ticket",
              "id": "layout-shelves",
              "label": "Status shelves",
            },
            {
              "checked": false,
              "hint": "Each ticket's tiles together, what needs you first",
              "id": "layout-clusters",
              "label": "Clusters",
            },
            "separator",
            {
              "heading": "Spacing",
            },
            {
              "checked": false,
              "detail": "8 · 32",
              "id": "spacing-compact",
              "label": "Compact",
            },
            {
              "checked": true,
              "detail": "16 · 40",
              "id": "spacing-normal",
              "label": "Normal",
            },
            {
              "checked": false,
              "detail": "32 · 64",
              "id": "spacing-roomy",
              "label": "Roomy",
            },
          ],
          "id": "spacing",
          "label": "Layout and spacing",
        },
        {
          "entries": [
            {
              "detail": "Beside its agent",
              "entries": [
                {
                  "checked": true,
                  "hint": "In its agent's lane; down the side if no agent here made it",
                  "id": "place-notes-cluster",
                  "label": "Beside its agent",
                },
                {
                  "checked": false,
                  "hint": "One column beside the lanes",
                  "id": "place-notes-sidebar",
                  "label": "Down the side",
                },
                {
                  "checked": false,
                  "hint": "Grouped after the top row, before the lanes",
                  "id": "place-notes-top",
                  "label": "Under the top row",
                },
                {
                  "checked": false,
                  "hint": "Arrange leaves it, and lays the rest out round it",
                  "id": "place-notes-stay",
                  "label": "Where it is",
                },
              ],
              "id": "place-notes",
              "label": "Agent notes",
            },
          ],
          "hint": "Where an arrange puts each kind",
          "id": "placements",
          "label": "Arrange items",
        },
        {
          "disabled": false,
          "hint": "The work its agents started, by stage: To do, Doing, Waiting for review, Done",
          "id": "stage-board",
          "label": "Add stage board",
        },
        {
          "hint": "Pauses the agents that can pause and lets their terminals go, to free memory. The chip keeps a count and anything that needs you",
          "id": "fold",
          "label": "Fold",
        },
        {
          "id": "rename",
          "label": "Rename",
        },
        {
          "id": "colour",
          "label": "Colour",
          "swatches": {
            "count": 16,
            "pressed": [
              "Amber",
            ],
          },
        },
        {
          "id": "fill-opacity",
          "label": "Fill opacity",
          "slider": {
            "max": 40,
            "min": 0,
            "shown": "8%",
            "step": 2,
            "value": 8,
          },
        },
        {
          "hint": "Its agents keep their repos, and it keeps its issues",
          "id": "unbind",
          "label": "Unbind",
        },
        {
          "hint": "New agents show Claude's trust prompt again, for you to answer",
          "id": "trust-folder",
          "label": "Stop trusting this zone's folder",
        },
        {
          "hint": "Agents started here stop getting the agent-board MCP server; the CLI stays",
          "id": "board-mcp",
          "label": "Turn off board MCP",
        },
        {
          "hint": "pnpm check",
          "id": "gate-command",
          "label": "Change the gate command…",
        },
        {
          "hint": "What agents started here in a role begin with",
          "id": "role-templates",
          "label": "Role templates…",
        },
        "separator",
        {
          "danger": true,
          "hint": "Its tiles stay on the board where they are",
          "id": "delete",
          "label": "Delete zone…",
        },
      ]
    `);
  });

  it("pins a group's ⋯, with a default repo and a user's folder, everything on its tab folded in", () => {
    expect(fields(foldedZoneMenu({ ...group, defaultRepo: '/code/web', userFolder: true, fillOpacity: 30 }))).toMatchInlineSnapshot(`
      [
        {
          "hint": "Its tiles in rows, in reading order",
          "id": "tidy",
          "label": "Clean up",
          "shortcut": "⌘⌥K",
        },
        "separator",
        {
          "disabled": false,
          "id": "tab-new-agent",
          "label": "New agent",
        },
        {
          "id": "tab-new-shell",
          "label": "New shell",
        },
        {
          "entries": [
            {
              "id": "new-huddle",
              "label": "New huddle…",
            },
            "separator",
            {
              "id": "crew-library",
              "label": "Library…",
            },
          ],
          "id": "crew",
          "label": "New crew",
        },
        {
          "entries": [
            {
              "disabled": true,
              "id": "simulators-loading",
              "label": "Looking for Xcode…",
            },
          ],
          "id": "simulator",
          "label": "New simulator",
        },
        {
          "entries": [
            {
              "id": "repo",
              "label": "Open as repo…",
            },
            {
              "id": "project",
              "label": "Open as project…",
            },
            {
              "id": "tracker",
              "label": "Bind to a Linear team or GitHub repo…",
            },
          ],
          "id": "tab-bind",
          "label": "Bind…",
        },
        {
          "id": "tab-tracker",
          "label": "Pick where issues come from…",
        },
        "separator",
        {
          "entries": [
            {
              "heading": "Layout",
            },
            {
              "checked": true,
              "hint": "Each tile where you put it",
              "id": "layout-free",
              "label": "Free",
            },
            {
              "checked": false,
              "hint": "The lead at the left, a band per ticket in columns beside it",
              "id": "layout-spine",
              "label": "Spine",
            },
            {
              "checked": false,
              "hint": "A lane per ticket, kept as work comes and goes",
              "id": "layout-lanes",
              "label": "Lanes by ticket",
            },
            {
              "checked": false,
              "hint": "Shelves by status, a stack per ticket",
              "id": "layout-shelves",
              "label": "Status shelves",
            },
            {
              "checked": false,
              "hint": "Each ticket's tiles together, what needs you first",
              "id": "layout-clusters",
              "label": "Clusters",
            },
            "separator",
            {
              "heading": "Spacing",
            },
            {
              "checked": false,
              "detail": "8 · 32",
              "id": "spacing-compact",
              "label": "Compact",
            },
            {
              "checked": true,
              "detail": "16 · 40",
              "id": "spacing-normal",
              "label": "Normal",
            },
            {
              "checked": false,
              "detail": "32 · 64",
              "id": "spacing-roomy",
              "label": "Roomy",
            },
          ],
          "id": "spacing",
          "label": "Layout and spacing",
        },
        {
          "entries": [
            {
              "detail": "Beside its agent",
              "entries": [
                {
                  "checked": true,
                  "hint": "In its agent's lane; down the side if no agent here made it",
                  "id": "place-notes-cluster",
                  "label": "Beside its agent",
                },
                {
                  "checked": false,
                  "hint": "One column beside the lanes",
                  "id": "place-notes-sidebar",
                  "label": "Down the side",
                },
                {
                  "checked": false,
                  "hint": "Grouped after the top row, before the lanes",
                  "id": "place-notes-top",
                  "label": "Under the top row",
                },
                {
                  "checked": false,
                  "hint": "Arrange leaves it, and lays the rest out round it",
                  "id": "place-notes-stay",
                  "label": "Where it is",
                },
              ],
              "id": "place-notes",
              "label": "Agent notes",
            },
          ],
          "hint": "Where an arrange puts each kind",
          "id": "placements",
          "label": "Arrange items",
        },
        {
          "disabled": false,
          "hint": "The work its agents started, by stage: To do, Doing, Waiting for review, Done",
          "id": "stage-board",
          "label": "Add stage board",
        },
        {
          "hint": "Pauses the agents that can pause and lets their terminals go, to free memory. The chip keeps a count and anything that needs you",
          "id": "fold",
          "label": "Fold",
        },
        {
          "id": "rename",
          "label": "Rename",
        },
        {
          "id": "colour",
          "label": "Colour",
          "swatches": {
            "count": 16,
            "pressed": [
              "Amber",
            ],
          },
        },
        {
          "id": "fill-opacity",
          "label": "Fill opacity",
          "slider": {
            "max": 40,
            "min": 0,
            "shown": "30%",
            "step": 2,
            "value": 30,
          },
        },
        {
          "hint": "New agents here start in it without asking",
          "id": "default-repo",
          "label": "Change the default repo…",
        },
        {
          "hint": "git init, with no commit: new agents then get worktrees of their own",
          "id": "init-repo",
          "label": "Make it a git repo",
        },
        {
          "hint": "Agents started here stop getting the agent-board MCP server; the CLI stays",
          "id": "board-mcp",
          "label": "Turn off board MCP",
        },
        {
          "hint": "What checks an agent's work before it is merged, run when you ask",
          "id": "gate-command",
          "label": "Set a gate command…",
        },
        {
          "hint": "What agents started here in a role begin with",
          "id": "role-templates",
          "label": "Role templates…",
        },
        "separator",
        {
          "danger": true,
          "hint": "Its tiles stay on the board where they are",
          "id": "delete",
          "label": "Delete zone…",
        },
      ]
    `);
  });

  it("pins a cloning zone's ⋯, everything on its tab folded in", () => {
    expect(fields(foldedZoneMenu({ ...repoZone, clone: {} as Zone['clone'] }))).toMatchInlineSnapshot(`
      [
        {
          "danger": true,
          "id": "tab-cancel-clone",
          "label": "Cancel clone",
        },
        {
          "disabled": false,
          "id": "tab-new-agent",
          "label": "New agent",
        },
        {
          "id": "tab-new-shell",
          "label": "New shell",
        },
        {
          "id": "tab-tracker",
          "label": "Pick where issues come from…",
        },
        {
          "hint": "Its tiles in rows, in reading order",
          "id": "tab-tidy",
          "label": "Clean up",
          "shortcut": "⌘⌥K",
        },
      ]
    `);
  });

  it("pins the tab's Clean up ▾, a zone's tab menus, and Bind…", () => {
    expect(fields(tidyMenu(repoZone, 'roomy', spies()))).toMatchInlineSnapshot(`
      [
        {
          "hint": "Its tiles in rows, in reading order",
          "id": "tidy",
          "label": "Clean up now",
          "shortcut": "⌘⌥K",
        },
        "separator",
        {
          "heading": "Layout",
        },
        {
          "checked": true,
          "hint": "Each tile where you put it",
          "id": "layout-free",
          "label": "Free",
        },
        {
          "checked": false,
          "hint": "The lead at the left, a band per ticket in columns beside it",
          "id": "layout-spine",
          "label": "Spine",
        },
        {
          "checked": false,
          "hint": "A lane per ticket, kept as work comes and goes",
          "id": "layout-lanes",
          "label": "Lanes by ticket",
        },
        {
          "checked": false,
          "hint": "Shelves by status, a stack per ticket",
          "id": "layout-shelves",
          "label": "Status shelves",
        },
        {
          "checked": false,
          "hint": "Each ticket's tiles together, what needs you first",
          "id": "layout-clusters",
          "label": "Clusters",
        },
        "separator",
        {
          "heading": "Spacing in this zone",
        },
        {
          "checked": false,
          "detail": "8 · 32",
          "id": "spacing-compact",
          "label": "Compact",
        },
        {
          "checked": true,
          "detail": "16 · 40",
          "id": "spacing-normal",
          "label": "Normal",
        },
        {
          "checked": false,
          "detail": "32 · 64",
          "id": "spacing-roomy",
          "label": "Roomy",
        },
        "separator",
        {
          "detail": "Roomy · Settings",
          "id": "new-zone-spacing",
          "label": "Default for new zones…",
        },
      ]
    `);
    expect(fields(bindEntries(group, spies()))).toMatchInlineSnapshot(`
      [
        {
          "id": "repo",
          "label": "Open as repo…",
        },
        {
          "id": "project",
          "label": "Open as project…",
        },
        {
          "id": "tracker",
          "label": "Bind to a Linear team or GitHub repo…",
        },
      ]
    `);
  });
});

describe('row ids', () => {
  it.each([
    ['a repo zone', { ...repoZone, tracker: { provider: 'github', scope: 'acme/web' } as Zone['tracker'] }],
    ['a group with a default repo and a tracker', { ...group, defaultRepo: '/code/web', userFolder: true, tracker: { provider: 'github', scope: 'acme/web' } as Zone['tracker'] }],
    ['a cloning zone', { ...repoZone, clone: {} as Zone['clone'] }],
  ])("are unique in %s's ⋯, everything on its tab folded in", (_name, zone) => {
    const ids = menuIds(foldedZoneMenu(zone));
    expect(ids.length).toBe(new Set(ids).size);
  });

  it('are unique in every agent menu', () => {
    for (const agent of [running, ended, { ...galleryAgent('stopped-by-restart'), endedAt: AT }, { ...running, reviewOf: 'impl' }]) {
      const ids = menuIds(agentMenu(agentInput(agent, { rounds: [round('ready')] })));
      expect(ids.length).toBe(new Set(ids).size);
    }
  });
});

/** Each action row selected in turn, with the handler it called and what with: submenu rows as `submenu/row`. */
function wiring(entries: readonly ModelEntry[], calls: [string, unknown[]][], prefix = '', everyKind = false): string[] {
  return entries.flatMap((entry) => {
    if (entry === 'separator' || 'heading' in entry) return [];
    if ('entries' in entry) return wiring(everyKind ? entry.entries : firstKind(entry), calls, `${prefix}${entry.id}/`, everyKind);
    const before = calls.length;
    if ('onSelect' in entry) entry.onSelect();
    else if ('onPick' in entry) entry.onPick('picked');
    else entry.onCommit(12);
    const made = calls.slice(before).map(([name, args]) => `${name}(${args.map((arg) => (typeof arg === 'object' && arg !== null ? `#${String('sessionId' in arg ? arg.sessionId : 'id' in arg ? arg.id : '?')}` : JSON.stringify(arg))).join(', ')})`);
    return [`${prefix}${entry.id} → ${made.join(', ') || 'nothing'}`];
  });
}

describe("every row's handler", () => {
  it("is wired in an agent's menu", () => {
    const actions = spies<AgentMenuInput['actions']>();
    const rename = () => void actions.calls.push(['rename', []]);
    const agent = { ...galleryAgent('idle'), sessionId: 'a1' };
    expect([
      ...wiring(agentMenu(agentInput(agent, { actions, rename, rounds: [round('ready')] })), actions.calls),
      ...wiring(agentMenu(agentInput({ ...agent, reviewOf: 'impl' }, { actions, rename, clickOpens: 'expand' })), actions.calls),
      ...wiring(agentMenu(agentInput({ ...ended, sessionId: 'a2' }, { actions, rename })), actions.calls),
      ...wiring(agentMenu(agentInput({ ...galleryAgent('stopped-by-restart'), sessionId: 'a3', endedAt: AT }, { actions, rename })), actions.calls),
      ...wiring(agentMenu(agentInput({ ...galleryAgent('hibernated'), sessionId: 'a4', endedAt: AT }, { actions, rename })), actions.calls),
      ...wiring(agentMenu(agentInput({ ...galleryAgent('rate-limited'), sessionId: 'a5', harness: 'claude' }, { actions, rename })), actions.calls),
    ]).toMatchInlineSnapshot(`
      [
        "expand → expand("n1")",
        "pop-out → popOutAgent(#a1)",
        "pause → pauseAgent("a1")",
        "rename → rename()",
        "schedule → scheduleAgent(#a1)",
        "link-issue → linkIssue(#a1)",
        "mute → setMuted("a1", true)",
        "reasoning/default → setEffort("a1", null)",
        "reasoning/low → setEffort("a1", "low")",
        "reasoning/medium → setEffort("a1", "medium")",
        "reasoning/high → setEffort("a1", "high")",
        "reasoning/xhigh → setEffort("a1", "xhigh")",
        "role/none → setRole("a1", null)",
        "role/orchestrator → setRole("a1", "orchestrator")",
        "role/implementer → setRole("a1", "implementer")",
        "role/reviewer → setRole("a1", "reviewer")",
        "role/follow-up-reviewer → setRole("a1", "follow-up-reviewer")",
        "role/with-template/send-orchestrator → setRole("a1", "orchestrator", true)",
        "role/with-template/send-implementer → setRole("a1", "implementer", true)",
        "role/with-template/send-reviewer → setRole("a1", "reviewer", true)",
        "role/with-template/send-follow-up-reviewer → setRole("a1", "follow-up-reviewer", true)",
        "restart-with → restartWith(#a1)",
        "open-review → openReview("a1")",
        "start-review → startReview(#a1)",
        "run-gate → openGate(#a1, true)",
        "delete → deleteAgent("a1")",
        "open-window → openAgent(#a1)",
        "pop-out → popOutAgent(#a1)",
        "pause → pauseAgent("a1")",
        "rename → rename()",
        "schedule → scheduleAgent(#a1)",
        "link-issue → linkIssue(#a1)",
        "mute → setMuted("a1", true)",
        "reasoning/default → setEffort("a1", null)",
        "reasoning/low → setEffort("a1", "low")",
        "reasoning/medium → setEffort("a1", "medium")",
        "reasoning/high → setEffort("a1", "high")",
        "reasoning/xhigh → setEffort("a1", "xhigh")",
        "role/none → setRole("a1", null)",
        "role/orchestrator → setRole("a1", "orchestrator")",
        "role/implementer → setRole("a1", "implementer")",
        "role/reviewer → setRole("a1", "reviewer")",
        "role/follow-up-reviewer → setRole("a1", "follow-up-reviewer")",
        "role/with-template/send-orchestrator → setRole("a1", "orchestrator", true)",
        "role/with-template/send-implementer → setRole("a1", "implementer", true)",
        "role/with-template/send-reviewer → setRole("a1", "reviewer", true)",
        "role/with-template/send-follow-up-reviewer → setRole("a1", "follow-up-reviewer", true)",
        "open-review → openReview("impl")",
        "run-gate → openGate(#a1, true)",
        "delete → deleteAgent("a1")",
        "expand → expand("n1")",
        "pop-out → popOutAgent(#a2)",
        "fold → setFolded("n1", true)",
        "wake → wakeAgent(#a2)",
        "wake-fresh → wakeFresh(#a2)",
        "rename → rename()",
        "schedule → scheduleAgent(#a2)",
        "link-issue → linkIssue(#a2)",
        "mute → setMuted("a2", true)",
        "reasoning/default → setEffort("a2", null)",
        "reasoning/low → setEffort("a2", "low")",
        "reasoning/medium → setEffort("a2", "medium")",
        "reasoning/high → setEffort("a2", "high")",
        "reasoning/xhigh → setEffort("a2", "xhigh")",
        "reasoning/max → setEffort("a2", "max")",
        "role/none → setRole("a2", null)",
        "role/orchestrator → setRole("a2", "orchestrator")",
        "role/implementer → setRole("a2", "implementer")",
        "role/reviewer → setRole("a2", "reviewer")",
        "role/follow-up-reviewer → setRole("a2", "follow-up-reviewer")",
        "role/with-template/send-orchestrator → setRole("a2", "orchestrator", true)",
        "role/with-template/send-implementer → setRole("a2", "implementer", true)",
        "role/with-template/send-reviewer → setRole("a2", "reviewer", true)",
        "role/with-template/send-follow-up-reviewer → setRole("a2", "follow-up-reviewer", true)",
        "restart-with → restartWith(#a2)",
        "start-review → startReview(#a2)",
        "run-gate → openGate(#a2, true)",
        "delete → deleteAgent("a2")",
        "expand → expand("n1")",
        "pop-out → popOutAgent(#a3)",
        "wake → resumeAgent("a3")",
        "wake-fresh → wakeFresh(#a3)",
        "rename → rename()",
        "schedule → scheduleAgent(#a3)",
        "link-issue → linkIssue(#a3)",
        "mute → setMuted("a3", true)",
        "reasoning/default → setEffort("a3", null)",
        "reasoning/low → setEffort("a3", "low")",
        "reasoning/medium → setEffort("a3", "medium")",
        "reasoning/high → setEffort("a3", "high")",
        "reasoning/xhigh → setEffort("a3", "xhigh")",
        "role/none → setRole("a3", null)",
        "role/orchestrator → setRole("a3", "orchestrator")",
        "role/implementer → setRole("a3", "implementer")",
        "role/reviewer → setRole("a3", "reviewer")",
        "role/follow-up-reviewer → setRole("a3", "follow-up-reviewer")",
        "role/with-template/send-orchestrator → setRole("a3", "orchestrator", true)",
        "role/with-template/send-implementer → setRole("a3", "implementer", true)",
        "role/with-template/send-reviewer → setRole("a3", "reviewer", true)",
        "role/with-template/send-follow-up-reviewer → setRole("a3", "follow-up-reviewer", true)",
        "restart-with → restartWith(#a3)",
        "start-review → startReview(#a3)",
        "run-gate → openGate(#a3, true)",
        "delete → deleteAgent("a3")",
        "expand → expand("n1")",
        "pop-out → popOutAgent(#a4)",
        "wake → resumeAgent("a4")",
        "wake-fresh → wakeFresh(#a4)",
        "rename → rename()",
        "schedule → scheduleAgent(#a4)",
        "link-issue → linkIssue(#a4)",
        "mute → setMuted("a4", true)",
        "reasoning/default → setEffort("a4", null)",
        "reasoning/low → setEffort("a4", "low")",
        "reasoning/medium → setEffort("a4", "medium")",
        "reasoning/high → setEffort("a4", "high")",
        "reasoning/xhigh → setEffort("a4", "xhigh")",
        "reasoning/max → setEffort("a4", "max")",
        "role/none → setRole("a4", null)",
        "role/orchestrator → setRole("a4", "orchestrator")",
        "role/implementer → setRole("a4", "implementer")",
        "role/reviewer → setRole("a4", "reviewer")",
        "role/follow-up-reviewer → setRole("a4", "follow-up-reviewer")",
        "role/with-template/send-orchestrator → setRole("a4", "orchestrator", true)",
        "role/with-template/send-implementer → setRole("a4", "implementer", true)",
        "role/with-template/send-reviewer → setRole("a4", "reviewer", true)",
        "role/with-template/send-follow-up-reviewer → setRole("a4", "follow-up-reviewer", true)",
        "restart-with → restartWith(#a4)",
        "start-review → startReview(#a4)",
        "run-gate → openGate(#a4, true)",
        "delete → deleteAgent("a4")",
        "expand → expand("n1")",
        "pop-out → popOutAgent(#a5)",
        "continue-on-credits → continueOnCredits("a5")",
        "pause → pauseAgent("a5")",
        "rename → rename()",
        "schedule → scheduleAgent(#a5)",
        "link-issue → linkIssue(#a5)",
        "mute → setMuted("a5", true)",
        "reasoning/default → setEffort("a5", null)",
        "reasoning/low → setEffort("a5", "low")",
        "reasoning/medium → setEffort("a5", "medium")",
        "reasoning/high → setEffort("a5", "high")",
        "reasoning/xhigh → setEffort("a5", "xhigh")",
        "reasoning/max → setEffort("a5", "max")",
        "role/none → setRole("a5", null)",
        "role/orchestrator → setRole("a5", "orchestrator")",
        "role/implementer → setRole("a5", "implementer")",
        "role/reviewer → setRole("a5", "reviewer")",
        "role/follow-up-reviewer → setRole("a5", "follow-up-reviewer")",
        "role/with-template/send-orchestrator → setRole("a5", "orchestrator", true)",
        "role/with-template/send-implementer → setRole("a5", "implementer", true)",
        "role/with-template/send-reviewer → setRole("a5", "reviewer", true)",
        "role/with-template/send-follow-up-reviewer → setRole("a5", "follow-up-reviewer", true)",
        "restart-with → restartWith(#a5)",
        "start-review → startReview(#a5)",
        "run-gate → openGate(#a5, true)",
        "delete → deleteAgent("a5")",
      ]
    `);
  });

  it("is wired in an agent tile's menu", () => {
    const actions = spies<AgentTileMenuInput['actions']>();
    const board = boardSpies(actions.calls, { connect: () => void actions.calls.push(['connect', []]), leadPin: { pinned: false, toggle: () => void actions.calls.push(['toggleLeadPin', []]) } });
    const rename = () => void actions.calls.push(['rename', []]);
    const pr = { number: 9, title: 'Fix', url: '', state: 'open', checks: 'passing' } as Agent['pullRequests'][number];
    const agent: Agent = { ...galleryAgent('waiting'), sessionId: 'a1', ask: {} as Agent['ask'], pullRequests: [pr] };
    expect([
      ...wiring(agentTileMenu(tileInput(agent, { actions, board, rename, rounds: [{ ...round('ready'), reviewer: 'r1' }], related: [{ sessionId: 'r1', label: 'Show its reviewer' }] })), actions.calls),
      ...wiring(agentTileMenu(tileInput({ ...galleryAgent('hibernated'), sessionId: 'a2', endedAt: AT }, { actions, board: boardSpies(actions.calls), rename })), actions.calls).filter((line) => /^(wake|run\/)/.test(line)),
      ...wiring(agentTileMenu(tileInput({ ...ended, sessionId: 'a3', reviewOf: 'a1' }, { actions, board: boardSpies(actions.calls), rename, review: round('ready') })), actions.calls).filter((line) => /^(open-review|arrange\/fold)/.test(line)),
    ]).toMatchInlineSnapshot(`
      [
        "go-to-question → openAgent(#a1)",
        "expand → expand("n1")",
        "pop-out → popOutAgent(#a1)",
        "run/interrupt → interruptAgent("a1")",
        "run/pause → pauseAgent("a1")",
        "run/stop → stopAgent("a1")",
        "settings/rename → rename()",
        "settings/schedule → scheduleAgent(#a1)",
        "settings/link-issue → linkIssue(#a1)",
        "settings/mute → setMuted("a1", true)",
        "settings/reasoning/default → setEffort("a1", null)",
        "settings/reasoning/low → setEffort("a1", "low")",
        "settings/reasoning/medium → setEffort("a1", "medium")",
        "settings/reasoning/high → setEffort("a1", "high")",
        "settings/reasoning/xhigh → setEffort("a1", "xhigh")",
        "settings/reasoning/max → setEffort("a1", "max")",
        "settings/role/none → setRole("a1", null)",
        "settings/role/orchestrator → setRole("a1", "orchestrator")",
        "settings/role/implementer → setRole("a1", "implementer")",
        "settings/role/reviewer → setRole("a1", "reviewer")",
        "settings/role/follow-up-reviewer → setRole("a1", "follow-up-reviewer")",
        "settings/role/with-template/send-orchestrator → setRole("a1", "orchestrator", true)",
        "settings/role/with-template/send-implementer → setRole("a1", "implementer", true)",
        "settings/role/with-template/send-reviewer → setRole("a1", "reviewer", true)",
        "settings/role/with-template/send-follow-up-reviewer → setRole("a1", "follow-up-reviewer", true)",
        "settings/restart-with → restartWith(#a1)",
        "review/open-pr → openPullRequest(#a1, #?)",
        "review/open-review → openReview("a1")",
        "review/start-review → startReview(#a1)",
        "review/show-r1 → show("r1")",
        "review/run-gate → openGate(#a1, true)",
        "arrange/front → restack("front")",
        "arrange/forward → restack("forward")",
        "arrange/backward → restack("backward")",
        "arrange/back → restack("back")",
        "arrange/pin-expanded → setPinnedExpanded("a1", true)",
        "arrange/lead-pin → toggleLeadPin()",
        "arrange/connect → connect()",
        "ask → askClaude()",
        "copy/branch → copy("acme-18-waiting", "Branch name")",
        "copy/worktree → copy("/worktrees/gallery", "Worktree path")",
        "copy/session-id → copy("a1", "Session id")",
        "copy/save-prefab → saveAsPrefab(#a1)",
        "delete → deleteAgent("a1")",
        "wake → wakeAgent(#a2)",
        "run/wake-fresh → wakeFresh(#a2)",
        "run/stop → stopAgent("a2")",
        "open-review → openReview("a1")",
        "arrange/fold → setFolded("n1", true)",
      ]
    `);
  });

  it("is wired in a shell's and an external session's menus", () => {
    const actions = spies<ShellMenuInput['actions'] & Parameters<typeof externalMenu>[1]>();
    const rename = () => void actions.calls.push(['rename', []]);
    expect([
      ...wiring(shellMenu({ nodeId: 'n1', shell: { id: 's1' } as Shell, clickOpens: 'window', rename, actions }), actions.calls),
      ...wiring(shellMenu({ nodeId: 'n1', shell: { id: 's1' } as Shell, clickOpens: 'expand', rename, actions }), actions.calls).slice(0, 1),
      ...wiring(externalMenu({ id: 'e1' } as ExternalSession, actions), actions.calls),
    ]).toMatchInlineSnapshot(`
      [
        "expand → expand("n1")",
        "pop-out → popOutShell(#s1)",
        "rename → rename()",
        "delete → deleteShell("s1")",
        "open-window → openShell(#s1)",
        "resume → resumeExternal(#e1)",
        "delete → dismissExternal("e1")",
      ]
    `);
  });

  it("is wired in a zone's ⋯ and tab menus", () => {
    const actions = spies<ZoneMenuInput['actions'] & Parameters<typeof zoneTabEntries>[2]>();
    const rename = () => void actions.calls.push(['rename', []]);
    const tab = (zone: Zone) => Object.values(zoneTabEntries(zone, undefined, actions)).flatMap((entry) => (entry === undefined ? [] : [entry]));
    const tracked = { ...repoZone, tracker: { provider: 'github', scope: 'acme/web' } as Zone['tracker'] };
    const userGroup = { ...group, id: 'g1', defaultRepo: '/code/web', userFolder: true };
    const cloning = { ...repoZone, id: 'c1', clone: {} as Zone['clone'] };
    expect([
      ...wiring(zoneMenu({ zone: tracked, tabRows: [], themeFill: 8, rename, actions }), actions.calls),
      ...wiring(zoneMenu({ zone: userGroup, tabRows: [], themeFill: 8, rename, actions }), actions.calls),
      ...wiring(tab(tracked), actions.calls),
      ...wiring(tab(userGroup), actions.calls),
      ...wiring(tab(cloning), actions.calls),
      ...wiring(tidyMenu(repoZone, undefined, actions), actions.calls),
    ]).toMatchInlineSnapshot(`
      [
        "tidy → tidy(#z1)",
        "crew/new-huddle → newHuddle(#z1)",
        "crew/crew-library → crewLibrary(#z1)",
        "simulator/simulators-loading → nothing",
        "spacing/layout-free → setLayoutMode(#z1, "free")",
        "spacing/layout-spine → setLayoutMode(#z1, "spine")",
        "spacing/layout-lanes → setLayoutMode(#z1, "lanes")",
        "spacing/layout-shelves → setLayoutMode(#z1, "shelves")",
        "spacing/layout-clusters → setLayoutMode(#z1, "clusters")",
        "spacing/spacing-compact → setSpacing(#z1, "compact")",
        "spacing/spacing-normal → setSpacing(#z1, "normal")",
        "spacing/spacing-roomy → setSpacing(#z1, "roomy")",
        "placements/place-notes/place-notes-cluster → setPlacement(#z1, "notes", "cluster")",
        "placements/place-notes/place-notes-sidebar → setPlacement(#z1, "notes", "sidebar")",
        "placements/place-notes/place-notes-top → setPlacement(#z1, "notes", "top")",
        "placements/place-notes/place-notes-stay → setPlacement(#z1, "notes", "stay")",
        "stage-board → addStageBoard(#z1)",
        "fold → fold(#z1)",
        "rename → rename()",
        "colour → recolor(#z1, "picked")",
        "fill-opacity → setFill(#z1, 12)",
        "unbind → unbind(#z1)",
        "trust-folder → setTrustsFolder(#z1, true)",
        "board-mcp → setBoardMcp(#z1, false)",
        "gate-command → editGateCommand(#z1)",
        "role-templates → editRoleTemplates(#z1)",
        "delete → deleteZone(#z1)",
        "tidy → tidy(#g1)",
        "crew/new-huddle → newHuddle(#g1)",
        "crew/crew-library → crewLibrary(#g1)",
        "simulator/simulators-loading → nothing",
        "spacing/layout-free → setLayoutMode(#g1, "free")",
        "spacing/layout-spine → setLayoutMode(#g1, "spine")",
        "spacing/layout-lanes → setLayoutMode(#g1, "lanes")",
        "spacing/layout-shelves → setLayoutMode(#g1, "shelves")",
        "spacing/layout-clusters → setLayoutMode(#g1, "clusters")",
        "spacing/spacing-compact → setSpacing(#g1, "compact")",
        "spacing/spacing-normal → setSpacing(#g1, "normal")",
        "spacing/spacing-roomy → setSpacing(#g1, "roomy")",
        "placements/place-notes/place-notes-cluster → setPlacement(#g1, "notes", "cluster")",
        "placements/place-notes/place-notes-sidebar → setPlacement(#g1, "notes", "sidebar")",
        "placements/place-notes/place-notes-top → setPlacement(#g1, "notes", "top")",
        "placements/place-notes/place-notes-stay → setPlacement(#g1, "notes", "stay")",
        "stage-board → addStageBoard(#g1)",
        "fold → fold(#g1)",
        "rename → rename()",
        "colour → recolor(#g1, "picked")",
        "fill-opacity → setFill(#g1, 12)",
        "default-repo → pickDefaultRepo(#g1)",
        "init-repo → initRepo(#g1)",
        "board-mcp → setBoardMcp(#g1, false)",
        "gate-command → editGateCommand(#g1)",
        "role-templates → editRoleTemplates(#g1)",
        "delete → deleteZone(#g1)",
        "tab-tracker → pickTracker(#z1)",
        "tab-add-issue → addIssue(#z1)",
        "tab-new-agent → newAgent(#z1)",
        "tab-new-shell → newShell(#z1)",
        "tab-tracker → pickTracker(#g1)",
        "tab-bind/repo → bind(#g1, "repo")",
        "tab-bind/project → bind(#g1, "project")",
        "tab-bind/tracker → pickTracker(#g1)",
        "tab-new-agent → newAgent(#g1)",
        "tab-new-shell → newShell(#g1)",
        "tab-cancel-clone → cancelClone(#c1)",
        "tab-tracker → pickTracker(#c1)",
        "tab-new-agent → newAgent(#c1)",
        "tab-new-shell → newShell(#c1)",
        "tab-tidy → tidy(#c1)",
        "tidy → tidy(#z1)",
        "layout-free → setLayoutMode(#z1, "free")",
        "layout-spine → setLayoutMode(#z1, "spine")",
        "layout-lanes → setLayoutMode(#z1, "lanes")",
        "layout-shelves → setLayoutMode(#z1, "shelves")",
        "layout-clusters → setLayoutMode(#z1, "clusters")",
        "spacing-compact → setSpacing(#z1, "compact")",
        "spacing-normal → setSpacing(#z1, "normal")",
        "spacing-roomy → setSpacing(#z1, "roomy")",
        "new-zone-spacing → openSettings()",
      ]
    `);
  });
});

function projectInput(zone: Zone, more: Partial<ProjectContextMenuInput> = {}): ProjectContextMenuInput {
  return { zone, noAgents: undefined, technical: false, newZones: undefined, themeFill: 8, rename: () => {}, newNote: () => {}, actions: spies(), ...more };
}

/** What each action of a menu does, by its row's own id: no submenu or path, and a tab chip's row as ⋯'s. */
function doings(entries: readonly ModelEntry[], calls: [string, unknown[]][]): Map<string, Set<string>> {
  const done = new Map<string, Set<string>>();
  for (const line of wiring(entries, calls)) {
    const [path, made] = line.split(' → ') as [string, string];
    const id = path.split('/').at(-1)!.replace(/^tab-/, '');
    done.set(id, (done.get(id) ?? new Set()).add(made));
  }
  return done;
}

/** Handlers that remember every call, renaming among them. */
function recording() {
  const actions = spies<ProjectContextMenuInput['actions']>();
  return { actions, rename: () => void actions.calls.push(['rename', []]) };
}

/** What today's zone tab and ⋯ do, every chip folded in, with the tab's Tidy ▾. */
function classicDoings(zone: Zone): Map<string, Set<string>> {
  const { actions, rename } = recording();
  const tab = zoneTabEntries(zone, undefined, actions);
  return doings([...zoneMenu({ zone, tabRows: zoneTabRows(tab, new Set(TAB_FOLD_ORDER)), themeFill: 8, rename, actions }), ...(zone.clone === null ? tidyMenu(zone, undefined, actions) : [])], actions.calls);
}

/** What `menu` does for `zone`'s project, with handlers that remember every call. */
function projectDoings(zone: Zone, menu: (input: ProjectContextMenuInput) => ModelEntry[]): Map<string, Set<string>> {
  const { actions, rename } = recording();
  return doings(menu(projectInput(zone, { actions, rename })), actions.calls);
}

/** Today's actions `project` lacks: each as `id → what it does`, missing when no row of that id does the same. */
function lost(classic: Map<string, Set<string>>, project: Map<string, Set<string>>): string[] {
  return [...classic].flatMap(([id, made]) => [...made].filter((call) => !project.get(id)?.has(call)).map((call) => `${id} → ${call}`));
}

const projects: [string, Zone][] = [
  ['a repo', { ...repoZone, tracker: { provider: 'github', scope: 'acme/web' } as Zone['tracker'], gateCommand: 'pnpm check', trustsFolder: true }],
  ['a group with a default repo, outside git', { ...group, defaultRepo: '/code/web', userFolder: true, fillOpacity: 30 }],
  ['a cloning project', { ...repoZone, clone: {} as Zone['clone'] }],
];

describe("a folded zone's chip menu", () => {
  it('is wired for every kind under Arrange items, each to its four places', () => {
    const actions = spies<ZoneMenuInput['actions']>();
    const rows = wiring(zoneMenu(zoneInput(repoZone, { actions })), actions.calls, '', true).filter((row) => row.startsWith('placements/'));
    expect(rows).toEqual(
      PLACE_KINDS.flatMap((kind) => ['cluster', 'sidebar', 'top', 'stay'].map((place) => `placements/place-${kind}/place-${kind}-${place} → setPlacement(#z1, "${kind}", "${place}")`)),
    );
  });

  it('unfolds without waking, unfolds and wakes, renames and deletes', () => {
    const actions = spies<ZoneMenuInput['actions']>();
    const rename = vi.fn();
    const entries = chipMenu({ zone: { ...repoZone, folded: true }, rename, actions });
    expect(menuIds(entries)).toEqual(['unfold', 'unfold-wake', 'rename', 'delete']);
    for (const id of ['unfold', 'unfold-wake', 'rename', 'delete']) (row(entries, id) as { onSelect(): void }).onSelect();
    expect(actions.calls).toEqual([
      ['unfold', [{ ...repoZone, folded: true }, false]],
      ['unfold', [{ ...repoZone, folded: true }, true]],
      ['deleteZone', [{ ...repoZone, folded: true }]],
    ]);
    expect(rename).toHaveBeenCalledOnce();
  });
});

describe('folding a zone from its menus', () => {
  const folded: Zone = { ...repoZone, folded: true };
  /** The two designs' ⋯ menus, and the right-click menu of the Simplified one, over the same zone. */
  const menus: [string, (zone: Zone, actions: ProjectContextMenuInput['actions']) => ModelEntry[]][] = [
    ['the Classic zone', (zone, actions) => zoneMenu(zoneInput(zone, { actions }))],
    ['the Simplified project', (zone, actions) => projectMenu(projectInput(zone, { actions }))],
    ['the Simplified right-click menu', (zone, actions) => (row(projectContextMenu({ ...projectInput(zone, { actions }), newNote: () => {} }), 'options') as { entries: ModelEntry[] }).entries],
  ];

  it.each(menus)('offers %s Fold, and nothing to unfold, while it is open', (_name, menu) => {
    const actions = spies<ProjectContextMenuInput['actions']>();
    const entries = menu(repoZone, actions);
    expect(row(entries, 'fold')).toMatchObject({ label: 'Fold' });
    expect(menuIds(entries)).not.toContain('unfold');
    (row(entries, 'fold') as { onSelect(): void }).onSelect();
    expect(actions.calls).toEqual([['fold', [repoZone]]]);
  });

  it.each(menus)('offers %s no Fold while it clones', (_name, menu) => {
    const entries = menu({ ...repoZone, clone: {} as Zone['clone'] }, spies<ProjectContextMenuInput['actions']>());
    expect(menuIds(entries)).not.toContain('fold');
  });

  it.each(menus)('offers %s Unfold, which wakes no one, and Unfold and wake, once it is folded', (_name, menu) => {
    const actions = spies<ProjectContextMenuInput['actions']>();
    const entries = menu(folded, actions);
    expect(menuIds(entries)).not.toContain('fold');
    expect(row(entries, 'unfold')).toMatchObject({ label: 'Unfold', hint: expect.stringMatching(/stay paused/) });
    expect(row(entries, 'unfold-wake')).toMatchObject({ label: 'Unfold and wake agents', hint: expect.stringMatching(/folding paused/) });
    (row(entries, 'unfold') as { onSelect(): void }).onSelect();
    (row(entries, 'unfold-wake') as { onSelect(): void }).onSelect();
    expect(actions.calls).toEqual([
      ['unfold', [folded, false]],
      ['unfold', [folded, true]],
    ]);
  });
});

describe("a project's menus, under the Simplified design", () => {
  it.each(projects)("keep every control of today's zone tab and ⋯ for %s, doing the same, in ⋯ and in the right-click menu", (_name, zone) => {
    const classic = classicDoings(zone);
    expect(classic.size).toBeGreaterThan(0);
    expect(lost(classic, projectDoings(zone, projectMenu))).toEqual([]);
    expect(lost(classic, projectDoings(zone, projectContextMenu))).toEqual([]);
  });

  it("wires every row of a project's menus", () => {
    const { actions, rename } = recording();
    const newNote = () => void actions.calls.push(['newNote', []]);
    expect(
      projects.flatMap(([name, zone]) => [`— ${name}`, ...wiring(projectContextMenu(projectInput(zone, { actions, rename, newNote })), actions.calls)]),
    ).toMatchInlineSnapshot(`
      [
        "— a repo",
        "new-agent → newAgent(#z1)",
        "crew/new-huddle → newHuddle(#z1)",
        "crew/crew-library → crewLibrary(#z1)",
        "new-shell → newShell(#z1)",
        "simulator/simulators-loading → nothing",
        "new-note → newNote()",
        "add-issue → addIssue(#z1)",
        "rename → rename()",
        "tidy → tidy(#z1)",
        "colour-menu/colour → recolor(#z1, "picked")",
        "options/new-agent → newAgent(#z1)",
        "options/crew/new-huddle → newHuddle(#z1)",
        "options/crew/crew-library → crewLibrary(#z1)",
        "options/new-shell → newShell(#z1)",
        "options/simulator/simulators-loading → nothing",
        "options/rename → rename()",
        "options/colour → recolor(#z1, "picked")",
        "options/fill-opacity → setFill(#z1, 12)",
        "options/tidy → tidy(#z1)",
        "options/spacing/spacing-compact → setSpacing(#z1, "compact")",
        "options/spacing/spacing-normal → setSpacing(#z1, "normal")",
        "options/spacing/spacing-roomy → setSpacing(#z1, "roomy")",
        "options/spacing/new-zone-spacing → openSettings()",
        "options/layout/layout-free → setLayoutMode(#z1, "free")",
        "options/layout/layout-spine → setLayoutMode(#z1, "spine")",
        "options/layout/layout-lanes → setLayoutMode(#z1, "lanes")",
        "options/layout/layout-shelves → setLayoutMode(#z1, "shelves")",
        "options/layout/layout-clusters → setLayoutMode(#z1, "clusters")",
        "options/placements/place-notes/place-notes-cluster → setPlacement(#z1, "notes", "cluster")",
        "options/placements/place-notes/place-notes-sidebar → setPlacement(#z1, "notes", "sidebar")",
        "options/placements/place-notes/place-notes-top → setPlacement(#z1, "notes", "top")",
        "options/placements/place-notes/place-notes-stay → setPlacement(#z1, "notes", "stay")",
        "options/stage-board → addStageBoard(#z1)",
        "options/fold → fold(#z1)",
        "options/issues/tracker → pickTracker(#z1)",
        "options/issues/add-issue → addIssue(#z1)",
        "options/folder/trust-folder → setTrustsFolder(#z1, false)",
        "options/folder/unbind → unbind(#z1)",
        "options/agents/board-mcp → setBoardMcp(#z1, false)",
        "options/agents/gate-command → editGateCommand(#z1)",
        "options/agents/role-templates → editRoleTemplates(#z1)",
        "options/delete → deleteZone(#z1)",
        "delete → deleteZone(#z1)",
        "— a group with a default repo, outside git",
        "new-agent → newAgent(#z1)",
        "crew/new-huddle → newHuddle(#z1)",
        "crew/crew-library → crewLibrary(#z1)",
        "new-shell → newShell(#z1)",
        "simulator/simulators-loading → nothing",
        "new-note → newNote()",
        "rename → rename()",
        "tidy → tidy(#z1)",
        "colour-menu/colour → recolor(#z1, "picked")",
        "options/new-agent → newAgent(#z1)",
        "options/crew/new-huddle → newHuddle(#z1)",
        "options/crew/crew-library → crewLibrary(#z1)",
        "options/new-shell → newShell(#z1)",
        "options/simulator/simulators-loading → nothing",
        "options/rename → rename()",
        "options/colour → recolor(#z1, "picked")",
        "options/fill-opacity → setFill(#z1, 12)",
        "options/tidy → tidy(#z1)",
        "options/spacing/spacing-compact → setSpacing(#z1, "compact")",
        "options/spacing/spacing-normal → setSpacing(#z1, "normal")",
        "options/spacing/spacing-roomy → setSpacing(#z1, "roomy")",
        "options/spacing/new-zone-spacing → openSettings()",
        "options/layout/layout-free → setLayoutMode(#z1, "free")",
        "options/layout/layout-spine → setLayoutMode(#z1, "spine")",
        "options/layout/layout-lanes → setLayoutMode(#z1, "lanes")",
        "options/layout/layout-shelves → setLayoutMode(#z1, "shelves")",
        "options/layout/layout-clusters → setLayoutMode(#z1, "clusters")",
        "options/placements/place-notes/place-notes-cluster → setPlacement(#z1, "notes", "cluster")",
        "options/placements/place-notes/place-notes-sidebar → setPlacement(#z1, "notes", "sidebar")",
        "options/placements/place-notes/place-notes-top → setPlacement(#z1, "notes", "top")",
        "options/placements/place-notes/place-notes-stay → setPlacement(#z1, "notes", "stay")",
        "options/stage-board → addStageBoard(#z1)",
        "options/fold → fold(#z1)",
        "options/issues/tracker → pickTracker(#z1)",
        "options/folder/repo → bind(#z1, "repo")",
        "options/folder/project → bind(#z1, "project")",
        "options/folder/tracker → pickTracker(#z1)",
        "options/folder/default-repo → pickDefaultRepo(#z1)",
        "options/folder/init-repo → initRepo(#z1)",
        "options/agents/board-mcp → setBoardMcp(#z1, false)",
        "options/agents/gate-command → editGateCommand(#z1)",
        "options/agents/role-templates → editRoleTemplates(#z1)",
        "options/delete → deleteZone(#z1)",
        "delete → deleteZone(#z1)",
        "— a cloning project",
        "new-shell → newShell(#z1)",
        "new-note → newNote()",
        "options/new-agent → newAgent(#z1)",
        "options/new-shell → newShell(#z1)",
        "options/tidy → tidy(#z1)",
        "options/issues/tracker → pickTracker(#z1)",
        "options/folder/cancel-clone → cancelClone(#z1)",
      ]
    `);
  });

  it("lists a repo project's ⋯, its settings in submenus", () => {
    expect(menuIds(projectMenu(projectInput(projects[0]![1])))).toEqual([
      'new-agent',
      'crew',
      'crew/new-huddle',
      'crew/crew-library',
      'new-shell',
      'simulator',
      'simulator/simulators-loading',
      'rename',
      'colour',
      'fill-opacity',
      'tidy',
      'spacing',
      'spacing/spacing-compact',
      'spacing/spacing-normal',
      'spacing/spacing-roomy',
      'spacing/new-zone-spacing',
      'layout',
      'layout/layout-free',
      'layout/layout-spine',
      'layout/layout-lanes',
      'layout/layout-shelves',
      'layout/layout-clusters',
      ...PLACEMENT_IDS,
      'stage-board',
      'fold',
      'issues',
      'issues/tracker',
      'issues/add-issue',
      'folder',
      'folder/trust-folder',
      'folder/unbind',
      'agents',
      'agents/board-mcp',
      'agents/gate-command',
      'agents/role-templates',
      'delete',
    ]);
  });

  it("gives a project with no folder the ways to get one, and a cloning one only Cancel clone", () => {
    const folder = (zone: Zone) => menuIds(projectMenu(projectInput(zone))).filter((id) => id.startsWith('folder/'));
    expect(folder(projects[1]![1])).toEqual(['folder/repo', 'folder/project', 'folder/tracker', 'folder/default-repo', 'folder/init-repo']);
    expect(folder(projects[2]![1])).toEqual(['folder/cancel-clone']);
  });

  it('lists the right-click menu: making things first, then the everyday actions, then ⋯ as Project options', () => {
    const ids = menuIds(projectContextMenu(projectInput(projects[0]![1]))).filter((id) => !id.startsWith('options/'));
    expect(ids).toEqual(['new-agent', 'crew', 'crew/new-huddle', 'crew/crew-library', 'new-shell', 'simulator', 'simulator/simulators-loading', 'new-note', 'add-issue', 'rename', 'tidy', 'colour-menu', 'colour-menu/colour', 'options', 'delete']);
  });

  it('marks its agent settings on or off, and flips them', () => {
    const actions = spies<ProjectContextMenuInput['actions']>();
    const entries = projectMenu(projectInput(projects[0]![1], { actions }));
    const agents = row(entries, 'agents') as { entries: ModelEntry[] };
    expect(row(agents.entries, 'board-mcp')).toMatchObject({ checked: true });
    expect(() => row(agents.entries, 'orchestrate')).toThrow('no row orchestrate');
    (row(agents.entries, 'board-mcp') as { onSelect(): void }).onSelect();
    expect(actions.calls).toEqual([['setBoardMcp', [projects[0]![1], false]]]);
  });

  it('names rows plainly, and technically with Show technical details', () => {
    const labels = (technical: boolean) => {
      const agents = row(projectMenu(projectInput(projects[0]![1], { technical })), 'agents') as { entries: ModelEntry[] };
      return agents.entries.flatMap((entry) => (entry !== 'separator' && 'label' in entry ? [entry.label] : []));
    };
    expect(labels(false)).toEqual(['Board tools for new agents', 'Check before merging…', 'Role templates…']);
    expect(labels(true)).toEqual(['Board MCP for new agents', 'Gate command…', 'Role templates…']);
  });

  it("says why it can't start an agent, and Delete… is last and red", () => {
    library.current = [{ name: 'Plain agent', icon: 'agent', builtIn: true, members: [] }] as unknown as LibraryPrefab[];
    const entries = projectContextMenu(projectInput(repoZone, { noAgents: 'Still cloning' }));
    library.current = [];
    expect(row(entries, 'new-agent')).toMatchObject({ disabled: true, hint: 'Still cloning' });
    // Its crews say the same; the library still opens.
    const crew = row(entries, 'crew') as { entries: ModelEntry[] };
    expect(row(crew.entries, 'crew-Plain agent')).toMatchObject({ disabled: true, hint: 'Still cloning' });
    expect(row(crew.entries, 'crew-library')).not.toHaveProperty('disabled');
    expect(entries.at(-1)).toMatchObject({ id: 'delete', label: 'Delete project…', danger: true });
  });
});

describe("the menu bar's Agent and Project menus", () => {
  // The paths a model menu's rows have in the menu bar: every row's, a swatch's as `row/value`; a slider has no native form.
  const paths = (entries: readonly ModelEntry[], prefix = ''): string[] =>
    entries.flatMap((entry) => {
      if (entry === 'separator' || 'heading' in entry || 'min' in entry) return [];
      const id = `${prefix}${entry.id}`;
      if ('swatches' in entry) return [id, ...entry.swatches.map((swatch) => `${id}/${swatch.value}`)];
      return 'entries' in entry ? [id, ...paths(entry.entries, `${id}/`)] : [id];
    });
  const rowPaths = (rows: readonly MenuBarRow[]): string[] => rows.flatMap((row) => (row === 'separator' || 'heading' in row ? [] : [row.id, ...rowPaths(row.entries ?? [])]));
  const leaves = (rows: readonly MenuBarRow[]): string[] =>
    rows.flatMap((row) => (row === 'separator' || 'heading' in row || !row.enabled ? [] : row.entries === undefined ? [row.id] : leaves(row.entries)));

  it.each<[string, () => ModelEntry[]]>([
    ['an agent tile', () => agentTileMenu(tileInput(running))],
    ['an ended agent tile', () => agentTileMenu(tileInput(ended))],
    ['a running agent tile under Classic (M3)', () => stateTileMenu(tileInput(running))],
    ['an ended agent tile under Classic (M3)', () => stateTileMenu(tileInput(ended))],
    ['a paused agent tile under Classic (M3)', () => stateTileMenu(tileInput({ ...galleryAgent('hibernated'), endedAt: AT }))],
    ['a reviewer whose doc is in, under Classic (M3)', () => stateTileMenu(tileInput({ ...galleryAgent('idle'), reviewOf: 'impl' }, { review: round('ready') }))],
    ['a repo zone', () => zoneMenu(zoneInput(repoZone))],
    ['a group', () => zoneMenu(zoneInput({ ...group, userFolder: true }))],
    ['a Simplified project', () => projectMenu(projectInput(repoZone))],
  ])("%s: every row of its ⋯ menu, at the same path, and each one picked runs", (_name, menu) => {
    const entries = menu();
    const rows = menuBarRows(entries);
    expect(rowPaths(rows)).toEqual(paths(entries));
    for (const path of leaves(rows)) expect(runRow(entries, path), path).toBe(true);
  });

  it("names Classic's Agent ▸ Selected agent in the menu bar, not Agent inside Agent, and leaves the tile's menu as it is", () => {
    const entries = stateTileMenu(tileInput(running));
    const bar = menuBarRows(menuBarAgentEntries(entries));
    expect(bar.find((each) => each !== 'separator' && !('heading' in each) && each.id === 'agent')).toMatchObject({ label: 'Selected agent' });
    expect(rowPaths(bar)).toEqual(paths(entries));
    expect(row(entries, 'agent').label).toBe('Agent');
  });
});

describe("an agent tile's menu under Classic (M3): its first rows shaped by its state, then the trimmed body", () => {
  const sub = (entries: readonly ModelEntry[], id: string) => (row(entries, id) as Extract<ModelEntry, { entries: unknown }>).entries;
  /** The ids before the first separator: its top block. */
  const top = (entries: readonly ModelEntry[]) => topIds(entries.slice(0, entries.indexOf('separator')));
  const pr = { number: 44, title: 'Fix the flake', url: '', state: 'open', checks: 'passing' } as Agent['pullRequests'][number];
  const idle: Agent = galleryAgent('idle');
  const paused: Agent = { ...galleryAgent('hibernated'), endedAt: AT };
  const asking: Agent = { ...galleryAgent('waiting'), ask: {} as Agent['ask'] };

  it('leads a thinking agent with Open session and Interrupt, and drops Interrupt from Run', () => {
    const entries = stateTileMenu(tileInput(running));
    expect(top(entries)).toEqual(['watch', 'interrupt']);
    expect(row(entries, 'watch')).toMatchObject({ label: 'Open session', hint: 'Opens its session; changes nothing' });
    expect(row(entries, 'interrupt')).toMatchObject({ disabled: false });
    expect(menuIds(sub(entries, 'run'))).not.toContain('interrupt');
  });

  it('leads an agent that needs you with Go to its question alone', () => {
    expect(top(stateTileMenu(tileInput(asking)))).toEqual(['go-to-question']);
    expect(top(stateTileMenu(tileInput({ ...galleryAgent('needs-permission'), permissions: [{}] as Agent['permissions'] })))).toEqual(['go-to-question']);
  });

  it('says Needs you of every agent its tile does: a flag, a steps card, and with the turns setting a finished turn', () => {
    const flagged: Agent = { ...idle, flag: { to: 'user', reason: 'Look at this' } as Agent['flag'] };
    const onSteps: Agent = { ...idle, stepsWait: { kind: 'todo' } as Agent['stepsWait'] };
    const turn: Agent = { ...galleryAgent('waiting'), ledBy: null };
    for (const agent of [flagged, onSteps]) {
      const entries = stateTileMenu(tileInput(agent));
      expect(top(entries)).toEqual(['go-to-question']);
      // Never a Pause in reach that would put to sleep an agent waiting on you.
      expect(menuIds(entries)).not.toContain('pause');
      expect(menuIds(entries)).not.toContain('run/pause');
      expect(topIds(agentTileMenu(tileInput(agent)))[0]).toBe('go-to-question');
    }
    const turnMenu = stateTileMenu(tileInput(turn, { shows: 'turns' }));
    expect(top(turnMenu)).toEqual(['go-to-question']);
    expect(menuIds(turnMenu)).not.toContain('run/pause');
    expect(top(stateTileMenu(tileInput(turn, { shows: 'explicit' })))).not.toContain('go-to-question');
  });

  it('leads a waiting agent with Show what it waits on, which takes you to it', () => {
    const calls: [string, unknown[]][] = [];
    const reviewing = { ...round('reviewing'), reviewer: 'rev' };
    const entries = stateTileMenu(tileInput(idle, { rounds: [reviewing], board: boardSpies(calls), related: [{ sessionId: 'rev', label: 'Show its reviewer' }] }));
    expect(top(entries)).toEqual(['waits-on']);
    expect(row(entries, 'waits-on')).toMatchObject({ label: 'Show what it waits on', hint: 'Its review' });
    (row(entries, 'waits-on') as { onSelect(): void }).onSelect();
    expect(calls).toEqual([['show', ['rev']]]);
    const checks = stateTileMenu(tileInput({ ...idle, pullRequests: [{ ...pr, checks: 'pending' }] }));
    expect(row(checks, 'waits-on')).toMatchObject({ hint: "PR #44's checks" });
    const limited = stateTileMenu(tileInput({ ...galleryAgent('rate-limited'), harness: 'claude' }));
    expect(row(limited, 'waits-on')).toMatchObject({ hint: 'Its usage limit' });
    const named = { ...idle, workCategory: { category: 'waiting-on-others', label: null, waitingOn: { who: 'the release lead', ref: 'PR #46' }, setAt: AT, setBy: null } } as Agent;
    expect(row(stateTileMenu(tileInput(named)), 'waits-on')).toMatchObject({ hint: 'the release lead · PR #46' });
  });

  it('shows its reviewer once, at the top, when it waits on its review', () => {
    const entries = stateTileMenu(tileInput(idle, { rounds: [{ ...round('reviewing'), reviewer: 'rev' }], related: [{ sessionId: 'rev', label: 'Show its reviewer' }] }));
    expect(menuIds(sub(entries, 'board'))).not.toContain('show-rev');
  });

  it("leads a scheduled agent with Wake now and its clock's rows, which then aren't repeated in Agent", () => {
    const actions = spies<AgentTileMenuInput['actions']>();
    const entries = stateTileMenu(tileInput(galleryAgent('scheduled'), { actions }));
    expect(top(entries)).toEqual(['wake-now', 'wake-fresh', 'schedule', 'clock-off']);
    expect(row(entries, 'wake-now')).toMatchObject({ label: 'Wake now', hint: 'Run it now: its clock keeps its next time' });
    expect(row(entries, 'schedule')).toMatchObject({ label: 'Edit its clock…' });
    expect(row(entries, 'clock-off')).toMatchObject({ label: 'Turn its clock off' });
    for (const id of ['wake-now', 'schedule', 'clock-off']) (row(entries, id) as { onSelect(): void }).onSelect();
    expect(actions.calls.map(([name]) => name)).toEqual(['wakeAgent', 'scheduleAgent', 'turnClockOff']);
    expect(menuIds(sub(entries, 'agent'))).not.toContain('schedule');
    // Its clock turned off, it is no longer woken by it: no Wake now, and nothing to turn off.
    const off = { ...galleryAgent('scheduled'), schedule: { ...galleryAgent('scheduled').schedule!, enabled: false } };
    expect(menuIds(stateTileMenu(tileInput(off)))).not.toContain('wake-now');
  });

  it("leads one its clock pauses between runs with Wake now and its clock's rows too", () => {
    const scheduled = galleryAgent('scheduled');
    const between = { ...scheduled, state: 'hibernated' as const, endedAt: scheduled.stateSince, schedule: { ...scheduled.schedule!, hibernates: true } };
    expect(top(stateTileMenu(tileInput(between)))).toEqual(['wake-now', 'wake-fresh', 'schedule', 'clock-off']);
  });

  it("puts Wake now and its clock's rows first in Simplified's menu too", () => {
    expect(topIds(agentTileMenu(tileInput(galleryAgent('scheduled')))).slice(0, 3)).toEqual(['wake-now', 'schedule', 'clock-off']);
    expect(menuIds(sub(agentTileMenu(tileInput(galleryAgent('scheduled'))), 'settings'))).not.toContain('schedule');
  });

  it('leads an idle agent with Open and Pause, and drops Pause from Run', () => {
    const actions = spies<AgentTileMenuInput['actions']>();
    const entries = stateTileMenu(tileInput(idle, { actions }));
    expect(top(entries)).toEqual(['open', 'pause']);
    expect(menuIds(sub(entries, 'run'))).not.toContain('pause');
    (row(entries, 'open') as { onSelect(): void }).onSelect();
    expect(actions.calls.map(([name]) => name)).toEqual(['openAgent']);
  });

  it('leads a reviewer whose doc is in with Open review', () => {
    const reviewer: Agent = { ...idle, reviewOf: 'impl' };
    expect(top(stateTileMenu(tileInput(reviewer, { review: round('ready') })))).toEqual(['open-review', 'open', 'pause']);
  });

  it('leads a finished agent with its pull request and its review, and drops them from Agent', () => {
    const entries = stateTileMenu(tileInput({ ...ended, pullRequests: [pr] }, { rounds: [round('ready')] }));
    // Wake first: it starts the agent again here, before what it left.
    expect(top(entries)).toEqual(['wake', 'wake-fresh', 'open-pr', 'open-review']);
    expect(row(entries, 'open-pr').label).toBe('Open pull request #44');
    expect(menuIds(sub(entries, 'agent'))).not.toContain('open-pr');
    expect(menuIds(sub(entries, 'agent'))).not.toContain('open-review');
    expect(top(stateTileMenu(tileInput({ ...idle, workFinishedAt: AT, pullRequests: [pr] })))).toEqual(['open-pr']);
    // Finished with neither, it leads with Open.
    expect(top(stateTileMenu(tileInput({ ...ended, pullRequests: [] })))).toEqual(['wake', 'wake-fresh', 'open']);
  });

  it('leads a paused agent with Wake, an exited one with Wake and Open, and one a restart stopped with Wake', () => {
    expect(top(stateTileMenu(tileInput(paused)))).toEqual(['wake', 'wake-fresh']);
    expect(top(stateTileMenu(tileInput({ ...galleryAgent('failed'), endedAt: AT })))).toEqual(['wake', 'wake-fresh', 'open']);
    // A live failure (its startup) has nothing to wake.
    expect(top(stateTileMenu(tileInput({ ...galleryAgent('failed'), endedAt: null })))).toEqual(['open']);
    const stopped = stateTileMenu(tileInput({ ...galleryAgent('stopped-by-restart'), endedAt: AT }));
    expect(top(stopped)).toEqual(['wake', 'wake-fresh']);
    expect(topIds(stopped)).not.toContain('run');
  });

  it("follows with M2's body: Open, Pop out, Run, Agent, Board, Ask Claude and Delete", () => {
    const entries = stateTileMenu(tileInput(running, { related: [{ sessionId: 'x', label: 'Show x' }] }));
    expect(topIds(entries)).toEqual(['watch', 'interrupt', 'expand', 'pop-out', 'run', 'agent', 'board', 'ask', 'delete']);
    const agent = sub(entries, 'agent');
    expect(agent.filter((entry) => entry !== 'separator' && 'heading' in entry)).toEqual([{ heading: 'Settings' }, { heading: 'Review & gate' }, { heading: 'Copy' }]);
    expect(menuIds(agent)).toEqual(expect.arrayContaining(['rename', 'mute', 'reasoning', 'open-pr', 'start-review', 'run-gate', 'branch', 'session-id']));
    expect(menuIds(sub(entries, 'board')).slice(0, 2)).toEqual(['show-x', 'front']);
    expect(entries.at(-2)).toBe('separator');
  });

  it('never leaves a heading over nothing, nor two separators in a row', () => {
    const entries = stateTileMenu(tileInput({ ...ended, ownsWorktree: false, pullRequests: [pr], reviewOf: null }, { rounds: [] }));
    const agent = sub(entries, 'agent');
    expect(agent.filter((entry) => entry !== 'separator' && 'heading' in entry)).toEqual([{ heading: 'Settings' }, { heading: 'Review & gate' }, { heading: 'Copy' }]);
    for (const [index, entry] of agent.entries()) if (entry === 'separator') expect(agent[index + 1]).not.toBe('separator');
  });

  it('drops a heading whose group the top block emptied', () => {
    // A finished reviewer with no pull request and no gate: Open review goes to the top, and Review & gate has nothing left.
    const reviewer: Agent = { ...ended, reviewOf: 'impl', pullRequests: [], ownsWorktree: false };
    const entries = stateTileMenu(tileInput(reviewer, { review: round('ready') }));
    expect(top(entries)).toEqual(['open-review']);
    const agent = sub(entries, 'agent');
    expect(agent.filter((entry) => entry !== 'separator' && 'heading' in entry)).toEqual([{ heading: 'Settings' }, { heading: 'Copy' }]);
    expect(agent.filter((entry, index) => entry === 'separator' && (index === 0 || agent[index + 1] === 'separator' || index === agent.length - 1))).toEqual([]);
  });

  it('has exactly ten rows in its fullest state, an idle reviewer whose doc is in', () => {
    const entries = stateTileMenu(tileInput({ ...idle, reviewOf: 'impl' }, { review: round('ready') }));
    expect(topIds(entries)).toHaveLength(10);
  });

  it('brings rows up with the words of the mock while they are enabled', () => {
    expect(row(stateTileMenu(tileInput(running)), 'interrupt')).toMatchObject({ hint: 'Stops this turn; its session stays' });
    expect(row(stateTileMenu(tileInput(idle)), 'pause')).toMatchObject({ hint: 'Frees its memory; Wake starts it where it left off' });
    expect(row(stateTileMenu(tileInput(paused)), 'wake')).toMatchObject({ hint: 'Starts its session where it left off' });
    expect(row(stateTileMenu(tileInput({ ...ended, pullRequests: [] }, { rounds: [round('ready')] })), 'open-review')).toMatchObject({ hint: 'Its review doc is in' });
  });

  it.each([
    ['thinking', running],
    ['needs you', asking],
    ['idle', idle],
    ['paused', paused],
    ['done', { ...ended, pullRequests: [pr] }],
    ['a rate-limited Claude agent', { ...galleryAgent('rate-limited'), harness: 'claude' } as Agent],
  ])('has ten rows at most, none twice, when %s', (_name, agent) => {
    const entries = stateTileMenu(tileInput(agent, { review: round('ready'), rounds: [round('ready')], related: [{ sessionId: 'x', label: 'Show x' }] }));
    expect(topIds(entries).length).toBeLessThanOrEqual(10);
    const ids = menuIds(entries).map((id) => id.split('/').at(-1));
    expect(ids.length).toBe(new Set(ids).size);
  });
});

describe('pullRequestEntries', () => {
  it('lists the pull requests it made, then those it pushed to, with their state and checks, each opening it', () => {
    const made = { number: 7, title: 'Fix the flake', url: '', state: 'open', checks: 'passing' } as Agent['pullRequests'][number];
    const pushed = { number: 9, title: 'Their branch', url: '', state: 'open', checks: 'none' } as Agent['pullRequests'][number];
    const openPullRequest = vi.fn();
    const agent: Agent = { ...galleryAgent('running'), pullRequests: [made], pushedPullRequests: [pushed] };
    const rows = pullRequestEntries(agent, { openPullRequest });
    expect(rows).toMatchObject([
      { id: 'pr-7', label: 'Pull request #7', hint: 'open, checks passing' },
      { id: 'pr-9', label: 'Pushed to pull request #9', hint: 'open, no checks' },
    ]);
    (rows[1] as { onSelect(): void }).onSelect();
    expect(openPullRequest).toHaveBeenCalledWith(agent, pushed);
    expect(pullRequestEntries({ ...agent, pullRequests: [], pushedPullRequests: [] }, { openPullRequest })).toEqual([]);
  });
});

describe('New simulator ▸', () => {
  const device = (udid: string, name: string, state: SimulatorDevice['state']): SimulatorDevice => ({
    udid,
    name,
    runtime: 'iOS 26.1',
    state,
    stream: 'off',
    streamUrl: null,
    viewOnly: null,
    deviceHub: null,
    bootedHere: false,
  });
  const simulators: SimulatorsState = {
    xcode: 'installed',
    devices: [device('a', 'iPhone 17', 'shutdown'), device('b', 'iPad Air', 'booting'), device('c', 'iPhone 17 Pro', 'booted'), device('d', 'iPhone SE', 'shutdown')],
  };
  const rows = (entries: readonly ModelEntry[]) =>
    entries.map((entry) => (entry === 'separator' ? '—' : 'heading' in entry ? `# ${entry.heading}` : `${entry.label}${'detail' in entry && entry.detail !== undefined ? ` (${entry.detail})` : ''}${'disabled' in entry && entry.disabled === true ? ' [off]' : ''}`));

  it("lists Xcode's devices, the booted ones first, each with its runtime", () => {
    const picked: string[] = [];
    const entries = simulatorEntries(simulators, (each) => picked.push(each.udid));
    expect(rows(entries)).toEqual(['iPhone 17 Pro (iOS 26.1 · Booted)', 'iPad Air (iOS 26.1 · Booting)', 'iPhone 17 (iOS 26.1)', 'iPhone SE (iOS 26.1)']);
    for (const entry of entries) if (typeof entry === 'object' && 'onSelect' in entry) entry.onSelect();
    expect(picked).toEqual(['c', 'b', 'a', 'd']);
  });

  it('says why there is nothing to pick: no list yet, no Xcode, or no devices in it', () => {
    expect(rows(simulatorEntries(null, () => {}))).toEqual(['Looking for Xcode… [off]']);
    expect(rows(simulatorEntries({ xcode: 'missing', devices: [] }, () => {}))).toEqual(['Xcode isn’t installed [off]']);
    expect(rows(simulatorEntries({ xcode: 'installed', devices: [] }, () => {}))).toEqual(['No devices in Xcode [off]']);
  });

  it("follows New crew in a zone's ⋯, a pick adding the device's tile in the zone", () => {
    const actions = spies<ZoneMenuInput['actions']>();
    const entries = zoneMenu(zoneInput(repoZone, { simulators, actions }));
    const ids = menuIds(entries);
    expect(ids.slice(ids.indexOf('crew/crew-library'), ids.indexOf('crew/crew-library') + 3)).toEqual(['crew/crew-library', 'simulator', 'simulator/simulator-c']);
    const row = entries.find((entry) => entry !== 'separator' && 'id' in entry && entry.id === 'simulator');
    expect(row).toMatchObject({ label: 'New simulator' });
    const first = row !== undefined && row !== 'separator' && 'entries' in row ? row.entries[0] : undefined;
    if (typeof first === 'object' && 'onSelect' in first) first.onSelect();
    expect(actions.calls).toEqual([['newSimulator', [simulators.devices[2], repoZone]]]);
  });

  it("follows New terminal in a project's ⋯ and its right-click menu", () => {
    const zone = projects[0]![1];
    for (const ids of [menuIds(projectMenu(projectInput(zone, { simulators }))), menuIds(projectContextMenu(projectInput(zone, { simulators })))]) {
      expect(ids[ids.findIndex((id) => id === 'new-shell') + 1]).toBe('simulator');
    }
  });
});

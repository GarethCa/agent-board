import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Check } from 'lucide-react';
import { FIXED_MODELS, ZONE_COLORS, type Agent, type ExternalSession, type GateRun, type LibraryPrefab, type ReviewRound, type Shell, type SimulatorDevice, type SimulatorsState, type Zone } from '@agent-board/daemon/protocol';
import { BUILT_IN_PREFABS } from '@agent-board/daemon/crew-prefabs';
import { refreshHarnessModels } from '../harness-models';
import { keyText } from '../keys/registry';
import { runGateShortcut } from '../session/window-keys';
import { agentMenuEntries } from './agent-menu';
import { TAB_AT_REST, TAB_FOLD_ORDER, TAB_ORDER, menuBarAgentEntries, bindEntries, chipMenu, externalMenu, menuIds, newAgentMenu, pullRequestEntries, shellMenu, simulatorEntries, tidyMenu, zoneMenu, zoneTabEntries, zoneTabRows, type ZoneBindingActions, type AgentMenuInput, type BesideInput, type ModelEntry, type ZoneMenuInput, type ZoneTabActions, type ZoneTabChip, type ShellMenuInput, type TileBoardActions } from './menu-model';
import { galleryAgent } from './TileGallery';
import { zoneFixture } from './zone-fixture';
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
    // A question a menu asks is no call made: a tidy has nothing to undo unless a test says so.
    get: (target, name) =>
      name === 'calls' ? calls : name === 'cleanUpUndoable' ? () => false : (...args: unknown[]) => void calls.push([String(name), args]),
  });
}

function agentInput(agent: Agent, more: Partial<AgentMenuInput> = {}): AgentMenuInput {
  return { nodeId: 'n1', agent, clickOpens: 'window', gate: undefined, rounds: [], review: undefined, shows: 'explicit', rename: () => {}, copy: () => {}, actions: spies(), ...more };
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

/** The row with this id, wherever it is in the menu: at its top level first, then in its submenus. */
function row(entries: readonly ModelEntry[], id: string): ModelEntry & { label: string } {
  const found = findRow(entries, id);
  if (found === undefined) throw new Error(`no row ${id}`);
  return found;
}

function findRow(entries: readonly ModelEntry[], id: string): (ModelEntry & { label: string }) | undefined {
  const rows = entries.flatMap((entry) => (entry === 'separator' || 'heading' in entry ? [] : [entry]));
  const own = rows.find((entry) => entry.id === id);
  if (own !== undefined) return own;
  for (const entry of rows) {
    const inner = 'entries' in entry ? findRow(entry.entries, id) : undefined;
    if (inner !== undefined) return inner;
  }
  return undefined;
}

/** The agent's menu on its tile, and in its pop-up or window. */
const tileMenu = (input: AgentMenuInput) => agentMenuEntries({ place: 'tile', input });
const popUpMenu = (input: AgentMenuInput & BesideInput) => agentMenuEntries({ place: 'pop-up', input });

/** The ids of a menu's rows without the submenus they are in. */
const rowIds = (entries: readonly ModelEntry[]) => menuIds(entries).map((id) => id.split('/').at(-1)!);

/** The rows of the submenu with this id. */
const sub = (entries: readonly ModelEntry[], id: string) => (row(entries, id) as Extract<ModelEntry, { entries: unknown }>).entries;

const press = (entries: readonly ModelEntry[], id: string) => (row(entries, id) as { onSelect(): void }).onSelect();

/** A tile's board handlers, remembering what was called into `calls`: none to connect or pin it unless given. */
function boardSpies(calls: [string, unknown[]][] = [], more: Partial<TileBoardActions> = {}): TileBoardActions {
  const remember = (name: string) => (...args: unknown[]) => void calls.push([name, args]);
  return { askClaude: remember('askClaude'), restack: remember('restack'), show: remember('show'), ...more };
}

function tileInput(agent: Agent, more: Partial<AgentMenuInput> = {}): AgentMenuInput {
  return { ...agentInput(agent), board: boardSpies(), related: [], ...more };
}

/** The ids of a menu's top level alone. */
const topIds = (entries: readonly ModelEntry[]) => entries.flatMap((entry) => (entry === 'separator' || 'heading' in entry ? [] : [entry.id]));

const running = galleryAgent('running');
const ended: Agent = { ...galleryAgent('done'), endedAt: AT };
const paused: Agent = { ...galleryAgent('hibernated'), endedAt: AT };
const asking: Agent = { ...galleryAgent('waiting'), ask: {} as Agent['ask'] };

describe("an agent's menu", () => {
  const reviewer: Agent = { ...galleryAgent('idle'), reviewOf: 'impl', pullRequests: [] };
  const labels = (entries: readonly ModelEntry[]) => entries.map((entry) => (entry === 'separator' ? '—' : 'heading' in entry ? `# ${String(entry.heading)}` : entry.label));

  it('has Run mildest first: Stop this turn, Pause, Restart, a line, then End session', () => {
    const run = sub(popUpMenu(agentInput({ ...galleryAgent('idle'), workFinishedAt: AT }, { gate: { status: 'running' } as GateRun })), 'run');
    expect(labels(run)).toEqual(['Run gate', '—', 'Stop this turn', 'Pause', 'Restart', '—', 'End session']);
    expect(row(run, 'interrupt')).toMatchObject({ disabled: true, hint: 'It has no turn under way to stop' });
    expect(row(run, 'stop')).toMatchObject({ hint: 'Ends it now, even mid-turn; its conversation, worktree and branch stay' });
    expect(sub(tileMenu(tileInput(running)), 'run')).toMatchObject([{ id: 'run-gate' }, 'separator', { id: 'pause', disabled: true }, { id: 'restart' }, 'separator', { id: 'stop' }]);
  });

  it('restarts from its Restart row, with Restart with… as the row\'s second action, always in sight', () => {
    const actions = spies<AgentMenuInput['actions']>();
    const restart = row(tileMenu(tileInput(running, { actions })), 'restart') as Extract<ModelEntry, { onSelect(): void }>;
    expect(restart).toMatchObject({ label: 'Restart', hint: 'Stops it and starts it again in its conversation', aside: { label: 'Restart with…', shown: true } });
    restart.onSelect();
    restart.aside?.onSelect();
    expect(actions.calls).toEqual([['restartAgent', [running.sessionId]], ['restartWith', [running]]]);
    // An ended one has nothing running to restart as it is: Wake does that.
    expect(menuIds(sub(tileMenu(tileInput(ended)), 'run'))).toEqual(['run-gate', 'restart-with']);
    for (const agent of [{ ...running, reviewOf: 'impl' }, { ...running, shellHarness: 'claude' as const }]) {
      expect(rowIds(tileMenu(tileInput(agent)))).not.toContain('restart');
      expect(rowIds(popUpMenu(agentInput(agent)))).not.toContain('restart');
    }
  });

  it("offers the reasoning levels its harness takes, its own ticked, and says when it takes a new one", () => {
    const claude = row(tileMenu(tileInput({ ...running, harness: 'claude', effort: 'high' })), 'reasoning') as Extract<ModelEntry, { entries: unknown }>;
    expect(claude).toMatchObject({ label: 'Reasoning', detail: 'High' });
    expect(claude.entries[0]).toEqual({ heading: 'Typed at its prompt between turns' });
    // No harness can be told its own default live: it waits for a restart, and says so.
    expect(claude.entries[1]).toMatchObject({ label: 'Default', hint: 'Applies when the agent restarts' });
    expect(claude.entries.at(-1)).toMatchObject({ label: 'Max', hint: 'Slowest, most usage' });
    const codex = row(tileMenu(tileInput({ ...running, harness: 'codex' })), 'reasoning') as Extract<ModelEntry, { entries: unknown }>;
    expect(codex).toMatchObject({ detail: 'Default', entries: [{ heading: 'Applies when the agent restarts' }, ...['Default', 'Low', 'Medium', 'High', 'Extra high'].map((label) => ({ label }))] });
    expect(rowIds(tileMenu(tileInput(ended)))).toContain('reasoning');
    const actions = spies<AgentMenuInput['actions']>();
    ((row(tileMenu(tileInput(running, { actions })), 'reasoning') as Extract<ModelEntry, { entries: unknown }>).entries as { id?: string; onSelect?(): void }[]).find((entry) => entry.id === 'max')!.onSelect!();
    expect(actions.calls).toEqual([['setEffort', [running.sessionId, 'max']]]);
  });

  it('offers a Codex agent the levels its own model takes, as Codex lists them', async () => {
    const codex = { models: [{ name: 'gpt-deep', efforts: ['low', 'max', 'ultra'] }], efforts: ['low'] };
    const levels = (model: string | null) =>
      menuIds(sub(tileMenu(tileInput({ ...running, harness: 'codex', model })), 'agent')).filter((id) => id.startsWith('reasoning/'));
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
    const roleRow = (agent: Agent, actions = spies<AgentMenuInput['actions']>()) => row(tileMenu(tileInput(agent, { actions })), 'role') as Sub;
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
    expect(rowIds(tileMenu(tileInput(ended)))).toContain('role');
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

  it('opens its window when a click expands it, expands it when a click opens its window, and its pop-up while a click does', () => {
    const actions = spies<AgentMenuInput['actions']>();
    for (const [clickOpens, id, label] of [['expand', 'open-window', 'Open window'], ['maximised', 'expand', 'Expand in place'], ['popup', 'open', 'Open']] as const) {
      const entries = tileMenu(tileInput(running, { clickOpens, actions }));
      expect(row(entries, id).label).toBe(label);
      press(entries, id);
    }
    expect(actions.calls.map(([name]) => name)).toEqual(['openAgent', 'expand', 'popUp']);
  });

  it('goes to its question the way a click on the tile opens it', () => {
    const actions = spies<AgentMenuInput['actions']>();
    for (const clickOpens of ['window', 'expand', 'popup'] as const) press(tileMenu(tileInput(asking, { actions, clickOpens })), 'go-to-question');
    expect(actions.calls.map(([name]) => name)).toEqual(['openAgent', 'expand', 'popUp']);
  });

  it('wakes an ended, paused or restart-stopped agent, with nothing to stop or pause, once in each menu', () => {
    for (const agent of [ended, paused, { ...galleryAgent('stopped-by-restart'), endedAt: AT }]) {
      for (const entries of [tileMenu(tileInput(agent)), popUpMenu(agentInput(agent))]) {
        const ids = rowIds(entries);
        expect(topIds(entries).slice(0, 2)).toEqual(['wake', 'wake-fresh']);
        expect(ids.filter((id) => id === 'wake-fresh')).toHaveLength(1);
        for (const id of ['interrupt', 'pause', 'restart']) expect(ids).not.toContain(id);
      }
    }
    // A paused one can still be closed as it is.
    expect(row(tileMenu(tileInput(paused)), 'stop')).toMatchObject({ hint: "Doesn't wake it; conversation, worktree and branch stay" });
    expect(rowIds(tileMenu(tileInput(ended)))).not.toContain('stop');
  });

  it('has no Wake for an ended reviewer, whose round ended with it, and no new conversation for one in its round on a clock', () => {
    const over = rowIds(tileMenu(tileInput({ ...ended, reviewOf: 'impl' })));
    expect(over).not.toContain('wake');
    expect(over).not.toContain('wake-fresh');
    const onClock = rowIds(tileMenu(tileInput({ ...galleryAgent('scheduled'), reviewOf: 'impl', endedAt: null })));
    expect(onClock).toContain('wake-now');
    expect(onClock).not.toContain('wake-fresh');
  });

  it('continues a rate-limited Claude agent on credits', () => {
    expect(menuIds(tileMenu(tileInput({ ...galleryAgent('rate-limited'), harness: 'claude' })))).toContain('run/continue-on-credits');
  });

  it('runs no gate without a worktree of its own, and none while one runs', () => {
    expect(rowIds(tileMenu(tileInput({ ...running, ownsWorktree: false })))).not.toContain('run-gate');
    const gate = row(tileMenu(tileInput(running, { gate: { status: 'running' } as GateRun })), 'run-gate');
    expect(gate).toMatchObject({ disabled: true, hint: 'It is running: its Gate tab shows it' });
  });

  it("opens a reviewer's review, and starts an implementer's next round", () => {
    const ids = rowIds(tileMenu(tileInput({ ...running, reviewOf: 'impl' })));
    expect(ids).toContain('open-review');
    expect(ids).not.toContain('start-review');
    const entries = tileMenu(tileInput(running, { rounds: [round('ready')] }));
    expect(rowIds(entries)).toContain('open-review');
    expect(row(entries, 'start-review')).toMatchObject({ label: 'Start review round 2', disabled: false });
    expect(row(tileMenu(tileInput(running, { rounds: [round('reviewing')] })), 'start-review')).toMatchObject({ disabled: true, hint: 'Round 1 is still under review.' });
  });

  it('says what its rows change to once set', () => {
    const entries = tileMenu(tileInput({ ...running, muted: true, issue: { id: 'X-1' } as Agent['issue'], schedule: {} as Agent['schedule'] }));
    expect(row(entries, 'mute').label).toBe('Unmute notifications');
    expect(row(entries, 'link-issue').label).toBe('Change issue…');
    expect(row(entries, 'schedule').label).toBe('Edit its clock…');
    expect(row(entries, 'delete')).toMatchObject({ label: 'Delete agent', danger: true });
  });

  it('opens its own pull request from its tile, never one its work only went into; open, it lists them all with their checks', () => {
    const own = { number: 7, title: 'Fix the flake', url: '', state: 'open', checks: 'passing' } as Agent['pullRequests'][number];
    expect(row(tileMenu(tileInput({ ...running, pullRequests: [own] })), 'open-pr')).toMatchObject({ label: 'Open pull request #7', hint: 'Fix the flake' });
    const pushed = { ...running, pullRequests: [], pushedPullRequests: [own] };
    expect(rowIds(tileMenu(tileInput(pushed)))).not.toContain('open-pr');
    expect(row(sub(popUpMenu(agentInput(pushed)), 'agent'), 'pr-7')).toMatchObject({ label: 'Pushed to pull request #7' });
  });

  it('shows the tiles it is linked to', () => {
    const calls: [string, unknown[]][] = [];
    const entries = tileMenu(tileInput(reviewer, { board: boardSpies(calls), related: [{ sessionId: 'impl', label: 'Show checkout-fix' }] }));
    expect(menuIds(entries)).toContain('board/show-impl');
    press(entries, 'show-impl');
    expect(calls).toEqual([['show', ['impl']]]);
  });

  it('pins the tile expanded from Board, or unpins it; a closed agent has none to pin', () => {
    const actions = spies<AgentMenuInput['actions']>();
    const pin = tileMenu(tileInput(running, { actions }));
    expect(row(pin, 'pin-expanded')).toMatchObject({ label: 'Keep open', hint: 'It stays open where it is, at its size' });
    press(pin, 'pin-expanded');
    const unpin = tileMenu(tileInput({ ...running, pinnedExpanded: true }, { actions }));
    expect(row(unpin, 'pin-expanded')).toMatchObject({ label: 'Unpin', hint: 'Then it can be collapsed, moved and resized' });
    press(unpin, 'pin-expanded');
    expect(actions.calls).toEqual([['setPinnedExpanded', [running.sessionId, true]], ['setPinnedExpanded', [running.sessionId, false]]]);
    expect(rowIds(tileMenu(tileInput(ended)))).not.toContain('pin-expanded');
  });

  it('arranges the tile from Board: its z-order, Align for two or more, and where it sits', () => {
    const calls: [string, unknown[]][] = [];
    const board = (agent: Agent, more: Partial<TileBoardActions> = {}) => sub(tileMenu(tileInput(agent, { board: boardSpies(calls, more) })), 'board');
    expect(row(board(running), 'front')).toMatchObject({ label: 'Bring to front', shortcut: keyText('edit.front') });
    expect(row(board(running), 'align')).toMatchObject({ disabled: true, hint: 'Select two or more to line them up' });
    const placed = board(ended, { connect: () => {}, leadPin: { pinned: true, toggle: () => {} } });
    expect(menuIds(placed).slice(-3)).toEqual(['fold', 'lead-pin', 'connect']);
    expect(row(placed, 'lead-pin').label).toBe('Free from top-left');
    for (const id of ['follow-rule', 'move-to-done', 'move-to-board']) expect(menuIds(board(ended))).not.toContain(id);
    const byHand = board(running, { backUnderRule: () => calls.push(['backUnderRule', []]) });
    expect(row(byHand, 'follow-rule')).toMatchObject({ label: 'Put back in place', hint: "The zone's rule lays it out again" });
    press(byHand, 'follow-rule');
    const toDone = board(ended, { moveToDone: () => calls.push(['moveToDone', []]) });
    expect(row(toDone, 'move-to-done')).toMatchObject({ label: 'Move to Done', hint: "Folds its finished ticket into the zone's Done line" });
    press(toDone, 'move-to-done');
    expect(calls).toEqual([['backUnderRule', []], ['moveToDone', []]]);
    const moveToBoard: ModelEntry = { id: 'move-to-board', label: 'Move to board', entries: [{ id: 'new-board', label: 'New board…', onSelect: () => {} }] };
    expect(menuIds(board(running, { connect: () => {}, moveToBoard })).slice(-3)).toEqual(['connect', 'move-to-board', 'move-to-board/new-board']);
  });

  it('copies its branch name, worktree path and session id, and says when it has none, then saves it as a prefab', () => {
    const copied: unknown[][] = [];
    const entries = tileMenu(tileInput({ ...running, branch: '', worktree: '/w/fix' }, { copy: (...args) => void copied.push(args) }));
    expect(sub(entries, 'agent').slice(-5)).toMatchObject([
      { heading: 'Copy' },
      { label: 'Branch name', disabled: true, hint: 'It has none' },
      { label: 'Worktree path', detail: '/w/fix' },
      { label: 'Session id', detail: running.sessionId },
      { label: 'Save as prefab…' },
    ]);
    press(entries, 'worktree');
    expect(copied).toEqual([['/w/fix', 'Worktree path']]);
  });
});

describe("an agent's menu where it is open: its pop-up, its window, its tab", () => {
  const agent = { ...galleryAgent('running'), sessionId: 'a1', worktree: '/w/a1' };
  const beside = [{ id: 'h1', label: 'Reviewer', onSelect: () => {} }, { id: 'z1', label: 'Other', onSelect: () => {} }];

  it('names the agent first, and has no row that only opens what is open', () => {
    for (const each of [agent, galleryAgent('idle'), { ...galleryAgent('waiting'), ask: {} as Agent['ask'] }, ended]) {
      const entries = popUpMenu(agentInput(each));
      expect(entries[0]).toEqual({ heading: each.name });
      for (const id of ['open', 'expand', 'open-window', 'watch', 'go-to-question']) expect(rowIds(entries)).not.toContain(id);
    }
  });

  it('keeps Pause in Run for an open agent that waits on you: greyed for a question, there to press for a flag', () => {
    const asks = popUpMenu(agentInput({ ...galleryAgent('waiting'), ask: {} as Agent['ask'] }));
    expect(row(sub(asks, 'run'), 'pause')).toMatchObject({ disabled: true, hint: 'It is waiting on you' });
    const flagged = popUpMenu(agentInput({ ...galleryAgent('idle'), flag: { to: 'user', reason: 'Look at this' } as Agent['flag'] }));
    expect(row(sub(flagged, 'run'), 'pause')).toMatchObject({ disabled: false });
  });

  it("has its tile's Board rows while the tile is on the board, less those that take a click on it", () => {
    const board = boardSpies([], { connect: () => {}, leadPin: { pinned: true, toggle: () => {} } });
    expect(menuIds(sub(popUpMenu(agentInput(ended, { board })), 'board'))).toEqual(['front', 'forward', 'backward', 'back', 'align', 'fold', 'lead-pin']);
    expect(topIds(popUpMenu(agentInput(agent, { board })))).not.toContain('ask');
    expect(topIds(popUpMenu(agentInput(agent)))).not.toContain('board');
  });

  it('lists the agents Open beside… offers, in the order given, and has none where it cannot split', () => {
    expect(sub(popUpMenu({ ...agentInput(agent), openBeside: beside }), 'open-beside')).toMatchObject([{ label: 'Reviewer' }, { label: 'Other' }]);
    expect(rowIds(popUpMenu(agentInput(agent)))).not.toContain('open-beside');
  });

  it('has Close this side in place of Open beside… on a side of the split', () => {
    const closeSide = vi.fn();
    const entries = popUpMenu({ ...agentInput(agent), closeSide, openBeside: beside });
    expect(topIds(entries)).not.toContain('open-beside');
    press(entries, 'close-side');
    expect(closeSide).toHaveBeenCalledOnce();
  });

  it("has Open beside on another agent's tab, opening that one in a side of its own", () => {
    const openBesideThis = vi.fn();
    const entries = popUpMenu({ ...agentInput(agent), openBesideThis });
    expect(row(entries, 'open-beside').label).toBe('Open beside');
    press(entries, 'open-beside');
    expect(openBesideThis).toHaveBeenCalledOnce();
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

const repoZone: Zone = zoneFixture('z1', {
  kind: 'repo',
  repoRoot: '/code/acme',
  name: 'acme',
  color: ZONE_COLORS[2]!,
  width: 800,
  height: 600,
  codexBypassHookTrust: false,
  createdAt: AT,
});
const group: Zone = { ...repoZone, kind: 'unbound', repoRoot: null };

/** The ids of Where each kind goes ▸: a row per kind, and in each its four places. */
const PLACE_KINDS = ['notes', 'files', 'clocks', 'todos', 'queues', 'steps', 'stickies', 'shapes', 'text'];
const placeIds = (kind: string) => [`place-${kind}`, ...['cluster', 'sidebar', 'top', 'stay'].map((place) => `place-${kind}/place-${kind}-${place}`)];
const PLACEMENT_IDS = ['placements', ...PLACE_KINDS.flatMap(placeIds).map((id) => `placements/${id}`)];

function zoneInput(zone: Zone, more: Partial<ZoneMenuInput> = {}): ZoneMenuInput {
  return { zone, tabRows: [], themeFill: 8, rename: () => {}, actions: spies(), ...more };
}

/** The rows inside the submenu `id`. */
const inside = (entries: readonly ModelEntry[], id: string) => (row(entries, id) as { entries: ModelEntry[] }).entries;

describe("a zone's ⋯ menu", () => {
  /** The zone's ⋯ as its tab draws it, every chip on the tab, and only its own rows: what a submenu holds is its own list. */
  const tabbed = (zone: Zone, folded: ZoneTabChip[] = []) => zoneMenu(zoneInput(zone, { tabRows: zoneTabRows(zoneTabEntries(zone, undefined, spies()), new Set(folded)) }));
  const own = (entries: readonly ModelEntry[]) => menuIds(entries).filter((id) => !id.includes('/'));
  const tracked = { provider: 'github', scope: 'acme/web' } as Zone['tracker'];
  const ROWS = ['tidy', 'tidy-settings', 'tab-new-shell', 'crew', 'simulator', 'stage-board', 'linked-to', 'agents', 'fold', 'rename', 'colour-menu', 'delete'];

  it('has the same dozen rows for a zone with a repo and one with none, whatever they are linked to', () => {
    for (const zone of [repoZone, { ...repoZone, tracker: tracked, gateCommand: 'pnpm check' }, group, { ...group, defaultRepo: '/code/web', userFolder: true }]) expect(own(tabbed(zone))).toEqual(ROWS);
    // New agent is on the tab until the tab has no room for it.
    expect(own(tabbed(repoZone, [...TAB_FOLD_ORDER]))).toEqual([...ROWS.slice(0, 2), 'tab-new-agent', ...ROWS.slice(2)]);
  });

  it('has one word for tidying, and keeps how the zone is tidied in Tidy settings', () => {
    const entries = tabbed(repoZone);
    expect(row(entries, 'tidy')).toMatchObject({ label: 'Tidy this zone' });
    expect(row(entries, 'tidy-settings')).toMatchObject({ label: 'Tidy settings' });
    expect(menuIds(inside(entries, 'tidy-settings'))).toEqual(['layout-free', 'layout-spine', 'layout-lanes', 'layout-shelves', 'layout-clusters', 'spacing-compact', 'spacing-normal', 'spacing-roomy', ...PLACEMENT_IDS]);
  });

  it('keeps what the zone is linked to in Linked to, the repo first, then its issues, gate command and trust', () => {
    const links = (zone: Zone) => menuIds(inside(tabbed(zone), 'linked-to'));
    expect(links(repoZone)).toEqual(['unbind', 'tab-tracker', 'gate-command', 'trust-folder']);
    expect(links({ ...repoZone, tracker: tracked })).toEqual(['unbind', 'tab-tracker', 'tab-add-issue', 'gate-command', 'trust-folder']);
    expect(links(group)).toEqual(['repo', 'project', 'default-repo', 'tab-tracker', 'gate-command']);
    expect(links({ ...group, userFolder: true })).toEqual(['repo', 'project', 'default-repo', 'init-repo', 'tab-tracker', 'gate-command']);
  });

  it('says on Linked to which repo it is, or where its issues come from, or the folder its agents start in, or that it is linked to nothing', () => {
    const says = (zone: Zone) => (row(tabbed(zone), 'linked-to') as { detail: string }).detail;
    expect(says({ ...repoZone, repoRoot: '/code/web', tracker: tracked })).toBe('web');
    expect(says({ ...group, tracker: tracked })).toBe('acme/web');
    expect(says({ ...group, tracker: tracked, defaultRepo: '/code/web' })).toBe('acme/web');
    expect(says({ ...group, defaultRepo: '/code/web', groupFolder: '/code/notes', userFolder: true })).toBe('web');
    expect(says({ ...group, groupFolder: '/code/notes', userFolder: true })).toBe('notes');
    expect(says({ ...group, groupFolder: '/data/groups/g1' })).toBe('Nothing yet');
    expect(says(group)).toBe('Nothing yet');
  });

  it('says on Fold what it pauses', () => {
    expect(row(tabbed(repoZone), 'fold')).toMatchObject({ label: 'Fold', hint: expect.stringMatching(/^Pauses the agents/) });
  });

  it('moves the zone, with everything in it, to another board, above Rename', () => {
    const moveToBoard: ModelEntry = { id: 'move-to-board', label: 'Move to board', entries: [{ id: 'new-board', label: 'New board…', onSelect: () => {} }] };
    const ids = menuIds(zoneMenu({ ...zoneInput(repoZone), moveToBoard }));
    expect(ids.slice(ids.indexOf('fold'), ids.indexOf('rename') + 1)).toEqual(['fold', 'move-to-board', 'move-to-board/new-board', 'rename']);
  });

  it("gives a group a default repo in place of Unbind, and a user's folder git init, with no folder to trust", () => {
    const ids = menuIds(inside(zoneMenu(zoneInput({ ...group, userFolder: true })), 'linked-to'));
    expect(ids).toContain('default-repo');
    expect(ids).toContain('init-repo');
    expect(ids).not.toContain('unbind');
    expect(ids).not.toContain('trust-folder');
  });

  it('leads with Tidy and its settings, then its tab\'s rows', () => {
    const tabRows: ModelEntry[] = [{ id: 'tab-new-agent', label: 'New agent', onSelect: () => {} }];
    const entries = zoneMenu(zoneInput(repoZone, { tabRows }));
    expect(own(entries).slice(0, 5)).toEqual(['tidy', 'tidy-settings', 'tab-new-agent', 'crew', 'simulator']);
    expect(entries[2]).toBe('separator');
  });

  it('offers to undo a tidy while it is the step an undo would take back', () => {
    const actions = spies<ZoneMenuInput['actions']>();
    const undoable = new Proxy(actions, { get: (target, name) => (name === 'cleanUpUndoable' ? () => true : Reflect.get(target, name)) });
    const entries = zoneMenu(zoneInput(repoZone, { actions: undoable }));
    expect(menuIds(entries).slice(0, 2)).toEqual(['tidy', 'undo-clean-up']);
    expect(row(entries, 'undo-clean-up')).toMatchObject({ label: 'Undo Tidy' });
    (row(entries, 'undo-clean-up') as { onSelect(): void }).onSelect();
    expect(actions.calls).toEqual([['undo', []]]);
    expect(menuIds(zoneMenu(zoneInput(repoZone)))).not.toContain('undo-clean-up');
  });

  it('offers a crew from each prefab in the library, yours first, and the library itself', () => {
    library.current = [
      { name: 'Implementer + reviewer', icon: 'review', builtIn: true, members: [] },
      { name: 'Docs pass', icon: 'review', builtIn: false, members: [] },
    ] as unknown as LibraryPrefab[];
    const actions = spies<ZoneMenuInput['actions']>();
    const crew = row(zoneMenu(zoneInput(repoZone, { actions })), 'crew') as { entries: ModelEntry[] };
    library.current = [];
    expect(menuIds(crew.entries)).toEqual(['new-huddle', 'crew-Docs pass', 'crew-Implementer + reviewer', 'crew-library']);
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
    expect(row(inside(zoneMenu(zoneInput(repoZone)), 'colour-menu'), 'fill-opacity')).toMatchObject({ value: 8 });
    expect(row(inside(zoneMenu(zoneInput({ ...repoZone, fillOpacity: 30 })), 'colour-menu'), 'fill-opacity')).toMatchObject({ value: 30 });
  });

  it('calls the handler it was given', () => {
    const actions = spies<ZoneMenuInput['actions']>();
    const entries = zoneMenu(zoneInput(repoZone, { actions }));
    for (const list of [entries, inside(entries, 'agents'), inside(entries, 'linked-to')])
      for (const id of ['tidy', 'board-mcp', 'gate-command']) if (menuIds(list).includes(id)) (row(list, id) as { onSelect(): void }).onSelect();
    expect(actions.calls).toEqual([
      ['tidy', [repoZone]],
      ['setBoardMcp', [repoZone, false]],
      ['editGateCommand', [repoZone]],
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
    expect(rows(repoZone, ['tidy', 'tracker', 'shell', 'agent'])).toEqual(['tab-new-agent', 'tab-new-shell', 'tab-tracker']);
    expect(rows({ ...repoZone, clone: {} as Zone['clone'] }, ['agent', 'cancel-clone'])).toEqual(['tab-cancel-clone', 'tab-new-agent', 'tab-new-shell', 'tab-tracker', 'tab-tidy']);
  });

  it('has no two rows in ⋯ that do the same thing, with every chip folded', () => {
    for (const zone of [repoZone, { ...repoZone, tracker: tracked }, group, { ...group, defaultRepo: '/code/web' }, { ...group, defaultRepo: '/code/web', clone: {} as Zone['clone'] }]) {
      const { actions, rename } = recording();
      const tabRows = zoneTabRows(zoneTabEntries(zone, undefined, actions), new Set(TAB_FOLD_ORDER));
      const done = wiring(zoneMenu({ zone, tabRows, themeFill: 8, rename, actions }), actions.calls)
        .map((line) => line.split(' → ')[1]!)
        .filter((made) => made !== 'nothing');
      expect(done).toContain(`newShell(#${zone.id})`);
      expect(done.filter((made, at) => done.indexOf(made) !== at)).toEqual([]);
    }
  });

  it('is drawn on the tab as New agent, a shell, its issues, then tidy, with no Fold', () => {
    expect(TAB_ORDER).toEqual(['agent', 'cancel-clone', 'shell', 'default-repo', 'tracker', 'issue', 'bind', 'tidy']);
    expect([...TAB_FOLD_ORDER].sort()).toEqual([...TAB_ORDER].sort());
    expect(TAB_ORDER.findLastIndex((chip) => TAB_AT_REST.has(chip)), 'what shows at rest comes before every tool').toBe(TAB_AT_REST.size - 1);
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
    const items = row(inside(zoneMenu(zoneInput(placed, { actions })), 'tidy-settings'), 'placements') as { label: string; entries: ModelEntry[] };
    expect(items.label).toBe('Where each kind goes');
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

  it('lists Tidy ▾: Tidy this zone, the same settings as ⋯ has, and the spacing for new zones', () => {
    expect(menuIds(tidyMenu(repoZone, undefined, spies()))).toEqual(['tidy', 'layout-free', 'layout-spine', 'layout-lanes', 'layout-shelves', 'layout-clusters', 'spacing-compact', 'spacing-normal', 'spacing-roomy', ...PLACEMENT_IDS, 'new-zone-spacing']);
    expect(row(tidyMenu(repoZone, 'roomy', spies()), 'new-zone-spacing')).toMatchObject({ detail: 'Roomy · Settings' });
  });

  it("lists a group's ways to be bound, in the tab's Bind… and its folded row alike", () => {
    expect(menuIds(bindEntries(group, spies()))).toEqual(['repo', 'project', 'tracker']);
    expect(menuIds([zoneTabEntries(group, undefined, spies()).bind!])).toEqual(['tab-bind', 'tab-bind/repo', 'tab-bind/project', 'tab-bind/tracker']);
  });

  it("offers New agent first beside + agent, then yours newest first, the built-ins, and a way to make one, describe one or open the library", () => {
    const now = Date.parse('2026-11-16T12:00:00Z');
    const one = { harness: 'claude', model: 'opus', starts: 'prompt' };
    library.current = [
      { name: 'Huddle', icon: 'ticket', purpose: 'One chat, long told', builtIn: true, editedAt: null, members: [one, one] },
      { name: 'Builder', icon: 'agent', purpose: 'Builds the docs', builtIn: false, editedAt: '2026-11-01T00:00:00Z', members: [one] },
      { name: 'Reviewer', icon: 'review', builtIn: false, editedAt: '2026-11-16T09:00:00Z', purpose: '', members: [{ ...one, id: 'spike', name: null, model: null }, { ...one, id: 'review', name: null }] },
    ] as unknown as LibraryPrefab[];
    const actions = spies<ZoneBindingActions>();
    const menu = newAgentMenu(repoZone, undefined, actions, now);
    library.current = [];
    // The last three are its foot, which stays in view while the crews scroll.
    expect(menuIds(menu.entries)).toEqual(['new-agent', 'crew-Reviewer', 'crew-Builder', 'crew-Huddle']);
    expect(menuIds(menu.foot)).toEqual(['make-prefab', 'describe-crew', 'crew-library']);
    // The foot draws the line over it, so the rows above end on a crew.
    expect(menu.entries.at(-1)).toMatchObject({ id: 'crew-Huddle' });
    const entries = [...menu.entries, ...menu.foot];
    expect(row(entries, 'describe-crew')).toMatchObject({ label: 'Describe a crew…' });
    expect(row(entries, 'new-agent')).toMatchObject({ label: 'New agent', shortcut: '⏎' });
    expect(entries.filter((entry) => typeof entry === 'object' && 'heading' in entry)).toEqual([{ heading: 'Your prefabs' }, { heading: 'Built in' }]);
    // Saved in the last day is new; each says what you get under its name, its count of agents at the end.
    expect(row(entries, 'crew-Reviewer')).toMatchObject({ badge: 'new', detail: '2 agents', aside: { label: 'Change Reviewer' } });
    expect(row(entries, 'crew-Builder')).toMatchObject({ detail: '1 agent' });
    // A built-in in a few words of its own; yours in what you wrote it is for, else who is in it.
    expect(row(entries, 'crew-Huddle')).toMatchObject({ hint: 'One chat that builds and starts its reviewer' });
    expect(row(entries, 'crew-Builder')).toMatchObject({ hint: 'Builds the docs' });
    expect(row(entries, 'crew-Reviewer')).toMatchObject({ hint: 'Spike, Review' });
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

  it('gives every built-in listed a few words, and leaves out those of one agent, which the New agent card starts', () => {
    library.current = [
      ...BUILT_IN_PREFABS.map((prefab) => ({ ...prefab, builtIn: true, editedAt: null })),
      { ...BUILT_IN_PREFABS[0]!, name: 'My plain agent', purpose: 'Mine', builtIn: false, editedAt: null },
    ];
    const { entries } = newAgentMenu(repoZone, undefined, spies());
    const crew = row(zoneMenu(zoneInput(repoZone)), 'crew') as { entries: ModelEntry[] };
    library.current = [];
    const said = (rows: ModelEntry[]) => rows.flatMap((entry) => (typeof entry === 'object' && 'id' in entry && entry.id?.startsWith('crew-') && 'hint' in entry ? [[entry.label, entry.hint]] : []));
    expect(said(entries)).toEqual([
      ['My plain agent', 'Mine'],
      ['Implementer + reviewer', 'One builds, one checks until it approves'],
      ['Implementer + code + design reviewers', 'One builds, two check: the code and the design'],
      ['Spike + reviewer', 'A quick answer, then a check of it'],
      ['Lead and crew', 'A lead that runs a builder and a reviewer'],
      ['Huddle', 'One chat that builds and starts its reviewer'],
      ['Design, build, review', 'One chat that runs a designer, a builder and a reviewer'],
    ]);
    expect(said(crew.entries)).toEqual(said(entries));
  });

  it('greys New agent and every prefab, saying why, where the zone can start no agent', () => {
    library.current = [{ name: 'Implementer + reviewer', icon: 'review', builtIn: true, members: [] }] as unknown as LibraryPrefab[];
    const { entries, foot } = newAgentMenu(repoZone, 'Still cloning', spies());
    library.current = [];
    expect(row(entries, 'new-agent')).toMatchObject({ disabled: true, hint: 'Still cloning' });
    expect(row(entries, 'crew-Implementer + reviewer')).toMatchObject({ disabled: true, hint: 'Still cloning' });
    expect(row(foot, 'crew-library')).not.toHaveProperty('disabled');
  });
});

/** The key a shortcut is, by its id in the key registry: the same on every platform. */
const SHORTCUTS = new Map([
  [keyText('tile.rename'), 'tile.rename'],
  [runGateShortcut(), 'window.runGate'],
]);

/**
 * The rows under Where each kind goes ▸ with only its first kind: every kind's row is the same but for its name, so one stands
 * for them in a whole menu's pins (the kinds and their ids are pinned in `PLACEMENT_IDS`, every kind's handler below).
 */
const firstKind = (entry: Extract<ModelEntry, { entries: readonly ModelEntry[] }>) => (entry.id === 'placements' ? entry.entries.slice(0, 1) : entry.entries);

/**
 * What each row says and how it is drawn, without its icon or handler, a line a row: its id and label, `▸` on a submenu,
 * and its shortcut, enabled rule, danger flag, hint, choice and detail where it has them. `—` is a separator, `#` a
 * heading; a submenu's rows are all shown, indented.
 */
function fields(entries: readonly ModelEntry[], indent = ''): string[] {
  return entries.flatMap((entry) => {
    if (entry === 'separator') return [`${indent}—`];
    if ('heading' in entry) return [`${indent}# ${String(entry.heading)}`];
    const said = [entry.id, JSON.stringify(entry.label)];
    if ('entries' in entry) said.push('▸');
    if ('shortcut' in entry && entry.shortcut !== undefined) said.push(`shortcut=${SHORTCUTS.get(entry.shortcut) ?? entry.shortcut}`);
    for (const key of ['disabled', 'danger', 'hint', 'checked', 'detail'] as const) {
      const value = key in entry ? (entry as Record<string, unknown>)[key] : undefined;
      if (value !== undefined) said.push(value === true ? key : `${key}=${JSON.stringify(value)}`);
    }
    if ('aside' in entry && entry.aside?.id !== undefined) said.push(`aside=${entry.aside.id} ${JSON.stringify(entry.aside.label)}`);
    if ('swatches' in entry) said.push(`swatches=${entry.swatches.length} pressed=${JSON.stringify(entry.swatches.filter((swatch) => swatch.pressed).map((swatch) => swatch.name))}`);
    if ('onCommit' in entry) said.push(`slider=${entry.value} min=${entry.min} max=${entry.max} step=${entry.step} shown=${JSON.stringify(entry.format(entry.value))}`);
    return [`${indent}${said.join(' ')}`, ...('entries' in entry ? fields(firstKind(entry), `${indent}  `) : [])];
  });
}

/** The zone's ⋯ with every chip of its tab folded into it, the most needed first, as the tab folds them. */
function foldedZoneMenu(zone: Zone): ModelEntry[] {
  const tab = zoneTabEntries(zone, undefined, spies());
  return zoneMenu(zoneInput(zone, { tabRows: zoneTabRows(tab, new Set(TAB_FOLD_ORDER)) }));
}

describe("every row's fields", () => {
  it("pins a running agent's menu", () => {
    expect(fields(tileMenu(tileInput(running)))).toMatchInlineSnapshot(`
      [
        "watch "Open session" hint="Opens its session; changes nothing"",
        "interrupt "Stop this turn" disabled=false hint="Stops what it is doing; session and conversation stay"",
        "—",
        "expand "Expand in place"",
        "pop-out "Pop out"",
        "rename "Rename" shortcut=tile.rename",
        "—",
        "run "Run" ▸",
        "  run-gate "Run gate" shortcut=window.runGate disabled=false hint="Run its zone's gate command in its worktree"",
        "  —",
        "  pause "Pause" disabled hint="It is mid-turn: finish its turn first"",
        "  restart "Restart" hint="Stops it and starts it again in its conversation" aside=restart-with "Restart with…"",
        "  —",
        "  stop "End session" hint="Ends it now, even mid-turn; its conversation, worktree and branch stay"",
        "agent "Agent" ▸",
        "  # Settings",
        "  schedule "Schedule…"",
        "  link-issue "Link issue…"",
        "  mute "Mute notifications"",
        "  reasoning "Reasoning" ▸ detail="Default"",
        "    # Typed at its prompt between turns",
        "    default "Default" hint="Applies when the agent restarts"",
        "    low "Low" hint="Fastest, least usage"",
        "    medium "Medium"",
        "    high "High"",
        "    xhigh "Extra high"",
        "    max "Max" hint="Slowest, most usage"",
        "  role "Role" ▸ detail="None"",
        "    # Only its role changes; it carries on",
        "    none "None"",
        "    orchestrator "Orchestrator"",
        "    implementer "Implementer"",
        "    reviewer "Reviewer"",
        "    follow-up-reviewer "Follow-up reviewer"",
        "    —",
        "    with-template "With its template" ▸",
        "      # Gives the role and sends the role's template as a message",
        "      send-orchestrator "Orchestrator"",
        "      send-implementer "Implementer"",
        "      send-reviewer "Reviewer"",
        "      send-follow-up-reviewer "Follow-up reviewer"",
        "  —",
        "  # Review",
        "  open-pr "Open pull request #41" hint="Add the dock"",
        "  start-review "Review its work" disabled=false",
        "  —",
        "  # Copy",
        "  branch "Branch name" detail="acme-18-running"",
        "  worktree "Worktree path" detail="/worktrees/gallery"",
        "  session-id "Session id" detail="gallery-running"",
        "  save-prefab "Save as prefab…" hint="Keeps its role, AI and model, not its chat"",
        "board "Board" ▸",
        "  front "Bring to front" shortcut=]",
        "  forward "Bring forward"",
        "  backward "Send backward"",
        "  back "Send to back" shortcut=[",
        "  align "Align" ▸ disabled hint="Select two or more to line them up"",
        "  —",
        "  pin-expanded "Keep open" hint="It stays open where it is, at its size"",
        "—",
        "ask "Ask Claude about it…" shortcut=⌘⇧A hint="Sends nothing until you press Ask"",
        "—",
        "delete "Delete agent" shortcut=⌫ danger",
      ]
    `);
  });

  it("pins an idle agent's menu, with a gate running", () => {
    expect(fields(tileMenu(tileInput(galleryAgent('idle'), { gate: { status: 'running' } as GateRun, rounds: [round('ready')] })))).toMatchInlineSnapshot(`
      [
        "open "Open"",
        "pause "Pause" disabled=false hint="Frees its memory; Wake starts it where it left off"",
        "—",
        "expand "Expand in place"",
        "pop-out "Pop out"",
        "rename "Rename" shortcut=tile.rename",
        "—",
        "run "Run" ▸",
        "  run-gate "Run gate" shortcut=window.runGate disabled hint="It is running: its Gate tab shows it"",
        "  —",
        "  interrupt "Stop this turn" disabled hint="It has no turn under way to stop"",
        "  restart "Restart" hint="Stops it and starts it again in its conversation" aside=restart-with "Restart with…"",
        "  —",
        "  stop "End session" hint="Ends it now, even mid-turn; its conversation, worktree and branch stay"",
        "agent "Agent" ▸",
        "  # Settings",
        "  schedule "Schedule…"",
        "  link-issue "Link issue…"",
        "  mute "Mute notifications"",
        "  reasoning "Reasoning" ▸ detail="Default"",
        "    # Applies when the agent restarts",
        "    default "Default"",
        "    low "Low" hint="Fastest, least usage"",
        "    medium "Medium"",
        "    high "High"",
        "    xhigh "Extra high"",
        "  role "Role" ▸ detail="None"",
        "    # Only its role changes; it carries on",
        "    none "None"",
        "    orchestrator "Orchestrator"",
        "    implementer "Implementer"",
        "    reviewer "Reviewer"",
        "    follow-up-reviewer "Follow-up reviewer"",
        "    —",
        "    with-template "With its template" ▸",
        "      # Gives the role and sends the role's template as a message",
        "      send-orchestrator "Orchestrator"",
        "      send-implementer "Implementer"",
        "      send-reviewer "Reviewer"",
        "      send-follow-up-reviewer "Follow-up reviewer"",
        "  —",
        "  # Review",
        "  open-pr "Open pull request #43" hint="README"",
        "  open-review "Open review"",
        "  start-review "Start review round 2" disabled=false",
        "  —",
        "  # Copy",
        "  branch "Branch name" detail="acme-18-idle"",
        "  worktree "Worktree path" detail="/worktrees/gallery"",
        "  session-id "Session id" detail="gallery-idle"",
        "  save-prefab "Save as prefab…" hint="Keeps its role, AI and model, not its chat"",
        "board "Board" ▸",
        "  front "Bring to front" shortcut=]",
        "  forward "Bring forward"",
        "  backward "Send backward"",
        "  back "Send to back" shortcut=[",
        "  align "Align" ▸ disabled hint="Select two or more to line them up"",
        "  —",
        "  pin-expanded "Keep open" hint="It stays open where it is, at its size"",
        "—",
        "ask "Ask Claude about it…" shortcut=⌘⇧A hint="Sends nothing until you press Ask"",
        "—",
        "delete "Delete agent" shortcut=⌫ danger",
      ]
    `);
  });

  it("pins an ended agent's menu, and a paused one's", () => {
    expect(fields(tileMenu(tileInput(ended)))).toMatchInlineSnapshot(`
      [
        "wake "Wake" hint="Starts its session where it left off"",
        "wake-fresh "Wake in a new conversation"",
        "open-pr "Open pull request #46" hint="Fix the flaky test"",
        "—",
        "expand "Expand in place"",
        "pop-out "Pop out"",
        "rename "Rename" shortcut=tile.rename",
        "—",
        "run "Run" ▸",
        "  run-gate "Run gate" shortcut=window.runGate disabled=false hint="Run its zone's gate command in its worktree"",
        "  —",
        "  restart-with "Restart with…" hint="Env vars it starts with; carries on its conversation"",
        "agent "Agent" ▸",
        "  # Settings",
        "  schedule "Schedule…"",
        "  link-issue "Link issue…"",
        "  mute "Mute notifications"",
        "  reasoning "Reasoning" ▸ detail="Default"",
        "    # Applies when the agent restarts",
        "    default "Default"",
        "    low "Low" hint="Fastest, least usage"",
        "    medium "Medium"",
        "    high "High"",
        "    xhigh "Extra high"",
        "    max "Max" hint="Slowest, most usage"",
        "  role "Role" ▸ detail="None"",
        "    # Only its role changes; it carries on",
        "    none "None"",
        "    orchestrator "Orchestrator"",
        "    implementer "Implementer"",
        "    reviewer "Reviewer"",
        "    follow-up-reviewer "Follow-up reviewer"",
        "    —",
        "    with-template "With its template" ▸",
        "      # Gives the role and sends the role's template as a message",
        "      send-orchestrator "Orchestrator"",
        "      send-implementer "Implementer"",
        "      send-reviewer "Reviewer"",
        "      send-follow-up-reviewer "Follow-up reviewer"",
        "  —",
        "  # Review",
        "  start-review "Review its work" disabled=false",
        "  —",
        "  # Copy",
        "  branch "Branch name" detail="acme-18-done"",
        "  worktree "Worktree path" detail="/worktrees/gallery"",
        "  session-id "Session id" detail="gallery-done"",
        "  save-prefab "Save as prefab…" hint="Keeps its role, AI and model, not its chat"",
        "board "Board" ▸",
        "  front "Bring to front" shortcut=]",
        "  forward "Bring forward"",
        "  backward "Send backward"",
        "  back "Send to back" shortcut=[",
        "  align "Align" ▸ disabled hint="Select two or more to line them up"",
        "  —",
        "  fold "Fold"",
        "—",
        "ask "Ask Claude about it…" shortcut=⌘⇧A hint="Sends nothing until you press Ask"",
        "—",
        "delete "Delete agent" shortcut=⌫ danger",
      ]
    `);
    expect(fields(tileMenu(tileInput({ ...galleryAgent('hibernated'), endedAt: AT })))).toMatchInlineSnapshot(`
      [
        "wake "Wake" hint="Starts its session where it left off"",
        "wake-fresh "Wake in a new conversation"",
        "—",
        "expand "Expand in place"",
        "pop-out "Pop out"",
        "rename "Rename" shortcut=tile.rename",
        "—",
        "run "Run" ▸",
        "  run-gate "Run gate" shortcut=window.runGate disabled=false hint="Run its zone's gate command in its worktree"",
        "  —",
        "  restart-with "Restart with…" hint="Env vars it starts with; carries on its conversation"",
        "  —",
        "  stop "End session" hint="Doesn't wake it; conversation, worktree and branch stay"",
        "agent "Agent" ▸",
        "  # Settings",
        "  schedule "Schedule…"",
        "  link-issue "Link issue…"",
        "  mute "Mute notifications"",
        "  reasoning "Reasoning" ▸ detail="Default"",
        "    # Applies when the agent restarts",
        "    default "Default"",
        "    low "Low" hint="Fastest, least usage"",
        "    medium "Medium"",
        "    high "High"",
        "    xhigh "Extra high"",
        "    max "Max" hint="Slowest, most usage"",
        "  role "Role" ▸ detail="None"",
        "    # Only its role changes; it carries on",
        "    none "None"",
        "    orchestrator "Orchestrator"",
        "    implementer "Implementer"",
        "    reviewer "Reviewer"",
        "    follow-up-reviewer "Follow-up reviewer"",
        "    —",
        "    with-template "With its template" ▸",
        "      # Gives the role and sends the role's template as a message",
        "      send-orchestrator "Orchestrator"",
        "      send-implementer "Implementer"",
        "      send-reviewer "Reviewer"",
        "      send-follow-up-reviewer "Follow-up reviewer"",
        "  —",
        "  # Review",
        "  start-review "Review its work" disabled=false",
        "  —",
        "  # Copy",
        "  branch "Branch name" detail="acme-18-hibernated"",
        "  worktree "Worktree path" detail="/worktrees/gallery"",
        "  session-id "Session id" detail="gallery-hibernated"",
        "  save-prefab "Save as prefab…" hint="Keeps its role, AI and model, not its chat"",
        "board "Board" ▸",
        "  front "Bring to front" shortcut=]",
        "  forward "Bring forward"",
        "  backward "Send backward"",
        "  back "Send to back" shortcut=[",
        "  align "Align" ▸ disabled hint="Select two or more to line them up"",
        "  —",
        "  pin-expanded "Keep open" hint="It stays open where it is, at its size"",
        "—",
        "ask "Ask Claude about it…" shortcut=⌘⇧A hint="Sends nothing until you press Ask"",
        "—",
        "delete "Delete agent" shortcut=⌫ danger",
      ]
    `);
  });

  it("pins a shell's and an external session's menus", () => {
    expect(fields(shellMenu({ nodeId: 'n1', shell: { id: 's1' } as Shell, clickOpens: 'expand', rename: () => {}, actions: spies() }))).toMatchInlineSnapshot(`
      [
        "open-window "Open window"",
        "pop-out "Pop out"",
        "—",
        "rename "Rename" shortcut=tile.rename",
        "—",
        "delete "Delete shell" danger",
      ]
    `);
    expect(fields(externalMenu({ id: 'e1' } as ExternalSession, spies()))).toMatchInlineSnapshot(`
      [
        "resume "Resume in agent-board…"",
        "—",
        "delete "Remove from board" danger",
      ]
    `);
  });

  it("pins a repo zone's ⋯, everything on its tab folded in", () => {
    expect(fields(foldedZoneMenu({ ...repoZone, tracker: { provider: 'github', scope: 'acme/web' } as Zone['tracker'], gateCommand: 'pnpm check', trustsFolder: true }))).toMatchInlineSnapshot(`
      [
        "tidy "Tidy this zone" shortcut=⌘⌥K hint="Its tiles in rows, in reading order"",
        "tidy-settings "Tidy settings" ▸",
        "  # Layout",
        "  layout-free "Free" hint="Each tile where you put it" checked",
        "  layout-spine "Spine" hint="The lead at the left, a band per ticket in columns beside it" checked=false",
        "  layout-lanes "Lanes by ticket" hint="A lane per ticket, kept as work comes and goes" checked=false",
        "  layout-shelves "Status shelves" hint="Shelves by status, a stack per ticket" checked=false",
        "  layout-clusters "Clusters" hint="Each ticket's tiles together, what needs you first" checked=false",
        "  —",
        "  # Spacing in this zone",
        "  spacing-compact "Compact" checked=false detail="8 · 32"",
        "  spacing-normal "Normal" checked detail="16 · 40"",
        "  spacing-roomy "Roomy" checked=false detail="32 · 64"",
        "  —",
        "  placements "Where each kind goes" ▸ hint="Tidy moves clocks, queues and to-dos; an agent's tidy moves every kind"",
        "    place-notes "Agent notes" ▸ detail="Beside its agent"",
        "      place-notes-cluster "Beside its agent" hint="In its agent's lane; down the side if no agent here made it" checked",
        "      place-notes-sidebar "Down the side" hint="One column beside the lanes" checked=false",
        "      place-notes-top "Under the top row" hint="Grouped after the top row, before the lanes" checked=false",
        "      place-notes-stay "Where it is" hint="Left alone, with the rest laid out round it" checked=false",
        "—",
        "tab-new-agent "New agent" disabled=false",
        "tab-new-shell "New shell"",
        "crew "New crew" ▸",
        "  new-huddle "New huddle…"",
        "  —",
        "  crew-library "Crew library…"",
        "simulator "New simulator" ▸",
        "  simulators-loading "Looking for Xcode…" disabled",
        "stage-board "Add stage board" disabled=false hint="The work its agents started, by stage: To do, Doing, Waiting for review, Done"",
        "—",
        "linked-to "Linked to" ▸ detail="acme"",
        "  # /code/acme",
        "  unbind "Unbind" hint="Its agents keep their repos, and it keeps its issues"",
        "  —",
        "  tab-tracker "Issues from acme/web…"",
        "  tab-add-issue "Add issue…"",
        "  —",
        "  gate-command "Change the gate command…" hint="pnpm check"",
        "  trust-folder "Stop trusting this zone's folder" hint="New agents show Claude's trust prompt again, for you to answer"",
        "agents "Agents in this zone" ▸",
        "  board-mcp "Turn off board MCP" hint="Agents started here stop getting the agent-board MCP server; the CLI stays"",
        "  role-templates "Role templates…" hint="What agents started here in a role begin with"",
        "—",
        "fold "Fold" hint="Pauses the agents that can pause and lets their terminals go, to free memory. The chip keeps a count and anything that needs you"",
        "rename "Rename"",
        "colour-menu "Colour and fill" ▸",
        "  colour "Colour" swatches=16 pressed=["Amber"]",
        "  fill-opacity "Fill opacity" slider=8 min=0 max=40 step=2 shown="8%"",
        "—",
        "delete "Delete zone…" danger hint="Its tiles stay on the board where they are"",
      ]
    `);
  });

  it("pins a group's ⋯, with a default repo and a user's folder, everything on its tab folded in", () => {
    expect(fields(foldedZoneMenu({ ...group, defaultRepo: '/code/web', userFolder: true, fillOpacity: 30 }))).toMatchInlineSnapshot(`
      [
        "tidy "Tidy this zone" shortcut=⌘⌥K hint="Its tiles in rows, in reading order"",
        "tidy-settings "Tidy settings" ▸",
        "  # Layout",
        "  layout-free "Free" hint="Each tile where you put it" checked",
        "  layout-spine "Spine" hint="The lead at the left, a band per ticket in columns beside it" checked=false",
        "  layout-lanes "Lanes by ticket" hint="A lane per ticket, kept as work comes and goes" checked=false",
        "  layout-shelves "Status shelves" hint="Shelves by status, a stack per ticket" checked=false",
        "  layout-clusters "Clusters" hint="Each ticket's tiles together, what needs you first" checked=false",
        "  —",
        "  # Spacing in this zone",
        "  spacing-compact "Compact" checked=false detail="8 · 32"",
        "  spacing-normal "Normal" checked detail="16 · 40"",
        "  spacing-roomy "Roomy" checked=false detail="32 · 64"",
        "  —",
        "  placements "Where each kind goes" ▸ hint="Tidy moves clocks, queues and to-dos; an agent's tidy moves every kind"",
        "    place-notes "Agent notes" ▸ detail="Beside its agent"",
        "      place-notes-cluster "Beside its agent" hint="In its agent's lane; down the side if no agent here made it" checked",
        "      place-notes-sidebar "Down the side" hint="One column beside the lanes" checked=false",
        "      place-notes-top "Under the top row" hint="Grouped after the top row, before the lanes" checked=false",
        "      place-notes-stay "Where it is" hint="Left alone, with the rest laid out round it" checked=false",
        "—",
        "tab-new-agent "New agent" disabled=false",
        "tab-new-shell "New shell"",
        "crew "New crew" ▸",
        "  new-huddle "New huddle…"",
        "  —",
        "  crew-library "Crew library…"",
        "simulator "New simulator" ▸",
        "  simulators-loading "Looking for Xcode…" disabled",
        "stage-board "Add stage board" disabled=false hint="The work its agents started, by stage: To do, Doing, Waiting for review, Done"",
        "—",
        "linked-to "Linked to" ▸ detail="web"",
        "  repo "Open as repo…"",
        "  project "Open as project…"",
        "  default-repo "Change the default repo…" hint="New agents here start in it without asking"",
        "  init-repo "Make it a git repo" hint="git init, with no commit: new agents then get worktrees of their own"",
        "  —",
        "  tab-tracker "Pick where issues come from…"",
        "  —",
        "  gate-command "Set a gate command…" hint="What checks an agent's work before it is merged, run when you ask"",
        "agents "Agents in this zone" ▸",
        "  board-mcp "Turn off board MCP" hint="Agents started here stop getting the agent-board MCP server; the CLI stays"",
        "  role-templates "Role templates…" hint="What agents started here in a role begin with"",
        "—",
        "fold "Fold" hint="Pauses the agents that can pause and lets their terminals go, to free memory. The chip keeps a count and anything that needs you"",
        "rename "Rename"",
        "colour-menu "Colour and fill" ▸",
        "  colour "Colour" swatches=16 pressed=["Amber"]",
        "  fill-opacity "Fill opacity" slider=30 min=0 max=40 step=2 shown="30%"",
        "—",
        "delete "Delete zone…" danger hint="Its tiles stay on the board where they are"",
      ]
    `);
  });

  it("pins a cloning zone's ⋯, everything on its tab folded in", () => {
    expect(fields(foldedZoneMenu({ ...repoZone, clone: {} as Zone['clone'] }))).toMatchInlineSnapshot(`
      [
        "tab-cancel-clone "Cancel clone" danger",
        "tab-new-agent "New agent" disabled=false",
        "tab-new-shell "New shell"",
        "tab-tracker "Pick where issues come from…"",
        "tab-tidy "Tidy this zone" shortcut=⌘⌥K hint="Its tiles in rows, in reading order"",
      ]
    `);
  });

  it("pins the tab's Tidy ▾, a zone's tab menus, and Bind…", () => {
    expect(fields(tidyMenu(repoZone, 'roomy', spies()))).toMatchInlineSnapshot(`
      [
        "tidy "Tidy this zone" shortcut=⌘⌥K hint="Its tiles in rows, in reading order"",
        "—",
        "# Layout",
        "layout-free "Free" hint="Each tile where you put it" checked",
        "layout-spine "Spine" hint="The lead at the left, a band per ticket in columns beside it" checked=false",
        "layout-lanes "Lanes by ticket" hint="A lane per ticket, kept as work comes and goes" checked=false",
        "layout-shelves "Status shelves" hint="Shelves by status, a stack per ticket" checked=false",
        "layout-clusters "Clusters" hint="Each ticket's tiles together, what needs you first" checked=false",
        "—",
        "# Spacing in this zone",
        "spacing-compact "Compact" checked=false detail="8 · 32"",
        "spacing-normal "Normal" checked detail="16 · 40"",
        "spacing-roomy "Roomy" checked=false detail="32 · 64"",
        "—",
        "placements "Where each kind goes" ▸ hint="Tidy moves clocks, queues and to-dos; an agent's tidy moves every kind"",
        "  place-notes "Agent notes" ▸ detail="Beside its agent"",
        "    place-notes-cluster "Beside its agent" hint="In its agent's lane; down the side if no agent here made it" checked",
        "    place-notes-sidebar "Down the side" hint="One column beside the lanes" checked=false",
        "    place-notes-top "Under the top row" hint="Grouped after the top row, before the lanes" checked=false",
        "    place-notes-stay "Where it is" hint="Left alone, with the rest laid out round it" checked=false",
        "new-zone-spacing "Spacing for new zones…" detail="Roomy · Settings"",
      ]
    `);
    expect(fields(bindEntries(group, spies()))).toMatchInlineSnapshot(`
      [
        "repo "Open as repo…"",
        "project "Open as project…"",
        "tracker "Bind to a Linear team or GitHub repo…"",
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
      const ids = menuIds(tileMenu(tileInput(agent, { rounds: [round('ready')] })));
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
    const aside = 'aside' in entry && entry.aside?.id !== undefined ? wiring([{ ...entry.aside, id: entry.aside.id } as ModelEntry], calls, `${prefix}${entry.id}/`) : [];
    return [`${prefix}${entry.id} → ${made.join(', ') || 'nothing'}`, ...aside];
  });
}

describe("every row's handler", () => {
  it("is wired in an agent's menu, on its tile and open", () => {
    const actions = spies<AgentMenuInput['actions']>();
    const called = (name: string) => (...args: unknown[]) => void actions.calls.push([name, args]);
    const board = boardSpies(actions.calls, { connect: called('connect'), leadPin: { pinned: false, toggle: called('toggleLeadPin') } });
    const given = { actions, rename: called('rename'), copy: called('copy') };
    const pr = { number: 9, title: 'Fix', url: '', state: 'open', checks: 'passing' } as Agent['pullRequests'][number];
    const agent: Agent = { ...galleryAgent('waiting'), sessionId: 'a1', ask: {} as Agent['ask'], pullRequests: [pr] };
    const only = (lines: string[], shown: RegExp) => lines.filter((line) => shown.test(line));
    expect([
      ...wiring(tileMenu(tileInput(agent, { ...given, board, rounds: [{ ...round('ready'), reviewer: 'r1' }], related: [{ sessionId: 'r1', label: 'Show its reviewer' }] })), actions.calls),
      '-- idle',
      ...only(wiring(tileMenu(tileInput({ ...galleryAgent('idle'), sessionId: 'a2' }, given)), actions.calls), /^(open|pause)/),
      '-- paused',
      ...only(wiring(tileMenu(tileInput({ ...galleryAgent('hibernated'), sessionId: 'a3', endedAt: AT }, given)), actions.calls), /^(wake|run)/),
      '-- an ended reviewer',
      ...only(wiring(tileMenu(tileInput({ ...ended, sessionId: 'a4', reviewOf: 'a1' }, { ...given, review: round('ready') })), actions.calls), /^(open-review|board\/fold)/),
      '-- rate-limited',
      ...only(wiring(tileMenu(tileInput({ ...galleryAgent('rate-limited'), sessionId: 'a5', harness: 'claude' }, given)), actions.calls), /credits/),
      '-- open',
      ...only(wiring(popUpMenu({ ...agentInput(agent, given), openBeside: [{ id: 'b2', label: 'Reviewer', onSelect: called('openBeside') }] }), actions.calls), /^(?!agent\/(role|reasoning))/),
    ]).toMatchInlineSnapshot(`
      [
        "go-to-question → openAgent(#a1)",
        "expand → expand("n1")",
        "pop-out → popOutAgent(#a1)",
        "rename → rename()",
        "run/run-gate → openGate(#a1, true)",
        "run/interrupt → interruptAgent("a1")",
        "run/restart → restartAgent("a1")",
        "run/restart/restart-with → restartWith(#a1)",
        "run/stop → stopAgent("a1")",
        "agent/schedule → scheduleAgent(#a1)",
        "agent/link-issue → linkIssue(#a1)",
        "agent/mute → setMuted("a1", true)",
        "agent/reasoning/default → setEffort("a1", null)",
        "agent/reasoning/low → setEffort("a1", "low")",
        "agent/reasoning/medium → setEffort("a1", "medium")",
        "agent/reasoning/high → setEffort("a1", "high")",
        "agent/reasoning/xhigh → setEffort("a1", "xhigh")",
        "agent/reasoning/max → setEffort("a1", "max")",
        "agent/role/none → setRole("a1", null)",
        "agent/role/orchestrator → setRole("a1", "orchestrator")",
        "agent/role/implementer → setRole("a1", "implementer")",
        "agent/role/reviewer → setRole("a1", "reviewer")",
        "agent/role/follow-up-reviewer → setRole("a1", "follow-up-reviewer")",
        "agent/role/with-template/send-orchestrator → setRole("a1", "orchestrator", true)",
        "agent/role/with-template/send-implementer → setRole("a1", "implementer", true)",
        "agent/role/with-template/send-reviewer → setRole("a1", "reviewer", true)",
        "agent/role/with-template/send-follow-up-reviewer → setRole("a1", "follow-up-reviewer", true)",
        "agent/open-pr → openPullRequest(#a1, #?)",
        "agent/open-review → openReview("a1")",
        "agent/start-review → startReview(#a1)",
        "agent/branch → copy("acme-18-waiting", "Branch name")",
        "agent/worktree → copy("/worktrees/gallery", "Worktree path")",
        "agent/session-id → copy("a1", "Session id")",
        "agent/save-prefab → saveAsPrefab(#a1)",
        "board/show-r1 → show("r1")",
        "board/front → restack("front")",
        "board/forward → restack("forward")",
        "board/backward → restack("backward")",
        "board/back → restack("back")",
        "board/pin-expanded → setPinnedExpanded("a1", true)",
        "board/lead-pin → toggleLeadPin()",
        "board/connect → connect()",
        "ask → askClaude()",
        "delete → deleteAgent("a1")",
        "-- idle",
        "open → openAgent(#a2)",
        "pause → pauseAgent("a2")",
        "-- paused",
        "wake → wakeAgent(#a3)",
        "wake-fresh → wakeFresh(#a3)",
        "run/run-gate → openGate(#a3, true)",
        "run/restart-with → restartWith(#a3)",
        "run/stop → stopAgent("a3")",
        "-- an ended reviewer",
        "open-review → openReview("a1")",
        "board/fold → setFolded("n1", true)",
        "-- rate-limited",
        "run/continue-on-credits → continueOnCredits("a5")",
        "-- open",
        "pop-out → popOutAgent(#a1)",
        "open-beside/beside-b2 → openBeside()",
        "rename → rename()",
        "run/run-gate → openGate(#a1, true)",
        "run/interrupt → interruptAgent("a1")",
        "run/pause → pauseAgent("a1")",
        "run/restart → restartAgent("a1")",
        "run/restart/restart-with → restartWith(#a1)",
        "run/stop → stopAgent("a1")",
        "agent/schedule → scheduleAgent(#a1)",
        "agent/link-issue → linkIssue(#a1)",
        "agent/mute → setMuted("a1", true)",
        "agent/pr-9 → openPullRequest(#a1, #?)",
        "agent/start-review → startReview(#a1)",
        "agent/branch → copy("acme-18-waiting", "Branch name")",
        "agent/worktree → copy("/worktrees/gallery", "Worktree path")",
        "agent/session-id → copy("a1", "Session id")",
        "agent/save-prefab → saveAsPrefab(#a1)",
        "delete → deleteAgent("a1")",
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
        "tidy-settings/layout-free → setLayoutMode(#z1, "free")",
        "tidy-settings/layout-spine → setLayoutMode(#z1, "spine")",
        "tidy-settings/layout-lanes → setLayoutMode(#z1, "lanes")",
        "tidy-settings/layout-shelves → setLayoutMode(#z1, "shelves")",
        "tidy-settings/layout-clusters → setLayoutMode(#z1, "clusters")",
        "tidy-settings/spacing-compact → setSpacing(#z1, "compact")",
        "tidy-settings/spacing-normal → setSpacing(#z1, "normal")",
        "tidy-settings/spacing-roomy → setSpacing(#z1, "roomy")",
        "tidy-settings/placements/place-notes/place-notes-cluster → setPlacement(#z1, "notes", "cluster")",
        "tidy-settings/placements/place-notes/place-notes-sidebar → setPlacement(#z1, "notes", "sidebar")",
        "tidy-settings/placements/place-notes/place-notes-top → setPlacement(#z1, "notes", "top")",
        "tidy-settings/placements/place-notes/place-notes-stay → setPlacement(#z1, "notes", "stay")",
        "crew/new-huddle → newHuddle(#z1)",
        "crew/crew-library → crewLibrary(#z1)",
        "simulator/simulators-loading → nothing",
        "stage-board → addStageBoard(#z1)",
        "linked-to/unbind → unbind(#z1)",
        "linked-to/gate-command → editGateCommand(#z1)",
        "linked-to/trust-folder → setTrustsFolder(#z1, true)",
        "agents/board-mcp → setBoardMcp(#z1, false)",
        "agents/role-templates → editRoleTemplates(#z1)",
        "fold → fold(#z1)",
        "rename → rename()",
        "colour-menu/colour → recolor(#z1, "picked")",
        "colour-menu/fill-opacity → setFill(#z1, 12)",
        "delete → deleteZone(#z1)",
        "tidy → tidy(#g1)",
        "tidy-settings/layout-free → setLayoutMode(#g1, "free")",
        "tidy-settings/layout-spine → setLayoutMode(#g1, "spine")",
        "tidy-settings/layout-lanes → setLayoutMode(#g1, "lanes")",
        "tidy-settings/layout-shelves → setLayoutMode(#g1, "shelves")",
        "tidy-settings/layout-clusters → setLayoutMode(#g1, "clusters")",
        "tidy-settings/spacing-compact → setSpacing(#g1, "compact")",
        "tidy-settings/spacing-normal → setSpacing(#g1, "normal")",
        "tidy-settings/spacing-roomy → setSpacing(#g1, "roomy")",
        "tidy-settings/placements/place-notes/place-notes-cluster → setPlacement(#g1, "notes", "cluster")",
        "tidy-settings/placements/place-notes/place-notes-sidebar → setPlacement(#g1, "notes", "sidebar")",
        "tidy-settings/placements/place-notes/place-notes-top → setPlacement(#g1, "notes", "top")",
        "tidy-settings/placements/place-notes/place-notes-stay → setPlacement(#g1, "notes", "stay")",
        "crew/new-huddle → newHuddle(#g1)",
        "crew/crew-library → crewLibrary(#g1)",
        "simulator/simulators-loading → nothing",
        "stage-board → addStageBoard(#g1)",
        "linked-to/repo → bind(#g1, "repo")",
        "linked-to/project → bind(#g1, "project")",
        "linked-to/default-repo → pickDefaultRepo(#g1)",
        "linked-to/init-repo → initRepo(#g1)",
        "linked-to/gate-command → editGateCommand(#g1)",
        "agents/board-mcp → setBoardMcp(#g1, false)",
        "agents/role-templates → editRoleTemplates(#g1)",
        "fold → fold(#g1)",
        "rename → rename()",
        "colour-menu/colour → recolor(#g1, "picked")",
        "colour-menu/fill-opacity → setFill(#g1, 12)",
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
        "placements/place-notes/place-notes-cluster → setPlacement(#z1, "notes", "cluster")",
        "placements/place-notes/place-notes-sidebar → setPlacement(#z1, "notes", "sidebar")",
        "placements/place-notes/place-notes-top → setPlacement(#z1, "notes", "top")",
        "placements/place-notes/place-notes-stay → setPlacement(#z1, "notes", "stay")",
        "new-zone-spacing → openSettings()",
      ]
    `);
  });
});

/** Handlers that remember every call, renaming among them. */
function recording() {
  const actions = spies<ZoneMenuInput['actions'] & ZoneTabActions>();
  return { actions, rename: () => void actions.calls.push(['rename', []]) };
}

describe("a folded zone's chip menu", () => {
  it('is wired for every kind under Where each kind goes, each to its four places', () => {
    const actions = spies<ZoneMenuInput['actions']>();
    const rows = wiring(zoneMenu(zoneInput(repoZone, { actions })), actions.calls, '', true).filter((row) => row.startsWith('tidy-settings/placements/'));
    expect(rows).toEqual(
      PLACE_KINDS.flatMap((kind) => ['cluster', 'sidebar', 'top', 'stay'].map((place) => `tidy-settings/placements/place-${kind}/place-${kind}-${place} → setPlacement(#z1, "${kind}", "${place}")`)),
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
  it('offers Fold, and nothing to unfold, while it is open', () => {
    const actions = spies<ZoneMenuInput['actions']>();
    const entries = zoneMenu(zoneInput(repoZone, { actions }));
    expect(row(entries, 'fold')).toMatchObject({ label: 'Fold' });
    expect(menuIds(entries)).not.toContain('unfold');
    (row(entries, 'fold') as { onSelect(): void }).onSelect();
    expect(actions.calls).toEqual([['fold', [repoZone]]]);
  });

  it('offers no Fold while it clones', () => {
    const entries = zoneMenu(zoneInput({ ...repoZone, clone: {} as Zone['clone'] }));
    expect(menuIds(entries)).not.toContain('fold');
  });

  it('offers Unfold, which wakes no one, and Unfold and wake, once it is folded', () => {
    const actions = spies<ZoneMenuInput['actions']>();
    const entries = zoneMenu(zoneInput(folded, { actions }));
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

describe("the menu bar's Agent and Project menus", () => {
  // The paths a model menu's rows have in the menu bar: every row's, a swatch's as `row/value`; a slider has no native form.
  const paths = (entries: readonly ModelEntry[], prefix = ''): string[] =>
    entries.flatMap((entry) => {
      if (entry === 'separator' || 'heading' in entry || 'min' in entry) return [];
      const id = `${prefix}${entry.id}`;
      if ('swatches' in entry) return [id, ...entry.swatches.map((swatch) => `${id}/${swatch.value}`)];
      if ('aside' in entry && entry.aside?.id !== undefined) return [id, `${id}/${entry.aside.id}`];
      return 'entries' in entry ? [id, ...paths(entry.entries, `${id}/`)] : [id];
    });
  const rowPaths = (rows: readonly MenuBarRow[]): string[] => rows.flatMap((row) => (row === 'separator' || 'heading' in row ? [] : [row.id, ...rowPaths(row.entries ?? [])]));
  const leaves = (rows: readonly MenuBarRow[]): string[] =>
    rows.flatMap((row) => (row === 'separator' || 'heading' in row || !row.enabled ? [] : row.entries === undefined ? [row.id] : leaves(row.entries)));

  it.each<[string, () => ModelEntry[]]>([
    ['a running agent tile', () => tileMenu(tileInput(running))],
    ['an ended agent tile', () => tileMenu(tileInput(ended))],
    ['a paused agent tile', () => tileMenu(tileInput({ ...galleryAgent('hibernated'), endedAt: AT }))],
    ['a reviewer whose doc is in,', () => tileMenu(tileInput({ ...galleryAgent('idle'), reviewOf: 'impl' }, { review: round('ready') }))],
    ['a repo zone', () => zoneMenu(zoneInput(repoZone))],
    ['a group', () => zoneMenu(zoneInput({ ...group, userFolder: true }))],
  ])("%s: every row of its ⋯ menu, at the same path, and each one picked runs", (_name, menu) => {
    const entries = menu();
    const rows = menuBarRows(entries);
    expect(rowPaths(rows)).toEqual(paths(entries));
    for (const path of leaves(rows)) expect(runRow(entries, path), path).toBe(true);
  });

  it("names Agent ▸ Selected agent in the menu bar, not Agent inside Agent, and leaves the tile's menu as it is", () => {
    const entries = tileMenu(tileInput(running));
    const bar = menuBarRows(menuBarAgentEntries(entries));
    expect(bar.find((each) => each !== 'separator' && !('heading' in each) && each.id === 'agent')).toMatchObject({ label: 'Selected agent' });
    expect(rowPaths(bar)).toEqual(paths(entries));
    expect(row(entries, 'agent').label).toBe('Agent');
  });
});

describe("an agent tile's menu: its first rows shaped by its state, then the body", () => {
  /** The ids before the first separator: its top block. */
  const top = (entries: readonly ModelEntry[]) => topIds(entries.slice(0, entries.indexOf('separator')));
  const pr = { number: 44, title: 'Fix the flake', url: '', state: 'open', checks: 'passing' } as Agent['pullRequests'][number];
  const idle: Agent = galleryAgent('idle');

  it('leads a thinking agent with Open session and Stop this turn, and drops Stop this turn from Run', () => {
    const entries = tileMenu(tileInput(running));
    expect(top(entries)).toEqual(['watch', 'interrupt']);
    expect(row(entries, 'watch')).toMatchObject({ label: 'Open session', hint: 'Opens its session; changes nothing' });
    expect(row(entries, 'interrupt')).toMatchObject({ label: 'Stop this turn', disabled: false });
    expect(menuIds(sub(entries, 'run'))).not.toContain('interrupt');
  });

  it('leads an agent that needs you with Go to its question alone', () => {
    expect(top(tileMenu(tileInput(asking)))).toEqual(['go-to-question']);
    expect(top(tileMenu(tileInput({ ...galleryAgent('needs-permission'), permissions: [{}] as Agent['permissions'] })))).toEqual(['go-to-question']);
  });

  it('says Needs you of every agent its tile does: a flag, a steps card, and with the turns setting a finished turn', () => {
    const flagged: Agent = { ...idle, flag: { to: 'user', reason: 'Look at this' } as Agent['flag'] };
    const onSteps: Agent = { ...idle, stepsWait: { kind: 'todo' } as Agent['stepsWait'] };
    const turn: Agent = { ...galleryAgent('waiting'), ledBy: null };
    for (const agent of [flagged, onSteps]) {
      const entries = tileMenu(tileInput(agent));
      expect(top(entries)).toEqual(['go-to-question']);
      // Never a Pause in reach that would put to sleep an agent waiting on you.
      expect(menuIds(entries)).not.toContain('pause');
      expect(menuIds(entries)).not.toContain('run/pause');
    }
    const turnMenu = tileMenu(tileInput(turn, { shows: 'turns' }));
    expect(top(turnMenu)).toEqual(['go-to-question']);
    expect(menuIds(turnMenu)).not.toContain('run/pause');
    expect(top(tileMenu(tileInput(turn, { shows: 'explicit' })))).not.toContain('go-to-question');
  });

  it('leads a waiting agent with Show what it waits on, which takes you to it', () => {
    const calls: [string, unknown[]][] = [];
    const reviewing = { ...round('reviewing'), reviewer: 'rev' };
    const entries = tileMenu(tileInput(idle, { rounds: [reviewing], board: boardSpies(calls), related: [{ sessionId: 'rev', label: 'Show its reviewer' }] }));
    expect(top(entries)).toEqual(['waits-on']);
    expect(row(entries, 'waits-on')).toMatchObject({ label: 'Show what it waits on', hint: 'Its review' });
    (row(entries, 'waits-on') as { onSelect(): void }).onSelect();
    expect(calls).toEqual([['show', ['rev']]]);
    const checks = tileMenu(tileInput({ ...idle, pullRequests: [{ ...pr, checks: 'pending' }] }));
    expect(row(checks, 'waits-on')).toMatchObject({ hint: "PR #44's checks" });
    const limited = tileMenu(tileInput({ ...galleryAgent('rate-limited'), harness: 'claude' }));
    expect(row(limited, 'waits-on')).toMatchObject({ hint: 'Its usage limit' });
    const named = { ...idle, workCategory: { category: 'waiting-on-others', label: null, waitingOn: { who: 'the release lead', ref: 'PR #46' }, setAt: AT, setBy: null } } as Agent;
    expect(row(tileMenu(tileInput(named)), 'waits-on')).toMatchObject({ hint: 'the release lead · PR #46' });
  });

  it('shows its reviewer once, at the top, when it waits on its review', () => {
    const entries = tileMenu(tileInput(idle, { rounds: [{ ...round('reviewing'), reviewer: 'rev' }], related: [{ sessionId: 'rev', label: 'Show its reviewer' }] }));
    expect(menuIds(sub(entries, 'board'))).not.toContain('show-rev');
  });

  it("leads a scheduled agent with Wake now and its clock's rows, which then aren't repeated in Agent", () => {
    const actions = spies<AgentMenuInput['actions']>();
    const entries = tileMenu(tileInput(galleryAgent('scheduled'), { actions }));
    expect(top(entries)).toEqual(['wake-now', 'wake-fresh', 'schedule', 'clock-off']);
    expect(row(entries, 'wake-now')).toMatchObject({ label: 'Wake now', hint: 'Run it now: its clock keeps its next time' });
    expect(row(entries, 'schedule')).toMatchObject({ label: 'Edit its clock…' });
    expect(row(entries, 'clock-off')).toMatchObject({ label: 'Turn its clock off' });
    for (const id of ['wake-now', 'schedule', 'clock-off']) (row(entries, id) as { onSelect(): void }).onSelect();
    expect(actions.calls.map(([name]) => name)).toEqual(['wakeAgent', 'scheduleAgent', 'turnClockOff']);
    expect(menuIds(sub(entries, 'agent'))).not.toContain('schedule');
    // Its clock turned off, it is no longer woken by it: no Wake now, and nothing to turn off.
    const off = { ...galleryAgent('scheduled'), schedule: { ...galleryAgent('scheduled').schedule!, enabled: false } };
    expect(menuIds(tileMenu(tileInput(off)))).not.toContain('wake-now');
  });

  it("leads one its clock pauses between runs with Wake now and its clock's rows too", () => {
    const scheduled = galleryAgent('scheduled');
    const between = { ...scheduled, state: 'hibernated' as const, endedAt: scheduled.stateSince, schedule: { ...scheduled.schedule!, hibernates: true } };
    expect(top(tileMenu(tileInput(between)))).toEqual(['wake-now', 'wake-fresh', 'schedule', 'clock-off']);
  });

  it('leads an idle agent with Open and Pause, and drops Pause from Run', () => {
    const actions = spies<AgentMenuInput['actions']>();
    const entries = tileMenu(tileInput(idle, { actions }));
    expect(top(entries)).toEqual(['open', 'pause']);
    expect(menuIds(sub(entries, 'run'))).not.toContain('pause');
    (row(entries, 'open') as { onSelect(): void }).onSelect();
    expect(actions.calls.map(([name]) => name)).toEqual(['openAgent']);
  });

  it('leads a reviewer whose doc is in with Open review', () => {
    const reviewer: Agent = { ...idle, reviewOf: 'impl' };
    expect(top(tileMenu(tileInput(reviewer, { review: round('ready') })))).toEqual(['open-review', 'open', 'pause']);
  });

  it('leads a finished agent with its pull request and its review, and drops them from Agent', () => {
    const entries = tileMenu(tileInput({ ...ended, pullRequests: [pr] }, { rounds: [round('ready')] }));
    // Wake first: it starts the agent again here, before what it left.
    expect(top(entries)).toEqual(['wake', 'wake-fresh', 'open-pr', 'open-review']);
    expect(row(entries, 'open-pr').label).toBe('Open pull request #44');
    expect(menuIds(sub(entries, 'agent'))).not.toContain('open-pr');
    expect(menuIds(sub(entries, 'agent'))).not.toContain('open-review');
    expect(top(tileMenu(tileInput({ ...idle, workFinishedAt: AT, pullRequests: [pr] })))).toEqual(['open-pr']);
    // Finished with neither, it leads with Open.
    expect(top(tileMenu(tileInput({ ...ended, pullRequests: [] })))).toEqual(['wake', 'wake-fresh', 'open']);
  });

  it('leads a paused agent with Wake, an exited one with Wake and Open, and one a restart stopped with Wake', () => {
    expect(top(tileMenu(tileInput(paused)))).toEqual(['wake', 'wake-fresh']);
    expect(top(tileMenu(tileInput({ ...galleryAgent('failed'), endedAt: AT })))).toEqual(['wake', 'wake-fresh', 'open']);
    // A live failure (its startup) has nothing to wake.
    expect(top(tileMenu(tileInput({ ...galleryAgent('failed'), endedAt: null })))).toEqual(['open']);
    const stopped = tileMenu(tileInput({ ...galleryAgent('stopped-by-restart'), endedAt: AT }));
    expect(top(stopped)).toEqual(['wake', 'wake-fresh']);
    expect(menuIds(sub(stopped, 'run'))).toEqual(['run-gate', 'restart-with']);
  });

  it('draws Open and Pop out with an icon each', () => {
    const entries = tileMenu(tileInput({ ...galleryAgent('failed'), endedAt: null }));
    const icon = (id: string) => (row(entries, id) as unknown as { icon: ReactElement }).icon.type;
    expect(icon('open')).not.toBe(icon('pop-out'));
  });

  it("follows with the body: Open, Pop out, Rename, Run, Agent, Board, Ask Claude and Delete", () => {
    const entries = tileMenu(tileInput(running, { related: [{ sessionId: 'x', label: 'Show x' }] }));
    expect(topIds(entries)).toEqual(['watch', 'interrupt', 'expand', 'pop-out', 'rename', 'run', 'agent', 'board', 'ask', 'delete']);
    const agent = sub(entries, 'agent');
    expect(agent.filter((entry) => entry !== 'separator' && 'heading' in entry)).toEqual([{ heading: 'Settings' }, { heading: 'Review' }, { heading: 'Copy' }]);
    expect(menuIds(agent)).toEqual(expect.arrayContaining(['mute', 'reasoning', 'open-pr', 'start-review', 'branch', 'session-id']));
    expect(menuIds(sub(entries, 'board')).slice(0, 2)).toEqual(['show-x', 'front']);
    expect(entries.at(-2)).toBe('separator');
  });

  it('never leaves a heading over nothing, nor two separators in a row', () => {
    const entries = tileMenu(tileInput({ ...ended, ownsWorktree: false, pullRequests: [pr], reviewOf: null }, { rounds: [] }));
    const agent = sub(entries, 'agent');
    expect(agent.filter((entry) => entry !== 'separator' && 'heading' in entry)).toEqual([{ heading: 'Settings' }, { heading: 'Review' }, { heading: 'Copy' }]);
    for (const [index, entry] of agent.entries()) if (entry === 'separator') expect(agent[index + 1]).not.toBe('separator');
  });

  it('drops a heading whose group the top block emptied', () => {
    // A finished reviewer with no pull request and no gate: Open review goes to the top, and Review has nothing left.
    const reviewer: Agent = { ...ended, reviewOf: 'impl', pullRequests: [], ownsWorktree: false };
    const entries = tileMenu(tileInput(reviewer, { review: round('ready') }));
    expect(top(entries)).toEqual(['open-review']);
    const agent = sub(entries, 'agent');
    expect(agent.filter((entry) => entry !== 'separator' && 'heading' in entry)).toEqual([{ heading: 'Settings' }, { heading: 'Copy' }]);
    expect(agent.filter((entry, index) => entry === 'separator' && (index === 0 || agent[index + 1] === 'separator' || index === agent.length - 1))).toEqual([]);
  });

  it('has eleven rows for an idle reviewer whose doc is in', () => {
    const entries = tileMenu(tileInput({ ...idle, reviewOf: 'impl' }, { review: round('ready') }));
    expect(topIds(entries)).toHaveLength(11);
  });

  it('brings rows up with the words of the mock while they are enabled', () => {
    expect(row(tileMenu(tileInput(running)), 'interrupt')).toMatchObject({ hint: 'Stops what it is doing; session and conversation stay' });
    expect(row(tileMenu(tileInput(idle)), 'pause')).toMatchObject({ hint: 'Frees its memory; Wake starts it where it left off' });
    expect(row(tileMenu(tileInput(paused)), 'wake')).toMatchObject({ hint: 'Starts its session where it left off' });
    expect(row(tileMenu(tileInput({ ...ended, pullRequests: [] }, { rounds: [round('ready')] })), 'open-review')).toMatchObject({ hint: 'Its review doc is in' });
  });

  it.each([
    ['thinking', running],
    ['needs you', asking],
    ['idle', idle],
    ['paused', paused],
    ['done', { ...ended, pullRequests: [pr] }],
    ['a rate-limited Claude agent', { ...galleryAgent('rate-limited'), harness: 'claude' } as Agent],
  ])('has twelve rows at most, none twice, when %s', (_name, agent) => {
    const entries = tileMenu(tileInput(agent, { review: round('ready'), rounds: [round('ready')], related: [{ sessionId: 'x', label: 'Show x' }] }));
    expect(topIds(entries).length).toBeLessThanOrEqual(12);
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
});

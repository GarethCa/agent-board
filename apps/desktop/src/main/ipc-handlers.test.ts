import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { DaemonLink } from '@agent-board/daemon/client';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const { showSaveDialog } = vi.hoisted(() => ({ showSaveDialog: vi.fn() }));

vi.mock('electron', () => ({
  app: { isPackaged: true, on: () => {} },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler),
    on: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler),
  },
  webContents: { getAllWebContents: () => [] },
  net: {},
  protocol: {},
  shell: {},
  BrowserWindow: class {
    static fromWebContents = () => null;
  },
  dialog: { showSaveDialog },
}));

const { registerAgentIpc } = await import('./agents');
const { registerBoardIpc } = await import('./boards');
const { registerConnectorIpc } = await import('./connectors');
const { registerExternalIpc } = await import('./external');
const { registerFlowEdgeIpc } = await import('./flow-edges');
const { registerNoticeIpc } = await import('./notices');
const { registerIntakeIpc } = await import('./intake');
const { registerItemIpc } = await import('./items');
const { registerOrchestratorIpc } = await import('./orchestrators');
const { registerPullRequestIpc } = await import('./pull-requests');
const { registerGateIpc } = await import('./gates');
const { registerAskIpc } = await import('./asks');
const { registerUnsavedPlanEditIpc } = await import('./unsaved-plan-edits');
const { registerReviewIpc } = await import('./reviews');
const { registerShellIpc } = await import('./shells');
const { registerTrackerIpc } = await import('./trackers');
const { registerWebTabIpc } = await import('./web-tabs');
const { registerWhiteboardIpc } = await import('./whiteboards');
const { registerMermaidIpc } = await import('./mermaid');
const { registerSettingsWindow } = await import('./settings-window');
const { registerZoneIpc } = await import('./zones');
const { registerOverviewWindow } = await import('./overview-window');

/** A daemon that answers every call with `{ method, params }`, so a handler's daemon call can be read back. */
function fakeDaemon(): DaemonLink {
  return {
    call: async (method: string, params?: unknown) => ({ method, params }),
    onEvent: () => () => undefined,
    onConnected: () => () => undefined,
  } as unknown as DaemonLink;
}

function registered(register: (daemon: DaemonLink) => void): string[] {
  handlers.clear();
  register(fakeDaemon());
  return [...handlers.keys()].sort();
}

/** The Interface size setting at 100%. */
const scale = { zoom: () => 1, openingSize: <T>(size: T) => size };

const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);

describe('the channels main handles', () => {
  beforeEach(() => handlers.clear());

  it.each([
    ['agents', (d: DaemonLink) => registerAgentIpc(d, '/data'), ['agent:answer', 'agent:answerQuestion', 'agent:askSelection', 'agent:captureSelection', 'agent:carryOn', 'agent:clearChatIndex', 'agent:clearUndelivered', 'agent:clearUnsent', 'agent:continueOnCredits', 'agent:decidePermission', 'agent:decideRemove', 'agent:delete', 'agent:dismissFlag', 'agent:dismissStart', 'agent:interrupt', 'agent:keptPicture', 'agent:link', 'agent:list', 'agent:markSeen', 'agent:models', 'agent:move', 'agent:pasteImage', 'agent:pause', 'agent:placeOnHuddle', 'agent:readDoc', 'agent:readWatches', 'agent:releasePermission', 'agent:resendUndelivered', 'agent:restart', 'agent:restartWith', 'agent:resume', 'agent:retryStart', 'agent:searchChats', 'agent:sendAnswers', 'agent:sendUnsent', 'agent:setEffort', 'agent:setMuted', 'agent:setName', 'agent:setPinnedExpanded', 'agent:setRecordDeleted', 'agent:setRole', 'agent:setSchedule', 'agent:setWatches', 'agent:shellOutput', 'agent:skillUsed', 'agent:skillUses', 'agent:skills', 'agent:skillsAt', 'agent:spawn', 'agent:start', 'agent:startMaster', 'agent:starts', 'agent:stop', 'agent:subagentTranscript', 'agent:transcript', 'agent:trustFolder', 'agent:typeCommand', 'agent:typeFirstPrompt', 'agent:typedTask', 'agent:updateStart', 'agent:wakeFresh', 'agent:workflow', 'agent:worktreeUsage']],
    ['boards', registerBoardIpc, ['board:create', 'board:delete', 'board:list', 'board:moveItems', 'board:open', 'board:pausePreview', 'board:reorder', 'board:setMuted', 'board:setPaused', 'board:undoDelete', 'board:undoMove', 'board:undoTileDelete', 'board:update']],
    ['connectors', registerConnectorIpc, ['connector:create', 'connector:delete', 'connector:list', 'connector:update']],
    ['external', registerExternalIpc, ['external:dismiss', 'external:hooksStatus', 'external:list', 'external:move', 'external:resume', 'external:resumePlan', 'external:setHooksEnabled']],
    ['notices', registerNoticeIpc, ['notices:addChannel', 'notices:drop', 'notices:get', 'notices:removeChannel', 'notices:retry', 'notices:setEvent', 'notices:setQuietHours', 'notices:test', 'notices:updateChannel']],
    ['flow edges', registerFlowEdgeIpc, ['flow-edge:approve', 'flow-edge:commands', 'flow-edge:create', 'flow-edge:delete', 'flow-edge:drop', 'flow-edge:lastPayload', 'flow-edge:list', 'flow-edge:preview', 'flow-edge:send', 'flow-edge:setSettings', 'flow-edge:settings', 'flow-edge:update']],
    ['intake flows', registerIntakeIpc, ['intake:answers', 'intake:arrange', 'intake:discard', 'intake:done', 'intake:drop', 'intake:get', 'intake:items', 'intake:keep', 'intake:list', 'intake:live', 'intake:log', 'intake:loose', 'intake:ok', 'intake:origins', 'intake:replay', 'intake:save', 'intake:sendNow', 'intake:setLoose', 'intake:testFire', 'intake:trail', 'intake:webhook', 'intake:webhookSecret']],
    ['asks', registerAskIpc, ['ask:answer', 'ask:send', 'ask:toCard', 'doc:comment', 'doc:read', 'doc:save', 'plan:decide', 'plan:edit', 'plan:list', 'steps:answer', 'steps:send', 'steps:tick']],
    ['unsaved plan edits', registerUnsavedPlanEditIpc, ['plan:markUnsavedEdit', 'plan:unsavedEdits']],
    ['gates', registerGateIpc, ['gate:list', 'gate:log', 'gate:merge', 'gate:run', 'gate:sendFailure', 'gate:status', 'gate:stop']],
    ['items', (d: DaemonLink) => registerItemIpc(d, '/data'), ['item:add-clock', 'item:change-queue', 'item:change-todo', 'item:clocks', 'item:create', 'item:delete', 'item:hand-job', 'item:import-image', 'item:list', 'item:paste', 'item:queue-history', 'item:read-queue', 'item:run-clock', 'item:set-clock-only-if', 'item:taken-jobs', 'item:update']],
    ['orchestrators', registerOrchestratorIpc, ['orchestrator:activity', 'orchestrator:arrange-huddle', 'orchestrator:check-prefab', 'orchestrator:crew-round', 'orchestrator:describe-crew', 'orchestrator:export-prefab', 'orchestrator:import-prefab', 'orchestrator:open-prefab-draft', 'orchestrator:prefab-drafts', 'orchestrator:prefabs', 'orchestrator:remove-prefab', 'orchestrator:remove-prefab-draft', 'orchestrator:save-prefab', 'orchestrator:set-huddle-chat', 'orchestrator:set-new-agents-on', 'orchestrator:start-prefab', 'orchestrator:stop-crew', 'orchestrator:usage']],
    ['pull requests', registerPullRequestIpc, ['pull-request:approve', 'pull-request:details', 'pull-request:merge', 'pull-request:search']],
    ['reviews', registerReviewIpc, ['review:dismiss', 'review:list', 'review:merge', 'review:pages', 'review:press', 'review:send', 'review:set-cap', 'review:start']],
    ['shells', registerShellIpc, ['shell:closeOwnPanes', 'shell:closePane', 'shell:create', 'shell:createTab', 'shell:delete', 'shell:forgetWindow', 'shell:list', 'shell:move', 'shell:movePane', 'shell:moveSurface', 'shell:moveTab', 'shell:ownTab', 'shell:resizeSplit', 'shell:resumePane', 'shell:returnPane', 'shell:scripts', 'shell:setName', 'shell:setPaneName', 'shell:setWindowLayout', 'shell:split', 'shell:tabWindows', 'shell:unsplitTabs', 'shell:windowLayout']],
    ['mermaid', () => registerMermaidIpc({ draw: async () => ({ error: '' }), withdraw: () => {} }), ['mermaid:draw', 'mermaid:withdraw']],
    ['whiteboards', registerWhiteboardIpc, ['whiteboard:change', 'whiteboard:create', 'whiteboard:history', 'whiteboard:list', 'whiteboard:place', 'whiteboard:read', 'whiteboard:undo']],
    ['web tabs', () => registerWebTabIpc({ isBoard: () => false, isSettings: () => false, keepLogins: async () => true }), ['web-tab:back', 'web-tab:cancelHandOff', 'web-tab:clearData', 'web-tab:close', 'web-tab:dismissOffered', 'web-tab:dismissPasskey', 'web-tab:find', 'web-tab:focus', 'web-tab:focusWindow', 'web-tab:forget', 'web-tab:forward', 'web-tab:handOff', 'web-tab:load', 'web-tab:open', 'web-tab:openInBrowser', 'web-tab:openOffered', 'web-tab:openPlan', 'web-tab:reload', 'web-tab:setBounds', 'web-tab:stopFind', 'web-tab:typing']],
    ['settings window', () => registerSettingsWindow({ open: () => { throw new Error('no window in a unit test'); }, board: () => undefined, scale }), ['setup:openSettings', 'setup:takeSettingsPane']],
    ['overview window', () => registerOverviewWindow({ open: () => { throw new Error('no window in a unit test'); }, board: () => undefined, scale, view: { get: async () => undefined, set: async () => {} } }), ['overview:markSeen', 'overview:seen']],
    ['trackers', registerTrackerIpc, ['tracker:connect', 'tracker:disconnect', 'tracker:issueFilters', 'tracker:issues', 'tracker:openLink', 'tracker:projects', 'tracker:scopes', 'tracker:status']],
  ])('%s', (_name, register, channels) => {
    expect(registered(register)).toEqual(channels);
  });
});

describe('what a pass-through sends the daemon', () => {
  it("sends a PR tab's pull request as its repo and number alone", async () => {
    registered(registerPullRequestIpc);
    const ref = { repo: 'acme/app', number: 41 };
    expect(await invoke('pull-request:details', { ...ref, extra: true })).toEqual({ method: 'pullRequest.details', params: ref });
    expect(await invoke('pull-request:approve', ref, 'b'.repeat(40))).toEqual({ method: 'pullRequest.approve', params: { ...ref, headCommit: 'b'.repeat(40) } });
    expect(await invoke('pull-request:merge', ref, 'b'.repeat(40))).toEqual({ method: 'pullRequest.merge', params: { ...ref, headCommit: 'b'.repeat(40) } });
  });

  it("sends a merge's clean-up as its four steps alone", async () => {
    registered(registerGateIpc);
    const cleanup = { close: true, worktree: true, branch: false, comment: true };
    expect(await invoke('gate:merge', 's1', 41, 'b'.repeat(40), { ...cleanup, extra: 1 })).toEqual({ method: 'gate.merge', params: { sessionId: 's1', number: 41, headCommit: 'b'.repeat(40), cleanup } });
  });

  it('reshapes positional arguments into the daemon params', async () => {
    registered(registerShellIpc);
    expect(await invoke('shell:split', 's1', 'p1', 'right')).toEqual({ method: 'shell.split', params: { shellId: 's1', sessionId: 'p1', direction: 'right' } });
    expect(await invoke('shell:split', 's1', 'p1', 'right', '/x')).toEqual({ method: 'shell.split', params: { shellId: 's1', sessionId: 'p1', direction: 'right', cwd: '/x' } });
    expect(await invoke('shell:move', 's1', { x: 1 })).toEqual({ method: 'shell.move', params: { x: 1, shellId: 's1' } });
    expect(await invoke('shell:moveTab', 's1', 'to')).toEqual({ method: 'shell.moveTab', params: { shellId: 's1', to: 'to' } });
    expect(await invoke('shell:list')).toEqual({ method: 'shell.list', params: undefined });
    expect(await invoke('shell:windowLayout', { kind: 'agent', id: 'a' })).toEqual({ method: 'shell.windowLayout', params: { owner: { kind: 'agent', id: 'a' } } });
    expect(await invoke('shell:unsplitTabs', { kind: 'agent', id: 'a' })).toEqual({ method: 'shell.unsplitTabs', params: { owner: { kind: 'agent', id: 'a' } } });
    expect(await invoke('shell:setWindowLayout', { kind: 'shell', id: 't' }, 'layout')).toEqual({ method: 'shell.setWindowLayout', params: { owner: { kind: 'shell', id: 't' }, layout: 'layout' } });
    expect(await invoke('shell:delete', 's1', true)).toEqual({ method: 'shell.delete', params: { shellId: 's1', undoable: true } });
    expect(await invoke('shell:closeOwnPanes', 't')).toEqual({ method: 'shell.closeOwnPanes', params: { shellId: 't' } });
    const pr = { kind: 'pr', repo: 'acme/app', number: 7 };
    const tabs = { kind: 'tabs', id: 't' };
    const layout = { type: 'pane', id: 'main', tabs: [pr], active: 'pr:acme/app#7' };
    expect(await invoke('shell:forgetWindow', tabs, layout)).toEqual({ method: 'shell.forgetWindow', params: { owner: tabs, layout } });
    expect(await invoke('shell:moveSurface', pr, { kind: 'agent', id: 'a' }, null)).toEqual({ method: 'shell.moveSurface', params: { surface: pr, from: { kind: 'agent', id: 'a' }, to: null } });
  });

  it('answers undefined, not the daemon result, where the API returns void', async () => {
    registered(registerShellIpc);
    registered(registerBoardIpc);
    expect(await invoke('board:undoTileDelete', 'del_1')).toBeUndefined();
    registered(registerConnectorIpc);
    expect(await invoke('connector:delete', 'c1')).toBeUndefined();
    expect(await invoke('connector:update', { id: 'c1' })).toEqual({ method: 'connector.update', params: { id: 'c1' } });
  });

  it("passes a zone's layout rule through, and puts tiles back under it", async () => {
    registered(registerZoneIpc);
    expect(await invoke('zone:configure', 'z1', { layoutRule: 'lanes' })).toMatchObject({ method: 'zone.configure', params: { id: 'z1', layoutRule: 'lanes' } });
    expect(await invoke('zone:followRule', 'z1', ['agent:a'])).toEqual({ method: 'zone.followRule', params: { id: 'z1', tiles: ['agent:a'] } });
    // A Tidy: laid out afresh.
    expect(await invoke('zone:cleanUp', 'z1')).toEqual({ method: 'zone.cleanUp', params: { id: 'z1' } });
    const undo = { spine: null, items: [], doneLine: null };
    expect(await invoke('zone:undoCleanUp', 'z1', undo)).toEqual({ method: 'zone.undoCleanUp', params: { id: 'z1', undo } });
    expect(await invoke('zone:putBackDone', 'z1', 'issue:A-1')).toEqual({ method: 'zone.putBackDone', params: { id: 'z1', key: 'issue:A-1' } });
    expect(await invoke('zone:moveToDone', 'z1', 's1')).toEqual({ method: 'zone.moveToDone', params: { id: 'z1', sessionId: 's1' } });
    expect(await invoke('zone:followRule', 'z1', [], true)).toEqual({ method: 'zone.followRule', params: { id: 'z1', tiles: [], reflow: true } });
  });

  it("reads a flow board's flows and their items", async () => {
    registered(registerIntakeIpc);
    expect(await invoke('intake:list', 'brd_1')).toEqual({ method: 'intake.list', params: { boardId: 'brd_1' } });
    expect(await invoke('intake:list')).toEqual({ method: 'intake.list', params: {} });
    expect(await invoke('intake:origins')).toMatchObject({ method: 'intake.origins' });
    expect(await invoke('intake:get', 'flw_1')).toEqual({ method: 'intake.get', params: { id: 'flw_1' } });
    expect(await invoke('intake:items', 'flw_1', 'held')).toEqual({ method: 'intake.items', params: { flowId: 'flw_1', status: 'held' } });
    expect(await invoke('intake:trail', 'itm_1')).toEqual({ method: 'intake.trail', params: { itemId: 'itm_1' } });
    expect(await invoke('intake:items', 'flw_1', 'held', 200)).toEqual({ method: 'intake.items', params: { flowId: 'flw_1', status: 'held', limit: 200 } });
  });

  it('reads what a flow board shows live, and lets a held item go on or drops it', async () => {
    registered(registerIntakeIpc);
    expect(await invoke('intake:live', 'brd_1')).toEqual({ method: 'intake.live', params: { boardId: 'brd_1' } });
    const seen = { itemId: 'itm_1', heldAt: '2026-12-01T10:00:00.000Z', version: 3 };
    expect(await invoke('intake:ok', seen.itemId, seen.heldAt, seen.version)).toEqual({ method: 'intake.ok', params: seen });
    expect(await invoke('intake:done', seen.itemId, seen.heldAt, seen.version)).toEqual({ method: 'intake.done', params: seen });
    expect(await invoke('intake:drop', 'itm_1')).toEqual({ method: 'intake.drop', params: { itemId: 'itm_1' } });
  });

  it("replays a step's change, lists its last answers, sends an item on from a limit, places steps and keeps loose ones", async () => {
    registered(registerIntakeIpc);
    const graph = { sources: [], nodes: [] };
    expect(await invoke('intake:replay', 'flw_1', graph, 'rule')).toEqual({ method: 'intake.replay', params: { flowId: 'flw_1', graph, nodeId: 'rule' } });
    expect(await invoke('intake:answers', 'flw_1', 'ask', 10)).toEqual({ method: 'intake.answers', params: { flowId: 'flw_1', nodeId: 'ask', limit: 10 } });
    expect(await invoke('intake:webhook', 'flw_1', 'hook')).toEqual({ method: 'intake.webhook', params: { flowId: 'flw_1', sourceId: 'hook' } });
    expect(await invoke('intake:webhookSecret', 'flw_1', 'hook')).toEqual({ method: 'intake.webhookSecret', params: { flowId: 'flw_1', sourceId: 'hook' } });
    expect(await invoke('intake:sendNow', 'itm_1')).toEqual({ method: 'intake.sendNow', params: { itemId: 'itm_1' } });
    expect(await invoke('intake:arrange', 'flw_1', { a: { x: 1, y: 2 } })).toEqual({ method: 'intake.arrange', params: { id: 'flw_1', places: { a: { x: 1, y: 2 } } } });
    expect(await invoke('intake:loose', 'brd_1')).toEqual({ method: 'intake.loose', params: { boardId: 'brd_1' } });
    expect(await invoke('intake:setLoose', 'brd_1', graph, {})).toEqual({ method: 'intake.setLoose', params: { boardId: 'brd_1', graph, places: {} } });
  });

  it("never lets a window ask for this Mac's banners, and passes the rest of the notices calls on", async () => {
    registered(registerNoticeIpc);
    expect(await invoke('notices:get', { banners: 'by-switch' })).toEqual({ method: 'notices.get', params: undefined });
    expect(await invoke('notices:setEvent', { event: 'finished', channels: [] })).toEqual({ method: 'notices.setEvent', params: { event: 'finished', channels: [] } });
    expect(await invoke('notices:drop', 'banners', '3')).toEqual({ method: 'notices.drop', params: { channelId: 'banners', id: '3' } });
    const channel = { kind: 'ntfy', server: 'https://ntfy.sh', topic: 'my-topic' };
    expect(await invoke('notices:addChannel', { channel, events: ['needs-you'] })).toEqual({ method: 'notices.addChannel', params: { channel, events: ['needs-you'] } });
    expect(await invoke('notices:updateChannel', { channelId: 'c1', name: 'Phone' })).toEqual({ method: 'notices.updateChannel', params: { channelId: 'c1', name: 'Phone' } });
    expect(await invoke('notices:test', { channel })).toEqual({ method: 'notices.test', params: { channel } });
    expect(await invoke('notices:removeChannel', 'c1')).toEqual({ method: 'notices.removeChannel', params: { channelId: 'c1' } });
  });

  it('passes the flow edge settings through the settings methods', async () => {
    registered(registerFlowEdgeIpc);
    expect(await invoke('flow-edge:settings')).toEqual({ method: 'settings.get', params: undefined });
    expect(await invoke('flow-edge:approve', 'e', 'cmd', 'fp', 'a')).toEqual({ method: 'flowEdge.approve', params: { id: 'e', command: 'cmd', fingerprint: 'fp', from: 'a' } });
  });
});

describe("main's crew prefab calls", () => {
  const prefab = {
    name: 'Pair',
    icon: 'crew',
    purpose: '',
    roundLimit: 3,
    onBoard: 'card',
    members: [{ id: 'impl', role: 'implementer', name: null, harness: 'claude', model: null, effort: null, template: null, starts: 'prompt', subagents: [] }],
  };
  /** A daemon that records each call, failing those `fails` names with its message. */
  const recording = (fails: Record<string, string> = {}) => {
    const calls: [string, Record<string, unknown>][] = [];
    const daemon = {
      call: async (method: string, params: Record<string, unknown>) => {
        calls.push([method, params]);
        if (fails[method] !== undefined) throw new Error(fails[method]);
        return { saved: method };
      },
      onEvent: () => () => undefined,
      onConnected: () => () => undefined,
    } as unknown as DaemonLink;
    handlers.clear();
    registerOrchestratorIpc(daemon);
    return calls;
  };
  const saved = (calls: [string, Record<string, unknown>][]) => calls.map(([method, params]) => [method, method === 'orchestrator.savePrefab' ? params.replace : params.name]);

  it('saves a new prefab as its file, an edit by replacing it, and a rename as the new name before the old is removed', async () => {
    let calls = recording();
    await invoke('orchestrator:save-prefab', prefab);
    expect(saved(calls)).toEqual([['orchestrator.savePrefab', false]]);
    expect(JSON.parse(calls[0]![1].text as string)).toMatchObject({ agentBoardCrewPrefab: 2, name: 'Pair' });

    calls = recording();
    await invoke('orchestrator:save-prefab', prefab, 'pair', { '@prompt': { x: -200, y: 0 } });
    expect(saved(calls)).toEqual([['orchestrator.savePrefab', true]]);
    expect(calls[0]![1].places).toEqual({ '@prompt': { x: -200, y: 0 } });

    calls = recording();
    await invoke('orchestrator:save-prefab', prefab, 'Old pair');
    expect(saved(calls)).toEqual([
      ['orchestrator.savePrefab', false],
      ['orchestrator.removePrefab', 'Old pair'],
    ]);

    // The library matches names in ASCII case only, so É and é are two names: a rename.
    calls = recording();
    await invoke('orchestrator:save-prefab', { ...prefab, name: 'équipe' }, 'Équipe');
    expect(saved(calls)).toEqual([
      ['orchestrator.savePrefab', false],
      ['orchestrator.removePrefab', 'Équipe'],
    ]);
  });

  it('takes a rename whose old prefab is gone already as done, and keeps the old one when the new is refused', async () => {
    recording({ 'orchestrator.removePrefab': 'the library has no crew prefab named Old pair' });
    await expect(invoke('orchestrator:save-prefab', prefab, 'Old pair')).resolves.toEqual({ saved: 'orchestrator.savePrefab' });

    const calls = recording({ 'orchestrator.savePrefab': 'Pair is a built-in prefab' });
    await expect(invoke('orchestrator:save-prefab', prefab, 'Old pair')).rejects.toThrow('built-in');
    expect(calls.map(([method]) => method)).toEqual(['orchestrator.savePrefab']);
  });

  it("says why the library's own parser would refuse a draft, else null", async () => {
    recording();
    expect(await invoke('orchestrator:check-prefab', prefab)).toBeNull();
    expect(await invoke('orchestrator:check-prefab', { ...prefab, name: 'x'.repeat(49) })).toMatch(/at most 48 characters/);
  });

  it('exports a prefab where the user picks, asking before it replaces a file, and writes nothing when they cancel', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'ab-prefab-'));
    onTestFinished(() => rmSync(folder, { recursive: true }));
    const path = join(folder, 'pair.crew.json');
    recording();

    showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' });
    expect(await invoke('orchestrator:export-prefab', prefab)).toBe(false);
    expect(existsSync(path)).toBe(false);

    showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: path });
    expect(await invoke('orchestrator:export-prefab', prefab)).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ name: 'Pair' });
    expect(showSaveDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({ defaultPath: 'pair.crew.json', properties: expect.arrayContaining(['showOverwriteConfirmation']), filters: [{ name: 'Crew prefab', extensions: ['json'] }] }),
    );
  });

  it('refuses to export a prefab its own import would refuse, before asking where to write it', async () => {
    recording();
    await expect(invoke('orchestrator:export-prefab', { ...prefab, name: 'x'.repeat(49) })).rejects.toThrow(/at most 48 characters/);
  });
});

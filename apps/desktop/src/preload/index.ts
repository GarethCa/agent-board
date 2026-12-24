import { contextBridge, ipcRenderer } from 'electron';
import {
  AGENT_IPC,
  APPEARANCE_IPC,
  DESIGN_IPC,
  TECHNICAL_IPC,
  DOCK_IPC,
  MENU_BAR_IPC,
  MINIMISED_IPC,
  CAPTURE_IPC,
  CAPTURE_READS,
  BOARD_IPC,
  CONNECTOR_IPC,
  FLOW_EDGE_IPC,
  MERMAID_IPC,
  WHITEBOARD_IPC,
  INTAKE_IPC,
  PULL_REQUEST_IPC,
  GATE_IPC,
  ASK_IPC,
  WEB_TAB_IPC,
  REVIEW_IPC,
  ORCHESTRATOR_IPC,
  DAEMON_IPC,
  EXTERNAL_IPC,
  ITEM_IPC,
  SESSION_IPC,
  SETUP_IPC,
  OVERVIEW_IPC,
  SHELL_IPC,
  TAB_DRAG_IPC,
  TRACKER_IPC,
  SIMULATOR_IPC,
  TRACE_IPC,
  VIEW_IPC,
  WINDOW_IPC,
  WINDOW_QUERY,
  ZONE_IPC,
  windowChrome,
  type AgentBoardApi,
  type SessionStreamEvent,
  type BoardRequest,
  type TabDrag,
  type WebTabKey,
  type WebTabState,
} from './api';
import { appearanceFromQuery } from '../shared/appearance';
import { designFrom } from '../shared/design';
import { dockFrom } from '../shared/dock';
import { technicalFromQuery } from '../shared/technical';
import { ipcErrorMessage } from '../shared/errors';
import { captureFrameFrom } from '../shared/capture';
import { acceptAfterFrom } from '../shared/accept';
import { ipcCalls, readOnlyIpc } from './ipc';

// A capture window only reads the board (shared/capture.ts).
const capturing = captureFrameFrom(location.search) !== undefined;
const ipc = capturing ? readOnlyIpc(ipcRenderer, CAPTURE_READS) : ipcRenderer;
const { invoke, subscribe, keyed } = ipcCalls(ipc);
const sessionEvents = keyed<[SessionStreamEvent]>(SESSION_IPC.event);
const webTabStates = keyed<[WebTabState]>(WEB_TAB_IPC.changed);
const webTabKeys = keyed<[WebTabKey]>(WEB_TAB_IPC.key);

/**
 * Calls `listener` when main pokes `poke` and its `take` says a menu item was picked. Taken on every poke and once on
 * subscribing, as opening an agent is, for a request made while the board loaded. A capture window takes no request
 * meant for the board's window.
 */
function onMenuRequest(poke: string, take: string, listener: () => void): () => void {
  if (capturing) return () => {};
  const takeRequest = () =>
    void ipc.invoke(take).then((requested: boolean) => {
      if (requested) listener();
    });
  const unsubscribe = subscribe(poke, takeRequest);
  takeRequest();
  return unsubscribe;
}

/** What sends the page's saves waiting to be made (`view.onFlush`), if it has said. */
let flushSaves: (() => Promise<void>) | undefined;
// Answered by every window, one with nothing to send too, so main doesn't wait on it as the app quits.
ipcRenderer.on(VIEW_IPC.flush, (_event, id: unknown) => {
  void new Promise<void>((resolve) => resolve(flushSaves?.()))
    .catch(() => {})
    .then(() => ipcRenderer.send(VIEW_IPC.flushed, id));
});

const api: AgentBoardApi = {
  daemonHealth: () => invoke(DAEMON_IPC.health),
  build: () => invoke(DAEMON_IPC.build),
  restartDaemon: (force) => invoke(DAEMON_IPC.restart, force),
  sessions: {
    list: () => invoke(SESSION_IPC.list),
    attach(sessionId, onEvent, options) {
      const attachId = crypto.randomUUID();
      const stop = sessionEvents(attachId, onEvent);
      ipc.invoke(SESSION_IPC.attach, sessionId, attachId, options?.streamOnly === true).catch((error: unknown) => {
        stop();
        onEvent({ type: 'session.attachFailed', sessionId, message: ipcErrorMessage(error) });
      });
      return () => {
        stop();
        void ipc.invoke(SESSION_IPC.detach, attachId);
      };
    },
    write: (sessionId, data) => ipc.send(SESSION_IPC.write, sessionId, data),
    resize: (sessionId, size) => invoke(SESSION_IPC.resize, sessionId, size),
    kill: (sessionId) => invoke(SESSION_IPC.kill, sessionId),
    cwd: (sessionId) => invoke(SESSION_IPC.cwd, sessionId),
    revealFolder: (path) => invoke(SESSION_IPC.revealFolder, path),
    revealFile: (path) => invoke(SESSION_IPC.revealFile, path),
    onExited: (listener) => subscribe(SESSION_IPC.exited, listener),
  },
  overview: {
    seen: () => invoke(OVERVIEW_IPC.seen),
    markSeen: () => invoke(OVERVIEW_IPC.markSeen),
  },
  zones: {
    list: () => invoke(ZONE_IPC.list),
    add: (params) => invoke(ZONE_IPC.add, params),
    addFolder: (path, params) => invoke(ZONE_IPC.addFolder, path, params),
    addUnbound: (params) => invoke(ZONE_IPC.addUnbound, params),
    clone: (repo, params) => invoke(ZONE_IPC.clone, repo, params),
    cancelClone: (id) => invoke(ZONE_IPC.cancelClone, id),
    recentFolders: () => invoke(ZONE_IPC.recentFolders),
    githubRepos: () => invoke(ZONE_IPC.githubRepos),
    checkFolder: (path, repo) => invoke(ZONE_IPC.checkFolder, path, repo),
    findCopies: () => invoke(ZONE_IPC.findCopies),
    checkoutState: (path) => invoke(ZONE_IPC.checkoutState, path),
    bind: (id, as) => invoke(ZONE_IPC.bind, id, as),
    update: (id, layout) => invoke(ZONE_IPC.update, id, layout),
    placeClusters: (id, style, places) => invoke(ZONE_IPC.placeClusters, id, style, places),
    configure: (id, settings) => invoke(ZONE_IPC.configure, id, settings),
    followRule: (id, tiles, reflow) => invoke(ZONE_IPC.followRule, id, tiles, reflow),
    cleanUp: (id) => invoke(ZONE_IPC.cleanUp, id),
    undoCleanUp: (id, undo) => invoke(ZONE_IPC.undoCleanUp, id, undo),
    putBackDone: (id, key) => invoke(ZONE_IPC.putBackDone, id, key),
    moveToDone: (id, sessionId) => invoke(ZONE_IPC.moveToDone, id, sessionId),
    fold: (id) => invoke(ZONE_IPC.fold, id),
    unfold: (id, wake) => invoke(ZONE_IPC.unfold, id, wake),
    setTracker: (id, tracker) => invoke(ZONE_IPC.setTracker, id, tracker),
    unbind: (id) => invoke(ZONE_IPC.unbind, id),
    initRepo: (id) => invoke(ZONE_IPC.initRepo, id),
    setDefaultRepo: (id, path) => invoke(ZONE_IPC.setDefaultRepo, id, path),
    roleTemplates: (id) => invoke(ZONE_IPC.roleTemplates, id),
    setRoleTemplate: (id, role, body) => invoke(ZONE_IPC.setRoleTemplate, id, role, body),
    resetRoleTemplate: (id, role) => invoke(ZONE_IPC.resetRoleTemplate, id, role),
    setLook: (id, look) => invoke(ZONE_IPC.setLook, id, look),
    dissolve: (id, options) => invoke(ZONE_IPC.dissolve, id, options),
    restore: (zone) => invoke(ZONE_IPC.restore, zone),
    browseFolder: (title) => invoke(ZONE_IPC.browseFolder, title),
    onChanged: (listener) => subscribe(ZONE_IPC.changed, listener),
  },
  items: {
    list: (huddle) => invoke(ITEM_IPC.list, huddle),
    create: (params) => invoke(ITEM_IPC.create, params),
    update: (params) => invoke(ITEM_IPC.update, params),
    delete: (id) => invoke(ITEM_IPC.delete, id),
    importImage: (bytes) => invoke(ITEM_IPC.importImage, bytes),
    onChanged: (listener) => subscribe(ITEM_IPC.changed, listener),
    clocks: () => invoke(ITEM_IPC.clocks),
    runClock: (id) => invoke(ITEM_IPC.runClock, id),
    addClock: (data, place) => invoke(ITEM_IPC.addClock, data, place),
    setClockOnlyIf: (id, command) => invoke(ITEM_IPC.setClockOnlyIf, id, command),
    onClockChanged: (listener) => subscribe(ITEM_IPC.clockChanged, listener),
    readQueue: (id) => invoke(ITEM_IPC.readQueue, id),
    changeQueue: (id, change) => invoke(ITEM_IPC.changeQueue, id, change),
    queueHistory: (id, job) => invoke(ITEM_IPC.queueHistory, id, job),
    handJob: (id, job, sessionId, text) => invoke(ITEM_IPC.handJob, id, job, sessionId, text),
    takenJobs: () => invoke(ITEM_IPC.takenJobs),
    changeTodo: (id, change) => invoke(ITEM_IPC.changeTodo, id, change),
  },
  boards: {
    list: () => invoke(BOARD_IPC.list),
    open: (id) => invoke(BOARD_IPC.open, id),
    create: (params) => invoke(BOARD_IPC.create, params),
    update: (params) => invoke(BOARD_IPC.update, params),
    reorder: (ids) => invoke(BOARD_IPC.reorder, ids),
    setMuted: (id, muted) => invoke(BOARD_IPC.setMuted, id, muted),
    setPaused: (id, paused) => invoke(BOARD_IPC.setPaused, id, paused),
    pausePreview: (id) => invoke(BOARD_IPC.pausePreview, id),
    moveItems: (params) => invoke(BOARD_IPC.moveItems, params),
    undoMove: (undo) => invoke(BOARD_IPC.undoMove, undo),
    delete: (params) => invoke(BOARD_IPC.delete, params),
    undoDelete: (undo) => invoke(BOARD_IPC.undoDelete, undo),
    onChanged: (listener) => subscribe(BOARD_IPC.changed, listener),
  },
  connectors: {
    list: () => invoke(CONNECTOR_IPC.list),
    create: (params) => invoke(CONNECTOR_IPC.create, params),
    update: (params) => invoke(CONNECTOR_IPC.update, params),
    delete: (id) => invoke(CONNECTOR_IPC.delete, id),
    onChanged: (listener) => subscribe(CONNECTOR_IPC.changed, listener),
  },
  simulators: {
    list: () => invoke(SIMULATOR_IPC.list),
    boot: (udid) => invoke(SIMULATOR_IPC.boot, udid),
    shutdown: (udid) => invoke(SIMULATOR_IPC.shutdown, udid),
    stream: (udid, holder) => invoke(SIMULATOR_IPC.stream, udid, holder),
    tryLive: (udid) => invoke(SIMULATOR_IPC.tryLive, udid),
    release: (udid, holder) => invoke(SIMULATOR_IPC.release, udid, holder),
    input: (udid, input) => invoke(SIMULATOR_IPC.input, udid, input),
    screenshot: (udid) => invoke(SIMULATOR_IPC.screenshot, udid),
    putOnBoard: (udid, sessionId) => invoke(SIMULATOR_IPC.putOnBoard, udid, sessionId),
    bringBack: (udid, sessionId) => invoke(SIMULATOR_IPC.bringBack, udid, sessionId),
    onChanged: (listener) => subscribe(SIMULATOR_IPC.changed, listener),
  },
  mermaid: {
    draw: (source, look, by, again) => invoke(MERMAID_IPC.draw, source, look, by, again),
    withdraw: (by) => invoke(MERMAID_IPC.withdraw, by),
  },
  whiteboards: {
    list: () => invoke(WHITEBOARD_IPC.list),
    read: (id) => invoke(WHITEBOARD_IPC.read, id),
    create: (params) => invoke(WHITEBOARD_IPC.create, params),
    change: (id, ops, seen) => invoke(WHITEBOARD_IPC.change, id, ops, seen),
    undo: (id, change) => invoke(WHITEBOARD_IPC.undo, id, change),
    history: (id, before) => invoke(WHITEBOARD_IPC.history, id, before),
    place: (params) => invoke(WHITEBOARD_IPC.place, params),
    onChanged: (listener) => subscribe(WHITEBOARD_IPC.changed, listener),
  },
  flowEdges: {
    list: () => invoke(FLOW_EDGE_IPC.list),
    create: (params) => invoke(FLOW_EDGE_IPC.create, params),
    update: (params) => invoke(FLOW_EDGE_IPC.update, params),
    preview: (id) => invoke(FLOW_EDGE_IPC.preview, id),
    lastPayload: (id) => invoke(FLOW_EDGE_IPC.lastPayload, id),
    commands: (id) => invoke(FLOW_EDGE_IPC.commands, id),
    approve: (id, command, fingerprint, from) => invoke(FLOW_EDGE_IPC.approve, id, command, fingerprint, from),
    drop: (id) => invoke(FLOW_EDGE_IPC.drop, id),
    settings: () => invoke(FLOW_EDGE_IPC.settings),
    setSettings: (settings) => invoke(FLOW_EDGE_IPC.setSettings, settings),
    onSettingsChanged: (listener) => subscribe(FLOW_EDGE_IPC.settingsChanged, listener),
    send: (id) => invoke(FLOW_EDGE_IPC.send, id),
    delete: (id) => invoke(FLOW_EDGE_IPC.delete, id),
    onChanged: (listener) => subscribe(FLOW_EDGE_IPC.changed, listener),
  },
  intake: {
    list: (boardId) => invoke(INTAKE_IPC.list, boardId),
    get: (id) => invoke(INTAKE_IPC.get, id),
    items: (flowId, status, limit) => invoke(INTAKE_IPC.items, flowId, status, limit),
    trail: (itemId) => invoke(INTAKE_IPC.trail, itemId),
    origins: () => invoke(INTAKE_IPC.origins),
    testFire: (flowId, itemId) => invoke(INTAKE_IPC.testFire, flowId, itemId),
    save: (change) => invoke(INTAKE_IPC.save, change),
    keep: (id) => invoke(INTAKE_IPC.keep, id),
    discard: (id) => invoke(INTAKE_IPC.discard, id),
    log: (flowId, limit) => invoke(INTAKE_IPC.log, flowId, limit),
    replay: (flowId, graph, nodeId) => invoke(INTAKE_IPC.replay, flowId, graph, nodeId),
    answers: (flowId, nodeId, limit) => invoke(INTAKE_IPC.answers, flowId, nodeId, limit),
    sendNow: (itemId) => invoke(INTAKE_IPC.sendNow, itemId),
    live: (boardId) => invoke(INTAKE_IPC.live, boardId),
    ok: (itemId, heldAt, version) => invoke(INTAKE_IPC.ok, itemId, heldAt, version),
    done: (itemId, heldAt, version) => invoke(INTAKE_IPC.done, itemId, heldAt, version),
    drop: (itemId) => invoke(INTAKE_IPC.drop, itemId),
    arrange: (id, places) => invoke(INTAKE_IPC.arrange, id, places),
    loose: (boardId) => invoke(INTAKE_IPC.loose, boardId),
    setLoose: (boardId, graph, places) => invoke(INTAKE_IPC.setLoose, boardId, graph, places),
    webhook: (flowId, sourceId) => invoke(INTAKE_IPC.webhook, flowId, sourceId),
    webhookSecret: (flowId, sourceId) => invoke(INTAKE_IPC.webhookSecret, flowId, sourceId),
    onChanged: (listener) => subscribe(INTAKE_IPC.changed, listener),
    onItem: (listener) => subscribe(INTAKE_IPC.itemChanged, listener),
    onLoose: (listener) => subscribe(INTAKE_IPC.looseChanged, listener),
    onReset: (listener) => subscribe(INTAKE_IPC.reset, listener),
  },
  reviews: {
    list: () => invoke(REVIEW_IPC.list),
    start: (sessionId) => invoke(REVIEW_IPC.start, sessionId),
    send: (id) => invoke(REVIEW_IPC.send, id),
    dismiss: (id) => invoke(REVIEW_IPC.dismiss, id),
    merge: (id) => invoke(REVIEW_IPC.merge, id),
    setCap: (sessionId, cap) => invoke(REVIEW_IPC.setCap, sessionId, cap),
    onChanged: (listener) => subscribe(REVIEW_IPC.changed, listener),
    pages: (sessionId) => invoke(REVIEW_IPC.pages, sessionId),
    press: (params) => invoke(REVIEW_IPC.press, params),
    onPagesChanged: (listener) => subscribe(REVIEW_IPC.pagesChanged, listener),
  },
  pullRequests: {
    details: (ref) => invoke(PULL_REQUEST_IPC.details, ref),
    search: () => invoke(PULL_REQUEST_IPC.search),
    approve: (ref, headCommit) => invoke(PULL_REQUEST_IPC.approve, ref, headCommit),
    merge: (ref, headCommit, pastGate) => invoke(PULL_REQUEST_IPC.merge, ref, headCommit, pastGate),
  },
  gates: {
    list: () => invoke(GATE_IPC.list),
    status: (sessionId) => invoke(GATE_IPC.status, sessionId),
    run: (sessionId) => invoke(GATE_IPC.run, sessionId),
    stop: (sessionId) => invoke(GATE_IPC.stop, sessionId),
    log: (sessionId, step, since) => invoke(GATE_IPC.log, sessionId, step, since),
    sendFailure: (sessionId, step) => invoke(GATE_IPC.sendFailure, sessionId, step),
    merge: (sessionId, number, headCommit, cleanup) => invoke(GATE_IPC.merge, sessionId, number, headCommit, cleanup),
    onChanged: (listener) => subscribe(GATE_IPC.changed, listener),
  },
  asks: {
    answer: (sessionId, askId, answer, index) => invoke(ASK_IPC.answer, sessionId, askId, answer, index),
    sendAsk: (sessionId, askId) => invoke(ASK_IPC.sendAsk, sessionId, askId),
    askToCard: (sessionId, askId) => invoke(ASK_IPC.askToCard, sessionId, askId),
    plans: (sessionId) => invoke(ASK_IPC.plans, sessionId),
    decide: (sessionId, planId, outcome, comments) => invoke(ASK_IPC.decide, sessionId, planId, outcome, comments),
    editPlan: (sessionId, planId, body) => invoke(ASK_IPC.editPlan, sessionId, planId, body),
    markUnsavedEdit: (sessionId, planId, changed) => invoke(ASK_IPC.markUnsavedEdit, sessionId, planId, changed),
    unsavedEdits: () => invoke(ASK_IPC.unsavedEdits),
    onUnsavedEditsChanged: (listener) => subscribe(ASK_IPC.unsavedEditsChanged, listener),
    readDoc: (documentId) => invoke(ASK_IPC.readDoc, documentId),
    saveDoc: (documentId, text, baseVersion, force) => invoke(ASK_IPC.saveDoc, documentId, text, baseVersion, force),
    commentDoc: (documentId, text) => invoke(ASK_IPC.commentDoc, documentId, text),
    answerStep: (id, stepId, answer) => invoke(ASK_IPC.answerStep, id, stepId, answer),
    tickStep: (id, stepId, done) => invoke(ASK_IPC.tickStep, id, stepId, done),
    sendSteps: (id) => invoke(ASK_IPC.sendSteps, id),
  },
  webTabs: {
    open(tabId, url, { onState, onKey }, options) {
      const stopStates = webTabStates(tabId, onState);
      const stopKeys = webTabKeys(tabId, onKey);
      ipc.invoke(WEB_TAB_IPC.open, tabId, url, { private: options?.private === true }).catch((error: unknown) => onState({ url, title: '', canGoBack: false, canGoForward: false, loading: false, focused: false, problem: ipcErrorMessage(error) }));
      return () => {
        stopStates();
        stopKeys();
        void ipc.invoke(WEB_TAB_IPC.close, tabId);
      };
    },
    openPlan(tabId, html, { onState, onKey }) {
      const stopStates = webTabStates(tabId, onState);
      const stopKeys = webTabKeys(tabId, onKey);
      ipc.invoke(WEB_TAB_IPC.openPlan, tabId, html).catch((error: unknown) => onState({ url: '', title: '', canGoBack: false, canGoForward: false, loading: false, focused: false, problem: ipcErrorMessage(error) }));
      return () => {
        stopStates();
        stopKeys();
        void ipc.invoke(WEB_TAB_IPC.close, tabId);
      };
    },
    setBounds: (tabId, bounds) => ipc.send(WEB_TAB_IPC.setBounds, tabId, bounds),
    load: (tabId, url) => invoke(WEB_TAB_IPC.load, tabId, url),
    back: (tabId) => invoke(WEB_TAB_IPC.back, tabId),
    forward: (tabId) => invoke(WEB_TAB_IPC.forward, tabId),
    reload: (tabId) => invoke(WEB_TAB_IPC.reload, tabId),
    openInBrowser: (tabId) => invoke(WEB_TAB_IPC.openInBrowser, tabId),
    openOffered: (tabId, shown) => invoke(WEB_TAB_IPC.openOffered, tabId, shown),
    dismissOffered: (tabId) => invoke(WEB_TAB_IPC.dismissOffered, tabId),
    dismissPasskey: (tabId) => invoke(WEB_TAB_IPC.dismissPasskey, tabId),
    forget: (tabId) => invoke(WEB_TAB_IPC.forget, tabId),
    clearData: () => invoke(WEB_TAB_IPC.clearData),
    handOff: (tabId) => invoke(WEB_TAB_IPC.handOff, tabId),
    focus: (tabId) => invoke(WEB_TAB_IPC.focus, tabId),
    focusWindow: (tabId) => invoke(WEB_TAB_IPC.focusWindow, tabId),
    typing: (tabId, on) => ipc.send(WEB_TAB_IPC.typing, tabId, on),
    find: (tabId, text, step) => invoke(WEB_TAB_IPC.find, tabId, text, step),
    stopFind: (tabId) => invoke(WEB_TAB_IPC.stopFind, tabId),
    cancelHandOff: (tabId) => invoke(WEB_TAB_IPC.cancelHandOff, tabId),
  },
  orchestrators: {
    activity: (orchestratorId, before) => invoke(ORCHESTRATOR_IPC.activity, orchestratorId, before),
    onLogged: (listener) => subscribe(ORCHESTRATOR_IPC.logged, listener),
    usage: () => invoke(ORCHESTRATOR_IPC.usage),
    onUsage: (listener) => subscribe(ORCHESTRATOR_IPC.usageChanged, listener),
    prefabs: () => invoke(ORCHESTRATOR_IPC.prefabs),
    savePrefab: (prefab, replaces, places) => invoke(ORCHESTRATOR_IPC.savePrefab, prefab, replaces, places),
    exportPrefab: (prefab) => invoke(ORCHESTRATOR_IPC.exportPrefab, prefab),
    removePrefab: (name) => invoke(ORCHESTRATOR_IPC.removePrefab, name),
    checkPrefab: (prefab) => invoke(ORCHESTRATOR_IPC.checkPrefab, prefab),
    startPrefab: (params) => invoke(ORCHESTRATOR_IPC.startPrefab, params),
    importPrefab: () => invoke(ORCHESTRATOR_IPC.importPrefab),
    stopCrew: (crewId) => invoke(ORCHESTRATOR_IPC.stopCrew, crewId),
    crewRound: (crewId) => invoke(ORCHESTRATOR_IPC.crewRound, crewId),
    setHuddleChat: (sessionId, kind) => invoke(ORCHESTRATOR_IPC.setHuddleChat, sessionId, kind),
    setNewAgentsOn: (sessionId, on) => invoke(ORCHESTRATOR_IPC.setNewAgentsOn, sessionId, on),
    arrangeHuddle: (huddle) => invoke(ORCHESTRATOR_IPC.arrangeHuddle, huddle),
    drafts: () => invoke(ORCHESTRATOR_IPC.drafts),
    openDraft: (id) => invoke(ORCHESTRATOR_IPC.openDraft, id),
    removeDraft: (id) => invoke(ORCHESTRATOR_IPC.removeDraft, id),
    describeCrew: (params) => invoke(ORCHESTRATOR_IPC.describeCrew, params),
    onDraft: (listener) => subscribe(ORCHESTRATOR_IPC.drafted, listener),
  },
  agents: {
    list: () => invoke(AGENT_IPC.list),
    models: () => invoke(AGENT_IPC.models),
    spawn: (params) => invoke(AGENT_IPC.spawn, params),
    start: (params) => invoke(AGENT_IPC.start, params),
    starts: () => invoke(AGENT_IPC.starts),
    retryStart: (sessionId, allowProjectCodexConfig = false) => invoke(AGENT_IPC.retryStart, sessionId, allowProjectCodexConfig),
    dismissStart: (sessionId) => invoke(AGENT_IPC.dismissStart, sessionId),
    updateStart: (sessionId, change) => invoke(AGENT_IPC.updateStart, sessionId, change),
    nextName: () => invoke(AGENT_IPC.nextName),
    delete: (sessionId, force = false, keepWorktree = false, dropWhiteboards = []) => invoke(AGENT_IPC.delete, sessionId, force, keepWorktree, dropWhiteboards),
    answer: (sessionId, text, paste = false) => invoke(AGENT_IPC.answer, sessionId, text, paste),
    pasteImage: (bytes) => invoke(AGENT_IPC.pasteImage, bytes),
    captureSelection: (rect, width) => invoke(AGENT_IPC.captureSelection, rect, width),
    askSelection: (params) => invoke(AGENT_IPC.askSelection, params),
    startMaster: (params) => invoke(AGENT_IPC.startMaster, params),
    transcript: (sessionId, since, generation) => invoke(AGENT_IPC.transcript, sessionId, since, generation),
    searchChats: (query) => invoke(AGENT_IPC.searchChats, query),
    clearChatIndex: () => invoke(AGENT_IPC.clearChatIndex),
    worktreeUsage: () => invoke(AGENT_IPC.worktreeUsage),
    subagentTranscript: (sessionId, toolUseId, agentId) => invoke(AGENT_IPC.subagentTranscript, sessionId, toolUseId, agentId),
    shellOutput: (sessionId, toolUseId) => invoke(AGENT_IPC.shellOutput, sessionId, toolUseId),
    interrupt: (sessionId) => invoke(AGENT_IPC.interrupt, sessionId),
    continueOnCredits: (sessionId) => invoke(AGENT_IPC.continueOnCredits, sessionId),
    carryOn: (sessionId) => invoke(AGENT_IPC.carryOn, sessionId),
    sendUnsent: (sessionId) => invoke(AGENT_IPC.sendUnsent, sessionId),
    clearUnsent: (sessionId) => invoke(AGENT_IPC.clearUnsent, sessionId),
    typeFirstPrompt: (sessionId) => invoke(AGENT_IPC.typeFirstPrompt, sessionId),
    trustFolder: (sessionId) => invoke(AGENT_IPC.trustFolder, sessionId),
    resendUndelivered: (sessionId) => invoke(AGENT_IPC.resendUndelivered, sessionId),
    clearUndelivered: (sessionId) => invoke(AGENT_IPC.clearUndelivered, sessionId),
    stop: (sessionId) => invoke(AGENT_IPC.stop, sessionId),
    pause: (sessionId) => invoke(AGENT_IPC.pause, sessionId),
    resume: (sessionId) => invoke(AGENT_IPC.resume, sessionId),
    wakeFresh: (sessionId) => invoke(AGENT_IPC.wakeFresh, sessionId),
    restart: (sessionId, force = false) => invoke(AGENT_IPC.restart, sessionId, force),
    restartWith: (sessionId, launchSettings, keepEnv, force) => invoke(AGENT_IPC.restartWith, sessionId, launchSettings, keepEnv, force),
    decidePermission: (sessionId, requestId, decision) => invoke(AGENT_IPC.decidePermission, sessionId, requestId, decision),
    decideRemove: (sessionId, askId, allow, include) => invoke(AGENT_IPC.decideRemove, sessionId, askId, allow, include),
    releasePermission: (sessionId, requestId) => invoke(AGENT_IPC.releasePermission, sessionId, requestId),
    answerQuestion: (sessionId, requestId, index, answer) => invoke(AGENT_IPC.answerQuestion, sessionId, requestId, index, answer),
    sendAnswers: (sessionId, requestId) => invoke(AGENT_IPC.sendAnswers, sessionId, requestId),
    link: (sessionId, issueId) => invoke(AGENT_IPC.link, sessionId, issueId),
    setSchedule: (sessionId, schedule) => invoke(AGENT_IPC.setSchedule, sessionId, schedule),
    markSeen: (sessionId, opened) => invoke(AGENT_IPC.markSeen, sessionId, opened === true),
    dismissFlag: (sessionId, flagId) => invoke(AGENT_IPC.dismissFlag, sessionId, flagId),
    setMuted: (sessionId, muted) => invoke(AGENT_IPC.setMuted, sessionId, muted),
    setPinnedExpanded: (sessionId, pinned) => invoke(AGENT_IPC.setPinnedExpanded, sessionId, pinned),
    setEffort: (sessionId, effort) => invoke(AGENT_IPC.setEffort, sessionId, effort),
    setWatches: (sessionId, change) => invoke(AGENT_IPC.setWatches, sessionId, change),
    readWatches: (sessionId) => invoke(AGENT_IPC.readWatches, sessionId),
    setRole: (sessionId, role, sendTemplate) => invoke(AGENT_IPC.setRole, sessionId, role, sendTemplate),
    setRecordDeleted: (sessionId, kind, key, deleted) => invoke(AGENT_IPC.setRecordDeleted, sessionId, kind, key, deleted),
    readDoc: (sessionId, path) => invoke(AGENT_IPC.readDoc, sessionId, path),
    setName: (sessionId, name) => invoke(AGENT_IPC.setName, sessionId, name),
    move: (sessionId, move) => invoke(AGENT_IPC.move, sessionId, move),
    placeOnHuddle: (sessionId, place) => invoke(AGENT_IPC.placeOnHuddle, sessionId, place),
    onChanged: (listener) => subscribe(AGENT_IPC.changed, listener),
    onTranscriptChanged: (listener) => subscribe(AGENT_IPC.transcriptChanged, listener),
    onStartChanged: (listener) => subscribe(AGENT_IPC.startChanged, listener),
    onOpenRequested(listener) {
      // A capture window takes no request meant for the board's window.
      if (capturing) return () => {};
      // Taken on every poke and once on subscribing, for a request made before this window listened. Taking is
      // one-shot in main, so a request is never delivered twice.
      const take = () =>
        void ipc.invoke(AGENT_IPC.takeOpenRequest).then((sessionId: string | null) => {
          if (sessionId !== null) listener(sessionId);
        });
      const unsubscribe = subscribe(AGENT_IPC.openRequested, take);
      take();
      return unsubscribe;
    },
  },
  shells: {
    list: () => invoke(SHELL_IPC.list),
    createTab: (owner, options) => invoke(SHELL_IPC.createTab, owner, options),
    ownTab: (agentId) => invoke(SHELL_IPC.ownTab, agentId),
    scripts: (owner) => invoke(SHELL_IPC.scripts, owner),
    create: (params) => invoke(SHELL_IPC.create, params),
    split: (shellId, sessionId, direction, cwd) => invoke(SHELL_IPC.split, shellId, sessionId, direction, cwd),
    resizeSplit: (shellId, splitId, ratio) => invoke(SHELL_IPC.resizeSplit, shellId, splitId, ratio),
    closePane: (shellId, sessionId) => invoke(SHELL_IPC.closePane, shellId, sessionId),
    closeOwnPanes: (shellId) => invoke(SHELL_IPC.closeOwnPanes, shellId),
    resumePane: (shellId, sessionId) => invoke(SHELL_IPC.resumePane, shellId, sessionId),
    delete: (shellId) => invoke(SHELL_IPC.delete, shellId),
    setName: (shellId, name) => invoke(SHELL_IPC.setName, shellId, name),
    setPaneName: (shellId, sessionId, name) => invoke(SHELL_IPC.setPaneName, shellId, sessionId, name),
    move: (shellId, move) => invoke(SHELL_IPC.move, shellId, move),
    moveTab: (shellId, to, order) => invoke(SHELL_IPC.moveTab, shellId, to, order),
    movePane: (shellId, sessionId, to, id) => invoke(SHELL_IPC.movePane, shellId, sessionId, to, id),
    returnPane: (shellId, sessionId, layout) => invoke(SHELL_IPC.returnPane, shellId, sessionId, layout),
    windowLayout: (owner) => invoke(SHELL_IPC.windowLayout, owner),
    setWindowLayout: (owner, layout, base) => invoke(SHELL_IPC.setWindowLayout, owner, layout, base),
    unsplitTabs: (owner) => invoke(SHELL_IPC.unsplitTabs, owner),
    moveSurface: (surface, from, to) => invoke(SHELL_IPC.moveSurface, surface, from, to),
    forgetWindow: (owner, layout) => invoke(SHELL_IPC.forgetWindow, owner, layout),
    tabWindows: () => invoke(SHELL_IPC.tabWindows),
    onChanged: (listener) => subscribe(SHELL_IPC.changed, listener),
    onWindowLayout: (listener) => subscribe(SHELL_IPC.layoutChanged, listener),
  },
  external: {
    list: () => invoke(EXTERNAL_IPC.list),
    dismiss: (id) => invoke(EXTERNAL_IPC.dismiss, id),
    move: (id, move) => invoke(EXTERNAL_IPC.move, id, move),
    resumePlan: (id) => invoke(EXTERNAL_IPC.resumePlan, id),
    resume: (id, where, options) => invoke(EXTERNAL_IPC.resume, id, where, options),
    hooksStatus: () => invoke(EXTERNAL_IPC.hooksStatus),
    setHooksEnabled: (enabled) => invoke(EXTERNAL_IPC.setHooksEnabled, enabled),
    onChanged: (listener) => subscribe(EXTERNAL_IPC.changed, listener),
  },
  trackers: {
    status: (provider) => invoke(TRACKER_IPC.status, provider),
    connect: (provider, credential) => invoke(TRACKER_IPC.connect, provider, credential),
    disconnect: (provider) => invoke(TRACKER_IPC.disconnect, provider),
    scopes: (provider) => invoke(TRACKER_IPC.scopes, provider),
    projects: (provider, scope) => invoke(TRACKER_IPC.projects, provider, scope),
    issues: (zoneId, query, pick) => invoke(TRACKER_IPC.issues, zoneId, query, pick),
    issueFilters: (zoneId) => invoke(TRACKER_IPC.issueFilters, zoneId),
    openLink: (url) => invoke(TRACKER_IPC.openLink, url),
  },
  view: {
    get: (key) => invoke(VIEW_IPC.get, key),
    set: (key, value) => invoke(VIEW_IPC.set, key, value),
    onChanged: (listener) => subscribe(VIEW_IPC.changed, (change: { key: string; value: unknown }) => listener(change.key, change.value)),
    onFreed: (listener) => subscribe(VIEW_IPC.freed, (event: { ids: string[] }) => listener(event.ids)),
    onFlush: (flush) => {
      flushSaves = flush;
      return () => {
        if (flushSaves === flush) flushSaves = undefined;
      };
    },
    measured: (report) => invoke(VIEW_IPC.measured, report),
  },
  appearance: {
    initial: appearanceFromQuery(new URLSearchParams(location.search).get(WINDOW_QUERY.appearance)),
    get: () => invoke(APPEARANCE_IPC.get),
    set: (appearance) => invoke(APPEARANCE_IPC.set, appearance),
    onChanged: (listener) => subscribe(APPEARANCE_IPC.changed, listener),
  },
  design: {
    initial: designFrom(new URLSearchParams(location.search).get(WINDOW_QUERY.design)),
    get: () => invoke(DESIGN_IPC.get),
    set: (design) => invoke(DESIGN_IPC.set, design),
    onChanged: (listener) => subscribe(DESIGN_IPC.changed, listener),
  },
  technical: {
    initial: technicalFromQuery(new URLSearchParams(location.search).get(WINDOW_QUERY.technical)),
    get: () => invoke(TECHNICAL_IPC.get),
    set: (technical) => invoke(TECHNICAL_IPC.set, technical),
    onChanged: (listener) => subscribe(TECHNICAL_IPC.changed, listener),
  },
  dock: {
    initial: dockFrom(new URLSearchParams(location.search).get(WINDOW_QUERY.dock)),
    get: () => invoke(DOCK_IPC.get),
    set: (dock) => invoke(DOCK_IPC.set, dock),
    onChanged: (listener) => subscribe(DOCK_IPC.changed, listener),
  },
  minimised: {
    report: (windows) => ipc.send(MINIMISED_IPC.report, windows),
    onRestore: (listener) => subscribe(MINIMISED_IPC.restore, listener),
  },
  menuBar: {
    report: (state) => ipc.send(MENU_BAR_IPC.report, state),
    onRun: (listener) => subscribe(MENU_BAR_IPC.run, listener),
  },
  setup: {
    check: (tool) => invoke(SETUP_IPC.check, tool),
    testNotification: () => invoke(SETUP_IPC.testNotification),
    installCli: () => invoke(SETUP_IPC.installCli),
    onGettingStarted: (listener) => onMenuRequest(SETUP_IPC.gettingStarted, SETUP_IPC.takeGettingStarted, listener),
    openSettings: (pane) => invoke(SETUP_IPC.openSettings, pane),
    onSettingsPane(listener) {
      const take = () =>
        void ipc.invoke(SETUP_IPC.takeSettingsPane).then((pane: string | null) => {
          if (pane !== null) listener(pane);
        });
      const unsubscribe = subscribe(SETUP_IPC.settingsPane, take);
      take();
      return unsubscribe;
    },
  },
  windows: {
    popOut: (target, options) => invoke(WINDOW_IPC.popOut, target, options?.reveal ?? true, options?.at),
    popIn: (id) => invoke(WINDOW_IPC.popIn, id),
    close: (id) => invoke(WINDOW_IPC.close, id),
    onReturned: (listener) => subscribe(WINDOW_IPC.returned, listener),
    switchPopOut: (target) => invoke(WINDOW_IPC.switchPopOut, target),
    onSwitched: (listener) => subscribe(WINDOW_IPC.switched, listener),
    requestBoard: (request) => invoke(WINDOW_IPC.boardRequest, request),
    onBoardRequested(listener) {
      // A capture window takes no request meant for the board's window.
      if (capturing) return () => {};
      // As agents' open requests: taken on every poke and once on subscribing, for one made while the board was opening.
      const take = () =>
        void ipc.invoke(WINDOW_IPC.takeBoardRequest).then((request: BoardRequest | null) => {
          if (request !== null) listener(request);
        });
      const unsubscribe = subscribe(WINDOW_IPC.boardRequested, take);
      take();
      return unsubscribe;
    },
    askReview: (id, tab) => invoke(WINDOW_IPC.askReview, id, tab),
    poppedOut: () => invoke(WINDOW_IPC.poppedOut),
    onReviewAsked: (listener) => subscribe(WINDOW_IPC.reviewAsked, listener),
    chrome: windowChrome(process.platform),
    acceptAfterMs: acceptAfterFrom(process.argv),
    isFullScreen: () => invoke(WINDOW_IPC.isFullScreen),
    onFullScreenChanged: (listener) => subscribe(WINDOW_IPC.fullScreen, listener),
  },
  tabDrags: {
    // Fire and forget: a notice lost with main going away changes nothing.
    set: (drag) => void invoke(TAB_DRAG_IPC.set, drag ?? null).catch(() => {}),
    onChanged: (listener) => subscribe(TAB_DRAG_IPC.changed, (drag: TabDrag | null) => listener(drag ?? undefined)),
    untaken: (drag, at) => invoke(TAB_DRAG_IPC.untaken, drag, at),
    move: (move) => invoke(TAB_DRAG_IPC.move, move),
    history: (action) => invoke(TAB_DRAG_IPC.history, action),
    settled: () => void invoke(TAB_DRAG_IPC.settled).catch(() => {}),
    onSettled: (listener) => subscribe(TAB_DRAG_IPC.settledAll, listener),
    ready: () => void invoke(TAB_DRAG_IPC.ready).catch(() => {}),
    onMakeMove: (listener) => subscribe(TAB_DRAG_IPC.makeMove, listener),
    onPopOut: (listener) => subscribe(TAB_DRAG_IPC.popOut, listener),
    onReplay: (listener) => subscribe(TAB_DRAG_IPC.replay, listener),
  },
  capture: {
    active: capturing,
    // Past the read-only guard: the one thing a capture window tells main.
    ready: () => {
      if (capturing) ipcRenderer.send(CAPTURE_IPC.ready);
    },
  },
  trace: {
    expanded: (entry) => ipc.send(TRACE_IPC.expanded, entry),
  },
};

contextBridge.exposeInMainWorld('agentBoard', api);

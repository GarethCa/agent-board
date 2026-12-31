import { app, BrowserWindow, ipcMain } from 'electron';
import { DaemonRpcError, type DaemonLink } from '@agent-board/daemon/client';
import { AGENT_ERROR, type AgentRecordKind, type Effort, type AskSelectionParams, type LaunchSettings, type PermissionDecision, type PromptAnswer, type ScheduleSpec, type SkillsPlace, type SpawnAgentParams, type StartMasterParams, type HuddleBoardPlace, type HuddleWatchChange, type TileMove } from '@agent-board/daemon/protocol';
import { revealWindow } from './background';
import { AGENT_IPC, type AgentStartsResetEvent, type DeleteAgentResult, type RestartAgentResult, type SpawnAgentResult } from '../preload/api';
import { forwardEvents, sendToAllWindows } from './broadcast';
import { handImage, stageImage } from './image-staging';
import { scaledBox } from './interface-size';
import { keptPicture } from './kept-picture';
import { passthrough, passthroughVoid } from './passthrough';

/**
 * Test-only: how long the answer to a tile's move is held back, as on a busy machine, where it can reach the
 * board after the daemon's events of later moves. Never in a packaged build.
 */
const moveAnswerDelayMs = app.isPackaged ? 0 : Number(process.env.AGENT_BOARD_MOVE_ANSWER_DELAY_MS ?? 0);

/** The agent IPC the preload's `agents` API calls. Every window hears every agent change, so tiles stay live. */
export function registerAgentIpc(daemon: DaemonLink, dataDir: string): void {
  forwardEvents(daemon, ['agent.updated', 'agent.removed'], AGENT_IPC.changed);
  forwardEvents(daemon, ['agent.starting', 'agent.startEnded'], AGENT_IPC.startChanged);
  forwardEvents(daemon, ['agent.transcriptChanged'], AGENT_IPC.transcriptChanged);
  // Starts live in the daemon's memory: a daemon restarted under the link has none of the ones the board shows.
  daemon.onConnected(() => sendToAllWindows(AGENT_IPC.startChanged, { type: 'agent.startsReset' } satisfies AgentStartsResetEvent));

  passthrough(daemon, AGENT_IPC.list, 'agent.list');
  passthrough(daemon, AGENT_IPC.models, 'harness.models');
  ipcMain.handle(AGENT_IPC.spawn, async (_event, params: SpawnAgentParams): Promise<SpawnAgentResult> => {
    try {
      return { status: 'started', agent: await daemon.call('agent.spawn', params) };
    } catch (error) {
      if (error instanceof DaemonRpcError && error.code === AGENT_ERROR.projectCodexConfig) {
        return { status: 'confirm', message: error.message };
      }
      throw error;
    }
  });
  ipcMain.handle(AGENT_IPC.start, async (_event, params: SpawnAgentParams) => (await daemon.call('agent.start', params)).sessionId);
  passthrough(daemon, AGENT_IPC.starts, 'agent.starts');
  passthroughVoid(daemon, AGENT_IPC.retryStart, 'agent.retryStart', (sessionId: string, allowProjectCodexConfig: boolean) => ({ sessionId, allowProjectCodexConfig }));
  passthroughVoid(daemon, AGENT_IPC.dismissStart, 'agent.dismissStart', (sessionId: string) => ({ sessionId }));
  passthroughVoid(daemon, AGENT_IPC.updateStart, 'agent.updateStart', (sessionId: string, change: { name?: string; move?: TileMove }) => ({ sessionId, ...change }));
  passthrough(daemon, AGENT_IPC.answer, 'agent.answer', (sessionId: string, text: string, paste?: boolean) => ({ sessionId, text, paste }));
  ipcMain.handle(AGENT_IPC.pasteImage, async (_event, bytes: unknown) => (await handImage(dataDir, bytes, (path) => daemon.call('image.paste', { path }))).path);
  ipcMain.handle(AGENT_IPC.keptPicture, (_event, name: unknown) => keptPicture(dataDir, name));
  ipcMain.handle(AGENT_IPC.captureSelection, async (event, rect: unknown, width: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window === null) throw new Error('no window to draw the selection from');
    return stageCapture(dataDir, await window.webContents.capturePage(scaledBox(captureRect(rect), window.webContents.getZoomFactor())), captureWidth(width));
  });
  passthrough(daemon, AGENT_IPC.askSelection, 'selection.ask', (params: AskSelectionParams) => params);
  passthrough(daemon, AGENT_IPC.startMaster, 'master.start', (params: StartMasterParams) => params);
  passthrough(daemon, AGENT_IPC.searchChats, 'chats.search', (query: string) => ({ query }));
  passthroughVoid(daemon, AGENT_IPC.clearChatIndex, 'chats.clearIndex');
  passthrough(daemon, AGENT_IPC.worktreeUsage, 'worktree.usage');
  passthrough(daemon, AGENT_IPC.transcript, 'agent.transcript', (sessionId: string, since: number, generation?: number) => ({ sessionId, since, generation }));
  passthrough(daemon, AGENT_IPC.subagentTranscript, 'agent.subagentTranscript', (sessionId: string, toolUseId: string, agentId: string | undefined, since: number, generation?: number) => ({ sessionId, toolUseId, agentId, since, generation }));
  passthrough(daemon, AGENT_IPC.shellOutput, 'agent.shellOutput', (sessionId: string, toolUseId: string) => ({ sessionId, toolUseId }));
  passthrough(daemon, AGENT_IPC.workflow, 'agent.workflow', (sessionId: string, toolUseId: string) => ({ sessionId, toolUseId }));
  passthrough(daemon, AGENT_IPC.skills, 'agent.skills', (sessionId: string) => ({ sessionId }));
  passthrough(daemon, AGENT_IPC.skillsAt, 'agent.skillsAt', (place: SkillsPlace) => place);
  passthrough(daemon, AGENT_IPC.skillUses, 'agent.skillUses');
  passthroughVoid(daemon, AGENT_IPC.skillUsed, 'agent.skillUsed', (name: string) => ({ name }));
  passthrough(daemon, AGENT_IPC.typedTask, 'agent.typedTask', (sessionId: string) => ({ sessionId }));
  passthrough(daemon, AGENT_IPC.interrupt, 'agent.interrupt', (sessionId: string) => ({ sessionId }));
  passthrough(daemon, AGENT_IPC.continueOnCredits, 'agent.continueOnCredits', (sessionId: string) => ({ sessionId }));
  passthrough(daemon, AGENT_IPC.carryOn, 'agent.carryOn', (sessionId: string) => ({ sessionId }));
  passthrough(daemon, AGENT_IPC.wakeFresh, 'agent.resume', (sessionId: string) => ({ sessionId, fresh: true }));
  passthrough(daemon, AGENT_IPC.sendUnsent, 'agent.sendUnsent', (sessionId: string) => ({ sessionId }));
  passthrough(daemon, AGENT_IPC.clearUnsent, 'agent.clearUnsent', (sessionId: string) => ({ sessionId }));
  passthrough(daemon, AGENT_IPC.typeCommand, 'agent.typeCommand', (sessionId: string, command: string) => ({ sessionId, command }));
  passthrough(daemon, AGENT_IPC.typeFirstPrompt, 'agent.typeFirstPrompt', (sessionId: string) => ({ sessionId }));
  passthrough(daemon, AGENT_IPC.trustFolder, 'agent.trustFolder', (sessionId: string) => ({ sessionId }));
  passthrough(daemon, AGENT_IPC.resendUndelivered, 'agent.resendUndelivered', (sessionId: string) => ({ sessionId }));
  passthrough(daemon, AGENT_IPC.clearUndelivered, 'agent.clearUndelivered', (sessionId: string) => ({ sessionId }));
  passthrough(daemon, AGENT_IPC.stop, 'agent.stop', (sessionId: string) => ({ sessionId }));
  passthrough(daemon, AGENT_IPC.pause, 'agent.pause', (sessionId: string) => ({ sessionId }));
  const wake = wakeOnce(daemon);
  // Resolves with the agent, as its callers take it; a busy shell is the one failure, in the daemon's words.
  ipcMain.handle(AGENT_IPC.resume, async (_event, sessionId: string) => {
    const woke = await wake(sessionId, false);
    if (woke.status === 'busy') throw new Error(woke.message);
    return woke.agent;
  });
  ipcMain.handle(AGENT_IPC.restart, (_event, sessionId: string, force: boolean) => wake(sessionId, force === true));
  ipcMain.handle(AGENT_IPC.restartWith, (_event, sessionId: string, launchSettings: LaunchSettings, keepEnv?: string[], force?: boolean) =>
    wake(sessionId, force === true, { launchSettings, keepEnv }),
  );
  passthroughVoid(daemon, AGENT_IPC.decidePermission, 'agent.decidePermission', (sessionId: string, requestId: string, decision: PermissionDecision) => ({ sessionId, requestId, ...decision }));
  passthrough(daemon, AGENT_IPC.decideRemove, 'removeAsk.decide', (sessionId: string, askId: string, allow: boolean, include: string[]) => ({ sessionId, askId, allow, include }));
  passthroughVoid(daemon, AGENT_IPC.releasePermission, 'agent.releasePermission', (sessionId: string, requestId: string) => ({ sessionId, requestId }));
  passthroughVoid(daemon, AGENT_IPC.answerQuestion, 'agent.answerQuestion', (sessionId: string, requestId: string, index: number, answer: PromptAnswer | null) => ({ sessionId, requestId, index, answer }));
  passthroughVoid(daemon, AGENT_IPC.sendAnswers, 'agent.sendAnswers', (sessionId: string, requestId: string) => ({ sessionId, requestId }));
  passthrough(daemon, AGENT_IPC.link, 'agent.link', (sessionId: string, issueId: string | null) => ({ sessionId, issueId }));
  passthrough(daemon, AGENT_IPC.setSchedule, 'agent.setSchedule', (sessionId: string, schedule: ScheduleSpec | null) => ({ sessionId, schedule }));
  passthrough(daemon, AGENT_IPC.setName, 'agent.setName', (sessionId: string, name: string) => ({ sessionId, name }));
  passthrough(daemon, AGENT_IPC.markSeen, 'agent.markSeen', (sessionId: string, opened: boolean) => ({ sessionId, opened }));
  passthrough(daemon, AGENT_IPC.dismissFlag, 'agent.dismissFlag', (sessionId: string, flagId: number) => ({ sessionId, flagId }));
  passthrough(daemon, AGENT_IPC.setMuted, 'agent.setMuted', (sessionId: string, muted: boolean) => ({ sessionId, muted }));
  passthrough(daemon, AGENT_IPC.setPinnedExpanded, 'agent.setPinnedExpanded', (sessionId: string, pinned: boolean) => ({ sessionId, pinned }));
  passthrough(daemon, AGENT_IPC.setEffort, 'agent.setEffort', (sessionId: string, effort: Effort | null) => ({ sessionId, effort }));
  ipcMain.handle(AGENT_IPC.setWatches, async (_event, sessionId: string, change: HuddleWatchChange) => (await daemon.call('huddle.setWatches', { ...change, sessionId })).agent);
  ipcMain.handle(AGENT_IPC.readWatches, async (_event, sessionId: string) => (await daemon.call('huddle.readWatches', { sessionId })).agent);
  // A role alone is the user's own change; with its template it is given as the user, who sends the template as any message.
  ipcMain.handle(AGENT_IPC.setRole, (_event, sessionId: string, role: string | null, sendTemplate?: boolean) =>
    sendTemplate === true ? daemon.call('orchestrator.giveRole', { sessionId, role, sendTemplate }) : daemon.call('agent.setRole', { sessionId, role }),
  );
  passthrough(daemon, AGENT_IPC.setRecordDeleted, 'agent.setRecordDeleted', (sessionId: string, kind: AgentRecordKind, key: string, deleted: boolean) => ({
    sessionId,
    kind,
    key,
    deleted,
  }));
  passthrough(daemon, AGENT_IPC.readDoc, 'agent.readDoc', (sessionId: string, path: string) => ({ sessionId, path }));
  passthrough(daemon, AGENT_IPC.placeOnHuddle, 'agent.placeOnHuddle', (sessionId: string, place: HuddleBoardPlace) => ({ ...place, sessionId }));
  ipcMain.handle(AGENT_IPC.move, async (_event, sessionId: string, move: TileMove) => {
    const moved = await daemon.call('agent.move', { ...move, sessionId });
    if (moveAnswerDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, moveAnswerDelayMs));
    return moved;
  });
  ipcMain.handle(AGENT_IPC.delete, async (_event, sessionId: string, force: boolean, keepWorktree: boolean, dropWhiteboards: string[], undoable: boolean): Promise<DeleteAgentResult> => {
    try {
      const held = await daemon.call('agent.delete', { sessionId, force, keepWorktree, dropWhiteboards, undoable });
      return { status: 'deleted', undo: held?.undo ?? null };
    } catch (error) {
      if (error instanceof DaemonRpcError && error.code === AGENT_ERROR.unsavedWork) {
        return { status: 'unsaved', message: error.message };
      }
      if (error instanceof DaemonRpcError && error.code === AGENT_ERROR.shellBusy) return { status: 'busy', message: error.message };
      throw error;
    }
  });
}

/**
 * Wakes an agent (`agent.resume`): one paused or stopped by a restart resumes, one done or exited starts again. Without
 * `force` the daemon refuses while the shell its pane dropped into runs something, which comes back as `busy` for the
 * caller to ask about, then wake again with `force`. A wake asked for while one is still going for that agent, from any
 * window, gets that one's answer instead of a second start; a forced one asked for during an unforced one waits for
 * it, and goes on, forced, only if that one found the shell busy.
 *
 * With `relaunch` it restarts the agent with those launch settings (`agent.restartWith`) instead. That one is never
 * dropped for a wake already going: it waits for it to land, however it lands, then goes on; a wake asked for while it
 * is going gets its answer, as with any other.
 */
export function wakeOnce(daemon: Pick<DaemonLink, 'call'>): (sessionId: string, force: boolean, relaunch?: Relaunch) => Promise<RestartAgentResult> {
  const going = new Map<string, { force: boolean; woke: Promise<RestartAgentResult> }>();
  return (sessionId, force, relaunch) => {
    const now = going.get(sessionId);
    if (relaunch === undefined && now !== undefined && (now.force || !force)) return now.woke;
    const start =
      now === undefined
        ? wakeAgent(daemon, sessionId, force, relaunch)
        : relaunch !== undefined
          ? now.woke.catch(() => undefined).then(() => wakeAgent(daemon, sessionId, force, relaunch))
          : now.woke.then((answer) => (answer.status === 'busy' ? wakeAgent(daemon, sessionId, true) : answer));
    const woke = start.finally(() => {
      if (going.get(sessionId)?.woke === woke) going.delete(sessionId);
    });
    going.set(sessionId, { force, woke });
    return woke;
  };
}

/** What a restart with launch settings is given: the settings, and the kept env vars it keeps by name. */
type Relaunch = { launchSettings: LaunchSettings; keepEnv?: string[] };

async function wakeAgent(daemon: Pick<DaemonLink, 'call'>, sessionId: string, force: boolean, relaunch?: Relaunch): Promise<RestartAgentResult> {
  try {
    const agent =
      relaunch === undefined
        ? await daemon.call('agent.resume', { sessionId, force })
        : await daemon.call('agent.restartWith', { sessionId, ...relaunch, ...(force ? { force } : {}) });
    return { status: 'restarted', agent };
  } catch (error) {
    if (error instanceof DaemonRpcError && error.code === AGENT_ERROR.shellBusy) return { status: 'busy', message: error.message };
    throw error;
  }
}

/** The most a selection's picture is drawn wide, px: enough for a 2× drawing of a large diagram. */
const MAX_CAPTURE_WIDTH = 8192;

/** A capture's box in the window, in whole CSS px. */
function captureRect(rect: unknown): Electron.Rectangle {
  const box = rect as Record<string, unknown>;
  const [x, y, width, height] = [box?.x, box?.y, box?.width, box?.height].map((value) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : NaN));
  if ([x, y, width, height].some(Number.isNaN) || width! < 1 || height! < 1) throw new Error('a capture needs a box in the window');
  return { x: x!, y: y!, width: width!, height: height! };
}

function captureWidth(width: unknown): number {
  if (typeof width !== 'number' || !Number.isFinite(width) || width < 1) throw new Error('a capture needs a width');
  return Math.min(MAX_CAPTURE_WIDTH, Math.round(width));
}

/**
 * Writes `image`, drawn `width` px wide, as a PNG where the daemon takes pictures from (`images/incoming`); returns where.
 * The daemon takes it from there, and sweeps it if nothing does.
 */
function stageCapture(dataDir: string, image: Electron.NativeImage, width: number): string {
  if (image.isEmpty()) throw new Error('the window drew nothing to send: is it showing?');
  const drawn = image.getSize().width === width ? image : image.resize({ width, quality: 'best' });
  return stageImage(dataDir, drawn.toPNG());
}

/**
 * Lets the user open an agent from outside the window (its notification). Returns the function that brings the
 * board's window (from `window`, which makes one if none is open) to the front and opens the agent's session window
 * in it. The request waits in main until the renderer takes it, so a window still loading opens it too.
 */
export function registerAgentOpening(window: () => BrowserWindow): (sessionId: string) => void {
  let request: string | null = null;
  ipcMain.handle(AGENT_IPC.takeOpenRequest, () => {
    const sessionId = request;
    request = null;
    return sessionId;
  });
  return (sessionId) => {
    const target = window();
    revealWindow(target);
    request = sessionId;
    target.webContents.send(AGENT_IPC.openRequested);
  };
}

import { ipcMain, type OpenDialogOptions } from 'electron';
import { DaemonRpcError, type DaemonLink } from '@agent-board/daemon/client';
import {
  RPC_ERROR,
  zoneSnapshot,
  TRACKER_ERROR,
  type CleanUpUndo,
  type NewZoneParams,
  type ZoneBinding,
  type ZoneLayout,
  type ClusterPlaces,
  type ClusterStyle,
  type ZoneSettings,
  type ZoneSnapshot,
  type ZoneTracker,
} from '@agent-board/daemon/protocol';
import {
  ZONE_IPC,
  type AddFolderResult,
  type BindZoneResult,
  type CheckFolderResult,
  type GitHubReposResult,
} from '../preload/api';
import { forwardEvents } from './broadcast';
import { passthrough, passthroughVoid } from './passthrough';
import { pickPath } from './pick-path';

const BIND_REPO: OpenDialogOptions = {
  title: 'Open as repo',
  message: 'Pick a git repo, or a folder inside one',
  buttonLabel: 'Bind zone',
  properties: ['openDirectory'],
};

const BIND_PROJECT: OpenDialogOptions = {
  title: 'Open as project',
  message: 'Pick or create an empty folder for the new project',
  buttonLabel: 'Create project',
  properties: ['openDirectory', 'createDirectory'],
};

/**
 * The zone IPC the preload's `zones` API calls. Browsing for a folder, to pick or bind one, asks the user here, in
 * main. Every window hears every zone change, so boards stay in step.
 */
export function registerZoneIpc(daemon: DaemonLink): void {
  forwardEvents(daemon, ['zone.updated', 'zone.removed'], ZONE_IPC.changed);
  passthrough(daemon, ZONE_IPC.list, 'zone.list');
  ipcMain.handle(ZONE_IPC.addFolder, (_event, path: string, params: NewZoneParams): Promise<AddFolderResult> =>
    refusable(async () => ({ status: 'added', zone: await daemon.call('zone.add', { ...newZone(params), path }) })),
  );
  passthrough(daemon, ZONE_IPC.addUnbound, 'zone.addUnbound', (params: { name: string } & NewZoneParams) => ({ ...newZone(params), name: params.name }));
  passthrough(daemon, ZONE_IPC.clone, 'zone.clone', (repo: string, params: NewZoneParams) => ({ ...newZone(params), repo }));
  passthroughVoid(daemon, ZONE_IPC.cancelClone, 'zone.cancelClone', (id: string) => ({ id }));
  passthrough(daemon, ZONE_IPC.recentFolders, 'zone.recentFolders');
  ipcMain.handle(ZONE_IPC.githubRepos, async (): Promise<GitHubReposResult> => {
    try {
      return { status: 'ok', repos: await daemon.call('zone.githubRepos') };
    } catch (error) {
      // gh not logged in, or its login refused: the user must log in. Anything else (offline) is reported.
      if (error instanceof DaemonRpcError && error.code === TRACKER_ERROR.unauthorized) {
        return { status: 'needsLogin', refused: error.message };
      }
      throw error;
    }
  });
  ipcMain.handle(ZONE_IPC.checkFolder, (_event, path: string, repo?: string): Promise<CheckFolderResult> =>
    refusable(async () => ({
      status: 'ok',
      folder: await daemon.call('zone.checkFolder', { path: String(path), repo: repo === undefined ? undefined : String(repo) }),
    })),
  );
  passthrough(daemon, ZONE_IPC.checkoutState, 'zone.checkoutState', (path: string) => ({ path }));
  ipcMain.handle(ZONE_IPC.findCopies, async () => (await daemon.call('zone.findCopies')).found);
  ipcMain.handle(ZONE_IPC.bind, async (event, id: string, as: ZoneBinding): Promise<BindZoneResult> => {
    const path = await pickPath(event, as === 'project' ? BIND_PROJECT : BIND_REPO);
    if (path === undefined) return { status: 'cancelled' };
    return refusable(async () => ({ status: 'bound', zone: await daemon.call('zone.bind', { id, as, path }) }));
  });
  passthrough(daemon, ZONE_IPC.update, 'zone.update', (id: string, layout: ZoneLayout & { lanes?: ZoneLayout | null; byHand?: boolean }) => ({ id, ...layout }));
  passthrough(daemon, ZONE_IPC.placeClusters, 'zone.placeClusters', (id: string, style: ClusterStyle, places: ClusterPlaces | null) => ({ id, style, places }));
  ipcMain.handle(ZONE_IPC.configure, (_event, id: string, settings: Partial<ZoneSettings>) => {
    const { codexBypassHookTrust, trustsFolder, boardMcp, gateCommand, spacing, placements, layoutMode, layoutRule } = settings;
    return daemon.call('zone.configure', { id, codexBypassHookTrust, trustsFolder, boardMcp, gateCommand, spacing, placements, layoutMode, layoutRule });
  });
  passthrough(daemon, ZONE_IPC.followRule, 'zone.followRule', (id: string, tiles: string[], reflow?: boolean) => ({ id, tiles, reflow }));
  passthrough(daemon, ZONE_IPC.cleanUp, 'zone.cleanUp', (id: string) => ({ id }));
  passthrough(daemon, ZONE_IPC.undoCleanUp, 'zone.undoCleanUp', (id: string, undo: CleanUpUndo) => ({ id, undo }));
  passthrough(daemon, ZONE_IPC.putBackDone, 'zone.putBackDone', (id: string, key: string) => ({ id, key }));
  passthrough(daemon, ZONE_IPC.moveToDone, 'zone.moveToDone', (id: string, sessionId: string) => ({ id, sessionId }));
  passthrough(daemon, ZONE_IPC.fold, 'zone.fold', (id: string) => ({ id }));
  passthrough(daemon, ZONE_IPC.unfold, 'zone.unfold', (id: string, wake?: boolean) => ({ id, wake: wake === true }));
  passthrough(daemon, ZONE_IPC.setTracker, 'zone.setTracker', (id: string, tracker: ZoneTracker | null) => ({ id, tracker }));
  passthrough(daemon, ZONE_IPC.unbind, 'zone.unbind', (id: string) => ({ id }));
  passthrough(daemon, ZONE_IPC.initRepo, 'zone.initRepo', (id: string) => ({ id }));
  passthrough(daemon, ZONE_IPC.setDefaultRepo, 'zone.setDefaultRepo', (id: string, path: string | null) => ({ id, path }));
  passthrough(daemon, ZONE_IPC.roleTemplates, 'zone.roleTemplates', (id: string) => ({ id }));
  passthrough(daemon, ZONE_IPC.setRoleTemplate, 'zone.setRoleTemplate', (id: string, role: string, body: string) => ({ id, role, body }));
  passthrough(daemon, ZONE_IPC.resetRoleTemplate, 'zone.resetRoleTemplate', (id: string, role: string) => ({ id, role }));
  passthrough(daemon, ZONE_IPC.setLook, 'zone.setLook', (id: string, { name, color, fillOpacity }: { name?: string; color?: string; fillOpacity?: number | null }) => ({ id, name, color, fillOpacity }));
  passthrough(daemon, ZONE_IPC.dissolve, 'zone.dissolve', (id: string, options?: { deleteClone?: boolean }) => ({ id, deleteClone: options?.deleteClone === true }));
  passthrough(daemon, ZONE_IPC.restore, 'zone.restore', (zone: ZoneSnapshot) => zoneSnapshot(zone));
  ipcMain.handle(ZONE_IPC.browseFolder, (event, title: string) =>
    pickPath(event, { title: String(title), buttonLabel: 'Choose', properties: ['openDirectory'] }),
  );
}

/** Only the fields of a new zone the daemon takes, whatever else the renderer sent. */
function newZone({ x, y, width, height, name, color, tracker, trustsFolder, boardId }: NewZoneParams): NewZoneParams {
  return { x, y, width, height, name, color, tracker, trustsFolder, boardId };
}

/** Runs `use`; a folder or tracker the daemon refuses comes back with its reason. */
async function refusable<T>(use: () => Promise<T>): Promise<T | { status: 'rejected'; message: string }> {
  try {
    return await use();
  } catch (error) {
    // The daemon refused the folder (missing, not in a git repo, another repo's, not empty): its message is meant for the user.
    if (error instanceof DaemonRpcError && error.code === RPC_ERROR.invalidParams) return { status: 'rejected', message: error.message };
    throw error;
  }
}

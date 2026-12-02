import { BrowserWindow, dialog, ipcMain } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import type { DaemonLink } from '@agent-board/daemon/client';
import { parsePrefab, prefabFile, prefabFileName } from '@agent-board/daemon/crew-prefabs';
import { DEFAULT_ACTIVITY_LIMIT, type CrewPrefab, type PrefabPlaces, type HuddleChatKind, type NewAgentsOn } from '@agent-board/daemon/protocol';
import { ORCHESTRATOR_IPC, type DescribeCrewParams, type StartPrefabParams } from '../preload/api';
import { forwardEvents } from './broadcast';
import { passthrough, passthroughVoid } from './passthrough';

/** A prefab's name as the library matches it: trimmed, its ASCII letters in either case. */
const asciiFolded = (name: string) => name.trim().replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/**
 * The orchestrator IPC the preload's `orchestrators` API calls: the activity log, read and heard as it grows, and the
 * crew prefab library, which the app reads and writes as the user.
 */
export function registerOrchestratorIpc(daemon: DaemonLink): void {
  forwardEvents(daemon, ['orchestrator.activity'], ORCHESTRATOR_IPC.logged);
  forwardEvents(daemon, ['usage.updated'], ORCHESTRATOR_IPC.usageChanged);
  passthrough(daemon, ORCHESTRATOR_IPC.usage, 'usage.get');

  ipcMain.handle(ORCHESTRATOR_IPC.activity, (_event, orchestratorId: string, before?: number) =>
    daemon.call('orchestrator.activity', { orchestratorId, limit: DEFAULT_ACTIVITY_LIMIT, ...(before === undefined ? {} : { before }) }),
  );
  passthrough(daemon, ORCHESTRATOR_IPC.prefabs, 'orchestrator.prefabs', () => ({}));
  // Read as the library reads it, by its own parser: why it would refuse the draft, or null.
  ipcMain.handle(ORCHESTRATOR_IPC.checkPrefab, (_event, prefab: CrewPrefab) => {
    try {
      parsePrefab(prefabFile(prefab));
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  });
  // Written as its file, so the library reads an edit as strictly as an imported file. Renamed: the new name is saved
  // first, then the old one removed, so a refused save loses nothing. Names match as the library's do, in ASCII case.
  ipcMain.handle(ORCHESTRATOR_IPC.savePrefab, async (_event, prefab: CrewPrefab, replaces?: string, places?: PrefabPlaces) => {
    const renamed = replaces !== undefined && asciiFolded(replaces) !== asciiFolded(prefab.name);
    const saved = await daemon.call('orchestrator.savePrefab', { text: prefabFile(prefab), replace: replaces !== undefined && !renamed, ...(places === undefined ? {} : { places }) });
    if (renamed) {
      // Gone already (removed from a shell meanwhile): the rename is done all the same.
      await daemon.call('orchestrator.removePrefab', { name: replaces }).catch((error: Error) => {
        if (!/has no crew prefab named/.test(error.message)) throw error;
      });
    }
    return saved;
  });
  passthrough(daemon, ORCHESTRATOR_IPC.startPrefab, 'orchestrator.startPrefab', (params: StartPrefabParams) => params);
  // From a huddle's ⋯ menu: who builds its work, switched at a hand-off.
  ipcMain.handle(ORCHESTRATOR_IPC.setHuddleChat, async (_event, sessionId: string, kind: HuddleChatKind) => (await daemon.call('huddle.setChat', { sessionId, kind })).agent);
  // And where the agents it starts go: inside it, or on the main board.
  ipcMain.handle(ORCHESTRATOR_IPC.setNewAgentsOn, async (_event, sessionId: string, on: NewAgentsOn) => (await daemon.call('huddle.setNewAgentsOn', { sessionId, on })).agent);
  // The user's own stops of a crew's loop, from its card: checked and logged by the daemon as any other caller's.
  passthrough(daemon, ORCHESTRATOR_IPC.arrangeHuddle, 'orchestrator.arrangeHuddle', (huddle: string) => ({ huddle }));
  passthrough(daemon, ORCHESTRATOR_IPC.stopCrew, 'orchestrator.stopCrew', (crewId: string) => ({ crewId }));
  passthrough(daemon, ORCHESTRATOR_IPC.crewRound, 'orchestrator.crewRound', (crewId: string) => ({ crewId }));
  // Only read: it opens on its own board, and only Save adds it.
  ipcMain.handle(ORCHESTRATOR_IPC.importPrefab, async (event) => {
    const options = { title: 'Import a crew prefab', properties: ['openFile' as const], filters: [{ name: 'Crew prefab', extensions: ['json'] }] };
    const window = BrowserWindow.fromWebContents(event.sender);
    const picked = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
    const [path] = picked.filePaths;
    return picked.canceled || path === undefined ? null : parsePrefab(await readFile(path, 'utf8'));
  });
  // Its file alone: where its agents sit on its board stays in this library. Read back first, as an import would read
  // it, so the app never writes a file it would refuse.
  ipcMain.handle(ORCHESTRATOR_IPC.exportPrefab, async (event, prefab: CrewPrefab) => {
    const file = prefabFile(parsePrefab(prefabFile(prefab)));
    const options = { title: 'Export a crew prefab', defaultPath: prefabFileName(prefab), filters: [{ name: 'Crew prefab', extensions: ['json'] }] };
    const window = BrowserWindow.fromWebContents(event.sender);
    const picked = await (window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options));
    if (picked.canceled || picked.filePath === undefined) return false;
    await writeFile(picked.filePath, file, 'utf8');
    return true;
  });
  passthroughVoid(daemon, ORCHESTRATOR_IPC.removePrefab, 'orchestrator.removePrefab', (name: string) => ({ name }));
  // Drafts agents made for the user: kept until opened and saved, or deleted, and never in the library by themselves.
  forwardEvents(daemon, ['prefabDraft.added', 'prefabDraft.removed'], ORCHESTRATOR_IPC.drafted);
  passthrough(daemon, ORCHESTRATOR_IPC.drafts, 'prefabDraft.list', () => ({}));
  passthrough(daemon, ORCHESTRATOR_IPC.openDraft, 'prefabDraft.open', (id: string) => ({ id }));
  passthroughVoid(daemon, ORCHESTRATOR_IPC.removeDraft, 'prefabDraft.remove', (id: string) => ({ id }));
  passthrough(daemon, ORCHESTRATOR_IPC.describeCrew, 'prefabDraft.describe', (params: DescribeCrewParams) => params);
}

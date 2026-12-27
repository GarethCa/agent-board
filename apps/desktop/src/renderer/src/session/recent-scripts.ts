// The package scripts run last from a new tab menu, by the repo (or folder) they are of, kept in this browser so the
// menu lists them first. Every window of the app hears one run in another.

import { useSyncExternalStore } from 'react';
import type { Agent, Shell } from '@agent-board/daemon/protocol';
import { storedValue } from '../stored-value';

/** How many scripts a folder keeps. */
const SCRIPTS_KEPT = 3;
/** How many folders are kept: the ones last run in. */
export const FOLDERS_KEPT = 50;

type ScriptsRun = ReadonlyMap<string, readonly string[]>;

const stored = storedValue('agent-board.scripts-run');

/**
 * What a window's scripts run last are kept by. An agent's is its repo, so every worktree of the repo shares one list. A
 * shell tile's is the same repo where an agent's repo or worktree holds its folder. With no such agent the window doesn't
 * know the tile's repo, so it is the folder itself. An agent with no branch is left out: outside git its `repoRoot` is only
 * a folder, which may hold many repos. That leaves out a reviewer and an agent in the repo's own checkout too, as nothing
 * here tells those from a session resumed outside git: with only them in a repo, a tile in its subfolder has its own list.
 */
export function scriptsFolderOf(of: { agent: Pick<Agent, 'repoRoot'> } | { shell: Pick<Shell, 'cwd'>; agents: readonly Pick<Agent, 'repoRoot' | 'worktree' | 'branch'>[] }): string {
  if ('agent' in of) return of.agent.repoRoot;
  const { cwd } = of.shell;
  const holding = of.agents
    .filter(({ branch }) => branch !== '')
    .flatMap(({ repoRoot, worktree }) => [repoRoot, worktree].map((folder) => ({ folder, repoRoot })))
    .filter(({ folder }) => cwd === folder || cwd.startsWith(`${folder}/`));
  // The innermost, for a repo inside another.
  return holding.sort((a, b) => b.folder.length - a.folder.length)[0]?.repoRoot ?? cwd;
}

/** `runs` with `script` run in `folder` last. */
export function withRun(runs: ScriptsRun, folder: string, script: string): ScriptsRun {
  const scripts = [script, ...(runs.get(folder) ?? []).filter((each) => each !== script)].slice(0, SCRIPTS_KEPT);
  return new Map([[folder, scripts] as const, ...[...runs].filter(([each]) => each !== folder)].slice(0, FOLDERS_KEPT));
}

/** The runs a stored string holds, skipping whatever isn't one. */
export function scriptsRunOf(text: string | undefined): ScriptsRun {
  let read: unknown;
  try {
    read = JSON.parse(text ?? '[]');
  } catch {
    return new Map();
  }
  if (!Array.isArray(read)) return new Map();
  return new Map(
    (read as unknown[]).flatMap((entry): [string, string[]][] => {
      if (!Array.isArray(entry)) return [];
      const [folder, scripts] = entry as unknown[];
      return typeof folder === 'string' && Array.isArray(scripts) ? [[folder, scripts.filter((script) => typeof script === 'string')]] : [];
    }),
  );
}

// Read again only when the stored string changes, so the snapshot stays the same object between changes.
let readFrom: string | undefined;
let snapshot: ScriptsRun = new Map();
function current(): ScriptsRun {
  const text = stored.get();
  if (text !== readFrom) {
    readFrom = text;
    snapshot = scriptsRunOf(text);
  }
  return snapshot;
}

export function recordScriptRun(folder: string, script: string): void {
  stored.set(JSON.stringify([...withRun(current(), folder, script)]));
}

/** The scripts run last in `folder`, the latest first. */
export function useScriptsRun(folder: string | undefined): readonly string[] {
  return useSyncExternalStore(stored.subscribe, current).get(folder ?? '') ?? [];
}

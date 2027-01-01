// Watches a Codex agent that runs with --dangerously-bypass-hook-trust for project config appearing where Codex
// would load it (ADR-0004). Codex reads hook config when a session starts, and `/new` or `/fork` in the TUI start one
// inside the same flagged process, so config the agent writes mid-session would run unreviewed there.
import { existsSync, lstatSync, statSync, watch, type FSWatcher } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { foldersOf, realPlacesOf } from './config-links.ts';

/**
 * The first `.codex` Codex would load project config from: in `cwd` or a folder above it, up to `worktree`, by the path
 * given and by where that really is. When that is out of `worktree`, up to the repo it is in there. Any entry by that
 * name counts, a dangling symlink included (its target may appear later). Fails closed: a `.codex` that can't be checked (no permission, say) counts as there, as does one in a `cwd`
 * that is not in `worktree`.
 */
export function projectCodexConfig(cwd: string, worktree: string): string | undefined {
  return configIn(chain(cwd, worktree)(), cwd);
}

/** The first `.codex` in `dirs`, the `chain` of `cwd`; the one in `cwd`, there or not, when that is empty. */
const configIn = (dirs: string[], cwd: string): string | undefined => (dirs.length === 0 ? join(cwd, '.codex') : dirs.map((dir) => join(dir, '.codex')).find(entryMayExist));

function entryMayExist(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return true;
  }
}

export interface CodexConfigGuard {
  /** Looks again now, e.g. after a tool call. Calls `onFound` once if config is there. */
  check(): void;
  stop(): void;
}

/** How often the guard looks even without a watch event: macOS can drop events, e.g. just after a watch starts. */
const CODEX_CONFIG_POLL_MS = 1_000;

/**
 * Calls `onFound` with the path once a `.codex` exists where `projectCodexConfig` looks. The start folder is the one as it
 * starts: Codex stays in the folder it started in, whatever becomes of a link to it. Out of `worktree`, the folders above
 * it are worked out at each look, as a repo may be made there later. It watches each folder there is at the start, looks
 * every `CODEX_CONFIG_POLL_MS` in case a watch event is lost, and `check` lets the caller look on every hook too. A
 * folder it can't watch counts as found: the guard fails closed.
 */
export function guardCodexConfig(cwd: string, worktree: string, onFound: (path: string) => void): CodexConfigGuard {
  const dirsNow = chain(cwd, worktree);
  const watchers: FSWatcher[] = [];
  let done = false;
  const poll = setInterval(() => check(), CODEX_CONFIG_POLL_MS);
  poll.unref();
  const stop = () => {
    done = true;
    clearInterval(poll);
    for (const watcher of watchers.splice(0)) watcher.close();
  };
  const found = (path: string) => {
    if (done) return;
    stop();
    onFound(path);
  };
  const check = () => {
    if (done) return;
    const config = configIn(dirsNow(), cwd);
    if (config !== undefined) found(config);
  };

  for (const dir of dirsNow()) {
    try {
      // Any change in the folder: macOS may report `.codex/hooks.json` or no name, and a check is a few lstats.
      const watcher = watch(dir, { persistent: false }, check);
      watcher.on('error', () => found(`${dir} (can no longer be watched)`));
      watchers.push(watcher);
    } catch {
      found(`${dir} (can't be watched)`);
      return { check, stop };
    }
  }
  // Anything that appeared before the watches started.
  check();
  return { check, stop };
}

/**
 * `cwd` and each folder above it, nearest first, up to and including `worktree`: by the path given, then by where that
 * really is (`foldersOf`), then, when that is out of `worktree`, the ones there, up to the repo it is in by each call of
 * the answer. None when it is not in `worktree`, or where it really is can't be told.
 */
function chain(cwd: string, worktree: string): () => string[] {
  const dirs = foldersOf(worktree, cwd).flatMap((folder) => {
    const steps = folder.split(sep);
    return steps.map((_, up) => join(worktree, ...steps.slice(0, steps.length - up)));
  });
  if (dirs.length === 0) return () => [];
  try {
    const outside = realPlacesOf(cwd).filter((place) => foldersOf(worktree, place).length === 0);
    return () => [...new Set([...dirs, worktree, ...outside.flatMap(upToRepo)])];
  } catch {
    return () => [];
  }
}

/** Tells whether `dir` is a repo's top folder to Codex: a `.git` folder with no HEAD, or one that can't be looked at, makes none. */
function isRepo(dir: string): boolean {
  const git = join(dir, '.git');
  try {
    return !statSync(git).isDirectory() || existsSync(join(git, 'HEAD'));
  } catch {
    return false;
  }
}

/** `place` and each folder above it, up to the repo it is in; `place` alone when it is in none, as Codex takes it. */
function upToRepo(place: string): string[] {
  const dirs: string[] = [];
  for (let at = place; ; at = dirname(at)) {
    dirs.push(at);
    if (isRepo(at)) return dirs;
    if (dirname(at) === at) return [place];
  }
}

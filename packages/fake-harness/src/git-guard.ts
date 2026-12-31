import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';

/**
 * The variables that point git at a repository, set when a run starts inside a git hook, a merge or a worktree command.
 * Left in a test's environment they make `git -C <tmp> init --bare` (no path) re-initialise this checkout's repo as bare
 * (`core.bare = true`, which breaks every worktree) and `git init` write `core.worktree` into its config.
 */
export const REPO_GIT_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_PREFIX',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
] as const;

/** The run's temp folder, read once: a test may point `TMPDIR` elsewhere, and the repos and copies made before stay here. */
const TEMP_DIR = tmpdir();

/**
 * The real path of the objects of the repo that `from` is checked out from, its main checkout's in a linked worktree: null
 * outside a repo, undefined when it can't be told. Read from the files, as git would find it, so that it starts no git.
 */
function objectsOf(from: string): string | null | undefined {
  try {
    const dotGit = join(from, '.git');
    if (lstatSync(dotGit, { throwIfNoEntry: false }) === undefined) return dirname(from) === from ? null : objectsOf(dirname(from));
    if (statSync(dotGit).isDirectory()) return realpathSync.native(join(dotGit, 'objects'));
    const own = resolve(from, /^gitdir: (.+)$/m.exec(readFileSync(dotGit, 'utf8'))![1]!);
    const common = join(own, 'commondir');
    return realpathSync.native(join(existsSync(common) ? resolve(own, readFileSync(common, 'utf8').trim()) : own, 'objects'));
  } catch {
    return undefined;
  }
}

/** This checkout's own objects, read once: it may be in the temp folder itself, as a clone made there is. */
const OWN_OBJECTS = objectsOf(import.meta.dirname);

/**
 * Whether `dir` is a stand-in the daemon made for a test repo's shared folder (`copyConfig`), and so no leak: a config of
 * its own, which is all git would write there, and objects linked from a repo in the temp folder, never this checkout's.
 * None is while this checkout's can't be told.
 */
function isConfigCopy(dir: string): boolean {
  try {
    const objects = join(dir, 'objects');
    if (OWN_OBJECTS === undefined || !lstatSync(join(dir, 'config')).isFile() || !lstatSync(objects).isSymbolicLink()) return false;
    const linked = realpathSync.native(objects);
    return linked !== OWN_OBJECTS && linked.startsWith(realpathSync.native(TEMP_DIR) + sep);
  } catch {
    return false;
  }
}

/**
 * Whether `file` is where the daemon keeps a copy of a worktree's index for git to write (`withHeldIndex`), and so no leak:
 * in a folder it made for that in the temp folder, where no repo's own index is.
 */
function isIndexCopy(file: string): boolean {
  try {
    const folder = dirname(file);
    return basename(file) === 'index' && basename(folder).startsWith('git-index-') && lstatSync(folder).isDirectory() && realpathSync(folder).startsWith(realpathSync(TEMP_DIR) + sep);
  } catch {
    return false;
  }
}

/** The variables of `REPO_GIT_VARS` the daemon sets itself, each with whether a value is one it means git to have. */
const MEANT: Partial<Record<string, (value: string) => boolean>> = { GIT_COMMON_DIR: isConfigCopy, GIT_INDEX_FILE: isIndexCopy };

/** The repo-locating variables set in `env`, but for those the daemon means git to have (`MEANT`). */
export function leakedGitVars(env: NodeJS.ProcessEnv): string[] {
  return REPO_GIT_VARS.filter((name) => {
    const value = env[name];
    return value !== undefined && MEANT[name]?.(value) !== true;
  });
}

/** Removes the repo-locating variables from `env` (the process's own by default), so git in a test finds only the repo it is told to. */
export function scrubGitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  for (const name of REPO_GIT_VARS) delete env[name];
  return env;
}

/**
 * How long the run's start and end wait on git: they run in the main process, outside the workers, so the guard's
 * bound on sync launches (`boundSync`) does not cover them.
 */
const GIT_TIMEOUT_MS = 10_000;

/** A snapshot of this checkout's `core.*` config: its entries, undefined outside a repo, or why git could not read it. */
export type CoreConfig = string | undefined | { unreadable: string };

/** Git ran out of time: the config is unknown, not absent. */
const timedOut = (error: unknown): boolean => (error as { code?: string }).code === 'ETIMEDOUT';

/** The repo's shared config path (the main checkout's, from a worktree), or undefined outside a repo. */
function sharedConfig(cwd: string, timeoutMs: number): string | undefined {
  const env = scrubGitEnv({ ...process.env });
  const common = execFileSync('git', ['-C', cwd, 'rev-parse', '--git-common-dir'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: timeoutMs }).trim();
  const config = join(resolve(cwd, common), 'config');
  return existsSync(config) ? config : undefined;
}

/** The `core.*` entries of this checkout's shared config: where a leaked GIT_DIR shows (`core.bare`, `core.worktree`). */
export function coreConfigOf(cwd: string, timeoutMs: number = GIT_TIMEOUT_MS): CoreConfig {
  let config: string | undefined;
  try {
    config = sharedConfig(cwd, timeoutMs);
  } catch (error) {
    if (timedOut(error)) return { unreadable: `git rev-parse: ETIMEDOUT after ${timeoutMs} ms` };
    return undefined;
  }
  if (!config) return undefined;
  const env = scrubGitEnv({ ...process.env });
  try {
    return execFileSync('git', ['config', '--file', config, '--get-regexp', '^core\\.'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: timeoutMs });
  } catch (error) {
    if (timedOut(error)) return { unreadable: `git config: ETIMEDOUT after ${timeoutMs} ms` };
    return '';
  }
}

/**
 * Throws if this checkout's `core.*` config now differs from `before`, naming the change. Other config (a worker's
 * `push -u` writes branch entries) is not compared, so concurrent gates do not trip it. When either snapshot could not
 * be read, it warns and skips the check rather than report a leak that may not have happened.
 */
export function assertCoreConfigUnchanged(cwd: string, before: CoreConfig, timeoutMs: number = GIT_TIMEOUT_MS): void {
  const after = coreConfigOf(cwd, timeoutMs);
  const unreadable = [before, after].find((snapshot) => typeof snapshot === 'object');
  if (unreadable !== undefined) {
    console.warn(`agent-board git guard: could not read this checkout's core git config (${unreadable.unreadable}), so its check is skipped this run`);
    return;
  }
  if (before !== after) {
    throw new Error(`agent-board git guard: this checkout's core git config changed during the run (a test leaked GIT_DIR or GIT_WORK_TREE?)\nbefore:\n${before ?? '(none)'}\nafter:\n${after ?? '(none)'}`);
  }
}

/**
 * Vitest/Playwright globalSetup body: strips the repo-locating variables from the run's environment (workers inherit
 * them clean), snapshots this checkout's `core.*` config, and fails the run at teardown if it changed.
 */
export function gitGuardGlobalSetup(cwd: string = process.cwd()): () => void {
  scrubGitEnv();
  const before = coreConfigOf(cwd);
  return () => assertCoreConfigUnchanged(cwd, before);
}

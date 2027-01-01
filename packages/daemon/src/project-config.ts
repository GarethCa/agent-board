// A repo's project config, and whether a reviewer's checkout still has the one it was started under.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readlinkSync, type Dirent } from 'node:fs';
import { join } from 'node:path';

/**
 * A repo's project config, which sets an agent's permission mode, allowed tools, hooks and MCP servers: an agent cut
 * from a branch whose config differs from the repo's HEAD would run under settings whoever made the branch chose.
 */
export const PROJECT_CONFIG_PATHS = ['.claude', '.mcp.json', '.codex'];

/** What an agent is set up by in a repo, in its root or any folder: that config, and the instructions and skills it reads. */
export const SETUP_PATHS = [...PROJECT_CONFIG_PATHS, '.agents', 'CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'AGENTS.override.md'];

/** The folder of the data dir a reviewer's project config is written by way of, where no agent's sandbox can write. */
export const CONFIG_CHECKOUTS_DIR = 'config-checkouts';

/**
 * The paths, from the repo's root, of the project config an agent working in `folder` of it can run under: that of the
 * root (`''`), and of each folder from there down to its own, as a harness reads it. A folder the disk spells with
 * its accents apart is given as git keeps it too.
 */
export function projectConfigPaths(folder: string): string[] {
  const levels = new Set(['']);
  for (const spelled of folder === '' ? [] : [folder, folder.normalize('NFC')]) {
    const parts = spelled.split('/');
    for (let end = 1; end <= parts.length; end++) levels.add(`${parts.slice(0, end).join('/')}/`);
  }
  return [...levels].flatMap((level) => PROJECT_CONFIG_PATHS.map((name) => level + name));
}

/** Characters HFS+ leaves out when it compares names, as git's own guard for `.git` lists them. */
const HFS_IGNORED = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g;

/**
 * A path as a case- and normalization-insensitive disk (macOS's by default) compares it, each part without the
 * trailing dots and spaces Windows drops from a name.
 */
export function diskFold(path: string): string {
  const folded = path.normalize('NFD').replace(HFS_IGNORED, '').toUpperCase().toLowerCase().normalize('NFD');
  return folded
    .split('/')
    .map((part) => part.replace(/[. ]+$/, ''))
    .join('/');
}

/**
 * Kept in place of a record for a reviewer started with no config put back (by the user, or by a crew of theirs): it runs
 * under its branch's own.
 */
export const BRANCH_CONFIG = 'branch';

/** Where Claude Code keeps the worktrees it makes for its own subagents: no config of the checkout they are in. */
export const HARNESS_WORKTREES = '.claude/worktrees';

/** Longest path a refusal names in full: a branch chose it. */
const MAX_PATH_SHOWN = 120;

/** One thing in a worktree's project config, by its path from the worktree's root as the disk spells it. */
interface ConfigEntry {
  path: string;
  entry: Pick<Dirent, 'isDirectory' | 'isFile' | 'isSymbolicLink'>;
}

/**
 * Everything but folders in the project config of an agent working in `folder` of the worktree (`projectConfigPaths`),
 * as it is on disk: what git tracks, ignores or skips makes no difference to the harness that reads it. No link is
 * followed: a part of `folder` that isn't a folder is given itself. A name the disk takes for a part of `folder`, or for
 * one of `PROJECT_CONFIG_PATHS` there, counts too, however it is spelled. So does everything but folders at each of
 * `targets`, where links in that config lead, or what is on the way there instead of a folder. A folder that can't be
 * read is left out and told to `unread`; without that, it throws. With `named`, that is looked for in place of
 * `PROJECT_CONFIG_PATHS`.
 */
export function* configEntries(worktree: string, folder: string, targets: string[], unread?: (path: string, error: unknown) => void, named = PROJECT_CONFIG_PATHS): Generator<ConfigEntry> {
  const names = new Set(named.map(diskFold));
  const listed = (at: string): { path: string; entry: Dirent }[] => {
    try {
      return readdirSync(join(worktree, at), { withFileTypes: true }).map((entry) => ({ path: at === '' ? entry.name : `${at}/${entry.name}`, entry }));
    } catch (error) {
      if (unread === undefined) throw error;
      unread(join(worktree, at), error);
      return [];
    }
  };
  // A folder inside `.claude` is met twice: from the root, and as a level of its own.
  const met = new Set<string>();
  const parts = folder === '' ? [] : folder.split('/');
  for (let level: string | undefined = ''; level !== undefined; ) {
    const here = listed(level);
    const left = here.filter(({ entry }) => names.has(diskFold(entry.name)));
    for (let each = left.pop(); each !== undefined; each = left.pop()) {
      if (met.has(each.path)) continue;
      met.add(each.path);
      if (!each.entry.isDirectory()) yield each;
      else if (each.path !== (level === '' ? HARNESS_WORKTREES : `${level}/${HARNESS_WORKTREES}`)) left.push(...listed(each.path));
    }
    const part = parts.shift();
    const next =
      part === undefined ? undefined : (here.find(({ entry }) => entry.name === part) ?? here.find(({ entry }) => diskFold(entry.name) === diskFold(part)));
    if (next !== undefined && !next.entry.isDirectory()) yield next;
    level = next?.entry.isDirectory() ? next.path : undefined;
  }
  for (const target of targets) {
    let left = listed('');
    const steps = target.split('/');
    for (const [index, step] of steps.entries()) {
      const next = left.find(({ entry }) => entry.name === step) ?? left.find(({ entry }) => diskFold(entry.name) === diskFold(step));
      left = next === undefined ? [] : index < steps.length - 1 && next.entry.isDirectory() ? listed(next.path) : [next];
      if (next?.entry.isDirectory() !== true) break;
    }
    // Every folder is listed again, met or not: the config's own walk leaves the harness's worktrees out.
    for (let each = left.pop(); each !== undefined; each = left.pop()) {
      if (each.entry.isDirectory()) left.push(...listed(each.path));
      else if (!met.has(each.path)) {
        met.add(each.path);
        yield each;
      }
    }
  }
}

/**
 * What an entry holds: a file's size and hash and, as git keeps it, whether its owner may run it (a hook that can't be
 * run guards nothing); a link's target; or that it is neither. With `was`, what it held before, a file known to differ
 * by its mode or size isn't read.
 */
function contentOf(worktree: string, { path, entry }: ConfigEntry, was?: string): string {
  if (entry.isSymbolicLink()) return `link ${readlinkSync(join(worktree, path))}`;
  if (!entry.isFile()) return 'neither a file nor a link';
  // Should it have become a link or a pipe since it was listed, it is neither followed nor waited on.
  const file = openSync(join(worktree, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(file);
    if (!stat.isFile()) return 'neither a file nor a link';
    const head = `${(stat.mode & constants.S_IXUSR) === 0 ? 'file' : 'executable'} ${stat.size} `;
    if (was !== undefined && !was.startsWith(head)) return head;
    return head + createHash('sha256').update(readFileSync(file)).digest('hex');
  } finally {
    closeSync(file);
  }
}

/** What is at `path` of the folder `root`, as a record keeps it. Throws when nothing is there, or it can't be read. */
export const configContentAt = (root: string, path: string): string => contentOf(root, { path, entry: lstatSync(join(root, path)) });

/** What a record (`projectConfigRecord`) says; undefined for a text that is none. */
function readRecord(record: string): { folder: string; targets: string[]; entries: [string, string][] } | undefined {
  try {
    const kept = JSON.parse(record) as [string, string][] | { folder: string; targets?: string[]; entries: [string, string][] };
    const { folder, targets = [], entries } = Array.isArray(kept) ? { folder: '', entries: kept } : kept;
    const isRecord = typeof folder === 'string' && Array.isArray(targets) && Array.isArray(entries) && entries.every((entry) => Array.isArray(entry));
    return isRecord ? { folder, targets, entries } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The first path in `wanted` at which `record` has something else than is given for it there (`configContentAt`), or has
 * anything where that is undefined; undefined when there is none. Claude Code's own worktrees are in no record, so what is
 * wanted there isn't missed.
 */
export function recordedOtherwise(record: string, wanted: ReadonlyMap<string, string | undefined>): string | undefined {
  // By the name the disk takes a path for: it may spell one otherwise than git.
  const kept = new Map(readRecord(record)?.entries.map(([path, content]) => [diskFold(path), content]));
  for (const [path, content] of wanted) {
    const has = kept.get(diskFold(path));
    if (has !== content && !(has === undefined && `/${path}`.includes(`/${HARNESS_WORKTREES}/`))) return path;
  }
  return undefined;
}

/**
 * The project config of an agent working in `folder` of the worktree (`''`, its root), as it is on disk, for
 * `projectConfigRefusal` to compare with later: each path and what it holds, as JSON, with the folder when there is one.
 * With `targets`, the files and folders the links in it lead to (`configLinkTargets`), what is there is kept too, and the
 * targets themselves: they are never worked out again from the checkout. Kept in the daemon's own database, never in the
 * worktree, where its agent could change it. Throws when any of it can't be read.
 */
export function projectConfigRecord(worktree: string, folder = '', targets: string[] = []): string {
  const entries = [...configEntries(worktree, folder, targets)].map((each) => [each.path, contentOf(worktree, each)]);
  if (targets.length > 0) return JSON.stringify({ folder, targets, entries });
  return JSON.stringify(folder === '' ? entries : { folder, entries });
}

/**
 * Why an agent may not be started again in `worktree`, whose project config was `record` (`projectConfigRecord`) as it
 * first started: something in it is new, changed or gone, so it could run under settings, hooks and MCP servers other
 * than the ones it was given. Whose they are isn't asked: a branch that merged new config from the repo's own is refused
 * too. Undefined when it is all as it was. It asks nothing of git, whose answers the worktree's
 * own index and config could change, and nothing of where HEAD is: a move and a move back can leave another commit's
 * config behind, and a move between commits with the same config is harmless. It stops at the first difference, so what
 * a commit brought there is never read at length.
 */
export function projectConfigRefusal(worktree: string, record: string): string | undefined {
  const refused = (what: string) =>
    `the project config in its checkout has changed since it started (${what}): start a new reviewer instead`;
  const kept = readRecord(record);
  if (kept === undefined) return "what was kept of the project config in its checkout can't be read: start a new reviewer instead";
  const { folder, targets, entries } = kept;
  const named = (path: string) => {
    const shown = JSON.stringify(path.length > MAX_PATH_SHOWN ? `${path.slice(0, MAX_PATH_SHOWN)}…` : path);
    return targets.some((target) => path === target || path.startsWith(`${target}/`)) ? `${shown}, which a link in it leads to,` : shown;
  };
  const missing = new Map(entries);
  try {
    for (const each of configEntries(worktree, folder, targets)) {
      const was = missing.get(each.path);
      if (was === undefined) return refused(`${named(each.path)} is new`);
      if (contentOf(worktree, each, was) !== was) return refused(`${named(each.path)} has changed`);
      missing.delete(each.path);
    }
  } catch (error) {
    return `the project config in its checkout can't be checked (${(error as Error).message}): start a new reviewer instead`;
  }
  const [gone] = missing.keys();
  return gone === undefined ? undefined : refused(`${named(gone)} is gone`);
}

/**
 * Why the agent may not be started again for the project config in its worktree, if so. A reviewer with nothing kept
 * (`project_config` null) was started before a daemon kept it: whether the repo's config was put back in its checkout,
 * and which, can't be told any more, so it is refused rather than taken to be as it was.
 */
export function laterStartRefusal(agent: { worktree: string; reviews_branch: string | null; project_config: string | null }): string | undefined {
  if (agent.project_config === BRANCH_CONFIG) return undefined;
  if (agent.project_config !== null) return projectConfigRefusal(agent.worktree, agent.project_config);
  if (agent.reviews_branch === null) return undefined;
  return 'it was started before agent-board kept the project config a reviewer starts under, so its checkout could have settings the branch chose: start a new reviewer instead';
}

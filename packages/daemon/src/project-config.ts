// A repo's project config, and whether a reviewer's checkout still has the one it was started under.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync, readlinkSync, type Dirent } from 'node:fs';
import { join } from 'node:path';

/**
 * A repo's project config, which sets an agent's permission mode, allowed tools, hooks and MCP servers: an agent cut
 * from a branch whose config differs from the repo's HEAD would run under settings whoever made the branch chose.
 */
export const PROJECT_CONFIG_PATHS = ['.claude', '.mcp.json', '.codex'];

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
const HARNESS_WORKTREES = '.claude/worktrees';

/** Longest path a refusal names in full: a branch chose it. */
const MAX_PATH_SHOWN = 120;

/** One thing in a worktree's project config, by its path from the worktree's root as the disk spells it. */
interface ConfigEntry {
  path: string;
  entry: Dirent;
}

/**
 * Everything but folders in the project config of an agent working in `folder` of the worktree (`projectConfigPaths`),
 * as it is on disk: what git tracks, ignores or skips makes no difference to the harness that reads it. No link is
 * followed: a part of `folder` that isn't a folder is given itself. A name the disk takes for a part of `folder`, or for
 * one of `PROJECT_CONFIG_PATHS` there, counts too, however it is spelled. So does everything but folders at each of
 * `targets`, where links in that config lead, or what is on the way there instead of a folder. Throws when a folder can't
 * be read.
 */
function* configEntries(worktree: string, folder: string, targets: string[]): Generator<ConfigEntry> {
  const names = new Set(PROJECT_CONFIG_PATHS);
  const listed = (at: string) =>
    readdirSync(join(worktree, at), { withFileTypes: true }).map((entry) => ({ path: at === '' ? entry.name : `${at}/${entry.name}`, entry }));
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
  const kept = JSON.parse(record) as [string, string][] | { folder: string; targets?: string[]; entries: [string, string][] };
  const { folder, targets = [], entries } = Array.isArray(kept) ? { folder: '', entries: kept } : kept;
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

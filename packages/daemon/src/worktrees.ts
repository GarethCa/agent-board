// Agent worktrees (ADR-0007): one git worktree and branch per agent, outside the repo.
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { checkCheckoutConfig, checkRepoConfig, filesAt, gitSaid, NOT_UTF8, orphanWorktreeRefusal, runGit, saysNoMatch, withRepoFiltersOff } from './git.ts';
import { filesToBring } from './folder-bring.ts';
import { deleteFolder } from './folder-delete.ts';
import { folderIdAt } from './folder-walk.ts';
import { configContentAt, diskFold, PROJECT_CONFIG_PATHS, projectConfigPaths, projectConfigRecord, recordedOtherwise } from './project-config.ts';
import { hasRepoInside, MAX_GIT_OUTPUT, STOP_AT_REPOS, UNSAVED_TIMEOUT_MS, unsavedReposInside, type UnsavedRepo } from './repos-inside.ts';
import { checkRefLinks } from './ref-links.ts';
import { shellQuote } from './shell-words.ts';
import { nameSlug } from './work-units.ts';
import { plural } from './text-words.ts';
import { checkEntryLinks, deleteWorktreeEntries, entryNamedBy, samePlace, worktreeAround, worktreeEntries, worktreesInside, type WorktreeEntry } from './worktree-entries.ts';
import { realPath } from './user-files.ts';
import { setTimeout as sleep } from 'node:timers/promises';

/** `<worktreesDir>/<repo name>-<hash of its path>/<branch>`: repos with the same name never collide. */
export function agentWorktreePath(worktreesDir: string, repoRoot: string, branch: string): string {
  const hash = createHash('sha256').update(repoRoot).digest('hex').slice(0, 8);
  return join(worktreesDir, `${basename(repoRoot)}-${hash}`, branch);
}

/** A new branch name for an agent called `name`: its name as a slug, plus a random suffix so names can repeat. */
export function agentBranchName(name: string): string {
  return `${nameSlug(name)}-${randomBytes(3).toString('hex')}`;
}

/** Most agents that can share one issue's branch name, with `-2`, `-3`… suffixes. */
const MAX_BRANCH_SUFFIX = 99;

/**
 * `branch`, or the first of `branch-2`, `branch-3`… that the repo has no branch called, for a second agent on the
 * same issue.
 */
export async function freeBranchName(repoRoot: string, branch: string): Promise<string> {
  for (let n = 1; n <= MAX_BRANCH_SUFFIX; n++) {
    const candidate = n === 1 ? branch : `${branch}-${n}`;
    const taken = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${candidate}`]);
    if (!taken.ok) return candidate;
  }
  throw new Error(`${branch} and ${MAX_BRANCH_SUFFIX - 1} numbered branches after it already exist`);
}

/** `branch`, a name typed for a new agent's branch, trimmed, once git takes it as a branch name; any repo will do. */
export async function checkedBranchName(branch: string): Promise<string> {
  const name = branch.trim();
  const valid = name !== '' && !name.startsWith('-') && (await runGit(tmpdir(), ['check-ref-format', '--branch', name])).ok;
  if (!valid) throw new Error(`${branch} is not a valid branch name`);
  return name;
}

/** `branch`, checked already, if the repo has no branch by that name: a typed name is never given a suffix. */
export async function freeTypedBranch(repoRoot: string, branch: string): Promise<string> {
  const taken = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (taken.ok) throw new Error(`${basename(repoRoot)} already has a branch ${branch}`);
  return branch;
}

/** Whether the repo has `ref`, naming a commit: one just made with `git init` has no `HEAD` yet, which names a branch to come. */
const hasCommitRef = async (repoRoot: string, ref: string): Promise<boolean> =>
  (await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).ok;

/**
 * Why there is nothing to start from at the repo's branch `branch`, which has no commit: the repo has none yet, the
 * branch is one checked out with none yet (an agent's in a repo that had none), or there is no such branch.
 */
async function noBranchWhy(repoRoot: string, branch: string): Promise<string> {
  if (!(await hasCommitRef(repoRoot, 'HEAD'))) return `${basename(repoRoot)} has no commits yet: there is nothing to start from until it has a first commit`;
  const listed = await runGit(repoRoot, ['worktree', 'list', '--porcelain']);
  if (listed.ok && listed.stdout.split('\n').includes(`branch refs/heads/${branch}`)) {
    return `${branch} has no commits yet: there is nothing to start from until it has one`;
  }
  return `${basename(repoRoot)} has no branch ${branch}`;
}

/**
 * How long a base branch's fetch from its remote may take: a branch the user named on a remote (`origin/<branch>`), and
 * a bare name the repo doesn't have, which may be a typo, so is given less.
 */
const BASE_FETCH_TIMEOUT_MS = { named: 60_000, guessed: 15_000 };

/** The repos whose base branch is being resolved, each to the end of its last resolution: one at a time per repo. */
const resolving = new Map<string, Promise<unknown>>();

/** Runs `task` once every earlier one for `repoRoot` has ended, so two spawns never fetch or make one branch at once. */
async function oneAtATime<T>(repoRoot: string, task: () => Promise<T>): Promise<T> {
  const before = resolving.get(repoRoot) ?? Promise.resolve();
  const run = before.then(task, task);
  const settled = run.catch(() => undefined);
  resolving.set(repoRoot, settled);
  void settled.then(() => {
    if (resolving.get(repoRoot) === settled) resolving.delete(repoRoot);
  });
  return run;
}

/**
 * The repo's own branch to start an agent from for `base`, a checked branch name: `base` itself when the repo
 * has it; else, for a branch of a remote (`origin/<branch>`, or `<branch>` on `origin`, or on the one remote there is),
 * the local branch of that name at the remote's tip, tracking it. The remote's branch is fetched each time (the
 * remote-tracking ref the repo has stands in only when the fetch fails), so an agent never starts from a stale tip. A
 * local branch of that name is taken only at the remote's tip, or moved there when it is behind and no worktree has it
 * checked out; one that has gone its own way is refused, never moved.
 *
 * `check`, when given, sees the ref of the commit the branch will be at before any local branch is made or moved, and
 * throws to refuse it, so a refused base leaves the repo's branches as they were. For a remote's branch it gets the
 * fetch's checked environment too, as a partial clone may have fetched the commit without its files. Throws, saying why, when no remote has
 * it either.
 */
export async function localBaseBranch(repoRoot: string, base: string, check?: (ref: string, name: string, env?: Record<string, string>) => Promise<void>): Promise<string> {
  const local = `refs/heads/${base}`;
  if (await hasCommitRef(repoRoot, local)) {
    await check?.(local, base);
    return base;
  }
  return oneAtATime(repoRoot, async () => {
    const remotes = (await runGit(repoRoot, ['remote'])).stdout.split('\n').filter((name) => name !== '');
    const slash = base.indexOf('/');
    const named = slash > 0 && remotes.includes(base.slice(0, slash)) ? { remote: base.slice(0, slash), branch: base.slice(slash + 1) } : undefined;
    const fallback = remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0] : undefined;
    const { remote, branch } = named ?? { remote: fallback, branch: base };
    if (remote === undefined || branch === '') throw new Error(await noBranchWhy(repoRoot, base));
    const tracking = `refs/remotes/${remote}/${branch}`;
    // Never asks for a password: a remote that wants one is as good as none here.
    const timeout = named === undefined ? BASE_FETCH_TIMEOUT_MS.guessed : BASE_FETCH_TIMEOUT_MS.named;
    // Refused, saying why, rather than started from what was last fetched: a start that is quietly stale is worse.
    const checked = await checkRepoConfig(repoRoot, 'fetch', remote);
    if ('refused' in checked) throw new Error(`could not fetch ${remote}/${branch}: ${checked.refused}`);
    await checkRefLinks(repoRoot, [tracking]).catch((error: Error) => {
      throw new Error(`could not fetch ${remote}/${branch}: ${error.message}`);
    });
    // No `FETCH_HEAD`: nothing here reads it, and git writes it through a link an agent put there.
    const fetch = ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', ...checked.args, remote, `+refs/heads/${branch}:${tracking}`];
    await runGit(repoRoot, fetch, timeout, { GIT_TERMINAL_PROMPT: '0', ...checked.env });
    const unchanged = async () => {
      const changed = await checked.after();
      if (changed !== undefined) throw new Error(`could not fetch ${remote}/${branch}: ${changed}`);
    };
    await unchanged();
    const checkAt = async (ref: string) => {
      if (check === undefined) return;
      await check(ref, branch, checked.env).finally(unchanged);
    };
    const tip = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${tracking}^{commit}`]);
    if (!tip.ok) throw new Error(await noBranchWhy(repoRoot, base));
    const head = `refs/heads/${branch}`;
    const mine = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${head}^{commit}`]);
    if (mine.ok && mine.stdout === tip.stdout) {
      await checkAt(head);
      return branch;
    }
    if (mine.ok) {
      const behind = (await runGit(repoRoot, ['merge-base', '--is-ancestor', mine.stdout, tip.stdout])).ok;
      const listed = await runGit(repoRoot, ['worktree', 'list', '--porcelain']);
      const checkedOut = !listed.ok || listed.stdout.split('\n').includes(`branch ${head}`);
      if (!behind || checkedOut) {
        throw new Error(
          `${branch} here is not ${remote}/${branch}` + (behind ? ', and is checked out, so it is not moved' : ', and has commits it lacks') +
            `: give --base ${shellQuote(branch)} to start from it, or update it`,
        );
      }
      await checkAt(tracking);
      await checkRefLinks(repoRoot, [head]).catch((error: Error) => {
        throw new Error(`could not move ${branch} to ${remote}/${branch}: ${error.message}`);
      });
      const moved = await runGit(repoRoot, ['update-ref', head, tip.stdout, mine.stdout]);
      if (!moved.ok) throw new Error(`could not move ${branch} to ${remote}/${branch}: ${moved.stderr.trim()}`);
      return branch;
    }
    await checkAt(tracking);
    // `--track` writes the branch's upstream in the repo's config.
    await checkRefLinks(repoRoot, [head], { config: true }).catch((error: Error) => {
      throw new Error(`could not make ${branch} from ${remote}/${branch}: ${error.message}`);
    });
    const made = await runGit(repoRoot, ['branch', '--quiet', '--track', '--end-of-options', branch, tracking]);
    if (!made.ok) throw new Error(`could not make ${branch} from ${remote}/${branch}: ${made.stderr.trim()}`);
    return branch;
  });
}

/**
 * Deletes the repo's entry for a worktree at `path` when nothing is there any more. Where the shared `.git` has a link in
 * its way nothing is deleted, and the add that follows is refused (`checkRefLinks`) or says what it makes of that.
 */
async function freeStaleEntry(repoRoot: string, path: string): Promise<void> {
  if (existsSync(path)) return;
  await deleteWorktreeEntries(await worktreeEntries(repoRoot, path).catch(() => []));
}

/**
 * Makes ready for a worktree at `path`: the folder it goes in, and no entry of one that was there before. Refused when
 * `path` is inside another worktree of the repo, as `feat/x` is in that of `feat` once its branch has another name: its
 * files would be among that one's, which could not be removed without it.
 */
async function makeWayFor(repoRoot: string, path: string): Promise<void> {
  const around = await worktreeAround(repoRoot, path);
  if (around !== undefined) throw new Error(`${path} would be inside another worktree, ${around}. Give the branch another name, or remove that worktree first`);
  mkdirSync(dirname(path), { recursive: true });
  await freeStaleEntry(repoRoot, path);
}

/** Makes way for a worktree at `path` and runs `git worktree add <add>`, which makes the branch `made`, if any; throws saying why it could not. */
async function addWorktreeEntry(repoRoot: string, path: string, add: string[], made: string | undefined): Promise<void> {
  const what = `could not create a worktree for ${basename(repoRoot)}`;
  try {
    await makeWayFor(repoRoot, path);
    await checkRefLinks(repoRoot, made === undefined ? [] : [`refs/heads/${made}`]);
  } catch (error) {
    throw new Error(`${what}: ${(error as Error).message}`, { cause: error });
  }
  const added = await runGit(repoRoot, ['worktree', 'add', ...add]);
  if (!added.ok) throw new Error(`${what}: ${added.stderr}`);
}

/**
 * Adds a worktree at `path` with `git worktree add <add>` (its options and where it goes, `path` among them), then
 * checks its files out only when the config git reads there names no merge driver or filter (`checkCheckoutConfig`),
 * with that check's pins, at the commit it checked. The config is read in the new worktree, not in `repoRoot`: a
 * conditional include (`includeIf.gitdir:…`, `includeIf.onbranch:…`) can apply there alone. A refused worktree is
 * removed, with `made`, the branch the add made, and throws saying why; so is one whose config named a program no pin
 * held by the time it was checked out. A failed add throws with git's words.
 *
 * The entry of a worktree that was at `path`, its folder since deleted by hand, goes first: git refuses to add one there.
 * Nothing is made inside another worktree's folder (`makeWayFor`).
 */
export async function addCheckedWorktree(repoRoot: string, path: string, add: string[], made?: string, then?: CheckoutStep): Promise<void> {
  await addWorktreeEntry(repoRoot, path, ['--no-checkout', ...add], made);
  // A worktree that can't be checked out goes, branch and all, as a failed `worktree add` leaves nothing: one left half-made
  // would be taken up again, its files missing, or leak one more on every retry.
  const undo = async (why: string): Promise<never> => {
    const left = await removeWorktree(repoRoot, path, made ?? '', made === undefined).then(() => '', (error: Error) => ` (and ${error.message})`);
    throw new Error(`could not create a worktree for ${basename(repoRoot)}: ${why}${left}`);
  };
  // At its commit, not HEAD: the branch could move on before the checkout, to a tree whose attributes weren't read.
  const head = await runGit(path, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  const commit = head.ok ? head.stdout : 'HEAD';
  const checked = await checkCheckoutConfig(path, 'make a worktree', { trees: then === undefined ? [commit] : [commit, then.tree] });
  if ('refused' in checked) return undo(checked.refused);
  const checkedOut = await runGit(path, [filesAt(path), 'reset', '--quiet', '--hard', commit], undefined, checked.env);
  const failed = checkedOut.ok ? await then?.run(path, checked.env).catch((error: Error) => error.message) : checkedOut.stderr;
  // Said first, however the checkout went: a program the config came to name may have run, and be why it failed.
  const changed = await checked.after();
  if (changed !== undefined) return undo(`${changed}${failed === undefined ? '' : ` (and the checkout: ${failed})`}`);
  if (failed !== undefined) return undo(failed);
}

/**
 * Whether the worktree at `path` was made but never checked out (`addCheckedWorktree` stopped between its add and its
 * checkout): it has no index file at all, as `worktree add --no-checkout` leaves it. An index emptied since
 * (`git rm -r --cached .`) is still a file, so a worktree that holds work is never taken for one.
 */
export async function neverCheckedOut(path: string): Promise<boolean> {
  const index = await runGit(path, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
  return index.ok && index.stdout !== '' && !existsSync(index.stdout);
}

/** The first git that can add a worktree on a branch with no commits (`git worktree add --orphan`). */
const ORPHAN_WORKTREE_GIT: GitVersion = [2, 42];

/** The first git that can read the attributes files have at a commit (`git check-attr --source`). */
const ATTRIBUTES_AT_COMMIT_GIT: GitVersion = [2, 40];

type GitVersion = readonly [major: number, minor: number];

/** Whether the git on PATH is `least` or later; not when its version can't be read. */
export async function gitIsAtLeast(dir: string, least: GitVersion, timeoutMs?: number): Promise<boolean> {
  // `git version 2.50.1 (Apple Git-155)`, `git version 2.42.0.windows.1`.
  const version = /(\d+)\.(\d+)/.exec((await runGit(dir, ['--version'], timeoutMs)).stdout);
  if (version === null) return false;
  const [major, minor] = [Number(version[1]), Number(version[2])];
  return major > least[0] || (major === least[0] && minor >= least[1]);
}

/**
 * Creates `branch` at the tip of the repo's branch `base`, or at the commit `base.commit`, (its current HEAD without),
 * checked out in a new worktree at `path`. In a repo with no commits yet, given no base, the new branch has none either
 * (`--orphan`): nothing is committed for it. Resolves false, having made nothing, when git is too old for that (before
 * 2.42), so the caller can do without a worktree. Refused, saying why, when the repo's own config names a merge driver
 * or filter (`addCheckedWorktree`), which the checkout would run, or, with no commits, includes any file
 * (`orphanWorktreeRefusal`).
 */
export async function addWorktree(repoRoot: string, path: string, branch: string, base?: string | { commit: string }): Promise<boolean> {
  let start = 'HEAD';
  if (typeof base === 'object') {
    start = base.commit;
  } else if (base !== undefined) {
    const found = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${base}^{commit}`]);
    if (!found.ok) throw new Error(await noBranchWhy(repoRoot, base));
    start = `refs/heads/${base}`;
  } else if (!(await hasCommitRef(repoRoot, 'HEAD'))) {
    if (!(await gitIsAtLeast(repoRoot, ORPHAN_WORKTREE_GIT))) return false;
    const refused = await orphanWorktreeRefusal(repoRoot);
    if (refused !== undefined) throw new Error(`could not create a worktree for ${basename(repoRoot)}: ${refused}`);
    await addWorktreeEntry(repoRoot, path, ['--orphan', '-b', branch, path], branch);
    return true;
  }
  await addCheckedWorktree(repoRoot, path, ['-b', branch, path, start], branch);
  return true;
}

/** Which project config a reviewer's worktree gets: that of the commit `from`, as an agent working in its `folder` reads it. */
interface ConfigFrom {
  from: string;
  folder?: string;
  /** A folder of the daemon's own that no agent's sandbox can write: the config is written by way of it. Made when missing. */
  privateDir: string;
}

/**
 * Checks out the tip of the repo's branch `branch`, or the commit `branch.commit`, detached, in a new worktree at `path` (a reviewer's): no
 * branch of its own, so it can't push. Resolves to the commit it checked out. Refused as `addWorktree` is.
 *
 * With `config`, its project config is that of the commit it names (`putBackProjectConfig`), whatever the branch's is: the
 * agent there runs under the settings that commit has. Resolves, too, to the paths put back (none when the branch's config
 * is that commit's already), with those of them that links in that config lead to told apart (`behindLinks`, when there
 * are any), and those the branch has the same but has git write otherwise (`writtenOtherwise`, the same way), and to what its project config then is on disk (`projectConfigRecord`), for the agent's later starts to be
 * checked against, with the files its links lead to. Refused, leaving no worktree, when they can't all be put back, or one
 * put back is no longer as it was written.
 */
export async function addDetachedWorktree(
  repoRoot: string,
  path: string,
  branch: string | { commit: string },
  config?: ConfigFrom,
): Promise<{ commit: string; configPutBack: string[]; behindLinks?: LinkedPutBack[]; writtenOtherwise?: string[]; configRecord?: string }> {
  let commit: string;
  if (typeof branch === 'object') {
    commit = branch.commit;
  } else {
    const found = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
    if (!found.ok) throw new Error(await noBranchWhy(repoRoot, branch));
    commit = found.stdout;
  }
  let configPutBack: string[] = [];
  let behindLinks: LinkedPutBack[] = [];
  let writtenOtherwise: string[] = [];
  let configRecord: string | undefined;
  const putBack: CheckoutStep | undefined =
    config === undefined
      ? undefined
      : {
          tree: config.from,
          run: async (worktree, env) => {
            const { from, folder = '', privateDir } = config;
            const put = await putBackProjectConfig(worktree, from, folder, privateDir, env);
            if ('refused' in put) return put.refused;
            configPutBack = put.paths;
            behindLinks = put.behindLinks;
            writtenOtherwise = put.writtenOtherwise;
            try {
              configRecord = projectConfigRecord(worktree, folder, put.targets);
              // Git shows nothing of these, as they are kept out of it: only the disk tells that one changed since.
              const changed = recordedOtherwise(configRecord, put.wrote);
              if (changed !== undefined) return `${JSON.stringify(changed)}, put back in its project config, was changed meanwhile`;
            } catch (error) {
              return `could not read its project config: ${(error as Error).message}`;
            }
            return undefined;
          },
        };
  await addCheckedWorktree(repoRoot, path, ['--detach', path, commit], undefined, putBack);
  return { commit, configPutBack, ...(behindLinks.length === 0 ? {} : { behindLinks }), ...(writtenOtherwise.length === 0 ? {} : { writtenOtherwise }), ...(configRecord === undefined ? {} : { configRecord }) };
}

/** Two of `paths`, or of the folders they are in, that a case-insensitive disk takes for one, as a refusal names them; undefined when there are none. */
function takenForOne(paths: Iterable<string>): string | undefined {
  const spellings = new Map<string, Set<string>>();
  for (const path of paths) {
    const parts = path.split('/');
    for (let end = 1; end <= parts.length; end++) {
      const prefix = parts.slice(0, end).join('/');
      const key = diskFold(prefix);
      spellings.set(key, (spellings.get(key) ?? new Set()).add(prefix));
    }
  }
  for (const names of spellings.values()) if (names.size > 1) return [...names].map((name) => JSON.stringify(name)).join(' and ');
  return undefined;
}

/**
 * Why trees `trees` (read in `dir`) hold project config, for an agent working in `folder`, that git and the disk can
 * disagree on, else nothing. The config is found by git by its exact spelling, but macOS opens
 * `.CLAUDE/settings.local.json` or `.MCP.json` as `.claude/settings.local.json` or `.mcp.json`. So it refuses, in the
 * root and each folder down to `folder`, a name the disk takes for a `PROJECT_CONFIG_PATHS` one but spelled another way;
 * a part of `folder` spelled another way, or that isn't a folder (through a link, the agent would work elsewhere); and
 * two paths in their config the disk takes for one file or folder (`.claude/Settings.json` beside
 * `.claude/settings.json`, in one tree or across them). Anything git can't answer refuses too.
 */
export async function configSpellingRefusal(dir: string, trees: string[], folder: string, env: Record<string, string> = {}): Promise<string | undefined> {
  const literal = { ...env, GIT_LITERAL_PATHSPECS: '1' };
  const exact = new Set(PROJECT_CONFIG_PATHS);
  const inConfig: string[] = [];
  for (const tree of trees) {
    const parts = folder === '' ? [] : folder.split('/');
    for (let level: string | undefined = ''; level !== undefined; ) {
      const at: string = level === '' ? '' : `${level}/`;
      const listed = await listTree(dir, level === '' ? tree : `${tree}:${level}`, env);
      if ('refused' in listed) return listed.refused;
      const { entries } = listed;
      const misspelled = entries.find(({ name }) => !exact.has(name) && exact.has(diskFold(name)));
      if (misspelled !== undefined) {
        return `${JSON.stringify(at + misspelled.name)} is project config to a case-insensitive disk (as ${at}${diskFold(misspelled.name)}), which git doesn't check by that name`;
      }
      const part = parts.shift();
      if (part === undefined) break;
      const next = entries.find(({ name }) => name === part) ?? entries.find(({ name }) => name === part.normalize('NFC'));
      const other = entries.find((entry) => entry !== next && diskFold(entry.name) === diskFold(part));
      if (other !== undefined) return `${JSON.stringify(at + other.name)} and ${JSON.stringify(at + part)}, its zone's folder, are one path to a case-insensitive disk`;
      if (next !== undefined && next.mode !== FOLDER_MODE) return `${JSON.stringify(at + part)}, in the path of its zone's folder, is not a folder`;
      level = next === undefined ? undefined : at + next.name;
    }
    const config = await runGit(dir, ['ls-tree', '-r', '-z', '--name-only', '--end-of-options', tree, '--', ...projectConfigPaths(folder)], undefined, literal);
    if (!config.ok) return `could not list the project config of ${tree}: ${config.stderr}`;
    inConfig.push(...config.stdout.split('\0').filter((each) => each !== ''));
  }
  const two = takenForOne(inConfig);
  return two === undefined ? undefined : `the project config has ${two}, one path to a case-insensitive disk`;
}

/** Git's modes of what a tree holds that isn't a file. */
const FOLDER_MODE = '040000';
const LINK_MODE = '120000';
const SUBMODULE_MODE = '160000';

/** One thing in a tree: its mode and object, and its name in the folder listed or, from `treeEntryAt`, its path. */
interface TreeEntry {
  mode: string;
  id: string;
  name: string;
}

/** What `tree` (read in `dir`) holds, by its exact names, down through its folders with `deep`, and only at `paths` when given; or why git can't say. */
async function listTree(dir: string, tree: string, env: Record<string, string>, deep = false, paths: string[] = []): Promise<{ refused: string } | { entries: TreeEntry[] }> {
  // No `--`: after `--end-of-options`, git takes it for a path.
  const args = ['ls-tree', ...(deep ? ['-r'] : []), '-z', '--end-of-options', tree, ...paths];
  const listed = await runGit(dir, args, undefined, { ...env, GIT_LITERAL_PATHSPECS: '1' }, { maxBuffer: MAX_GIT_OUTPUT });
  if (!listed.ok) return { refused: `could not list ${tree}: ${listed.stderr}` };
  // Each entry is `<mode> <type> <id>`, a tab, then its name.
  const entries = listed.stdout
    .split('\0')
    .filter((line) => line !== '')
    .map((line) => ({ mode: line.slice(0, line.indexOf(' ')), id: line.slice(0, line.indexOf('\t')).split(' ')[2]!, name: line.slice(line.indexOf('\t') + 1) }));
  return { entries };
}

/**
 * What tree `tree` (read in `dir`) has at `path`, by its exact names: at a shorter path, what the way there ends at
 * instead of a folder, and nothing when a name on it isn't there. Refuses when a folder on the way holds another name
 * the disk takes for the one in `path`: what is there on disk is then not only what git has at `path`.
 */
async function treeEntryAt(dir: string, tree: string, path: string, env: Record<string, string> = {}): Promise<{ refused: string } | { entry?: TreeEntry }> {
  let entry: TreeEntry | undefined;
  for (const part of path.split('/')) {
    if (entry !== undefined && entry.mode !== FOLDER_MODE) return { entry };
    const at: string = entry === undefined ? '' : `${entry.name}/`;
    // By its id, not its name, which git may read another way on macOS.
    const listed = await listTree(dir, entry?.id ?? tree, env);
    if ('refused' in listed) return listed;
    const other = listed.entries.find(({ name }) => name !== part && diskFold(name) === diskFold(part));
    if (other !== undefined) return { refused: `${JSON.stringify(at + other.name)} and ${JSON.stringify(at + part)} are one path to a case-insensitive disk` };
    const next = listed.entries.find(({ name }) => name === part);
    if (next === undefined) return {};
    entry = { ...next, name: at + part };
  }
  return { entry };
}

/** A link in a project config: its path in the repo, its text, and whether that text is all of it, as it is. */
interface ConfigLink {
  path: string;
  text: string;
  exact: boolean;
}

/** The links in the project config of tree `tree` that lead out of it but not out of the repo, or may; or why git can't say. */
async function linksOutOfConfig(dir: string, tree: string, folder: string, env: Record<string, string>): Promise<{ refused: string } | { links: ConfigLink[] }> {
  const literal = { ...env, GIT_LITERAL_PATHSPECS: '1' };
  const configPaths = projectConfigPaths(folder);
  const listed = await runGit(dir, ['ls-tree', '-r', '-l', '-z', '--end-of-options', tree, '--', ...configPaths], undefined, literal);
  if (!listed.ok) return { refused: `could not list the project config of ${tree}: ${listed.stderr}` };
  const links: ConfigLink[] = [];
  for (const line of listed.stdout.split('\0').filter((each) => each.startsWith(`${LINK_MODE} `))) {
    const tab = line.indexOf('\t');
    const path = line.slice(tab + 1);
    const [, , id, size] = line.slice(0, tab).split(/ +/);
    const read = await runGit(dir, ['cat-file', 'blob', id!], undefined, literal);
    if (!read.ok) return { refused: `could not read the link ${JSON.stringify(path)} in the project config: ${read.stderr}` };
    // `runGit` drops the spaces around what git prints, and reads it as UTF-8: a name with either is another name on disk.
    const exact = Buffer.byteLength(read.stdout) === Number(size) && !read.stdout.includes(NOT_UTF8);
    if (!exact || leadsOutOfConfig(path, read.stdout, configPaths)) links.push({ path, text: read.stdout, exact });
  }
  return { links };
}

const linkNamed = ({ path, text }: ConfigLink) => `the project config has ${JSON.stringify(path)}, a link to ${JSON.stringify(text)}`;

/**
 * The files and folders of the repo, outside the project config, that the links in the config of tree `tree` (read in
 * `dir`) lead to, for an agent working in `folder`: with the config, all that decides what the agent runs under, so a
 * base that has the same at each is as `tree` is. Refuses a link whose end git's names don't give for certain: one to
 * or through another link, or to a folder with one in it; `..` after a name; the whole repo, a submodule or nothing; and
 * a path git and the disk can read as two. A link out of the repo is left out: git has nothing of what it leads to.
 * Answers each target once, with the (first) link to it by its path.
 */
export async function configLinkTargets(dir: string, tree: string, folder: string, env: Record<string, string> = {}): Promise<{ refused: string } | { targets: string[]; linkTo: Map<string, string> }> {
  const found = await linksOutOfConfig(dir, tree, folder, env);
  if ('refused' in found) return found;
  const linkTo = new Map<string, string>();
  for (const link of found.links) {
    if (!link.exact) return { refused: `the project config has ${JSON.stringify(link.path)}, a link whose text can't be read exactly` };
    const refused = (why: string) => ({ refused: `${linkNamed(link)}, ${why}` });
    const way = linkSteps(link.path, link.text);
    if (way === undefined) continue;
    if (way.steps.includes('..')) return refused('which goes back up from a folder it names');
    const target = [...way.from, ...way.steps].join('/');
    if (target === '') return refused('which leads to the whole repo');
    // On macOS git joins the accents of a path it is given, so it would compare another one.
    if (target !== target.normalize('NFC')) return refused(`whose path is unclear: ${JSON.stringify(target)} has its accents apart`);
    const met = await treeEntryAt(dir, tree, target, env);
    if ('refused' in met) return refused(`whose path is unclear: ${met.refused}`);
    const { entry } = met;
    if (entry === undefined) return refused('which leads to nothing in the repo');
    const inside = entry.mode === FOLDER_MODE ? await listTree(dir, entry.id, env, true) : { entries: [] };
    if ('refused' in inside) return refused(`which can't be followed: ${inside.refused}`);
    for (const { mode, name } of [entry, ...inside.entries.map((each) => ({ ...each, name: `${target}/${each.name}` }))]) {
      if (mode === LINK_MODE) return refused(`which leads to another link (${JSON.stringify(name)})`);
      if (mode === SUBMODULE_MODE) return refused(`which leads into a submodule (${JSON.stringify(name)})`);
    }
    if (entry.name !== target) return refused('which leads to nothing in the repo');
    if (!linkTo.has(target)) linkTo.set(target, link.path);
  }
  return { targets: [...linkTo.keys()], linkTo };
}

/**
 * The files commit `to` (read in `dir`) has otherwise than tree `from`, at the `targets` of the links in `from`'s project
 * config (`configLinkTargets`) and at the paths `alongside`. Refuses when `to` has a target, or a folder on the way to
 * one, under another name the disk takes for it, or when git can't answer.
 */
export async function linkTargetChanges(
  dir: string,
  from: string,
  to: string,
  targets: string[],
  alongside: string[],
  env: Record<string, string> = {},
): Promise<{ refused: string } | { files: string[] }> {
  for (const target of targets) {
    const met = await treeEntryAt(dir, to, target, env);
    if ('refused' in met) return met;
  }
  const paths = [...alongside, ...targets];
  // Each path as itself, never as pathspec magic (`:(exclude)…`): a link's text can name anything.
  const diff = await runGit(dir, ['diff', '--name-only', '--no-renames', '--ignore-submodules=none', '--end-of-options', from, to, '--', ...paths], undefined, { ...env, GIT_LITERAL_PATHSPECS: '1' });
  if (!diff.ok) return { refused: `could not compare it with ${from}: ${diff.stderr.trim()}` };
  return { files: diff.stdout.split('\n').filter((file) => file !== '') };
}

/** Whether git's config, as read in `dir`, has it write other line endings than a file's own where no attribute says to; so, too, when git can't say. */
async function convertsLineEndings(dir: string): Promise<boolean> {
  const read = await runGit(dir, ['config', '--get-regexp', '^core\\.(autocrlf|eol)$']);
  if (!read.ok) return !saysNoMatch(read);
  // The last of each is the one git uses.
  const values = new Map(read.stdout.split('\n').map((line) => [line.split(' ')[0]!, line.split(' ')[1]?.toLowerCase() ?? 'true']));
  return !['false', 'no', 'off', '0', 'input'].includes(values.get('core.autocrlf') ?? 'false') || !['lf', 'native'].includes(values.get('core.eol') ?? 'native');
}

/**
 * What of each of the `files`' attributes decides the bytes git writes for it, by the `.gitattributes` of commit `commit`;
 * or why git can't say. A file with none isn't in it. Unless `converts` (`convertsLineEndings`), `text` and `eol` count
 * only where they ask for CRLF: `* text=auto`, as many repos have, writes a file as it is.
 */
async function writtenAs(dir: string, commit: string, files: string, converts: boolean, env: Record<string, string>): Promise<{ refused: string } | { as: Map<string, string> }> {
  const args = ['check-attr', `--source=${commit}`, '--all', '-z', '--stdin'];
  const read = await runGit(dir, args, undefined, env, { input: files, maxBuffer: MAX_GIT_OUTPUT });
  if (!read.ok) return { refused: `could not read the git attributes of ${commit} (${read.stderr.split('\n')[0]})` };
  const attributes = new Map<string, Map<string, string>>();
  // Three for each attribute: the file, the attribute, its value.
  const fields = read.stdout.split('\0');
  for (let at = 0; at + 2 < fields.length; at += 3) {
    const [file, name, value] = fields.slice(at, at + 3) as [string, string, string];
    attributes.set(file, (attributes.get(file) ?? new Map<string, string>()).set(name, value));
  }
  const as = new Map<string, string>();
  for (const [file, has] of attributes) {
    const lineEndings = converts || has.get('eol') === 'crlf' ? ['text', 'crlf', 'eol'] : [];
    const deciding = ['ident', 'filter', 'working-tree-encoding', ...lineEndings].filter((name) => has.has(name));
    if (deciding.length > 0) as.set(file, JSON.stringify(deciding.map((name) => [name, has.get(name)])));
  }
  return { as };
}

/** One of the attributes `writtenAs` compares, given as a value a word that `check-attr` also prints for `text`, `-text` or `!text`. */
const UNCLEAR_ATTRIBUTE = /(?:text|eol|crlf|ident|filter|working-tree-encoding)=(?:set|unset|unspecified)(?=[\s\0]|$)/;

/**
 * Those of the `.gitattributes` in `files` of which `check-attr` doesn't tell all: it prints `text=unset` as it does
 * `-text`, though git converts the line endings of the first where the user's git does. Refuses when one can't be read:
 * `check-attr` takes one a partial clone lacks for empty, though the checkout then fetches it.
 */
async function unclearAttributes(dir: string, files: TreeEntry[], env: Record<string, string>): Promise<{ refused: string } | { unclear: string[] }> {
  // Before each one's text, a mark no file can hold.
  const mark = randomBytes(16).toString('hex');
  const read = await runGit(dir, ['cat-file', `--batch=${mark} %(objectname)`], undefined, env, { input: files.map(({ id }) => `${id}\n`).join(''), maxBuffer: MAX_GIT_OUTPUT });
  if (!read.ok) return { refused: `could not read its .gitattributes: ${read.stderr}` };
  const texts = new Map(read.stdout.split(`${mark} `).slice(1).map((text) => [text.split('\n', 1)[0]!, text]));
  const missing = files.find(({ id }) => !texts.has(id));
  if (missing !== undefined) return { refused: `its ${missing.name} isn't downloaded in this partial clone` };
  return { unclear: files.filter(({ id }) => UNCLEAR_ATTRIBUTE.test(texts.get(id)!)).map(({ name }) => name) };
}

/**
 * The `.gitattributes` in the folders above `paths`, and in those below them, at commits `from` and `to`: all of them
 * (`files`), and the paths of those that differ; or why git can't say.
 */
async function attributesChanged(dir: string, from: string, to: string, paths: string[], env: Record<string, string>): Promise<{ refused: string } | { changed: string[]; files: TreeEntry[] }> {
  const above = new Set<string>();
  for (const path of paths) {
    const parts = path.split('/').slice(0, -1);
    for (let end = 0; end <= parts.length; end++) above.add([...parts.slice(0, end), '.gitattributes'].join('/'));
  }
  const [before, after] = await Promise.all([from, to].map((commit) => listTree(dir, commit, env, true, [...above, ...paths])));
  if ('refused' in before!) return before;
  if ('refused' in after!) return after;
  const idIn = (entries: TreeEntry[], path: string) => entries.find(({ name }) => name === path)?.id;
  // As files or links: git finds no attributes in a folder or a submodule of that name.
  const files = [...before!.entries, ...after!.entries].filter(({ mode, name }) => mode !== SUBMODULE_MODE && (name === '.gitattributes' || name.endsWith('/.gitattributes')));
  const names = new Set([...above, ...files.map(({ name }) => name)]);
  return { changed: [...names].filter((path) => idIn(before!.entries, path) !== idIn(after!.entries, path)), files };
}

/**
 * The files at `paths` in commit `from` that git writes otherwise in a checkout of commit `to` (both read in `dir`),
 * though it has the same of them there, and the `.gitattributes` that make it: one in any folder above a file can change
 * its line endings or its encoding, and a hook script with other ones no longer runs. What git makes of them is compared,
 * so a branch can set attributes for other files. With a git too old for that (before 2.40), it is `unsure`: every file
 * below a `.gitattributes` that differs at all. Refuses when git can't say.
 */
export async function filesWrittenOtherwise(
  dir: string,
  from: string,
  to: string,
  paths: string[],
  env: Record<string, string> = {},
): Promise<{ refused: string } | { files: string[]; by: string[]; unsure: boolean }> {
  const same = { files: [], by: [], unsure: false };
  // Given no path, git would list them all.
  if (paths.length === 0) return same;
  const listed = await listTree(dir, from, env, true, paths);
  if ('refused' in listed) return listed;
  const files = listed.entries.filter(({ mode }) => mode !== LINK_MODE && mode !== SUBMODULE_MODE).map(({ name }) => name);
  if (files.length === 0) return same;
  const attributes = await attributesChanged(dir, from, to, paths.filter((path) => files.some((file) => file === path || file.startsWith(`${path}/`))), env);
  if ('refused' in attributes) return attributes;
  const by = attributes.changed;
  if (by.length === 0) return same;
  if (!(await gitIsAtLeast(dir, ATTRIBUTES_AT_COMMIT_GIT))) {
    const under = by.map((path) => path.slice(0, -'.gitattributes'.length));
    return { files: files.filter((file) => under.some((folder) => file.startsWith(folder))), by, unsure: true };
  }
  const told = await unclearAttributes(dir, attributes.files, env);
  if ('refused' in told) return told;
  const unclear = told.unclear.map((path) => path.slice(0, -'.gitattributes'.length));
  const unread = files.find((name) => name.includes(NOT_UTF8));
  if (unread !== undefined) return { refused: `could not read the git attributes of ${JSON.stringify(unread)}, whose name isn't UTF-8` };
  const converts = await convertsLineEndings(dir);
  const input = files.map((name) => `${name}\0`).join('');
  const [before, after] = await Promise.all([from, to].map((commit) => writtenAs(dir, commit, input, converts, env)));
  if ('refused' in before!) return before;
  if ('refused' in after!) return after;
  return { files: files.filter((name) => unclear.some((folder) => name.startsWith(folder)) || before!.as.get(name) !== after!.as.get(name)), by, unsure: false };
}

/** What a tree has under `mode`, in a refusal's words. */
function kindOf(mode: string): string {
  if (mode === FOLDER_MODE) return 'a folder';
  if (mode === LINK_MODE) return 'a link';
  return mode === SUBMODULE_MODE ? 'a submodule' : 'a file';
}

/**
 * The most files put back where the links in a project config lead: they look like ordinary code, and a reviewer sees the
 * repo's of them and not the branch's. Of six public repos whose `.claude/skills` is such a link, the folders it leads to
 * hold 55 to 301 files, and none of the last 128 commits there changed more than 56 (all but two, 15 or fewer): a branch
 * past this one replaces most of a big folder, and hides too much from its reviewer.
 */
export const MOST_BEHIND_LINKS = 200;

/**
 * The files where the links in the project config of commit `from` lead (its `targets`, `configLinkTargets`) that a
 * checkout of commit `to` has otherwise than `from`, or has git write otherwise (`filesWrittenOtherwise`): those to put
 * back there for a reviewer, but for what is project config itself for an agent working in `folder`. Or why they can't be
 * put back: `to` has something else than `from` at a target or on the way to one, such as a link, which a file put back
 * could be written through; a submodule there; two names there, in one of them or across them, that the disk takes for
 * one; a name git's ignore patterns can't hold; too many of them (`MOST_BEHIND_LINKS`); or what git can't answer.
 */
async function filesBehindLinks(
  dir: string,
  from: string,
  to: string,
  folder: string,
  targets: string[],
  env: Record<string, string> = {},
): Promise<{ refused: string } | { files: string[] }> {
  // Given no path, git would list them all.
  if (targets.length === 0) return { files: [] };
  for (const target of targets) {
    const ours = await treeEntryAt(dir, from, target, env);
    if ('refused' in ours) return ours;
    const theirs = await treeEntryAt(dir, to, target, env);
    if ('refused' in theirs) return { refused: `where a link in the project config leads, ${theirs.refused}` };
    // Gone there, it is made again, in folders that are its own.
    if (theirs.entry === undefined) continue;
    const { name, mode } = theirs.entry;
    const kind = kindOf(name === target ? ours.entry!.mode : FOLDER_MODE);
    if (kindOf(mode) !== kind) return { refused: `it makes ${JSON.stringify(name)} ${kindOf(mode)}, where a link in the project config leads to ${kind}` };
  }
  const [ours, theirs] = await Promise.all([from, to].map((tree) => listTree(dir, tree, env, true, targets)));
  if ('refused' in ours!) return ours;
  if ('refused' in theirs!) return theirs;
  const configPaths = projectConfigPaths(folder);
  const isConfig = (path: string) => configPaths.some((each) => path === each || path.startsWith(`${each}/`));
  const [before, after] = [ours!, theirs!].map(({ entries }) => new Map(entries.filter(({ name }) => !isConfig(name)).map((entry) => [entry.name, entry])));
  const names = [...new Set([...before!.keys(), ...after!.keys()])];
  const changed = names.filter((name) => before!.get(name)?.id !== after!.get(name)?.id || before!.get(name)?.mode !== after!.get(name)?.mode);
  const written = await filesWrittenOtherwise(dir, from, to, targets, env);
  if ('refused' in written) return written;
  const files = [...new Set([...changed, ...written.files.filter((file) => !isConfig(file))])].sort();
  if (files.length === 0) return { files };
  const submodule = changed.find((name) => after!.get(name)?.mode === SUBMODULE_MODE);
  if (submodule !== undefined) return { refused: `it has a submodule (${JSON.stringify(submodule)}) where a link in the project config leads, which is never put back` };
  const two = takenForOne(names);
  if (two !== undefined) return { refused: `where a link in the project config leads, ${two} are one path to a case-insensitive disk` };
  const unclear = files.find((file) => /[\n\r]/.test(file) || file.includes(NOT_UTF8));
  if (unclear !== undefined) return { refused: `where a link in the project config leads, it has a file whose name holds a line break or isn't UTF-8 (${JSON.stringify(unclear)})` };
  if (files.length > MOST_BEHIND_LINKS) {
    return { refused: `it has ${files.length} files otherwise than the repo where links in the project config lead, and at most ${MOST_BEHIND_LINKS} are put back, as its reviewer sees the repo's version of them` };
  }
  return { files };
}

/**
 * Whether commit `to` has a root `.gitignore` for the lines that keep files put back out of git; or why it can't have them:
 * it isn't a plain file, or is spelled as only the disk would match it, and they would be written somewhere else; or it is
 * one of `targets`, where a link in the project config leads, which is to be as the repo has it.
 */
async function ignoreFileIn(dir: string, to: string, targets: string[], env: Record<string, string>): Promise<{ refused: string } | { there: boolean }> {
  const isIgnore = (name: string) => diskFold(name) === '.gitignore';
  if (targets.some(isIgnore)) return { refused: 'a link in the project config leads to the .gitignore that would keep what is put back out of git' };
  const root = await listTree(dir, to, env);
  if ('refused' in root) return root;
  const found = root.entries.filter(({ name }) => isIgnore(name));
  const misspelled = found.find(({ name }) => name !== '.gitignore');
  if (misspelled !== undefined) return { refused: `it has ${JSON.stringify(misspelled.name)}, which a case-insensitive disk takes for the .gitignore that would keep what is put back out of git` };
  if (found.some(({ mode }) => !mode.startsWith('100'))) return { refused: 'its .gitignore is not a plain file, so the project config put back could not be kept out of git' };
  return { there: found.length > 0 };
}

/**
 * Why a reviewer's checkout of commit `to` can't be given the project config of commit `from`, whose links lead to
 * `targets`, as far as can be told before there is one: what those lead to can't be put back (`filesBehindLinks`), or `to`
 * lacks a file to put back and its `.gitignore` can't keep that out of git (`ignoreFileIn`). Undefined when it can.
 */
export async function putBackRefusal(dir: string, from: string, to: string, folder: string, targets: string[], env: Record<string, string> = {}): Promise<string | undefined> {
  const behind = await filesBehindLinks(dir, from, to, folder, targets, env);
  if ('refused' in behind) return behind.refused;
  const paths = [...projectConfigPaths(folder), ...targets];
  const [ours, theirs] = await Promise.all([from, to].map((tree) => listTree(dir, tree, env, true, paths)));
  if ('refused' in ours!) return ours.refused;
  if ('refused' in theirs!) return theirs.refused;
  const has = new Set(theirs!.entries.map(({ name }) => name));
  if (ours!.entries.every(({ name }) => has.has(name))) return undefined;
  const ignore = await ignoreFileIn(dir, to, targets, env);
  return 'refused' in ignore ? ignore.refused : undefined;
}

/** Where the link at `path` to `target` goes, read as text: the folder its leading `..`s end at, and the steps from there. Nothing when that is out of the repo. */
function linkSteps(path: string, target: string): { from: string[]; steps: string[] } | undefined {
  if (isAbsolute(target)) return undefined;
  const from = path.split('/').slice(0, -1);
  const steps = target.split('/').filter((step) => step !== '' && step !== '.');
  while (steps[0] === '..') {
    if (from.length === 0) return undefined;
    from.pop();
    steps.shift();
  }
  return { from, steps };
}

/** Whether the link at `path` to `target`, both in the repo, ends in it outside `configPaths`, or may. */
function leadsOutOfConfig(path: string, target: string, configPaths: string[]): boolean {
  const way = linkSteps(path, target);
  if (way === undefined) return false;
  const at = way.from;
  // Each folder on the way could be a link in a branch, unless it is in the config or on the way to the agent's folder.
  const inConfig = (to: string) => configPaths.some((each) => to === each || (to.startsWith(`${each}/`) && !`${to}/`.startsWith(`${each}/worktrees/`)));
  const onTheWay = (to: string) => configPaths.some((each) => each.startsWith(`${to}/`));
  for (const step of way.steps) {
    // `..` after a named step goes up from wherever that one leads.
    if (step === '..') return true;
    at.push(step);
    if (!inConfig(at.join('/')) && !onTheWay(at.join('/'))) return true;
  }
  return !inConfig(at.join('/'));
}

/** A step `addCheckedWorktree` runs once a worktree's files are checked out, with the checkout's pins: why it refuses, or nothing. */
interface CheckoutStep {
  /** A tree it reads files from, whose attributes are checked as the checkout's are. */
  tree: string;
  run(worktree: string, env: Record<string, string>): Promise<string | undefined>;
}

/** The text of the file at `path`. Throws for a link, which is not followed, and for anything else that is no file. */
function readPlainFile(path: string): string {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(file).isFile()) throw new Error(`${path} is not a file`);
    return readFileSync(file, 'utf8');
  } finally {
    closeSync(file);
  }
}

/**
 * Deletes the files `gone` in `worktree`, and writes what commit `from` has at `paths` there, over what is in its place,
 * with the bytes a checkout of `from` gives it, and the root `.gitignore` with the text `ignore`, if any: by its own `.gitattributes`, never the ones in `worktree`. Git checks it out into an empty folder in `privateDir`
 * while the index of `worktree`, freshly checked out, holds `from`, the only place it then finds attributes. Where it is
 * told to read them from a commit instead (`attr.tree`, `GIT_ATTR_SOURCE`), it is told `from`. Never in the
 * temporary folder: every sandboxed agent can write there, so one could swap a file, or put a link in the way, before it
 * is copied. All in the worktree is done through no link either (`filesToBring`), whatever is put in a folder's place there
 * meanwhile. Answers what it wrote, each path with what is there now (`configContentAt`), or why it couldn't: the index
 * is HEAD's again only when it could.
 */
async function writeAsIn(worktree: string, from: string, { paths, gone, ignore }: { paths: string[]; gone: string[]; ignore?: string }, privateDir: string, env: Record<string, string>): Promise<{ failed: string } | { wrote: Map<string, string> }> {
  const id = folderIdAt(worktree);
  if (id === undefined) return { failed: `${worktree} is not a folder` };
  const listed = await listTree(worktree, from, env, true, paths);
  if ('refused' in listed) return { failed: listed.refused };
  const files = listed.entries.map(({ name }) => name);
  let lists: string | undefined;
  try {
    mkdirSync(privateDir, { recursive: true, mode: 0o700 });
    lists = mkdtempSync(join(privateDir, PRIVATE_CHECKOUT_PREFIX));
    const made = join(lists, 'made');
    mkdirSync(made);
    if (files.length > 0) {
      // Merged in, not read anew: git keeps what it knows of each file that is the same, so the next status needn't read them all.
      const hold = (commit: string) => runGit(worktree, ['read-tree', '-m', '-i', commit], undefined, env);
      const read = await hold(from);
      if (!read.ok) return { failed: read.stderr };
      const checkedOut = await runGit(worktree, [filesAt(made), 'checkout-index', '-z', '--stdin'], undefined, { ...env, GIT_ATTR_SOURCE: from }, { input: files.map((file) => `${file}\0`).join('') });
      if (!checkedOut.ok) return { failed: checkedOut.stderr };
      const back = await hold('HEAD');
      if (!back.ok) return { failed: back.stderr };
    }
    if (ignore !== undefined) writeFileSync(join(made, '.gitignore'), ignore, { flag: 'wx' });
    const bring = filesToBring(worktree, id, { made, gone, lists });
    await bring.look();
    const left = await bring.put();
    if (left !== '') return { failed: left };
    return { wrote: new Map(files.map((file) => [file, configContentAt(made, file)])) };
  } catch (error) {
    return { failed: (error as Error).message };
  } finally {
    if (lists !== undefined) rmSync(lists, { recursive: true, force: true });
  }
}

/** What the folders `writeAsIn` checks files out in are called, before a part of their own. */
const PRIVATE_CHECKOUT_PREFIX = 'files-';

/**
 * Deletes what a daemon killed as it put a reviewer's project config back left in `privateDir`, where `writeAsIn` checks it
 * out: copies of the repo's config. Only while no daemon but this one uses the folder, and before it starts an agent. One
 * that can't be deleted is logged and left.
 */
export function clearPrivateCheckouts(privateDir: string, log: (message: string) => void): void {
  try {
    if (lstatSync(privateDir, { throwIfNoEntry: false })?.isDirectory() !== true) return;
    for (const name of readdirSync(privateDir)) {
      if (name.startsWith(PRIVATE_CHECKOUT_PREFIX)) rmSync(join(privateDir, name), { recursive: true, force: true });
    }
  } catch (error) {
    log(`could not clear ${privateDir}: ${(error as Error).message}`);
  }
}

/** The first line of a root `.gitignore` written to keep the project config put back out of `git status`. */
const PUT_BACK_IGNORE_HEADER = "# The repo HEAD's project config, put back in this checkout: not the branch's.";

/** Files put back where a link in the project config leads: that link and what it leads to, all by their paths in the repo. */
export interface LinkedPutBack {
  link: string;
  target: string;
  files: string[];
}

/**
 * Puts `from`'s project config, for an agent working in `folder` (`projectConfigPaths`), into the freshly checked-out
 * `worktree`, whose files are otherwise its HEAD's: each file the two differ on, or that HEAD's `.gitattributes` have git
 * write otherwise (`filesWrittenOtherwise`), is written as a checkout of `from` has it, or deleted where `from` has none.
 * Nothing of it is staged, and the checkout stays clean, so no commit made there carries it and removing the worktree
 * finds nothing unsaved: a file its HEAD has is marked skip-worktree; one only `from` has is ignored, by a line in a
 * root `.gitignore` (the one its HEAD has, marked skip-worktree too, else a new one that ignores itself). Refuses a
 * submodule in either's config, a path git's ignore patterns can't hold, config the disk reads by a name git doesn't
 * check (`configSpellingRefusal`), and anything git can't answer. What the links in `from`'s config lead to is put back
 * as the config itself is: it refuses a link it can't follow (`configLinkTargets`), and files there that can't be put back,
 * or are too many (`filesBehindLinks`). Answers the paths put back, those of them behind a link, those
 * HEAD has the same but has git write otherwise, where the links lead, and what is now to be at each path put back, with nothing for one deleted.
 */
async function putBackProjectConfig(
  worktree: string,
  from: string,
  folder: string,
  privateDir: string,
  env: Record<string, string>,
): Promise<{ refused: string } | { paths: string[]; behindLinks: LinkedPutBack[]; writtenOtherwise: string[]; targets: string[]; wrote: Map<string, string | undefined> }> {
  if (!/^[0-9a-f]{40,64}$/.test(from)) return { refused: `${from} is not a commit id` };
  // Every path below reaches git as itself, never as pathspec magic (`:(exclude)…`).
  const literal = { ...env, GIT_LITERAL_PATHSPECS: '1' };
  const git = (args: string[]) => runGit(worktree, args, undefined, literal);
  const misspelled = await configSpellingRefusal(worktree, [from, 'HEAD'], folder, env);
  if (misspelled !== undefined) return { refused: misspelled };
  const linked = await configLinkTargets(worktree, from, folder, env);
  if ('refused' in linked) return linked;
  const { targets, linkTo } = linked;
  const behind = await filesBehindLinks(worktree, from, 'HEAD', folder, targets, env);
  if ('refused' in behind) return behind;
  const configPaths = [...projectConfigPaths(folder), ...targets];
  const diff = await git(['diff', '--raw', '-z', '--no-renames', '--ignore-submodules=none', '--end-of-options', from, 'HEAD', '--', ...configPaths]);
  if (!diff.ok) return { refused: `could not compare its project config with ${from}: ${diff.stderr}` };
  // Each record is `:<old mode> <new mode> <old id> <new id> <status>`, then its path.
  const fields = diff.stdout.split('\0');
  const entries: { inFrom: boolean; inHead: boolean; submodule: boolean; path: string }[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [fromMode, headMode] = fields[i]!.slice(1).split(' ');
    entries.push({ inFrom: fromMode !== '000000', inHead: headMode !== '000000', submodule: fromMode === '160000' || headMode === '160000', path: fields[i + 1]! });
  }
  if (entries.some((entry) => entry.submodule)) return { refused: 'its project config holds a submodule, which is never put back' };
  if (entries.some((entry) => /[\n\r]/.test(entry.path))) return { refused: 'its project config has a file whose name holds a line break' };
  const differing = entries.map((entry) => entry.path);
  // The same in both, but written otherwise here, by the attributes HEAD has: a hook script given CRLF endings doesn't run.
  const otherwise = await filesWrittenOtherwise(worktree, from, 'HEAD', configPaths, env);
  if ('refused' in otherwise) return otherwise;
  // One a sparse checkout leaves out isn't on disk at all.
  const rewritten = otherwise.files.filter(
    (file) => !differing.some((path) => file === path || file.startsWith(`${path}/`)) && lstatSync(join(worktree, file), { throwIfNoEntry: false }) !== undefined,
  );
  const paths = [...differing, ...rewritten].sort();
  if (paths.length === 0) return { paths, behindLinks: [], writtenOtherwise: [], targets, wrote: new Map() };
  // Where one side has a folder and the other a file or a link, git takes that path with all under it, and no path under it.
  const tops = paths.filter((path) => !paths.some((above) => path.startsWith(`${above}/`)));
  const gone = entries.filter((entry) => !entry.inFrom).map((entry) => entry.path);
  const hidden = [...entries.filter((entry) => entry.inHead).map((entry) => entry.path), ...rewritten];
  const untracked = entries.filter((entry) => !entry.inHead).map((entry) => entry.path);
  let ignore: string | undefined;
  if (untracked.length > 0) {
    const ignoreFile = await ignoreFileIn(worktree, 'HEAD', targets, env);
    if ('refused' in ignoreFile) return ignoreFile;
    // Anchored to the root, with every character a pattern could read as more than itself escaped.
    const lines = untracked.map((path) => `/${path.replace(/[^A-Za-z0-9/._-]/gu, (char) => `\\${char}`)}`);
    if (!ignoreFile.there) {
      ignore = [PUT_BACK_IGNORE_HEADER, '/.gitignore', ...lines, ''].join('\n');
    } else {
      const kept = readPlainFile(join(worktree, '.gitignore'));
      ignore = `${kept}${kept === '' || kept.endsWith('\n') ? '' : '\n'}${[PUT_BACK_IGNORE_HEADER, ...lines, ''].join('\n')}`;
      hidden.push('.gitignore');
    }
  }
  const written = await writeAsIn(worktree, from, { paths: tops, gone, ignore }, privateDir, env);
  if ('failed' in written) return { refused: `could not put back its project config: ${written.failed}` };
  if (hidden.length > 0) {
    const marked = await git(['update-index', '--skip-worktree', '--', ...hidden]);
    if (!marked.ok) return { refused: `could not keep its project config out of git: ${marked.stderr}` };
  }
  const status = await runGit(worktree, ['status', '--porcelain', '-z', '--untracked-files=all', STOP_AT_REPOS, '--', ...configPaths, '.gitignore'], undefined, literal, {
    repoFiltersOff: true,
  });
  if (!status.ok || status.stdout !== '') {
    return { refused: `its project config, put back, still shows in git: ${status.ok ? status.stdout.split('\0').filter(Boolean).join(', ') : status.stderr}` };
  }
  const hiddenBehind = new Set(behind.files);
  const behindLinks = targets
    .map((target) => ({ link: linkTo.get(target)!, target, files: paths.filter((path) => hiddenBehind.has(path) && (path === target || path.startsWith(`${target}/`))) }))
    .filter(({ files }) => files.length > 0);
  return { paths, behindLinks, writtenOtherwise: rewritten, targets, wrote: new Map([...paths.map((path) => [path, undefined] as const), ...written.wrote]) };
}

/** `path`, or the first of `path-2`, `path-3`… that nothing is at yet. */
export function freeWorktreePath(path: string): string {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? path : `${path}-${n}`;
    if (!existsSync(candidate)) return candidate;
  }
}

/** Whether `repoRoot` is a linked worktree of a repo (`git worktree add`), not its main checkout. */
export async function isLinkedWorktree(repoRoot: string): Promise<boolean> {
  const dirs = await runGit(repoRoot, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']);
  if (!dirs.ok) throw new Error(`git can't read ${repoRoot} as a repo: ${dirs.stderr}`);
  const [own, common] = dirs.stdout.split('\n');
  return own !== common;
}

/** The branch the repo's main checkout is on: a reviewer's branch when it is given none. Throws on a detached HEAD. */
export async function checkedOutBranch(repoRoot: string): Promise<string> {
  const head = await runGit(repoRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (!head.ok || head.stdout === '') throw new Error(`${basename(repoRoot)} is on a detached HEAD: pick the branch to review`);
  return head.stdout;
}

/**
 * The repo's default branch: what `origin/HEAD` points at. Without it, `main` or `master` when exactly one exists and the
 * repo has no remote branches (a local-only repo): with remote branches, a stale local `main` could be the wrong guess.
 * Otherwise null. Only reads.
 */
export async function defaultBranchOf(repoRoot: string): Promise<string | null> {
  const remote = await runGit(repoRoot, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (remote.ok && remote.stdout.startsWith('origin/')) return remote.stdout.slice('origin/'.length);
  const remotes = await runGit(repoRoot, ['for-each-ref', '--count=1', '--format=%(refname)', 'refs/remotes']);
  if (!remotes.ok || remotes.stdout !== '') return null;
  const found: string[] = [];
  for (const name of ['main', 'master']) {
    if ((await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).ok) found.push(name);
  }
  return found.length === 1 ? found[0]! : null;
}

const repoInsideHas = ({ path, why }: UnsavedRepo) => `the repo inside its worktree at ${path} ${why}`;

/**
 * How many commits `ref` has that none of `others` (`rev-list` options that name refs) has: none for a ref that isn't
 * there, as a branch already gone or a HEAD with no commit yet. Throws, saying it could not check `what`, when git can't count them.
 */
async function commitsOnlyOn(dir: string, ref: string, others: string[], what: string, timeoutMs: number): Promise<number> {
  const counted = await runGit(dir, ['rev-list', '--count', ref, '--not', ...others], timeoutMs);
  if (counted.ok) return Number(counted.stdout);
  if (saysNoMatch(await runGit(dir, ['rev-parse', '--verify', '--quiet', ref], timeoutMs))) return 0;
  throw new Error(`could not check ${what}: ${gitSaid(counted, timeoutMs)}`);
}

/**
 * Why removing the worktree and branch would lose work, or undefined if it wouldn't: uncommitted changes (untracked
 * files included) in the worktree or in a repo inside it (or one there that can't be read), commits on its HEAD that no
 * branch has (a detached HEAD after a rebase, bisect or checkout of a commit), or commits on the branch that no other
 * branch or remote-tracking branch has; or another worktree of the repo inside its folder, whatever that one holds. Throws when git can't say, or takes longer than `timeoutMs` over one of its reads. With `ignoreBoardFiles`, changes under `.agent-board/` (the board's own files: a handover, a review) lose nothing.
 */
export async function unsavedWork(repoRoot: string, worktree: string, branch: string, options: { ignoreBoardFiles?: boolean; timeoutMs?: number } = {}): Promise<string | undefined> {
  const { timeoutMs = UNSAVED_TIMEOUT_MS } = options;
  if (existsSync(worktree)) {
    const inner = await insideWhy(repoRoot, worktree);
    if (inner !== undefined) return inner;
    // Untracked files one by one only to tell the board's own apart: else a whole untracked folder is one line, as before.
    const status = await runGit(worktree, ['status', '--porcelain', STOP_AT_REPOS, ...(options.ignoreBoardFiles === true ? ['--untracked-files=all'] : [])], timeoutMs, {}, {
      repoFiltersOff: true,
    });
    const [inside] = await unsavedReposInside(worktree, timeoutMs).catch((error: Error) => {
      throw new Error(`could not check ${worktree} for changes: ${error.message}`);
    });
    // A repo inside it that git can't read fails the status too: then that is what to say.
    if (!status.ok && inside !== undefined) return repoInsideHas(inside);
    if (!status.ok) throw new Error(`could not check ${worktree} for changes: ${gitSaid(status, timeoutMs)}`);
    const changes = status.stdout.split('\n').filter(Boolean);
    // Each line is a status code and a path (`?? .agent-board/review.md`), however its leading space was trimmed.
    const boardFile = (line: string) => /^"?\.agent-board\//.test(line.replace(/^\s*\S{1,2}\s+/, ''));
    const kept = options.ignoreBoardFiles === true ? changes.filter((line) => !boardFile(line)) : changes;
    if (kept.length > 0) return `its worktree has ${plural(kept.length, 'uncommitted file')}`;
    if (inside !== undefined) return repoInsideHas(inside);
    const count = await commitsOnlyOn(worktree, 'HEAD', ['--branches', '--remotes'], `${worktree} for commits no branch has`, timeoutMs);
    if (count > 0) return `its worktree's HEAD has ${plural(count, 'commit')} that no branch has`;
  }
  // `--exclude` patterns for `--branches` leave out the `refs/heads/` prefix. Branch names here are glob-free slugs.
  const count = await commitsOnlyOn(repoRoot, `refs/heads/${branch}`, [`--exclude=${branch}`, '--branches', '--remotes'], `the branch ${branch} for commits no other branch has`, timeoutMs);
  return count > 0 ? `its branch ${branch} has ${plural(count, 'commit')} no other branch has` : undefined;
}

/** Whether `path` is the folder of a worktree git lists for the repo; throws if git can't say. */
export async function isRegistered(repoRoot: string, path: string): Promise<boolean> {
  const listed = await runGit(repoRoot, ['worktree', 'list', '--porcelain']);
  if (!listed.ok) throw new Error(`could not list the worktrees of ${repoRoot}: ${listed.stderr}`);
  // `realpath`: git lists the resolved path, and a temp or home folder may be a symlink.
  const target = existsSync(path) ? realpathSync(path) : path;
  return listed.stdout.split('\n').some((line) => line.startsWith('worktree ') && line.slice('worktree '.length) === target);
}

/** Whether `worktree` lies below the `<repo name>-<hash>` folder that `agentWorktreePath` puts a repo's worktrees in. */
export function isAgentWorktreePath(repoRoot: string, worktree: string): boolean {
  const hash = createHash('sha256').update(repoRoot).digest('hex').slice(0, 8);
  const folder = `${basename(repoRoot)}-${hash}`;
  const parts = resolve(worktree).split(sep);
  // A branch name can hold `/`, so the folder is any ancestor, never the path itself.
  return parts.slice(0, -1).includes(folder);
}

/**
 * The worktree's path in two: `from`, the folder above that of the repo's worktrees, and `names`, the folders from there
 * down to the worktree. Agents can write in those; a link above them is the user's own. For a worktree somewhere else,
 * its own name alone.
 */
function wayTo(repoRoot: string, worktree: string): { from: string; names: string[] } {
  const names: string[] = [];
  for (let path = resolve(worktree); ; path = dirname(path)) {
    names.unshift(basename(path));
    // The folder of the repo's worktrees is named after the repo's path, maybe not the one given here.
    if (![repoRoot, realPath(repoRoot)].some((repo) => isAgentWorktreePath(repo, path))) return { from: dirname(path), names };
  }
}

/** Throws when the worktree's path is a link, or goes through one agents can make (`wayTo`): it would lead to another worktree. */
function checkNoLink(repoRoot: string, worktree: string): void {
  const { from, names } = wayTo(repoRoot, worktree);
  let path = from;
  for (const name of names) {
    path = join(path, name);
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${path} is a link, so what it leads to is left as it is`);
  }
}

/**
 * Deletes the worktree's folder, if it is still the one that had the id `id` as it was checked, through no link, on the way
 * to it or in it (`folder-delete.ts`). Nothing at all may be there any more.
 */
async function deleteWorktreeFolder(repoRoot: string, worktree: string, id: string | undefined): Promise<void> {
  if (lstatSync(worktree, { throwIfNoEntry: false }) === undefined) return;
  if (id === undefined) throw new Error(`${worktree} was not a folder as it was checked, so it is left as it is`);
  const { from, names } = wayTo(repoRoot, worktree);
  await deleteFolder(from, names, id);
}

/** Where an agent's worktree is moved to be deleted: beside the repo's others, under a name no branch can have. */
export const removalPath = (worktreesDir: string, repoRoot: string, sessionId: string): string => agentWorktreePath(worktreesDir, repoRoot, join('.removing', sessionId));

/** Moves the worktree, which stays one of the repo's. One rename: it is at the one path or the other, whole. */
export async function moveWorktree(repoRoot: string, worktree: string, to: string): Promise<void> {
  // Git would move it into a folder that is there.
  if (existsSync(to)) throw new Error(`could not move the worktree ${worktree}: ${to} is there already`);
  const entries = await worktreeEntries(repoRoot, worktree).catch((error: Error) => {
    throw new Error(`could not move the worktree ${worktree}: ${error.message}`);
  });
  // Git would follow a link in place of the entry's own `gitdir` file as it notes the new path.
  if (entries.length === 0) throw new Error(`could not move the worktree ${worktree}: the repo has no record of it, or one that is a link`);
  await mkdir(dirname(to), { recursive: true });
  const moved = await runGit(repoRoot, ['worktree', 'move', worktree, to]);
  if (!moved.ok) throw new Error(`could not move the worktree ${worktree}: ${moved.stderr}`);
}

/**
 * Throws unless `path` (a `removalPath`) lies where it says: every folder down to it from `worktreesDir` a real one. A link
 * planted at `.removing` would have a worktree moved, or a folder deleted, somewhere else.
 */
export function checkRemovalPath(worktreesDir: string, path: string): void {
  const folder = dirname(path);
  const below = relative(worktreesDir, folder);
  if (below.split(sep)[0] === '..' || realpathSync(folder) !== join(realpathSync(worktreesDir), below)) throw new Error(`${folder} leads out of the worktrees folder`);
}

/** Which other of the repo's worktrees is inside the folder of this one, and how to remove it, if any is. */
async function insideWhy(repoRoot: string, worktree: string, timeoutMs?: number): Promise<string | undefined> {
  const [inner] = await worktreesInside(repoRoot, worktree, timeoutMs);
  if (inner === undefined) return undefined;
  const git = (command: string) => `\`git -C ${shellQuote(repoRoot)} worktree ${command} ${shellQuote(inner.path)}\``;
  return `the worktree ${inner.path} is inside it, and would go too. Save what you need from that one, then remove it first: ${inner.locked ? `it is locked, so ${git('unlock')}, then ` : ''}${git('remove')}`;
}

/** Throws when another of the repo's worktrees is inside the folder of this one: it would go with it, whatever is in it. */
export async function checkNoneInside(repoRoot: string, worktree: string, timeoutMs?: number): Promise<void> {
  const why = await insideWhy(repoRoot, worktree, timeoutMs);
  if (why !== undefined) throw new WorktreeRefused(why);
}

/** Moves the worktree to `to`, its `removalPath`, unless another is inside it: moved, that one could not be told from its files. */
export async function moveAside(worktreesDir: string, repoRoot: string, worktree: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  checkRemovalPath(worktreesDir, to);
  await checkNoneInside(repoRoot, worktree);
  await moveWorktree(repoRoot, worktree, to);
}

/** Has git know the worktree at `worktree`: one stopped between moving a folder and noting it would call it gone, and prune it. */
export async function repairWorktree(repoRoot: string, worktree: string): Promise<void> {
  await checkEntryLinks(repoRoot).catch((error: Error) => {
    throw new Error(`could not repair the worktree ${worktree}: ${error.message}`);
  });
  const repaired = await runGit(repoRoot, ['worktree', 'repair', worktree]);
  if (!repaired.ok) throw new Error(`could not repair the worktree ${worktree}: ${repaired.stderr}`);
}

/** A worktree may not be removed, and nothing in it has been touched. */
export class WorktreeRefused extends Error {}

/**
 * Throws, with why, unless what a removal cut short left at `left` can go. A worktree is checked before any of it
 * is deleted, and its `.git` goes last: one with a `.git` and more than missing files has something new in it. Each of
 * git's reads of it may take `timeoutMs`.
 */
export async function checkLeftover(worktreesDir: string, repoRoot: string, left: string, timeoutMs = UNSAVED_TIMEOUT_MS): Promise<void> {
  checkRemovalPath(worktreesDir, left);
  if (!isAgentWorktreePath(repoRoot, left)) throw new Error(`${left} is not in this repo's worktrees folder`);
  if (!existsSync(join(left, '.git')) || !(await isRegistered(repoRoot, left))) return;
  const checkNoRepo = async () => {
    if (await hasRepoInside(left, timeoutMs)) throw new Error('it has another repo inside it');
  };
  await checkNoRepo();
  // Back first: without the ignore files that went, the installed packages still there would count as new.
  const deleted = await runGit(left, [filesAt(left), 'ls-files', '--deleted', '-z'], timeoutMs, {}, { maxBuffer: MAX_GIT_OUTPUT });
  if (!deleted.ok) throw new Error(`git could not read it: ${gitSaid(deleted, timeoutMs)}`);
  const ignoreFiles = deleted.stdout.split('\0').filter((path) => basename(path) === '.gitignore');
  if (ignoreFiles.length > 0) {
    const restored = await runGit(left, [filesAt(left), 'checkout-index', '--', ...ignoreFiles], timeoutMs, {}, { repoFiltersOff: true });
    if (!restored.ok) throw new Error(`git could not read it: ${gitSaid(restored, timeoutMs)}`);
  }
  const status = await runGit(left, [filesAt(left), 'status', '--porcelain', '--untracked-files=normal', '--no-renames', STOP_AT_REPOS], timeoutMs, {}, { repoFiltersOff: true, maxBuffer: MAX_GIT_OUTPUT });
  if (!status.ok) throw new Error(`git could not read it: ${gitSaid(status, timeoutMs)}`);
  // Again: that status goes into no repo put there meanwhile, so it doesn't say what is uncommitted in one.
  await checkNoRepo();
  // Trimmed, so the first line may have lost its space.
  if (status.stdout.split('\n').some((line) => line !== '' && !/^ ?D /.test(line))) throw new Error('it has uncommitted files');
}

/** `error`, from a worktree's removal, or one that names the folder to make writable when that is what stopped it. */
export function sayingWhatToDo(error: Error): Error {
  const { code, syscall, path } = (error.cause ?? error) as NodeJS.ErrnoException;
  if (path === undefined || (code !== 'EACCES' && code !== 'EPERM')) return error;
  // What can't be deleted is held by the folder it is in; one that can't be listed, by its own permissions.
  const folder = syscall === 'unlink' || syscall === 'rmdir' ? dirname(path) : path;
  return new Error(`${folder} can't be deleted: its permissions don't allow it. Make it writable, then try again`, { cause: error });
}

/** Deletes what a removal cut short left at `left`, unless `checkLeftover` throws. */
export async function removeLeftover(worktreesDir: string, repoRoot: string, left: string): Promise<void> {
  // Which folder it is as it is checked, so that no other is deleted in its place.
  const id = folderIdAt(left);
  await checkLeftover(worktreesDir, repoRoot, left);
  const entries = await worktreeEntries(repoRoot, left);
  await checkNoneInside(repoRoot, left);
  // Again, as git's reads took a while.
  checkRemovalPath(worktreesDir, left);
  checkNoLink(repoRoot, left);
  try {
    await deleteWorktreeFolder(repoRoot, left, id);
  } catch (error) {
    throw sayingWhatToDo(error as Error);
  }
  await deleteWorktreeEntries(entries);
}

/** Waits between the attempts to delete a worktree's folder: a process may still write to it. */
const REMOVE_RETRY_DELAYS_MS = [50, 100, 200, 400, 800];

/**
 * Why the worktree, which `entries` are the repo's of, may not be removed; undefined when it may. It asks what `git
 * worktree remove` does: that it isn't locked and its `.git` names the repo's entry for it, and, with `force` false,
 * that it holds no other repo, and no tracked file has changed or untracked one is there. The filters the repo's config
 * names are off for that look, each read of which may take `timeoutMs`.
 */
async function whyNotRemoved(repoRoot: string, worktree: string, entries: readonly WorktreeEntry[], force: boolean, timeoutMs: number): Promise<string | undefined> {
  if (entries.some((entry) => entry.locked)) return 'it is locked (git worktree unlock lets it go)';
  // A forced removal that failed part way can have deleted the `.git` already, and must be able to finish.
  if (force && isAgentWorktreePath(repoRoot, worktree) && lstatSync(join(worktree, '.git'), { throwIfNoEntry: false }) === undefined) return undefined;
  const entry = entryNamedBy(worktree, entries);
  if (entry === undefined) return "its .git doesn't name this repo's record of it";
  if (force) return undefined;
  const status = await withRepoFiltersOff(worktree, async (env, commonDir) => {
    // Its `.git` may have come to name another repo since.
    if (!samePlace(commonDir, dirname(dirname(entry.path)))) return { error: `it belongs to another repo, ${commonDir}` };
    // Nor may the user's config hide an untracked file.
    return runGit(worktree, ['-c', 'status.showUntrackedFiles=normal', 'status', '--porcelain', STOP_AT_REPOS], timeoutMs, env, { maxBuffer: MAX_GIT_OUTPUT });
  }, undefined, timeoutMs);
  if ('error' in status) return status.error;
  if (!status.ok) return `git could not read it: ${gitSaid(status, timeoutMs)}`;
  if (status.stdout !== '') return 'it has modified or untracked files';
  // A repo it had inside once is kept in the entry, with any commits only that has.
  const modules = join(entry.path, 'modules');
  const hasRepos = (await hasRepoInside(worktree, timeoutMs)) || (existsSync(modules) && readdirSync(modules).length > 0);
  return hasRepos ? 'it has another repo inside it' : undefined;
}

/**
 * Removes the worktree, changes and all, then deletes its branch unless `keepBranch`. Either may already be gone. The
 * board deletes both the folder and the repo's entry for it, not `git worktree remove`, which would follow a link an
 * agent put in the shared `.git` and delete what it leads to (`worktree-entries.ts`). Entries of other worktrees stay,
 * even one whose folder is gone. Nor is a link in the worktree followed, put there as it is deleted or before.
 *
 * Throws `WorktreeRefused`, having deleted nothing, for one `whyNotRemoved` keeps, and for a folder the repo has no entry
 * for, unless it is forced and below this repo's worktrees folder; forced or not, for one with another of the repo's
 * worktrees inside its folder. When a process writes into the folder meanwhile,
 * deleting it fails: forced, it is tried again after each of `retryDelaysMs`; unforced, what is left stays, as nobody has
 * said it may go, and so does the entry.
 *
 * Each git command of it may take `timeoutMs`, then fails the removal: git waits for ever on a pipe an agent put in place
 * of the repo's config.
 *
 * A branch that can't go only because that config is a link, which its user may have made on purpose, is kept, and
 * `onBranchKept` told why; without it, that is thrown too.
 */
export async function removeWorktree(
  repoRoot: string,
  worktree: string,
  branch: string,
  keepBranch = false,
  {
    retryDelaysMs = REMOVE_RETRY_DELAYS_MS,
    onFolderRetry,
    onBranchKept,
    force = true,
    timeoutMs = UNSAVED_TIMEOUT_MS,
  }: { retryDelaysMs?: readonly number[]; onFolderRetry?: (error: Error) => void; onBranchKept?: (why: string) => void; force?: boolean; timeoutMs?: number } = {},
): Promise<void> {
  // The repo's own checkout is never a worktree to remove: nothing here may touch it.
  if (resolve(worktree) === resolve(repoRoot)) throw new Error(`${worktree} is the repo's own checkout, not a worktree: it is left as it is`);
  const failed = `could not remove the worktree ${worktree}`;
  const refuse = (error: Error): never => {
    throw new WorktreeRefused(`${failed}: ${error.message}`);
  };
  try {
    checkNoLink(repoRoot, worktree);
  } catch (error) {
    refuse(error as Error);
  }
  // Which folder it is as it is checked, so that no other is deleted in its place.
  const id = folderIdAt(worktree);
  const entries = await worktreeEntries(repoRoot, worktree, timeoutMs).catch(refuse);
  if (existsSync(worktree)) {
    if (entries.length === 0 && !(force && isAgentWorktreePath(repoRoot, worktree))) {
      throw new WorktreeRefused(`${failed}: the repo has no record of it${force ? ", and it is not in this repo's worktrees folder" : ''}`);
    }
    const why = entries.length === 0 ? undefined : await whyNotRemoved(repoRoot, worktree, entries, force, timeoutMs).catch(refuse);
    if (why !== undefined) throw new WorktreeRefused(`${failed}: ${why}`);
    await checkNoneInside(repoRoot, worktree, timeoutMs).catch(refuse);
    for (let attempt = 0; ; attempt++) {
      try {
        // Again, as git's reads and the waits took a while.
        checkNoLink(repoRoot, worktree);
        await deleteWorktreeFolder(repoRoot, worktree, id);
        break;
      } catch (error) {
        const delay = force ? retryDelaysMs[attempt] : undefined;
        if (delay === undefined) throw new Error(`${failed}: ${(error as Error).message}`, { cause: error });
        onFolderRetry?.(error as Error);
        await sleep(delay);
      }
    }
  }
  // Also for a folder deleted by hand, so its branch is free to delete.
  await deleteWorktreeEntries(entries).catch((error: Error) => {
    throw new Error(`could not delete the repo's record of the worktree ${worktree}: ${error.message}`, { cause: error });
  });
  if (!keepBranch) await deleteBranch(repoRoot, branch, timeoutMs, onBranchKept);
}

/**
 * Deletes the repo's branch `branch`, if it has it, unless git would delete the branch's file or its log's, or write the
 * repo's config (it takes out what that says of the branch), through a link: of that last, `onKept` is told, if given.
 */
async function deleteBranch(repoRoot: string, branch: string, timeoutMs: number, onKept?: (why: string) => void): Promise<void> {
  const ref = `refs/heads/${branch}`;
  const exists = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', ref], timeoutMs);
  if (exists.exitCode === null) throw new Error(`could not delete the branch ${branch}: ${gitSaid(exists, timeoutMs)}`);
  if (!exists.ok) return;
  const refuse = (error: Error): never => {
    throw new Error(`could not delete the branch ${branch}: ${error.message}`);
  };
  await checkRefLinks(repoRoot, [ref], { timeoutMs }).catch(refuse);
  const config = await checkRefLinks(repoRoot, [], { config: true, timeoutMs }).then(() => undefined, (error: Error) => error);
  if (config !== undefined) return onKept === undefined ? refuse(config) : onKept(config.message);
  const deleted = await runGit(repoRoot, ['branch', '--quiet', '-D', '--end-of-options', branch], timeoutMs);
  if (!deleted.ok) throw new Error(`could not delete the branch ${branch}: ${gitSaid(deleted, timeoutMs)}`);
}

/**
 * Has `branch` follow the one of its name at origin, for the `git push` of whoever works in the worktree. Resolves to why
 * it couldn't: git writes that in the repo's config, and writes nothing through a link there.
 */
export async function setUpstream(worktree: string, branch: string): Promise<string | undefined> {
  try {
    await checkRefLinks(worktree, [], { config: true });
  } catch (error) {
    return (error as Error).message;
  }
  const set = await runGit(worktree, ['branch', `--set-upstream-to=origin/${branch}`, branch]);
  return set.ok ? undefined : set.stderr;
}

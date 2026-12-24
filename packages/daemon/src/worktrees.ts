// Agent worktrees (ADR-0007): one git worktree and branch per agent, outside the repo.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { checkCheckoutConfig, checkRepoConfig, orphanWorktreeRefusal, repoFiltersOffEnv, runGit, saysNoMatch } from './git.ts';
import { diskFold, PROJECT_CONFIG_PATHS, projectConfigPaths, projectConfigRecord } from './project-config.ts';
import { hasRepoInside, MAX_GIT_OUTPUT, STOP_AT_REPOS, unsavedReposInside, type UnsavedRepo } from './repos-inside.ts';
import { nameSlug } from './work-units.ts';
import { plural } from './text-words.ts';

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

/** Whether the repo has a commit yet: one just made with `git init` has none, its HEAD naming a branch to come. */
async function hasCommit(repoRoot: string): Promise<boolean> {
  return (await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).ok;
}

/**
 * Why there is nothing to start from at the repo's branch `branch`, which has no commit: the repo has none yet, the
 * branch is one checked out with none yet (an agent's in a repo that had none), or there is no such branch.
 */
async function noBranchWhy(repoRoot: string, branch: string): Promise<string> {
  if (!(await hasCommit(repoRoot))) return `${basename(repoRoot)} has no commits yet: there is nothing to start from until it has a first commit`;
  const listed = await runGit(repoRoot, ['worktree', 'list', '--porcelain']);
  if (listed.ok && listed.stdout.split('\n').includes(`branch refs/heads/${branch}`)) {
    return `${branch} has no commits yet: there is nothing to start from until it has one`;
  }
  return `${basename(repoRoot)} has no branch ${branch}`;
}

/** Whether the repo has `ref`, naming a commit. */
const hasCommitRef = async (repoRoot: string, ref: string): Promise<boolean> =>
  (await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).ok;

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
    const fetch = ['fetch', '--quiet', '--no-tags', ...checked.args, remote, `+refs/heads/${branch}:${tracking}`];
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
            `: give --base ${branch} to start from it, or update it`,
        );
      }
      await checkAt(tracking);
      const moved = await runGit(repoRoot, ['update-ref', head, tip.stdout, mine.stdout]);
      if (!moved.ok) throw new Error(`could not move ${branch} to ${remote}/${branch}: ${moved.stderr.trim()}`);
      return branch;
    }
    await checkAt(tracking);
    const made = await runGit(repoRoot, ['branch', '--quiet', '--track', '--end-of-options', branch, tracking]);
    if (!made.ok) throw new Error(`could not make ${branch} from ${remote}/${branch}: ${made.stderr.trim()}`);
    return branch;
  });
}

/**
 * Adds a worktree at `path` with `git worktree add <add>` (its options and where it goes, `path` among them), then
 * checks its files out only when the config git reads there names no merge driver or filter (`checkCheckoutConfig`),
 * with that check's pins, at the commit it checked. The config is read in the new worktree, not in `repoRoot`: a
 * conditional include (`includeIf.gitdir:…`, `includeIf.onbranch:…`) can apply there alone. A refused worktree is
 * removed, with `made`, the branch the add made, and throws saying why; so is one whose config named a program no pin
 * held by the time it was checked out. A failed add throws with git's words.
 */
export async function addCheckedWorktree(repoRoot: string, path: string, add: string[], made?: string, then?: CheckoutStep): Promise<void> {
  const what = `could not create a worktree for ${basename(repoRoot)}`;
  const added = await runGit(repoRoot, ['worktree', 'add', '--no-checkout', ...add]);
  if (!added.ok) throw new Error(`${what}: ${added.stderr}`);
  // A worktree that can't be checked out goes, branch and all, as a failed `worktree add` leaves nothing: one left half-made
  // would be taken up again, its files missing, or leak one more on every retry.
  const undo = async (why: string): Promise<never> => {
    const removed = await runGit(repoRoot, ['worktree', 'remove', '--force', path]);
    const deleted = made === undefined || !removed.ok ? undefined : await runGit(repoRoot, ['branch', '--quiet', '-D', '--end-of-options', made]);
    const left = !removed.ok ? ` (and ${path} is left: ${removed.stderr})` : deleted?.ok === false ? ` (and its branch ${made} is left: ${deleted.stderr})` : '';
    throw new Error(`${what}: ${why}${left}`);
  };
  // At its commit, not HEAD: the branch could move on before the checkout, to a tree whose attributes weren't read.
  const head = await runGit(path, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  const commit = head.ok ? head.stdout : 'HEAD';
  const checked = await checkCheckoutConfig(path, 'make a worktree', { trees: then === undefined ? [commit] : [commit, then.tree] });
  if ('refused' in checked) return undo(checked.refused);
  const checkedOut = await runGit(path, ['reset', '--quiet', '--hard', commit], undefined, checked.env);
  const failed = checkedOut.ok ? await then?.run(path, checked.env) : checkedOut.stderr;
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
const ORPHAN_WORKTREE_GIT = [2, 42];

/** Whether the git on PATH can add a worktree on a branch with no commits, by its version. */
async function canAddOrphanWorktree(dir: string): Promise<boolean> {
  // `git version 2.50.1 (Apple Git-155)`, `git version 2.42.0.windows.1`.
  const version = /(\d+)\.(\d+)/.exec((await runGit(dir, ['--version'])).stdout);
  if (version === null) return false;
  const [major, minor] = [Number(version[1]), Number(version[2])];
  return major > ORPHAN_WORKTREE_GIT[0]! || (major === ORPHAN_WORKTREE_GIT[0] && minor >= ORPHAN_WORKTREE_GIT[1]!);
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
  } else if (!(await hasCommit(repoRoot))) {
    if (!(await canAddOrphanWorktree(repoRoot))) return false;
    const refused = await orphanWorktreeRefusal(repoRoot);
    if (refused !== undefined) throw new Error(`could not create a worktree for ${basename(repoRoot)}: ${refused}`);
    mkdirSync(dirname(path), { recursive: true });
    const orphan = await runGit(repoRoot, ['worktree', 'add', '--orphan', '-b', branch, path]);
    if (!orphan.ok) throw new Error(`could not create a worktree for ${basename(repoRoot)}: ${orphan.stderr}`);
    return true;
  }
  mkdirSync(dirname(path), { recursive: true });
  await addCheckedWorktree(repoRoot, path, ['-b', branch, path, start], branch);
  return true;
}

/**
 * Checks out the tip of the repo's branch `branch`, detached, in a new worktree at `path` (a reviewer's): no
 * branch of its own, so it can't push. Resolves to the commit it checked out. Refused as `addWorktree` is.
 *
 * With `configFrom`, a commit, its project config, as an agent working in its `folder` reads it, is that commit's
 * (`putBackProjectConfig`), whatever the branch's is: the agent there runs under the settings that commit has. Resolves, too, to the paths put back (none when the
 * branch's config is that commit's already), and to what its project config then is on disk (`projectConfigRecord`), for
 * the agent's later starts to be checked against. Refused, leaving no worktree, when they can't all be put back.
 */
export async function addDetachedWorktree(
  repoRoot: string,
  path: string,
  branch: string,
  configFrom?: string,
  folder = '',
): Promise<{ commit: string; configPutBack: string[]; configRecord?: string }> {
  const found = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
  if (!found.ok) throw new Error(await noBranchWhy(repoRoot, branch));
  mkdirSync(dirname(path), { recursive: true });
  let configPutBack: string[] = [];
  let configRecord: string | undefined;
  const putBack: CheckoutStep | undefined =
    configFrom === undefined
      ? undefined
      : {
          tree: configFrom,
          run: async (worktree, env) => {
            const put = await putBackProjectConfig(worktree, configFrom, folder, env);
            if ('refused' in put) return put.refused;
            configPutBack = put.paths;
            try {
              configRecord = projectConfigRecord(worktree, folder);
            } catch (error) {
              return `could not read its project config: ${(error as Error).message}`;
            }
            return undefined;
          },
        };
  await addCheckedWorktree(repoRoot, path, ['--detach', path, found.stdout], undefined, putBack);
  return { commit: found.stdout, configPutBack, ...(configRecord === undefined ? {} : { configRecord }) };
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
  const spellings = new Map<string, Set<string>>();
  for (const tree of trees) {
    const parts = folder === '' ? [] : folder.split('/');
    for (let level: string | undefined = ''; level !== undefined; ) {
      const at: string = level === '' ? '' : `${level}/`;
      const listed = await runGit(dir, ['ls-tree', '-z', '--end-of-options', level === '' ? tree : `${tree}:${level}`], undefined, literal);
      if (!listed.ok) return `could not list ${tree}: ${listed.stderr}`;
      // Each entry is `<mode> <type> <id>`, a tab, then its name.
      const entries = listed.stdout
        .split('\0')
        .filter((line) => line !== '')
        .map((line) => ({ folder: line.startsWith('040000 '), name: line.slice(line.indexOf('\t') + 1) }));
      const misspelled = entries.find(({ name }) => !exact.has(name) && exact.has(diskFold(name)));
      if (misspelled !== undefined) {
        return `${JSON.stringify(at + misspelled.name)} is project config to a case-insensitive disk (as ${at}${diskFold(misspelled.name)}), which git doesn't check by that name`;
      }
      const part = parts.shift();
      if (part === undefined) break;
      const next = entries.find(({ name }) => name === part) ?? entries.find(({ name }) => name === part.normalize('NFC'));
      const other = entries.find((entry) => entry !== next && diskFold(entry.name) === diskFold(part));
      if (other !== undefined) return `${JSON.stringify(at + other.name)} and ${JSON.stringify(at + part)}, its zone's folder, are one path to a case-insensitive disk`;
      if (next !== undefined && !next.folder) return `${JSON.stringify(at + part)}, in the path of its zone's folder, is not a folder`;
      level = next === undefined ? undefined : at + next.name;
    }
    const config = await runGit(dir, ['ls-tree', '-r', '-z', '--name-only', '--end-of-options', tree, '--', ...projectConfigPaths(folder)], undefined, literal);
    if (!config.ok) return `could not list the project config of ${tree}: ${config.stderr}`;
    for (const path of config.stdout.split('\0').filter((each) => each !== '')) {
      const parts = path.split('/');
      for (let end = 1; end <= parts.length; end++) {
        const prefix = parts.slice(0, end).join('/');
        const key = diskFold(prefix);
        spellings.set(key, (spellings.get(key) ?? new Set()).add(prefix));
      }
    }
  }
  for (const names of spellings.values()) {
    if (names.size > 1) return `the project config has ${[...names].map((name) => JSON.stringify(name)).join(' and ')}, one path to a case-insensitive disk`;
  }
  return undefined;
}

/**
 * Why the project config of tree `tree` (read in `dir`), for an agent working in `folder`, holds a link that leads out of
 * it but not out of the repo, else nothing: a harness follows it to files a branch can change with no word of it in the
 * project config, which is all that is put back, compared or kept. A link to somewhere else in that same config, or out
 * of the repo, is fine. It reads the link as text, so one it can't tell the end of refuses, as does one to nothing (a
 * branch can put something there) and anything git can't answer.
 */
export async function configLinkRefusal(dir: string, tree: string, folder: string, env: Record<string, string> = {}): Promise<string | undefined> {
  const literal = { ...env, GIT_LITERAL_PATHSPECS: '1' };
  const configPaths = projectConfigPaths(folder);
  const listed = await runGit(dir, ['ls-tree', '-r', '-z', '--end-of-options', tree, '--', ...configPaths], undefined, literal);
  if (!listed.ok) return `could not list the project config of ${tree}: ${listed.stderr}`;
  for (const line of listed.stdout.split('\0').filter((each) => each.startsWith('120000 '))) {
    const path = line.slice(line.indexOf('\t') + 1);
    const read = await runGit(dir, ['cat-file', 'blob', line.split(/[ \t]/)[2]!], undefined, literal);
    if (!read.ok) return `could not read the link ${JSON.stringify(path)} in the project config: ${read.stderr}`;
    if (leadsOutOfConfig(path, read.stdout, configPaths)) {
      return `the project config has ${JSON.stringify(path)}, a link to ${JSON.stringify(read.stdout)}: files outside the project config, which a branch can change unseen`;
    }
  }
  return undefined;
}

/** Whether the link at `path` to `target`, both in the repo, ends in it outside `configPaths`, or may. */
function leadsOutOfConfig(path: string, target: string, configPaths: string[]): boolean {
  if (isAbsolute(target)) return false;
  const at = path.split('/').slice(0, -1);
  const steps = target.split('/').filter((step) => step !== '' && step !== '.');
  while (steps[0] === '..') {
    if (at.length === 0) return false;
    at.pop();
    steps.shift();
  }
  // Each folder on the way could be a link in a branch, unless it is in the config or on the way to the agent's folder.
  const inConfig = (to: string) => configPaths.some((each) => to === each || (to.startsWith(`${each}/`) && !`${to}/`.startsWith(`${each}/worktrees/`)));
  const onTheWay = (to: string) => configPaths.some((each) => each.startsWith(`${to}/`));
  for (const step of steps) {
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

/** The first line of a root `.gitignore` written to keep the project config put back out of `git status`. */
const PUT_BACK_IGNORE_HEADER = "# The repo HEAD's project config, put back in this checkout: not the branch's.";

/**
 * Puts `from`'s project config, for an agent working in `folder` (`projectConfigPaths`), into the freshly checked-out
 * `worktree`, whose files are otherwise its HEAD's: each file the two differ on is written as `from` has it, or deleted where `from` has none.
 * Nothing of it is staged, and the checkout stays clean, so no commit made there carries it and removing the worktree
 * finds nothing unsaved: a file its HEAD has is marked skip-worktree; one only `from` has is ignored, by a line in a
 * root `.gitignore` (the one its HEAD has, marked skip-worktree too, else a new one that ignores itself). Refuses a
 * submodule in either's config, a path git's ignore patterns can't hold, config the disk reads by a name git doesn't
 * check (`configSpellingRefusal`), a link out of `from`'s (`configLinkRefusal`), and anything git can't answer. Answers the paths put back.
 */
async function putBackProjectConfig(worktree: string, from: string, folder: string, env: Record<string, string>): Promise<{ refused: string } | { paths: string[] }> {
  if (!/^[0-9a-f]{40,64}$/.test(from)) return { refused: `${from} is not a commit id` };
  // Every path below reaches git as itself, never as pathspec magic (`:(exclude)…`).
  const literal = { ...env, GIT_LITERAL_PATHSPECS: '1' };
  const git = (args: string[]) => runGit(worktree, args, undefined, literal);
  const misspelled = await configSpellingRefusal(worktree, [from, 'HEAD'], folder, env);
  if (misspelled !== undefined) return { refused: misspelled };
  const linked = await configLinkRefusal(worktree, from, folder, env);
  if (linked !== undefined) return { refused: linked };
  const configPaths = projectConfigPaths(folder);
  const diff = await git(['diff', '--raw', '-z', '--no-renames', '--end-of-options', from, 'HEAD', '--', ...configPaths]);
  if (!diff.ok) return { refused: `could not compare its project config with ${from}: ${diff.stderr}` };
  // Each record is `:<old mode> <new mode> <old id> <new id> <status>`, then its path.
  const fields = diff.stdout.split('\0');
  const entries: { inHead: boolean; submodule: boolean; path: string }[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [fromMode, headMode] = fields[i]!.slice(1).split(' ');
    entries.push({ inHead: headMode !== '000000', submodule: fromMode === '160000' || headMode === '160000', path: fields[i + 1]! });
  }
  if (entries.length === 0) return { paths: [] };
  if (entries.some((entry) => entry.submodule)) return { refused: 'its project config holds a submodule, which is never put back' };
  if (entries.some((entry) => /[\n\r]/.test(entry.path))) return { refused: 'its project config has a file whose name holds a line break' };
  const paths = entries.map((entry) => entry.path);
  const restored = await git(['restore', `--source=${from}`, '--worktree', '--', ...paths]);
  if (!restored.ok) return { refused: `could not put back its project config: ${restored.stderr}` };
  const tracked = entries.filter((entry) => entry.inHead).map((entry) => entry.path);
  const untracked = entries.filter((entry) => !entry.inHead).map((entry) => entry.path);
  const hidden = [...tracked];
  if (untracked.length > 0) {
    // Anchored to the root, with every character a pattern could read as more than itself escaped.
    const lines = untracked.map((path) => `/${path.replace(/[^A-Za-z0-9/._-]/gu, (char) => `\\${char}`)}`);
    const listed = await git(['ls-files', '--stage', '-z', '--', '.gitignore']);
    if (!listed.ok) return { refused: `could not read its .gitignore: ${listed.stderr}` };
    const entry = listed.stdout.split('\0').filter((line) => line !== '');
    const ignoreFile = join(worktree, '.gitignore');
    if (entry.length === 0) {
      writeFileSync(ignoreFile, [PUT_BACK_IGNORE_HEADER, '/.gitignore', ...lines, ''].join('\n'));
    } else if (entry.length === 1 && /^100(644|755) [0-9a-f]+ 0\t\.gitignore$/.test(entry[0]!)) {
      const kept = readFileSync(ignoreFile, 'utf8');
      writeFileSync(ignoreFile, `${kept}${kept === '' || kept.endsWith('\n') ? '' : '\n'}${[PUT_BACK_IGNORE_HEADER, ...lines, ''].join('\n')}`);
      hidden.push('.gitignore');
    } else {
      return { refused: 'its .gitignore is not a plain file, so the project config put back could not be kept out of git' };
    }
  }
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
  return { paths };
}

/** `path`, or the first of `path-2`, `path-3`… that nothing is at yet. */
export function freeWorktreePath(path: string): string {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? path : `${path}-${n}`;
    if (!existsSync(candidate)) return candidate;
  }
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
async function commitsOnlyOn(dir: string, ref: string, others: string[], what: string): Promise<number> {
  const counted = await runGit(dir, ['rev-list', '--count', ref, '--not', ...others]);
  if (counted.ok) return Number(counted.stdout);
  if (saysNoMatch(await runGit(dir, ['rev-parse', '--verify', '--quiet', ref]))) return 0;
  throw new Error(`could not check ${what}: ${counted.stderr}`);
}

/**
 * Why removing the worktree and branch would lose work, or undefined if it wouldn't: uncommitted changes (untracked
 * files included) in the worktree or in a repo inside it (or one there that can't be read), commits on its HEAD that no
 * branch has (a detached HEAD after a rebase, bisect or checkout of a commit), or commits on the branch that no other
 * branch or remote-tracking branch has. Throws when git can't say. With `ignoreBoardFiles`, changes under `.agent-board/` (the board's own files: a handover, a review) lose nothing.
 */
export async function unsavedWork(repoRoot: string, worktree: string, branch: string, options: { ignoreBoardFiles?: boolean } = {}): Promise<string | undefined> {
  if (existsSync(worktree)) {
    // Untracked files one by one only to tell the board's own apart: else a whole untracked folder is one line, as before.
    const status = await runGit(worktree, ['status', '--porcelain', STOP_AT_REPOS, ...(options.ignoreBoardFiles === true ? ['--untracked-files=all'] : [])], undefined, {}, {
      repoFiltersOff: true,
    });
    const [inside] = await unsavedReposInside(worktree).catch((error: Error) => {
      throw new Error(`could not check ${worktree} for changes: ${error.message}`);
    });
    // A repo inside it that git can't read fails the status too: then that is what to say.
    if (!status.ok && inside !== undefined) return repoInsideHas(inside);
    if (!status.ok) throw new Error(`could not check ${worktree} for changes: ${status.stderr}`);
    const changes = status.stdout.split('\n').filter(Boolean);
    // Each line is a status code and a path (`?? .agent-board/review.md`), however its leading space was trimmed.
    const boardFile = (line: string) => /^"?\.agent-board\//.test(line.replace(/^\s*\S{1,2}\s+/, ''));
    const kept = options.ignoreBoardFiles === true ? changes.filter((line) => !boardFile(line)) : changes;
    if (kept.length > 0) return `its worktree has ${plural(kept.length, 'uncommitted file')}`;
    if (inside !== undefined) return repoInsideHas(inside);
    const count = await commitsOnlyOn(worktree, 'HEAD', ['--branches', '--remotes'], `${worktree} for commits no branch has`);
    if (count > 0) return `its worktree's HEAD has ${plural(count, 'commit')} that no branch has`;
  }
  // `--exclude` patterns for `--branches` leave out the `refs/heads/` prefix. Branch names here are glob-free slugs.
  const count = await commitsOnlyOn(repoRoot, `refs/heads/${branch}`, [`--exclude=${branch}`, '--branches', '--remotes'], `the branch ${branch} for commits no other branch has`);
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

/** Where an agent's worktree is moved to be deleted: beside the repo's others, under a name no branch can have. */
export const removalPath = (worktreesDir: string, repoRoot: string, sessionId: string): string => agentWorktreePath(worktreesDir, repoRoot, join('.removing', sessionId));

/** Moves the worktree, which stays one of the repo's. One rename: it is at the one path or the other, whole. */
export async function moveWorktree(repoRoot: string, worktree: string, to: string): Promise<void> {
  // Git would move it into a folder that is there.
  if (existsSync(to)) throw new Error(`could not move the worktree ${worktree}: ${to} is there already`);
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

/** Moves the worktree to `to`, its `removalPath`. */
export async function moveAside(worktreesDir: string, repoRoot: string, worktree: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  checkRemovalPath(worktreesDir, to);
  await moveWorktree(repoRoot, worktree, to);
}

/** Has git know the worktree at `worktree`: one stopped between moving a folder and noting it would call it gone, and prune it. */
export async function repairWorktree(repoRoot: string, worktree: string): Promise<void> {
  const repaired = await runGit(repoRoot, ['worktree', 'repair', worktree]);
  if (!repaired.ok) throw new Error(`could not repair the worktree ${worktree}: ${repaired.stderr}`);
}

/** Git would not remove a worktree, and has touched nothing in it. */
export class WorktreeRefused extends Error {}

/**
 * Throws, with why, unless what a removal cut short left at `left` can go. Git checks a worktree before it deletes any of
 * it, and its `.git` and files go in no set order: one with a `.git` and more than missing files has something new in it.
 */
export async function checkLeftover(worktreesDir: string, repoRoot: string, left: string): Promise<void> {
  checkRemovalPath(worktreesDir, left);
  if (!isAgentWorktreePath(repoRoot, left)) throw new Error(`${left} is not in this repo's worktrees folder`);
  if (!existsSync(join(left, '.git')) || !(await isRegistered(repoRoot, left))) return;
  if (await hasRepoInside(left)) throw new Error('it has another repo inside it');
  // Back first: without the ignore files that went, the installed packages still there would count as new.
  const deleted = await runGit(left, ['ls-files', '--deleted', '-z'], undefined, {}, { maxBuffer: MAX_GIT_OUTPUT });
  if (!deleted.ok) throw new Error(`git could not read it: ${deleted.stderr}`);
  const ignoreFiles = deleted.stdout.split('\0').filter((path) => basename(path) === '.gitignore');
  if (ignoreFiles.length > 0) {
    const restored = await runGit(left, ['checkout-index', '--', ...ignoreFiles], undefined, {}, { repoFiltersOff: true });
    if (!restored.ok) throw new Error(`git could not read it: ${restored.stderr}`);
  }
  const status = await runGit(left, ['status', '--porcelain', '--untracked-files=normal', '--no-renames'], undefined, {}, { repoFiltersOff: true, maxBuffer: MAX_GIT_OUTPUT });
  if (!status.ok) throw new Error(`git could not read it: ${status.stderr}`);
  // Trimmed, so the first line may have lost its space.
  if (status.stdout.split('\n').some((line) => line !== '' && !/^ ?D /.test(line))) throw new Error('it has uncommitted files');
}

/** Deletes what a removal cut short left at `left`, unless `checkLeftover` throws. */
export async function removeLeftover(worktreesDir: string, repoRoot: string, left: string): Promise<void> {
  await checkLeftover(worktreesDir, repoRoot, left);
  // Again, as git's reads took a while.
  checkRemovalPath(worktreesDir, left);
  try {
    await rm(left, { recursive: true, force: true });
  } catch (error) {
    const { code, syscall, path } = error as NodeJS.ErrnoException;
    if (path === undefined || (code !== 'EACCES' && code !== 'EPERM')) throw error;
    // What can't be deleted is held by the folder it is in; one that can't be listed, by its own permissions.
    const folder = syscall === 'unlink' || syscall === 'rmdir' ? dirname(path) : path;
    throw new Error(`${folder} can't be deleted: its permissions don't allow it. Make it writable, then try again`, { cause: error });
  }
  await runGit(repoRoot, ['worktree', 'prune']);
}

/** Waits between the attempts to delete a worktree's folder that git has already let go of: a process may still write to it. */
const REMOVE_RETRY_DELAYS_MS = [50, 100, 200, 400, 800];

/**
 * Removes the worktree, changes and all, then deletes its branch unless `keepBranch`. Either may already be gone.
 *
 * Git deregisters a worktree before it deletes its files, so when a process writes into the folder meanwhile, `git
 * worktree remove` fails with "Directory not empty" and leaves a folder git no longer knows. That folder alone is then
 * deleted, trying again after each of `retryDelaysMs`, but only when git positively lists it as not a worktree and it is
 * below this repo's worktrees folder. Any other git failure throws and deletes nothing.
 *
 * With `force` false git itself refuses, and this throws `WorktreeRefused`, when a tracked file has changed or an
 * untracked one is there, or the filters the repo's config names can't be turned off for its look; and a folder git has let go of but could not empty is left as it is.
 */
export async function removeWorktree(
  repoRoot: string,
  worktree: string,
  branch: string,
  keepBranch = false,
  { retryDelaysMs = REMOVE_RETRY_DELAYS_MS, onFolderRetry, force = true }: { retryDelaysMs?: readonly number[]; onFolderRetry?: (error: Error) => void; force?: boolean } = {},
): Promise<void> {
  // The repo's own checkout is never a worktree to remove: nothing here may touch it.
  if (resolve(worktree) === resolve(repoRoot)) throw new Error(`${worktree} is the repo's own checkout, not a worktree: it is left as it is`);
  if (existsSync(worktree)) {
    // Unforced, git runs a status of its own in the worktree: the filters its config names are off, as in the board's own.
    const filtersOff = force ? { env: {} } : await repoFiltersOffEnv(worktree);
    if ('error' in filtersOff) throw new WorktreeRefused(`could not remove the worktree ${worktree}: ${filtersOff.error}`);
    // Nor may the user's config hide an untracked file from it.
    const args = force ? ['worktree', 'remove', '--force', worktree] : ['-c', 'status.showUntrackedFiles=normal', 'worktree', 'remove', worktree];
    const removed = await runGit(repoRoot, args, undefined, filtersOff.env);
    if (!removed.ok) {
      const failure = (reason: string) => new Error(`could not remove the worktree ${worktree}: ${reason}`);
      if (await isRegistered(repoRoot, worktree)) {
        // 128 is git saying no before it starts; killed part way, it has no exit code.
        if (removed.exitCode === 128) throw new WorktreeRefused(failure(removed.stderr).message);
        throw failure(removed.stderr);
      }
      // With no force, nobody has said that what git could not delete may go.
      if (!force) throw failure(removed.stderr);
      if (!isAgentWorktreePath(repoRoot, worktree)) throw failure(`${removed.stderr} (and it is not in this repo's worktrees folder)`);
      for (let attempt = 0; ; attempt++) {
        try {
          await rm(worktree, { recursive: true, force: true });
          break;
        } catch (error) {
          const delay = retryDelaysMs[attempt];
          if (delay === undefined) throw failure((error as Error).message);
          onFolderRetry?.(error as Error);
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }
  }
  // Forget a worktree whose folder was deleted by hand, so its branch is free to delete.
  await runGit(repoRoot, ['worktree', 'prune']);
  if (keepBranch) return;
  const exists = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (!exists.ok) return;
  const deleted = await runGit(repoRoot, ['branch', '-D', branch]);
  if (!deleted.ok) throw new Error(`could not delete the branch ${branch}: ${deleted.stderr}`);
}

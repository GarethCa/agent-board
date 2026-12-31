// A crew's own branch (ADR-0026). A crew with two or more makers on branches of their own gets a crew branch, in a
// crew worktree the crew owns, cut from its builder's branch as it starts. Each maker after the builder is cut from it;
// where makers' work meets (a member that takes the work of two, the next maker, an end) each maker's branch is merged
// into it with a merge commit. One that conflicts is not made, and the crew sends back the files it was in. A ready
// end opens one pull request, of the crew branch. Git is run without a shell, on branch names it resolves to commits, with hooks off (`runGit`),
// and not at all when the repo's own config names a merge driver or filter.
import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPullRequest, findOwnOpenPullRequest } from '@agent-board/tracker';
import { changedSince, sharedNames, type SharedNames } from './crew-shared-names.ts';
import { changedFiles, clashIn, samePath, whyClash } from './crew-worktree.ts';
import { filesToBring, withPrivateCheckout, type PrivateCheckout } from './folder-bring.ts';
import { folderIdAt } from './folder-walk.ts';
import { checkRefLinks } from './ref-links.ts';
import { MAX_GIT_OUTPUT, UNSAVED_TIMEOUT_MS, unsavedReposInside } from './repos-inside.ts';
import { checkCheckoutConfig, filesAt, gitSaid, type GitResult, LOGGED_AS, NOT_UTF8, pushBranch, runGit, WHOLE_INDEX } from './git.ts';
import type { PrefabLine } from './protocol.ts';
import { call as trackerCall } from './trackers.ts';
import { addCheckedWorktree, addWorktree, agentWorktreePath, freeBranchName, freeWorktreePath, gitIsAtLeast, neverCheckedOut, removeWorktree, setUpstream, unsavedWork } from './worktrees.ts';
import { samePlace } from './worktree-entries.ts';
import { copyIndex, indexTime, withHeldIndex } from './worktree-index.ts';

/** A crew's own branch: where it is, and the pull request the crew opened of it, once it has. */
export interface CrewBranch {
  repoRoot: string;
  branch: string;
  worktree: string;
  /** The URL of the draft pull request the crew opened of it at its ready end. */
  pr?: string;
  /** Set once it is cut: before, it is only placed (saved, for a cut a restart cuts once). */
  made?: true;
  /** Set once its worktree is removed, as the crew stopped for good. */
  released?: true;
  /**
   * Set for the builder's own branch and worktree, taken as the crew's when the builder shares it with other non-makers:
   * never cut, and never removed by the crew, as the builder's close removes them.
   */
  adopted?: true;
  /** The branch's tip as the board last left it: a move it didn't make is reported. */
  head?: string;
}

/**
 * What came of merging a maker's branch: merged, with the files it brought in (false: nothing new) and what it says of old
 * files it `left` beside them, as they could not be deleted or were written to meanwhile; the files it conflicted in, the crew worktree's uncommitted files it would touch and so waits on, or why it failed.
 * `clash` is set when that is two names this disk takes for one, to those two: git itself makes such a merge, and loses one without a word.
 * `config` is set beside it when the repo's config came to name a program too: `error` then says that, not the clash.
 */
export type CrewMerge = { merged: false } | { merged: true; files: string[]; left?: string } | { conflicts: string[] } | { waits: string[] } | { error: string; clash?: readonly [string, string]; config?: true };

/** Why a removal kept the crew branch: and its worktree too, while that has uncommitted changes. */
export interface CrewKept {
  why: string;
  worktree: boolean;
}

export interface CrewBranches {
  /** Where a crew branch cut from `from` goes: a branch name and a worktree path free now, neither made yet. */
  place(repoRoot: string, from: string): Promise<CrewBranch>;
  /**
   * Cuts the crew branch from the tip of `from`, in a worktree of its own: at `at`, placed (and saved) first, so a daemon
   * that stopped part-way finds it there, or checks its branch out again, rather than cutting a second.
   */
  cut(repoRoot: string, from: string, at?: CrewBranch): Promise<CrewBranch>;
  /**
   * Merges the tip of `branch` into the crew branch with a merge commit; one that conflicts touches nothing. Uncommitted
   * changes in files it doesn't touch stay as they were, but unstaged; one in a file it touches makes it wait.
   */
  merge(crew: CrewBranch, branch: string, message: string): Promise<CrewMerge>;
  /**
   * Removes the crew worktree, and its branch unless `keepBranch` or it holds commits no other branch or remote has:
   * resolves to why such a branch was kept, else undefined. A worktree with uncommitted changes is kept, branch and all.
   */
  remove(crew: CrewBranch, keepBranch: boolean): Promise<CrewKept | undefined>;
  /** The files a worktree (a maker's) has uncommitted changes in, but for the board's own (`.agent-board/`). */
  uncommitted(worktree: string): Promise<string[]>;
}

/** The paths `-z` output lists, as git wrote them: no quotes, no escapes. */
const zPaths = (stdout: string) => stdout.split('\0').filter((path) => path !== '');

/** The first git whose `merge-tree` merges two commits (`--write-tree`). */
const MERGE_TREE_GIT = [2, 38] as const;
const NEEDS_GIT = `a crew's merge needs git ${MERGE_TREE_GIT.join('.')} or later`;

/** Git's tree of no files, which is in every repo. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** How many times as long as a read a step of a merge may take that writes objects or files: some repos are large. */
const WRITE_TIMES = 10;

/** Git in a crew worktree, its files taken to be there whatever its config names: `said` is what a call that failed printed, or that it took too long. */
interface CrewGit {
  read(args: readonly string[], env?: Record<string, string>): Promise<CrewGitResult>;
  /** For one that writes objects or files, which may take `WRITE_TIMES` as long. */
  write(args: readonly string[], env?: Record<string, string>, input?: string): Promise<CrewGitResult>;
  /** How long a read may take, and a write. */
  readMs: number;
  writeMs: number;
}

type CrewGitResult = GitResult & { said: string };

/** Whether git was ended before it could answer, which is no "no". */
const tooLate = ({ exitCode }: CrewGitResult) => exitCode === null;

function crewGit(folder: string, readMs: number): CrewGit {
  const writeMs = readMs * WRITE_TIMES;
  const within = (timeoutMs: number) => async (args: readonly string[], env?: Record<string, string>, input?: string) => {
    const result = await runGit(folder, [filesAt(folder), ...args], timeoutMs, env, { maxBuffer: MAX_GIT_OUTPUT, input });
    return { ...result, said: result.ok ? '' : gitSaid(result, timeoutMs) };
  };
  return { read: within(readMs), write: within(writeMs), readMs, writeMs };
}

/** A merge commit the crew's branch, at `from`, is to go to. */
interface MadeMerge {
  from: string;
  to: string;
}

/**
 * Merges the commit `tip` into the crew branch's as a commit no branch is at yet, by git's own merge (`merge-tree`) with
 * the environment `env`; or the files it conflicts in. It writes only objects. `git merge` writes a file in the shared
 * `.git` for each step it takes (`MERGE_MSG`, the index, `ORIG_HEAD`), through a link an agent puts there meanwhile.
 */
async function mergeCommit(crew: CrewBranch, git: CrewGit, tip: string, message: string, env: Record<string, string>): Promise<MadeMerge | { conflicts: string[] } | { error: string }> {
  const head = await git.read(['rev-parse', '--verify', '--quiet', `refs/heads/${crew.branch}^{commit}`]);
  if (!head.ok) return { error: head.said === '' ? `there is no commit on ${crew.branch}` : head.said };
  const from = head.stdout;
  const merged = await git.write(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', from, tip], env);
  // The merge's tree, then each file it conflicts in: exit code 1 for any.
  const [tree = '', ...conflicts] = zPaths(merged.stdout);
  if (merged.exitCode === 1 && conflicts.length > 0) return { conflicts };
  if (!merged.ok) {
    const old = merged.exitCode !== 1 && !(await gitIsAtLeast(crew.worktree, MERGE_TREE_GIT, git.readMs));
    return { error: old ? NEEDS_GIT : merged.said || 'it conflicts, in no file git names' };
  }
  // The user is its author, and the board its committer, as in its branch's log.
  const commit = await git.write(['commit-tree', '--no-gpg-sign', '-p', from, '-p', tip, '-m', message, tree], LOGGED_AS);
  return commit.ok ? { from, to: commit.stdout } : { error: commit.said };
}

/** A merge refused, as this disk takes two of its names for one. */
class NamesClash extends Error {
  readonly names: readonly [string, string];
  constructor(names: readonly [string, string]) {
    super(`could not merge into its files: ${whyClash(names)}`);
    this.names = names;
  }
}

/** A step git takes in the crew worktree: what it printed, or throws. */
type Must = (args: string[], env?: Record<string, string>, input?: string) => Promise<string>;

/** Of the files that share a name on this disk, before `changeFiles`: those the disk had, and those it hadn't for that reason. */
interface HadOf {
  there: readonly string[];
  hidden: readonly string[];
}

/** What `changeFiles` did: what it says of old files it could not delete, if any, and what its undo is to put back of names shared. */
interface Changed {
  left: string;
  had: HadOf;
}

/** `paths` as git reads them from its input with `-z`. */
const zList = (paths: readonly string[]) => paths.map((path) => `${path}\0`).join('');

/** What to do with the files whose names the disk takes for one, or for each other's folder. */
interface SharedPlan {
  /** Those on the disk that are to go. */
  drop: readonly string[];
  /** Those tracked before and after that are to be on the disk, in the place of one that goes: the last of two is the one it keeps. */
  put: readonly string[];
  /** Those git can't be asked about, as it takes the one file on the disk for another of them. */
  apart: readonly string[];
}

/**
 * The plan for `shared` as the files `gone` are deleted and `brought` come new. One git deletes that the disk hasn't is let be:
 * what is there is another's. One that stays takes the place of one that goes, unless another that is there stays in it.
 */
function planOf(shared: SharedNames, gone: readonly string[], brought: readonly string[]): SharedPlan {
  const going = new Set(gone);
  const [drop, stay] = [shared.there.filter((path) => going.has(path)), shared.there.filter((path) => !going.has(path))];
  const waiting = [...shared.hidden].filter((path) => !going.has(path) && shared.sharing(path, stay) === undefined);
  return {
    drop,
    put: [...waiting, ...stay].filter((path) => shared.sharing(path, drop) !== undefined),
    apart: [...shared.names, ...brought.filter((path) => shared.sharing(path, drop) !== undefined)],
  };
}

/** The plan to put back what the disk had, `shared` being as it is now. */
const planBack = (shared: SharedNames, had: HadOf): SharedPlan => ({ drop: shared.there.filter((path) => !had.there.includes(path)), put: had.there, apart: [...shared.names] });

/** `paths` with those last that the crew worktree lists as they are spelled, so that the file put back for two has the name it had. */
function asListed(worktree: string, paths: readonly string[]): string[] {
  const isListed = (path: string) => {
    try {
      return readdirSync(join(worktree, dirname(path))).includes(basename(path));
    } catch {
      return false;
    }
  };
  return [...paths].sort((one, other) => Number(isListed(one)) - Number(isListed(other)));
}

/** Git's own trial of its checkout from `from` to `to`, with nothing touched: it throws when a file is in the way. It leaves out the files `apart`. */
async function tryCheckout(must: Must, from: string, to: string, apart: readonly string[], index: string): Promise<void> {
  if (apart.length === 0) return void (await must(['read-tree', '--dry-run', '-m', '-u', from, to]));
  await withPrivateCheckout(async ({ index: trial }) => {
    const env = { GIT_INDEX_FILE: trial };
    const leaveOut = () => must(['update-index', '--force-remove', '-z', '--stdin'], env, zList(apart));
    const treeOf = async (commit: string) => {
      await must(['read-tree', '--reset', commit], env);
      await leaveOut();
      return must(['write-tree'], env);
    };
    const trees = [await treeOf(from), await treeOf(to)];
    copyIndex(index, trial);
    await leaveOut();
    await must(['read-tree', '--dry-run', '-m', '-u', ...trees], env);
  });
}

/**
 * Brings the files of the crew worktree, and the index `env` names (a copy of its own), from the commit `from`, where both
 * are, to the commit `to`. Git checks the files that differ out in a folder of the daemon's own, and `filesToBring` puts them
 * in the crew worktree: git's checkout there would follow a link an agent swaps in for a folder meanwhile. Throws, with the
 * files as they were, when one there is in the way, somebody saves one meanwhile, or one can't be brought; or says what is
 * not. So it does when the disk takes the name of one it brings for another's. One that stays, whose name the disk takes for that
 * of one deleted, is on the disk after. To undo it, `undo` is what it resolved to as `had`: what was there goes back as it was.
 */
async function changeFiles(crew: CrewBranch, git: CrewGit, from: string, to: string, env: Record<string, string>, undo?: HadOf): Promise<Changed> {
  const must: Must = async (args, extraEnv = {}, input) => {
    const done = await git.write([...WHOLE_INDEX, ...args], { ...env, ...extraEnv }, input);
    if (!done.ok) throw new Error(`could not merge into its files: ${done.said || done.stdout}`);
    return done.stdout;
  };
  const id = folderIdAt(crew.worktree);
  if (id === undefined) throw new Error('its crew worktree is not a folder');
  return withPrivateCheckout(async ({ made, index, lists }) => {
    copyIndex(env.GIT_INDEX_FILE!, index);
    const indexedAt = indexTime(index);
    const names = async (filter: string) => zPaths(await must(['diff', '--name-only', '--no-renames', `--diff-filter=${filter}`, '-z', from, to]));
    const gone = await names('D');
    // The process that brings them goes into a folder, and is told what to delete, by a name that is text.
    const unread = [...gone, ...(await names('d')).map((path) => dirname(path))].find((path) => path.includes(NOT_UTF8));
    if (unread !== undefined) throw new Error(`could not merge into its files: the name of ${unread} isn't UTF-8`);
    const [brought, about] = [await names('A'), undo === undefined ? gone : [...undo.there, ...undo.hidden]];
    const shared = await sharedNames(crew.worktree, from, about, must, lists, brought);
    if (shared.changed.length > 0) throw new Error(`could not merge into its files: ${shared.changed[0]} was changed meanwhile`);
    const plan = undo === undefined ? planOf(shared, gone, brought) : planBack(shared, undo);
    const had = { there: asListed(crew.worktree, shared.there), hidden: [...shared.hidden] };
    // There no file is in its way, so it checks out those that differ, and no others.
    await must([filesAt(made), 'read-tree', '-m', '-u', from, to], { GIT_INDEX_FILE: index });
    const clash = undo !== undefined ? undefined : await clashBeside(made, await must(['ls-files', '--stage', '-z'], { GIT_INDEX_FILE: index }));
    if (clash !== undefined) throw new NamesClash(clash);
    // Git takes them in this order, so the last of two takes the other's place there.
    // A repo that stays is there too, so that its folder isn't deleted as the last file in it goes.
    const putToo = [...plan.put, ...shared.reposRound.filter((path) => !gone.includes(path))];
    if (putToo.length > 0) await must([filesAt(made), 'checkout-index', '--force', '-z', '--stdin'], { GIT_INDEX_FILE: index }, zList(putToo));
    const going = [...new Set([...gone.filter((path) => !shared.names.has(path)), ...plan.drop])];
    const files = filesToBring(crew.worktree, id, { made, gone: going, lists }, git.writeMs);
    // Before the trial, so what is saved after it is seen to have changed, and stops this.
    await files.look();
    await refreshIndex(git, env);
    // As a trial, last of all, so a file in the way has it refused with nothing touched.
    await tryCheckout(must, from, to, plan.apart, env.GIT_INDEX_FILE!);
    // Those left out of it are told by the one of them that is there: it must still be as it was committed.
    const since = shared.there.length === 0 ? undefined : await changedSince(from, must);
    const saved = shared.there.find((path) => since?.has(path));
    if (saved !== undefined) throw new Error(`could not merge into its files: ${saved} was changed meanwhile`);
    // The index that checkout wrote, which leaves out what a sparse checkout does. Before the files, as this too can fail.
    // Git saw none of the crew worktree's files as it wrote it, so it has the time of the one it was made of.
    copyIndex(index, env.GIT_INDEX_FILE!, indexedAt);
    const left = await files.put().catch((error: Error & { changed?: boolean }) => {
      throw new Error(`could not merge into its files${error.changed === false ? '' : ', some of which may be changed by now'}: ${error.message}`);
    });
    await refreshIndex(git, env);
    return { left, had };
  });
}

/**
 * Two that can't both be in the crew worktree once the files git checked out in the folder `made` are there, beside the rest
 * of what is tracked there, if any. `listed` is the index with them in, as `ls-files --stage -z` prints it.
 */
function clashBeside(made: string, listed: string): Promise<[string, string] | undefined> {
  const [files, repos]: [string[], string[]] = [[], []];
  // `<mode> <id> <stage>\t<path>`
  for (const line of zPaths(listed)) {
    // Names that aren't text may read the same, and be two.
    if (line.includes(NOT_UTF8)) continue;
    (line.startsWith('160000 ') ? repos : files).push(line.slice(line.indexOf('\t') + 1));
  }
  return clashIn(made, files, repos);
}

/** Brings the index `env` names to `commit`, leaving the crew worktree's files as they are, and has it know those that match. */
async function resetIndex(git: CrewGit, commit: string, env: Record<string, string>): Promise<void> {
  const reset = await git.write([...WHOLE_INDEX, 'read-tree', '--reset', commit], env);
  if (!reset.ok) throw new Error(`could not bring its crew worktree's index to ${commit}: ${reset.said}`);
  await refreshIndex(git, env);
}

/** Has the index `env` names know the files that match it. Git's exit code says only whether some file doesn't. */
const refreshIndex = (git: CrewGit, env: Record<string, string>) => git.write([...WHOLE_INDEX, 'update-index', '-q', '--refresh'], env);

/**
 * Brings the crew worktree's files, its index and its branch to a merge made (`mergeCommit`), in that order: git writes the
 * index `env` names, a copy, which `put` puts in place. The branch moves last, so a daemon stopped part way leaves the merge
 * in no commit, its files changed and perhaps staged, which the next merge that touches them waits for: an index left behind
 * the branch would undo the merge in the next commit made there. `look` is the last look for a link before index and branch
 * are written. Throws with files, branch and index as they were when any of it fails; or says so, when some were changed and
 * not put back. Resolves to what `changeFiles` says of old files left.
 */
async function moveTo(
  crew: CrewBranch,
  git: CrewGit,
  { from, to }: MadeMerge,
  { env, put, look }: { env: { GIT_INDEX_FILE: string }; put: () => Promise<void>; look: () => Promise<{ error: string } | undefined> },
): Promise<string> {
  const own = `refs/heads/${crew.branch}`;
  const copy = env.GIT_INDEX_FILE;
  // Beside it, where no agent can write.
  const before = `${copy}-before`;
  const hadIndex = existsSync(copy);
  if (hadIndex) copyIndex(copy, before);
  // Git merges into no index that differs from HEAD: what an agent staged is unstaged, its files left as they are.
  await resetIndex(git, from, env);
  const { left, had } = await changeFiles(crew, git, from, to, env);
  let isPut = false;
  try {
    // Again, as all that took a while.
    const link = await look();
    if (link !== undefined) throw new Error(link.error);
    await put();
    isPut = true;
    // Its own ref, never one that names another by now; and only from the commit merged into.
    const moved = await git.write(['update-ref', '--no-deref', '-m', 'merge: made by agent-board', own, to, from], env);
    // One ended for taking too long may have moved it by then.
    if (!moved.ok && (await git.read(['rev-parse', '--verify', '--quiet', own])).stdout !== to) throw new Error(`could not move ${crew.branch}: ${moved.said}`);
    return left;
  } catch (error) {
    const why = [(error as Error).message, left];
    try {
      why.push((await changeFiles(crew, git, to, from, env, had)).left);
      if (isPut) {
        if (hadIndex) copyIndex(before, copy);
        await put();
      }
    } catch (back) {
      why.push(`and its files and index could not be put back: ${(back as Error).message}`);
    }
    throw new Error(why.filter((each) => each !== '').join('; '), { cause: error });
  }
}

/** The files in the crew worktree that share a name on its disk with one that is deleted between the commits `base` and `tip`. */
async function namesSharedBy(crew: CrewBranch, git: CrewGit, base: string, tip: string, env: Record<string, string>): Promise<SharedNames> {
  const read = async (args: string[]) => {
    const done = await git.read(args, env);
    if (!done.ok) throw new Error(done.said);
    return done.stdout;
  };
  const gone = zPaths(await read(['diff', '--name-only', '--no-renames', '--diff-filter=D', '-z', base, tip]));
  return withPrivateCheckout(({ lists }: PrivateCheckout) => sharedNames(crew.worktree, 'HEAD', gone, read, lists));
}

/** The crew branches of a board whose worktrees are made under `worktreesDir`. A read of a merge may take `timeoutMs`, and a write `WRITE_TIMES` that. */
export function gitCrewBranches(worktreesDir: string, timeoutMs = UNSAVED_TIMEOUT_MS): CrewBranches {
  const place = async (repoRoot: string, from: string): Promise<CrewBranch> => {
    const branch = await freeBranchName(repoRoot, `${from}-crew`);
    return { repoRoot, branch, worktree: freeWorktreePath(agentWorktreePath(worktreesDir, repoRoot, branch)) };
  };
  return {
    place,

    async cut(repoRoot, from, at) {
      // Said now, not at the first merge, when its makers' work is done.
      if (!(await gitIsAtLeast(repoRoot, MERGE_TREE_GIT, timeoutMs))) throw new Error(NEEDS_GIT);
      const crew = at ?? (await place(repoRoot, from));
      if (existsSync(crew.worktree)) {
        const head = await runGit(crew.worktree, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
        if (!head.ok || head.stdout !== crew.branch) throw new Error(`${crew.worktree} is there already, and isn't the crew branch ${crew.branch}`);
        // One made but never checked out (the daemon stopped between the two) is checked out again, below, not taken up.
        if (!(await neverCheckedOut(crew.worktree))) return crew;
      }
      // That one goes, and so does the repo's entry for one whose folder is gone: it holds the path and the branch.
      await removeWorktree(repoRoot, crew.worktree, crew.branch, true);
      const cut = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${crew.branch}^{commit}`]);
      if (cut.ok) {
        await checkRefLinks(repoRoot, [`refs/heads/${crew.branch}`]);
        // By its short name, a slug made here from a branch's (never an option), so git checks the branch out, not detached.
        await addCheckedWorktree(repoRoot, crew.worktree, [crew.worktree, crew.branch]).catch((error: Error) => {
          throw new Error(`could not check out its crew branch ${crew.branch} again: ${error.message}`);
        });
        return crew;
      }
      if (!(await addWorktree(repoRoot, crew.worktree, crew.branch, from))) throw new Error(`git is too old to cut a crew branch from ${from}`);
      return crew;
    },

    async merge(crew, branch, message) {
      const git = crewGit(crew.worktree, timeoutMs);
      const tip = await git.read(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
      if (!tip.ok) return { error: tip.said === '' ? `there is no branch ${branch} to merge` : `could not read the branch ${branch}: ${tip.said}` };
      const own = `refs/heads/${crew.branch}`;
      const linked = async (): Promise<{ error: string } | undefined> => {
        // The merge goes to what HEAD names there, which an agent may have changed, or made name another branch in turn.
        const on = await git.read(['rev-parse', '--symbolic-full-name', 'HEAD']);
        if (!on.ok) return { error: `could not read which branch its crew worktree is on: ${on.said}` };
        if (on.stdout !== own) return { error: `its crew worktree is on ${on.stdout === 'HEAD' ? 'no branch' : on.stdout}, not on its crew branch ${crew.branch}` };
        return checkRefLinks(crew.worktree, [own], { timeoutMs }).then(() => undefined, (error: Error) => ({ error: error.message }));
      };
      const link = await linked();
      if (link !== undefined) return link;
      // As its config has it, so not by `git`, which says where they are.
      const top = await runGit(crew.worktree, ['rev-parse', '--show-toplevel'], timeoutMs);
      if (!top.ok) return { error: `could not read where git keeps its crew worktree's files: ${gitSaid(top, timeoutMs)}` };
      if (!samePlace(top.stdout, crew.worktree)) return { error: `the config of its crew worktree has git keep its files in ${top.stdout} (core.worktree)` };
      // A merge driver or filter the repo's own config names would run as the board, on files a maker's branch picks.
      // Its git then runs with the pins the check gives, so a key written since can't name one either.
      const checked = await checkCheckoutConfig(crew.worktree, 'merge', { trees: ['HEAD', tip.stdout], worktree: true }, process.env, timeoutMs);
      if ('refused' in checked) return { error: checked.refused };
      const { env } = checked;
      // What the config came to name since the check comes before any other reason: its program may have run.
      const failed = async (why: string) => ({ error: (await checked.after()) ?? why });
      // The board's own merges leave none half-done: this is somebody's, to finish or to undo.
      const midMerge = await git.read(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']);
      if (tooLate(midMerge)) return failed(`could not read whether its crew worktree is in the middle of a merge: ${midMerge.said}`);
      if (midMerge.ok) return failed('its crew worktree is in the middle of another merge: finish that one there, or undo it with git merge --abort');
      const done = await git.read(['merge-base', '--is-ancestor', tip.stdout, 'HEAD']);
      if (tooLate(done)) return failed(`could not read whether ${branch} is merged: ${done.said}`);
      if (done.ok) return { merged: false };
      let dirty: string[];
      try {
        dirty = await changedFiles(crew.worktree);
      } catch (error) {
        return { error: `could not read its crew worktree's status: ${(error as Error).message}` };
      }
      const base = await git.read(['merge-base', 'HEAD', tip.stdout]);
      if (tooLate(base)) return failed(`could not read where ${branch} left its crew branch: ${base.said}`);
      const touched = await git.read(['diff', '--name-only', '--no-renames', '-z', base.ok ? base.stdout : EMPTY_TREE, tip.stdout], env);
      if (!touched.ok) return failed(`could not read what ${branch} changes: ${touched.said}`);
      const files = zPaths(touched.stdout);
      const brought = new Set(files.map(samePath));
      // One that only looks changed, as the disk has another in its place, is no work to wait for.
      let shared: SharedNames;
      try {
        shared = await namesSharedBy(crew, git, base.ok ? base.stdout : EMPTY_TREE, tip.stdout, env);
      } catch (error) {
        return failed(`could not read what of its crew worktree ${branch} deletes: ${(error as Error).message}`);
      }
      const waits = dirty.filter((path) => (brought.has(samePath(path)) && !shared.hidden.has(path)) || shared.changed.includes(path));
      if (waits.length > 0) return { waits };
      const made = await mergeCommit(crew, git, tip.stdout, message, env);
      if ('error' in made) return failed(`could not merge ${branch}: ${made.error}`);
      if ('conflicts' in made) {
        const changed = await checked.after();
        return changed === undefined ? made : { error: changed };
      }
      let left: string;
      try {
        left = await withHeldIndex(crew.repoRoot, crew.worktree, (index) => moveTo(crew, git, made, { env: { ...env, ...index.env }, put: index.put, look: linked }), timeoutMs);
      } catch (error) {
        const changed = await checked.after();
        const why = changed ?? (error as Error).message;
        return error instanceof NamesClash ? { error: why, clash: error.names, ...(changed !== undefined && { config: true }) } : { error: why };
      }
      const changed = await checked.after();
      if (changed !== undefined) return { error: `${branch} merged, but ${[changed, left].filter((each) => each !== '').join('; ')}` };
      return { merged: true, files, ...(left !== '' && { left }) };
    },

    async remove(crew, keepBranch) {
      // Its members' work in progress is in no commit: removing the worktree would delete it.
      // One whose status can't be read is kept, as it may hold some.
      const dirty = existsSync(crew.worktree) ? await changedFiles(crew.worktree).catch((error: Error) => [`(its status: ${error.message})`]) : [];
      if (dirty.length > 0) {
        const inside = new Map((await unsavedReposInside(crew.worktree).catch(() => [])).map(({ path, why }) => [path, why]));
        const named = dirty.slice(0, 5).map((path) => (inside.has(path) ? `${path} (${inside.get(path)})` : path));
        const files = `${dirty.length} ${dirty.length === 1 ? 'file' : 'files'}: ${named.join(', ')}${dirty.length > 5 ? ', …' : ''}`;
        return { why: `its crew worktree ${crew.worktree} has uncommitted changes in ${files}, so the worktree is kept too: commit or drop them, then remove it`, worktree: true };
      }
      const unsaved = keepBranch ? undefined : await unsavedWork(crew.repoRoot, crew.worktree, crew.branch);
      let why = unsaved;
      await removeWorktree(crew.repoRoot, crew.worktree, crew.branch, keepBranch || unsaved !== undefined, { onBranchKept: (kept) => (why = `git can't delete it: ${kept}`) });
      return why === undefined ? undefined : { why, worktree: false };
    },

    uncommitted: changedFiles,
  };
}

/** How long to wait before each further look at a pull request GitHub doesn't show the push on yet: 10 seconds in all. */
const LOOK_AGAIN_MS = [500, 1000, 1500, 3000, 4000];

/** The repo has an open pull request of the crew branch, but GitHub shows it at another commit than the one pushed. */
export class PullRequestAtAnotherCommit extends Error {
  readonly url: string;
  constructor(url: string) {
    super(`${url} is open at another commit than the one pushed`);
    this.url = url;
  }
}

/**
 * Pushes the crew branch to origin, never forced, and opens a draft pull request of it: resolves to its URL. A branch
 * that has moved on at origin is the user's to sort out. `wait` is for tests.
 */
export async function openCrewPullRequest(
  crew: CrewBranch,
  options: { gh: string; repo?: string; title: string; body: string; wait?: (ms: number) => Promise<unknown> },
): Promise<string> {
  const tip = await runGit(crew.worktree, ['rev-parse', '--verify', '--quiet', `refs/heads/${crew.branch}^{commit}`]);
  if (!tip.ok) throw new Error(`could not push ${crew.branch}: ${tip.stderr.trim() || 'there is no such branch'}`);
  const commit = tip.stdout.trim();
  // Git notes what it pushed in the branch's remote-tracking ref.
  await checkRefLinks(crew.worktree, [`refs/remotes/origin/${crew.branch}`]).catch((error: Error) => {
    throw new Error(`could not push ${crew.branch}: ${error.message}`);
  });
  const pushed = await pushBranch(crew.worktree, 'origin', commit, crew.branch);
  if (!pushed.ok) throw new Error(`could not push ${crew.branch}: ${pushed.stderr}`);
  // Only for the `git push` of whoever works in it, so one that can't be set holds nothing up.
  await setUpstream(crew.worktree, crew.branch);
  // One open at that commit is the crew's: a daemon that stopped after opening it, before saving it, opened it, or the
  // builder did, on a branch it shares. One of the same name from a fork may be anyone's. GitHub takes a moment to show
  // a push on a pull request already open, so the repo's own at another commit is looked at again.
  const look = () => trackerCall(() => findOwnOpenPullRequest(crew.branch, commit, { gh: options.gh, cwd: crew.worktree, repo: options.repo }));
  let open = await look();
  for (const ms of LOOK_AGAIN_MS) {
    if (open === undefined || open.atCommit) break;
    await (options.wait ?? sleep)(ms);
    open = await look();
  }
  if (open?.atCommit === false) throw new PullRequestAtAnotherCommit(open.url);
  if (open !== undefined) return open.url;
  return trackerCall(() =>
    createPullRequest({ gh: options.gh, cwd: crew.worktree, repo: options.repo, head: crew.branch, title: options.title, body: options.body, draft: true }),
  );
}

/**
 * The makers whose work reaches `id`: the nearest ones back along the lines into it, through members, loop gates and
 * Your OKs that aren't makers, never along a loop gate's way back.
 */
export function upstreamMakers(lines: readonly PrefabLine[], makers: ReadonlySet<string>, id: string): string[] {
  const found = new Set<string>();
  const seen = new Set([id]);
  const walk = (to: string) => {
    for (const line of lines) {
      if (line.to !== to || line.way === 'again' || seen.has(line.from)) continue;
      seen.add(line.from);
      if (makers.has(line.from)) found.add(line.from);
      else walk(line.from);
    }
  };
  walk(id);
  return [...found];
}

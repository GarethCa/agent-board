// Removing a worktree when an agent has made a link in the shared `.git`: nothing outside the repo may go with it.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { gitCrewBranches } from '../src/crew-branches.ts';
import { runGit } from '../src/git.ts';
import { addDetachedWorktree, addWorktree, agentWorktreePath, moveAside, removalPath, removeLeftover, removeWorktree, unsavedWork, WorktreeRefused } from '../src/worktrees.ts';
import { git, gitRunsBefore, tempDataDir, tempRepo } from './helpers.ts';

/** `worktree.useRelativePaths` came in git 2.48; Ubuntu 24.04 has 2.43. */
const [GIT_MAJOR, GIT_MINOR] = /(\d+)\.(\d+)/.exec(git('.', '--version'))!.slice(1).map(Number);
const RELATIVE_PATHS = GIT_MAJOR! > 2 || GIT_MINOR! >= 48;

/** Shell commands to run just before the line with `before` in the script that deletes an entry: an agent's swap at that moment, every time. */
const swap = vi.hoisted(() => ({ before: '', command: '', placed: false }));
beforeEach(() => void Object.assign(swap, { before: '', command: '', placed: false }));
vi.mock(import('node:child_process'), async (original) => {
  const real = await original();
  const execFile = new Proxy(real.execFile, {
    apply(run, self, [file, args, ...rest]: [string, string[], ...unknown[]]) {
      if (file !== '/bin/sh' || swap.before === '') return Reflect.apply(run, self, [file, args, ...rest]) as unknown;
      const lines = args[1]!.split('\n');
      const at = lines.findIndex((line) => line.includes(swap.before));
      swap.placed = at >= 0;
      if (swap.placed) lines.splice(at, 0, swap.command);
      return Reflect.apply(run, self, [file, [args[0], lines.join('\n'), ...args.slice(2)], ...rest]) as unknown;
    },
  });
  return { ...real, execFile };
});

/** The steps of that script for the entry itself: what each does, its line, and whether the shell is in the entry by then. */
const STEPS = [
  ['the folder is checked', '[ "$(idof .)" = "$1" ]', false],
  ['the entry is looked for', '[ -e "./$2" ]', false],
  ['the entry is gone into', 'cd -P "./$2"', false],
  ['what is in it is deleted', 'empty ./gitdir', true],
  ['what is left is looked at', '"$(ls -A)"', true],
  ['the last of it is deleted', 'rm -f ./gitdir', true],
  ['it is deleted itself', 'rmdir "./$2"', true],
] as const;

/** Its steps for each folder in the entry: what each does, its line, the name the shell is at, and what the removal then says. */
const FOLDER_STEPS = [
  ['it is looked at', '[ -d "$name" ]', './made', /Not all of it could be deleted/],
  ['its id is read', 'found="$(idof "$name")"', './made', /a folder in it, was swapped for something else, which is not deleted/],
  ['it is gone into', 'cd -P "$name"', './made', /a folder in it, was swapped for something else, which is not deleted/],
  ['it is checked', '[ "$(idof .)" = "$found" ]', './made', /Not all of it could be deleted/],
  ['its files are deleted', 'find .', './made', /Not all of it could be deleted/],
  ['a folder in it is gone into', 'cd -P "$name"', './inner', /Not all of it could be deleted/],
  ['it is deleted itself', 'rmdir "$name"', './made', /Not all of it could be deleted/],
] as const;

/** A repo with an agent's worktree, `busy`, and the worktrees folder that is in. */
async function worktreeOf() {
  const repo = tempRepo();
  const worktreesDir = realpathSync(tempDataDir());
  const worktree = agentWorktreePath(worktreesDir, repo, 'busy');
  await addWorktree(repo, worktree, 'busy');
  return { repo, worktreesDir, worktree, entries: join(repo, '.git', 'worktrees') };
}

/** Somebody's folder outside the repo, with a folder of each of `names` in it, and a check that all of it is still there. */
function outsideFolder(...names: string[]) {
  const outside = realpathSync(tempDataDir());
  const files = ['plain.txt', ...['photos', ...names].map((name) => join(name, 'one.txt'))];
  for (const file of files) {
    mkdirSync(join(outside, file, '..'), { recursive: true });
    writeFileSync(join(outside, file), 'mine\n');
  }
  const touched = () => ['.', ...names].map((name) => statSync(join(outside, name), { bigint: true }).mtimeNs);
  const before = touched();
  const expectWhole = () => {
    for (const file of files) expect(existsSync(join(outside, file)), file).toBe(true);
    // Nor is anything of theirs left in the repo under another name.
    expect(readdirSync(outside).sort()).toEqual(['photos', 'plain.txt', ...names].sort());
  };
  /** Nor was anything of theirs moved out and put back. */
  const expectUntouched = () => {
    expectWhole();
    expect(touched()).toEqual(before);
  };
  return { outside, expectWhole, expectUntouched };
}

/** Puts a link to `outside` where the repo's `worktrees` folder was. */
function linkWorktrees(entries: string, outside: string): void {
  renameSync(entries, `${entries}-real`);
  symlinkSync(outside, entries);
}

const asides = (repo: string) => readdirSync(join(repo, '.git')).filter((name) => name.startsWith('worktree-removed-'));

describe('a link at worktrees in the shared .git', () => {
  it.each([true, false])('there from the start, has the removal refused, and nothing deleted (force %s)', async (force) => {
    const { repo, worktree, entries } = await worktreeOf();
    const { outside, expectWhole } = outsideFolder('busy');
    linkWorktrees(entries, outside);
    await expect(removeWorktree(repo, worktree, 'busy', false, { force })).rejects.toThrow(WorktreeRefused);
    await expect(removeWorktree(repo, worktree, 'busy', false, { force })).rejects.toThrow(/worktrees is a link .*nothing is deleted through it/);
    expectWhole();
    expect(existsSync(join(worktree, '.git'))).toBe(true);
    expect(git(repo, 'branch', '--list', '--format=%(refname:short)', 'busy')).toBe('busy');
  });

  it('has the removal refused when the folder is gone already', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    const { outside, expectWhole } = outsideFolder('busy');
    rmSync(worktree, { recursive: true });
    linkWorktrees(entries, outside);
    await expect(removeWorktree(repo, worktree, 'busy')).rejects.toThrow(/is a link/);
    expectWhole();
  });

  it('put there after the last check of an unforced removal has nothing there deleted', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    const { outside, expectUntouched } = outsideFolder('busy');
    // The last git the checks run: the link comes once it has answered.
    gitRunsBefore('ls-files', (real) => `${real} "$@"; mv '${entries}' '${entries}-real'; ln -s '${outside}' '${entries}'; exit 0`);
    await expect(removeWorktree(repo, worktree, 'busy', true, { force: false })).rejects.toThrow(/was swapped for something else, which is not deleted/);
    expectUntouched();
    expect(asides(repo)).toEqual([]);
    expect(readdirSync(`${entries}-real`)).toEqual(['busy']);
  });

  // Root deletes out of a read-only folder all the same.
  it.skipIf(process.getuid?.() === 0)('put there as a forced removal deletes the folder has nothing there deleted', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    const { outside, expectUntouched } = outsideFolder('busy');
    const held = join(worktree, 'held');
    mkdirSync(join(held, 'inner'), { recursive: true });
    chmodSync(held, 0o555);
    const onFolderRetry = () => {
      chmodSync(held, 0o755);
      linkWorktrees(entries, outside);
    };
    await expect(removeWorktree(repo, worktree, 'busy', false, { onFolderRetry })).rejects.toThrow(/was swapped for something else, which is not deleted/);
    expectUntouched();
    expect(asides(repo)).toEqual([]);
    expect(readdirSync(`${entries}-real`)).toEqual(['busy']);
  });

  it('put there late, to a folder with no such entry in it, is told, not taken for an entry already gone', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    const { outside, expectUntouched } = outsideFolder();
    gitRunsBefore('ls-files', (real) => `${real} "$@"; mv '${entries}' '${entries}-real'; ln -s '${outside}' '${entries}'; exit 0`);
    await expect(removeWorktree(repo, worktree, 'busy', true, { force: false })).rejects.toThrow(/was swapped for something else, which is not deleted/);
    expectUntouched();
    expect(readdirSync(`${entries}-real`)).toEqual(['busy']);
  });

  it.each(STEPS)('put there as %s has nothing there deleted, only the entry itself', async (_when, before) => {
    const { repo, worktree, entries } = await worktreeOf();
    const { outside, expectUntouched } = outsideFolder('busy');
    Object.assign(swap, { before, command: `mv '${entries}' '${entries}-real'; ln -s '${outside}' '${entries}'` });
    await removeWorktree(repo, worktree, 'busy', true);
    expect(swap.placed).toBe(true);
    expectUntouched();
    expect(readdirSync(`${entries}-real`)).toEqual([]);
  });

  it('has what a removal cut short left stay', async () => {
    const { repo, worktreesDir, worktree, entries } = await worktreeOf();
    const { outside, expectWhole } = outsideFolder('busy');
    rmSync(join(worktree, '.git'));
    linkWorktrees(entries, outside);
    await expect(removeLeftover(worktreesDir, repo, worktree)).rejects.toThrow(/is a link/);
    expectWhole();
    expect(existsSync(worktree)).toBe(true);
  });

  it("has a crew's branch not checked out again", async () => {
    const repo = tempRepo();
    const branches = gitCrewBranches(realpathSync(tempDataDir()));
    const crew = await branches.cut(repo, 'main');
    const { outside, expectWhole } = outsideFolder(crew.branch);
    rmSync(crew.worktree, { recursive: true });
    linkWorktrees(join(repo, '.git', 'worktrees'), outside);
    await expect(branches.cut(repo, 'main', crew)).rejects.toThrow(/is a link/);
    expectWhole();
    expect(existsSync(crew.worktree)).toBe(false);
  });

  it("is not followed by git's own upkeep after a merge", async () => {
    const { repo, entries } = await worktreeOf();
    git(repo, 'branch', 'side');
    git(repo, 'commit', '--quiet', '--allow-empty', '-m', 'main moves');
    git(repo, 'checkout', '--quiet', 'side');
    git(repo, 'commit', '--quiet', '--allow-empty', '-m', 'side moves');
    // Loose objects past the limit, in the one folder of them git counts.
    for (const [key, value] of [['gc.auto', '1'], ['gc.autoDetach', 'false'], ['maintenance.autoDetach', 'false']] as const) git(repo, 'config', key, value);
    const loose = join(repo, '.git', 'objects', '17');
    mkdirSync(loose, { recursive: true });
    for (const digit of ['1', '2', '3']) writeFileSync(join(loose, digit.repeat(38)), '');
    const { outside, expectWhole } = outsideFolder();
    linkWorktrees(entries, outside);
    expect(await runGit(repo, ['merge', '--quiet', '--no-ff', '--no-edit', 'main'])).toMatchObject({ ok: true });
    expectWhole();
  });
});

describe('another link in the shared .git', () => {
  it('at the entry itself has the removal refused, and nothing deleted', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    const { outside, expectWhole } = outsideFolder('entry');
    renameSync(join(entries, 'busy'), join(entries, '..', 'busy-real'));
    // All git needs to take it for the worktree's.
    for (const name of ['gitdir', 'HEAD']) writeFileSync(join(outside, 'entry', name), readFileSync(join(entries, '..', 'busy-real', name)));
    writeFileSync(join(outside, 'entry', 'commondir'), join(repo, '.git'));
    symlinkSync(join(outside, 'entry'), join(entries, 'busy'));
    await expect(removeWorktree(repo, worktree, 'busy')).rejects.toThrow(/busy is a link/);
    expectWhole();
    expect(existsSync(join(outside, 'entry', 'gitdir'))).toBe(true);
    expect(existsSync(join(worktree, '.git'))).toBe(true);
  });

  it.each(STEPS)('put at the entry as %s has nothing there deleted', async (_when, before, inside) => {
    const { repo, worktree, entries } = await worktreeOf();
    const { outside, expectUntouched } = outsideFolder('busy');
    const entry = join(entries, 'busy');
    Object.assign(swap, { before, command: `mv '${entry}' '${entries}-busy'; ln -s '${join(outside, 'busy')}' '${entry}'` });
    await expect(removeWorktree(repo, worktree, 'busy', true)).rejects.toThrow(/could not delete the repo's record of the worktree/);
    expect(swap.placed).toBe(true);
    expectUntouched();
    // It was in the entry by then, and deleted what is in that.
    expect(readdirSync(`${entries}-busy`).length > 0).toBe(!inside);
  });

  it.each(FOLDER_STEPS)('put at a folder in the entry as %s has nothing there deleted', async (_when, before, at, says) => {
    const { repo, worktree, entries } = await worktreeOf();
    const { outside, expectUntouched } = outsideFolder('inner');
    const folder = join(entries, 'busy', 'made');
    mkdirSync(join(folder, 'inner'), { recursive: true });
    for (const file of ['plain.txt', 'inner/one.txt']) writeFileSync(join(folder, file), 'theirs\n');
    // Only as the script is at that name, and once.
    Object.assign(swap, { before, command: `[ "$name" = ${at} ] && [ ! -L '${folder}' ] && { mv '${folder}' '${entries}-made'; ln -s '${outside}' '${folder}'; }` });
    await expect(removeWorktree(repo, worktree, 'busy', true)).rejects.toThrow(says);
    expect(swap.placed).toBe(true);
    expectUntouched();
    expect(readdirSync(join(entries, 'busy'))).toContain('gitdir');
    // The next removal deletes the link alone, and the rest.
    Object.assign(swap, { before: '' });
    await removeWorktree(repo, worktree, 'busy', true);
    expect(readdirSync(entries)).toEqual([]);
    expectUntouched();
  });

  it("put at worktrees, with an agent's own file for the entry, never has that file put over one there", async () => {
    const { repo, worktree, entries } = await worktreeOf();
    const { outside, expectWhole } = outsideFolder();
    const entry = join(entries, 'busy');
    writeFileSync(join(outside, 'busy'), 'mine\n');
    const file = statSync(join(outside, 'busy'), { bigint: true });
    // The last git the checks run: the file comes once it has answered, and the link as it is found not to be the entry.
    gitRunsBefore('ls-files', (real) => `${real} "$@"; mv '${entry}' '${entries}-busy'; echo theirs > '${entry}'; exit 0`);
    Object.assign(swap, { before: 'cd -P "./$2"', command: `mv '${entries}' '${entries}-real'; ln -s '${outside}' '${entries}'` });
    await expect(removeWorktree(repo, worktree, 'busy', true, { force: false })).rejects.toThrow(/was swapped for something else, which is not deleted/);
    expect(readFileSync(join(outside, 'busy'), 'utf8')).toBe('mine\n');
    expect(statSync(join(outside, 'busy'), { bigint: true }).ino).toBe(file.ino);
    expect(readFileSync(join(`${entries}-real`, 'busy'), 'utf8')).toBe('theirs\n');
    rmSync(join(outside, 'busy'));
    expectWhole();
  });

  it.each(['logs/refs/heads', 'refs/heads'])('at %s has the branch kept, and the file of its name there', async (at) => {
    const { repo, worktree } = await worktreeOf();
    const { outside, expectWhole } = outsideFolder();
    const tip = git(repo, 'rev-parse', 'busy');
    git(repo, 'pack-refs', '--all');
    writeFileSync(join(outside, 'busy'), `${tip}\n`);
    writeFileSync(join(outside, 'main'), `${tip}\n`);
    rmSync(join(repo, '.git', at), { recursive: true });
    symlinkSync(outside, join(repo, '.git', at));
    await expect(removeWorktree(repo, worktree, 'busy')).rejects.toThrow(/could not delete the branch busy: .* through a link/);
    expect(existsSync(join(outside, 'busy'))).toBe(true);
    rmSync(join(outside, 'busy'));
    rmSync(join(outside, 'main'));
    expectWhole();
  });
});

describe('a worktree with another of its repo inside its folder', () => {
  /** `busy`, with one an agent made in it, uncommitted work in that, and a check that neither has lost anything. */
  async function nested() {
    const made = await worktreeOf();
    const inner = join(made.worktree, '.claude', 'worktrees', 'inner');
    git(made.worktree, 'worktree', 'add', '--quiet', '-b', 'inner', inner);
    writeFileSync(join(inner, 'draft.txt'), 'not committed\n');
    const expectBoth = () => {
      expect(readFileSync(join(inner, 'draft.txt'), 'utf8')).toBe('not committed\n');
      expect(git(inner, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('inner');
      expect(git(made.worktree, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('busy');
    };
    return { ...made, inner, expectBoth };
  }

  it('stays, forced, and names the one inside; it goes once that one has', async () => {
    const { repo, worktree, inner, expectBoth } = await nested();
    const removed = removeWorktree(repo, worktree, 'busy', false, { force: true });
    await expect(removed).rejects.toThrow(WorktreeRefused);
    await expect(removed).rejects.toThrow(`the worktree ${inner} is inside it, and would go too. Save what you need from that one, then remove it first: \`git -C ${repo} worktree remove ${inner}\``);
    expectBoth();
    git(repo, 'worktree', 'remove', '--force', inner);
    await removeWorktree(repo, worktree, 'busy', false, { force: true });
    expect(existsSync(worktree)).toBe(false);
  });

  it('has work to lose, though git ignores the one inside; one that is locked is to be unlocked first', async () => {
    const { repo, worktree, inner } = await nested();
    writeFileSync(join(repo, '.git', 'info', 'exclude'), '.claude/worktrees/\n');
    expect(await unsavedWork(repo, worktree, 'busy')).toMatch(`the worktree ${inner} is inside it`);
    git(repo, 'worktree', 'lock', inner);
    expect(await unsavedWork(repo, worktree, 'busy')).toContain(`it is locked, so \`git -C ${repo} worktree unlock ${inner}\`, then \`git -C ${repo} worktree remove ${inner}\``);
  });

  it('is not made: a branch below the name of one whose own has another name now', async () => {
    const repo = tempRepo();
    const worktreesDir = realpathSync(tempDataDir());
    const [outer, inner, deep] = ['feat', 'feat/x', 'feat/y/z'].map((branch) => agentWorktreePath(worktreesDir, repo, branch)) as [string, string, string];
    await addWorktree(repo, outer, 'feat');
    git(outer, 'branch', '-m', 'renamed');
    const refused = `could not create a worktree for ${basename(repo)}: ${inner} would be inside another worktree, ${outer}`;
    await expect(addWorktree(repo, inner, 'feat/x')).rejects.toThrow(refused);
    await expect(addDetachedWorktree(repo, inner, 'renamed')).rejects.toThrow(refused);
    await expect(addWorktree(repo, deep, 'feat/y/z')).rejects.toThrow('would be inside another worktree');
    expect(git(outer, 'status', '--porcelain')).toBe('');
    expect(existsSync(join(outer, 'y'))).toBe(false);
    expect(git(repo, 'branch', '--list', 'feat/*')).toBe('');
    // Its folder deleted by hand, and made again for the next, it is a worktree no more.
    rmSync(outer, { recursive: true });
    await addWorktree(repo, inner, 'feat/x');
    await addWorktree(repo, deep, 'feat/y/z');
    expect(git(deep, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('feat/y/z');
  });

  it('stays, unforced', async () => {
    const { repo, worktree, expectBoth } = await nested();
    await expect(removeWorktree(repo, worktree, 'busy', false, { force: false })).rejects.toThrow(WorktreeRefused);
    expectBoth();
  });

  it('is not moved aside to be deleted later', async () => {
    const { repo, worktreesDir, worktree, inner, expectBoth } = await nested();
    const to = removalPath(worktreesDir, repo, 'session');
    await expect(moveAside(worktreesDir, repo, worktree, to)).rejects.toThrow(`the worktree ${inner} is inside it`);
    expect(existsSync(to)).toBe(false);
    expectBoth();
  });

  it('stays, forced, when its own entry and .git are gone', async () => {
    const { repo, worktree, inner, entries } = await nested();
    rmSync(join(worktree, '.git'));
    rmSync(join(entries, 'busy'), { recursive: true });
    await expect(removeWorktree(repo, worktree, 'busy', false, { force: true })).rejects.toThrow(`the worktree ${inner} is inside it`);
    expect(existsSync(join(inner, 'draft.txt'))).toBe(true);
  });

  it('goes when the one that was inside was deleted by hand, and when one beside it only starts with its name', async () => {
    const { repo, worktreesDir, worktree, inner } = await nested();
    rmSync(inner, { recursive: true });
    const beside = agentWorktreePath(worktreesDir, repo, 'busy-too');
    await addWorktree(repo, beside, 'busy-too');
    await removeWorktree(repo, worktree, 'busy', false, { force: true });
    expect(existsSync(worktree)).toBe(false);
    expect(git(beside, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('busy-too');
  });
});

describe('a link in the worktrees folder', () => {
  /** A worktree at `feat/one`, and a live one at `live/one` with an uncommitted file. */
  async function twoOf() {
    const repo = tempRepo();
    const worktreesDir = realpathSync(tempDataDir());
    const [given, live] = ['feat/one', 'live/one'].map((branch) => agentWorktreePath(worktreesDir, repo, branch)) as [string, string];
    await addWorktree(repo, given, 'feat/one');
    await addWorktree(repo, live, 'live/one');
    const entries = join(repo, '.git', 'worktrees');
    const names = readdirSync(entries).sort();
    const expectLive = () => {
      expect(existsSync(join(live, '.git'))).toBe(true);
      expect(git(live, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('live/one');
      expect(readdirSync(entries).sort()).toEqual(names);
    };
    return { repo, given, live, expectLive };
  }

  it.each([
    ['above the worktree', true],
    ['above the worktree', false],
    ['at the worktree', true],
    ['at the worktree', false],
  ])('%s has the removal refused, and the live worktree it leads to kept (force %s)', async (at, force) => {
    const { repo, given, live, expectLive } = await twoOf();
    const [link, target] = at === 'at the worktree' ? [given, live] : [join(given, '..'), join(live, '..')];
    renameSync(link, `${link}-real`);
    symlinkSync(target, link);
    await expect(removeWorktree(repo, given, 'feat/one', false, { force })).rejects.toThrow(WorktreeRefused);
    await expect(removeWorktree(repo, given, 'feat/one', false, { force })).rejects.toThrow(/is a link, so what it leads to is left as it is/);
    // The repo by a linked path too: its worktrees folder is named after its real one.
    const linked = join(realpathSync(tempDataDir()), 'repo');
    symlinkSync(repo, linked);
    await expect(removeWorktree(linked, given, 'feat/one', false, { force })).rejects.toThrow(/is a link, so what it leads to/);
    expectLive();
    expect(git(repo, 'branch', '--list', '--format=%(refname:short)', 'feat/one')).toBe('feat/one');
  });

  // Root deletes out of a read-only folder all the same.
  it.skipIf(process.getuid?.() === 0)('put there as a removal waits to try again has the live worktree it leads to kept', async () => {
    const { repo, given, live, expectLive } = await twoOf();
    const held = join(given, 'held');
    mkdirSync(join(held, 'inner'), { recursive: true });
    chmodSync(held, 0o555);
    const above = join(given, '..');
    const onFolderRetry = () => {
      chmodSync(held, 0o755);
      renameSync(above, `${above}-real`);
      symlinkSync(join(live, '..'), above);
    };
    await expect(removeWorktree(repo, given, 'feat/one', false, { onFolderRetry, retryDelaysMs: [1] })).rejects.toThrow(/is a link, so what it leads to is left as it is/);
    expectLive();
  });
});

describe('a leftover that is a link to a live worktree', () => {
  it('is refused, and the live one and its entry kept', async () => {
    const { repo, worktreesDir, worktree, entries } = await worktreeOf();
    const left = agentWorktreePath(worktreesDir, repo, 'left');
    symlinkSync(worktree, left);
    await expect(removeLeftover(worktreesDir, repo, left)).rejects.toThrow(/is a link, so what it leads to is left as it is/);
    expect(existsSync(join(worktree, '.git'))).toBe(true);
    expect(readdirSync(entries)).toEqual(['busy']);
  });
});

describe('a worktree removed with no link about', () => {
  it.each([true, false])('goes, with its entry and its branch, and every other entry stays (force %s)', async (force) => {
    const { repo, worktreesDir, worktree, entries } = await worktreeOf();
    const stale = agentWorktreePath(worktreesDir, repo, 'stale');
    await addWorktree(repo, stale, 'stale');
    rmSync(stale, { recursive: true });
    await removeWorktree(repo, worktree, 'busy', false, { force });
    expect(existsSync(worktree)).toBe(false);
    expect(readdirSync(entries)).toEqual(['stale']);
    expect(git(repo, 'branch', '--list', 'busy')).toBe('');
    expect(asides(repo)).toEqual([]);
  });

  it('frees the branch and the path of one whose folder was deleted by hand', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    rmSync(worktree, { recursive: true });
    await removeWorktree(repo, worktree, 'busy');
    expect(readdirSync(entries)).toEqual([]);
    await addWorktree(repo, worktree, 'busy');
    expect(existsSync(join(worktree, '.git'))).toBe(true);
  });

  it('goes from a repo, and a worktrees folder, reached by a linked path', async () => {
    const { repo, worktreesDir, entries } = await worktreeOf();
    const links = realpathSync(tempDataDir());
    symlinkSync(repo, join(links, 'repo'));
    symlinkSync(worktreesDir, join(links, 'worktrees'));
    const worktree = agentWorktreePath(join(links, 'worktrees'), repo, 'busy');
    await removeWorktree(join(links, 'repo'), worktree, 'busy', false, { force: false });
    expect(existsSync(worktree)).toBe(false);
    expect(readdirSync(entries)).toEqual([]);
  });

  it.skipIf(!RELATIVE_PATHS)('goes when git keeps relative paths between the two', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    git(repo, '-c', 'worktree.useRelativePaths=true', 'worktree', 'repair', worktree);
    expect(readFileSync(join(entries, 'busy', 'gitdir'), 'utf8')).toMatch(/^\.\./);
    await removeWorktree(repo, worktree, 'busy', false, { force: false });
    expect(existsSync(worktree)).toBe(false);
    expect(readdirSync(entries)).toEqual([]);
  });

  // Root deletes out of a read-only folder all the same.
  it.skipIf(process.getuid?.() === 0)('goes when a forced removal that failed part way, its .git gone, is tried again', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    const held = join(worktree, 'held');
    mkdirSync(join(held, 'inner'), { recursive: true });
    chmodSync(held, 0o555);
    await expect(removeWorktree(repo, worktree, 'busy', false, { retryDelaysMs: [] })).rejects.toThrow(/could not remove the worktree/);
    chmodSync(held, 0o755);
    // The board deletes it last; something else may not.
    rmSync(join(worktree, '.git'));
    expect(readdirSync(entries)).toEqual(['busy']);
    await expect(removeWorktree(repo, worktree, 'busy', false, { force: false })).rejects.toThrow(WorktreeRefused);
    await removeWorktree(repo, worktree, 'busy');
    expect(existsSync(worktree)).toBe(false);
    expect(readdirSync(entries)).toEqual([]);
    expect(git(repo, 'branch', '--list', 'busy')).toBe('');
  });

  // Root deletes out of a read-only folder all the same.
  it.skipIf(process.getuid?.() === 0)('goes when a removal could delete only some of its entry, and is tried again', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    const held = join(entries, 'busy', 'held');
    mkdirSync(join(held, 'inner'), { recursive: true });
    chmodSync(held, 0o555);
    await expect(removeWorktree(repo, worktree, 'busy')).rejects.toThrow(/could not delete the repo's record of the worktree .*Permission denied/s);
    chmodSync(held, 0o755);
    expect(readdirSync(join(entries, 'busy')).sort()).toEqual(['gitdir', 'held']);
    await removeWorktree(repo, worktree, 'busy');
    expect(readdirSync(entries)).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)('goes when the folder of entries was read-only, once it is not', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    const files = readdirSync(join(entries, 'busy'));
    chmodSync(entries, 0o555);
    await expect(removeWorktree(repo, worktree, 'busy')).rejects.toThrow(/could not delete the repo's record of the worktree .*Permission denied/);
    chmodSync(entries, 0o755);
    expect(readdirSync(join(entries, 'busy'))).toEqual(files);
    await removeWorktree(repo, worktree, 'busy');
    expect(readdirSync(entries)).toEqual([]);
  });

  it('stays, and says why, when folders in its entry are nested far deeper than git nests them', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    mkdirSync(join(entries, 'busy', 'made', ...Array.from({ length: 110 }, () => 'd')), { recursive: true });
    await expect(removeWorktree(repo, worktree, 'busy')).rejects.toThrow(/could not delete the repo's record of the worktree .*Folders nested too deep/);
    expect(readdirSync(join(entries, 'busy'))).toContain('gitdir');
  });

  it('goes with everything in its entry, whatever it is called', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    for (const name of ['-rf', '.hidden', '..two', 'a b', "it's", '$HOME', '*', 'line\nend\n']) {
      mkdirSync(join(entries, 'busy', name, name), { recursive: true });
      writeFileSync(join(entries, 'busy', name, 'gitdir'), '');
      writeFileSync(join(entries, 'busy', name, name, name), '');
    }
    await removeWorktree(repo, worktree, 'busy');
    expect(readdirSync(entries)).toEqual([]);
  });

  it('stays, forced, when its .git names something else', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    writeFileSync(join(worktree, '.git'), `gitdir: ${join(repo, '.git')}\n`);
    await expect(removeWorktree(repo, worktree, 'busy')).rejects.toThrow(/its \.git doesn't name this repo's record of it/);
    expect(existsSync(join(worktree, '.git'))).toBe(true);
    expect(readdirSync(entries)).toEqual(['busy']);
  });

  it.for([true, false])("goes once the repo's folder is renamed by letter case alone, where the disk ignores case (force %s)", async (force, { skip }) => {
    const { repo, worktree } = await worktreeOf();
    const renamed = join(repo, '..', basename(repo).toUpperCase());
    if (!existsSync(renamed)) skip();
    renameSync(repo, renamed);
    await removeWorktree(renamed, worktree, 'busy', false, { force });
    expect(existsSync(worktree)).toBe(false);
    expect(readdirSync(join(renamed, '.git', 'worktrees'))).toEqual([]);
  });

  it('leaves its path free when only its folder was deleted, by hand, and other stale entries as they are', async () => {
    const { repo, worktreesDir, entries } = await worktreeOf();
    const [review, other] = ['busy-review', 'other'].map((name) => agentWorktreePath(worktreesDir, repo, name)) as [string, string];
    for (const path of [review, other]) {
      await addDetachedWorktree(repo, path, 'busy');
      rmSync(path, { recursive: true });
    }
    await addDetachedWorktree(repo, review, 'busy');
    expect(existsSync(join(review, '.git'))).toBe(true);
    expect(readdirSync(entries).sort()).toEqual(['busy', 'busy-review', 'other']);
  });

  it('leaves its path free, its folder deleted by hand, in a repo with no commits', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/none');
    rmSync(worktree, { recursive: true });
    expect(await addWorktree(repo, worktree, 'again')).toBe(true);
    expect(existsSync(join(worktree, '.git'))).toBe(true);
    expect(readdirSync(entries)).toEqual(['busy']);
  });

  it('keeps its path when it is locked, though its folder is gone', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    git(repo, 'worktree', 'lock', worktree);
    rmSync(worktree, { recursive: true });
    await expect(addDetachedWorktree(repo, worktree, 'busy')).rejects.toThrow(/could not create a worktree .*locked/s);
    expect(readdirSync(entries)).toEqual(['busy']);
  });

  it('stays, unforced, while its entry keeps a repo it had inside', async () => {
    const { repo, worktree, entries } = await worktreeOf();
    mkdirSync(join(entries, 'busy', 'modules', 'vendor'), { recursive: true });
    await expect(removeWorktree(repo, worktree, 'busy', false, { force: false })).rejects.toThrow(/another repo inside it/);
    expect(existsSync(join(worktree, '.git'))).toBe(true);
  });
});

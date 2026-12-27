// Deleting a worktree's folder while something puts links in place of folders in it: nothing outside may go with it.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { deleteFolder } from '../src/folder-delete.ts';
import { folderIdAt } from '../src/folder-walk.ts';
import { addWorktree, agentWorktreePath, removeWorktree } from '../src/worktrees.ts';
import { git, tempDataDir, tempRepo } from './helpers.ts';

/** JavaScript to run once, just before the line with `before` in the script that deletes a folder, when it is at the folder `at`. */
const swap = vi.hoisted(() => ({ before: '', at: '', code: '', placed: false }));
beforeEach(() => void Object.assign(swap, { before: '', at: '', code: '', placed: false }));
vi.mock(import('node:child_process'), async (original) => {
  const real = await original();
  const execFile = new Proxy(real.execFile, {
    apply(run, self, [file, args, ...rest]: [string, string[], ...unknown[]]) {
      if (args[0] !== '-e' || swap.before === '' || swap.placed) return Reflect.apply(run, self, [file, args, ...rest]) as unknown;
      const lines = args[1]!.split('\n');
      const line = lines.findIndex((each) => each.includes(swap.before));
      swap.placed = line >= 0;
      if (swap.placed) lines.splice(line, 0, `if (!globalThis.swapped && trail.at(-1) === ${JSON.stringify(swap.at)}) { globalThis.swapped = true; ${swap.code} }`);
      return Reflect.apply(run, self, [file, [args[0], lines.join('\n'), ...args.slice(2)], ...rest]) as unknown;
    },
  });
  return { ...real, execFile };
});

/** What the script does at a folder in the one it deletes, and the line that does it. */
const STEPS = [
  ['it is looked at', 'const found = lstatSync(name'],
  ['it is gone into', 'process.chdir(String(name))'],
  ['it is checked', 'if (here() !== idOf(found))'],
  ['what is in it is listed', 'for (const entry of readdirSync'],
  ['it is left', "process.chdir('..')"],
  ['the folder above is checked', 'if (here() !== id)'],
  ['it is deleted itself', "unless(['ENOENT'], () => rmdirSync(name));"],
] as const;

const FILES = ['one.txt', 'two.txt', 'inner/one.txt', 'inner/two.txt'];

/** A folder with a folder `made` in it, both holding `FILES`, and a `.git` file. */
function folderToDelete() {
  const from = realpathSync(tempDataDir());
  const folder = join(from, 'agents', 'busy');
  for (const file of FILES.flatMap((each) => [each, join('made', each)])) write(join(folder, file));
  write(join(folder, '.git'));
  return { from, folder, made: join(folder, 'made'), remove: (id = folderIdAt(folder)!) => deleteFolder(from, ['agents', 'busy'], id) };
}

function write(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, 'mine\n');
}

/** Somebody's folder outside, with files of the same names, and a check that nothing in it was deleted, or moved and put back. */
function outsideFolder() {
  const outside = realpathSync(tempDataDir());
  for (const file of FILES) write(join(outside, file));
  const inner = join(outside, 'inner');
  const before = statSync(inner, { bigint: true }).mtimeNs;
  const expectWhole = () => {
    for (const file of FILES) expect(existsSync(join(outside, file)), file).toBe(true);
    expect(statSync(inner, { bigint: true }).mtimeNs).toBe(before);
  };
  return { outside, expectWhole };
}

/** Has `made` moved to `to` and a link to `outside` put in its place, just before the script's line with `before`. */
function swapAt(before: string, made: string, to: string, outside: string): void {
  const code = `const fs = require('node:fs'); fs.renameSync(${JSON.stringify(made)}, ${JSON.stringify(to)}); fs.symlinkSync(${JSON.stringify(outside)}, ${JSON.stringify(made)});`;
  Object.assign(swap, { before, at: basename(made), code });
}

describe('a folder swapped for a link as the folder it is in is deleted', () => {
  it.each(STEPS)('leads nowhere when it is swapped as %s', async (_when, before) => {
    const { made, remove, folder } = folderToDelete();
    const { outside, expectWhole } = outsideFolder();
    swapAt(before, made, `${made}-real`, outside);
    await expect(remove()).rejects.toThrow(/was swapped for something else, which is not deleted|not a directory/);
    expect(swap.placed).toBe(true);
    expectWhole();
    // Tried again, the link goes as a link.
    await remove();
    expect(existsSync(folder)).toBe(false);
    expectWhole();
  });

  it.each(STEPS.slice(2, 5))('leads nowhere when it is moved outside, and the script with it, as %s', async (_when, before) => {
    const { made, remove, folder } = folderToDelete();
    const { outside, expectWhole } = outsideFolder();
    swapAt(before, made, join(outside, 'moved'), outside);
    await expect(remove()).rejects.toThrow(/was swapped for something else, which is not deleted/);
    expect(swap.placed).toBe(true);
    expectWhole();
    expect(existsSync(join(folder, '.git'))).toBe(true);
  });

  it('leads nowhere when it is on the way to the folder deleted', async () => {
    const { from, folder, remove } = folderToDelete();
    const { outside, expectWhole } = outsideFolder();
    mkdirSync(join(outside, 'busy'));
    write(join(outside, 'busy', 'one.txt'));
    const id = folderIdAt(folder);
    renameSync(join(from, 'agents'), join(from, 'agents-real'));
    symlinkSync(outside, join(from, 'agents'));
    await expect(remove(id)).rejects.toThrow(`${join(from, 'agents')} was swapped for something else, which is not deleted`);
    await expect(remove(folderIdAt(join(outside, 'busy')))).rejects.toThrow(/was swapped/);
    expectWhole();
    expect(existsSync(join(outside, 'busy', 'one.txt'))).toBe(true);
  });

  it('leads nowhere when another folder is where the one to delete was', async () => {
    const { folder, remove } = folderToDelete();
    const id = folderIdAt(folder);
    renameSync(folder, `${folder}-real`);
    write(join(folder, 'one.txt'));
    await expect(remove(id)).rejects.toThrow(`${folder} was swapped for something else, which is not deleted`);
    expect(readdirSync(folder)).toEqual(['one.txt']);
  });

  it.each([true, false])('leads nowhere as a worktree is removed (force %s)', async (force) => {
    const repo = tempRepo();
    const worktree = agentWorktreePath(realpathSync(tempDataDir()), repo, 'busy');
    await addWorktree(repo, worktree, 'busy');
    // Ignored, so that an unforced removal takes it too.
    writeFileSync(join(repo, '.git', 'info', 'exclude'), 'made\nmade-real\n');
    const made = join(worktree, 'made');
    for (const file of FILES) write(join(made, file));
    const { outside, expectWhole } = outsideFolder();
    swapAt('process.chdir(String(name))', made, `${made}-real`, outside);
    const removed = removeWorktree(repo, worktree, 'busy', false, { force, retryDelaysMs: [1] });
    if (force) await removed;
    else await expect(removed).rejects.toThrow(/could not remove the worktree .*made was swapped for something else, which is not deleted/);
    expect(swap.placed).toBe(true);
    expectWhole();
    expect(existsSync(worktree)).toBe(!force);
    expect(git(repo, 'branch', '--list', '--format=%(refname:short)', 'busy')).toBe(force ? '' : 'busy');
  });
});

describe('a folder deleted with nothing else about', () => {
  it('goes, with all that is in it: links as links, odd names, empty and deep folders', async () => {
    const { folder, remove } = folderToDelete();
    const { outside, expectWhole } = outsideFolder();
    symlinkSync(outside, join(folder, 'link'));
    symlinkSync(join(outside, 'one.txt'), join(folder, 'made', 'link.txt'));
    symlinkSync('nowhere', join(folder, 'dangling'));
    for (const name of ['-rf', '..two', 'a b', "it's", '$HOME', '*', 'line\nend\n', 'żółć', 'made/.git']) write(join(folder, name, name));
    mkdirSync(join(folder, ...Array.from({ length: 300 }, () => 'd')), { recursive: true });
    await remove();
    expect(existsSync(folder)).toBe(false);
    expectWhole();
  });

  // Root reads and deletes all the same.
  it.skipIf(process.getuid?.() === 0)('stops at what it may not delete, saying which, and keeps its .git', async () => {
    const { folder, made, remove } = folderToDelete();
    const held = join(made, 'inner');
    chmodSync(held, 0o555);
    onTestFinished(() => {
      if (existsSync(held)) chmodSync(held, 0o755);
    });
    const error = await remove().catch((thrown: NodeJS.ErrnoException) => thrown);
    expect(error).toMatchObject({ code: 'EACCES', syscall: 'unlink', path: expect.stringMatching(/made\/inner\/(one|two)\.txt$/) });
    expect((error as Error).message).toBe(`EACCES: permission denied, unlink '${(error as NodeJS.ErrnoException).path}'`);
    expect(readFileSync(join(folder, '.git'), 'utf8')).toBe('mine\n');
    chmodSync(held, 0o000);
    await expect(remove()).rejects.toMatchObject({ code: 'EACCES', path: held });
    chmodSync(held, 0o755);
    await remove();
    expect(existsSync(folder)).toBe(false);
  });

  it('keeps its .git when something is written there meanwhile', async () => {
    const { folder, remove } = folderToDelete();
    Object.assign(swap, { before: "if (readdirSync('.').some(", at: 'busy', code: "require('node:fs').writeFileSync('new.txt', '');" });
    await expect(remove()).rejects.toMatchObject({ code: 'ENOTEMPTY', path: folder });
    expect(readdirSync(folder).sort()).toEqual(['.git', 'new.txt']);
  });
});

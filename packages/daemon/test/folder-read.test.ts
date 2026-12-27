// Files copied out of a folder somebody may be writing in, on temporary folders: no link leads out of it, one put there as
// the files are read included. The somebody is run by the reading process itself, just before one of its own steps.
import { spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { copiesFor, copyFiles, COPIED_BYTES, COPIES_BYTES, namesOnDisk } from '../src/folder-read.ts';
import { folderIdAt } from '../src/folder-walk.ts';
import { filesAt, gitCommand } from '../src/git.ts';
import { git, tempDataDir, tempRepo } from './helpers.ts';

/** What the process that reads the folder runs first. */
const first = vi.hoisted(() => ({ script: '' }));
vi.mock('../src/folder-walk.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/folder-walk.ts')>();
  return { ...real, walkFolders: ((script, ...rest) => real.walkFolders(first.script + script, ...rest)) satisfies typeof real.walkFolders };
});
afterEach(() => {
  first.script = '';
});

/** Has `theirs` run each time, or only `once`, just before the process does `step` of `of` with `name`. */
function before(of: 'fs' | 'process' | 'child_process', step: string, name: string, theirs: string, once = true) {
  first.script = `{
    const fs = require('node:fs');
    const of = require('node:${of}');
    const real = of.${step};
    let done = false;
    of.${step} = (...args) => {
      if (!(done && ${once}) && String(args[0]) === '${name}') { done = true; ${theirs} }
      return real.apply(of, args);
    };
  }`;
}

/** Names as a disk that folds case alone has them, for files in ASCII. */
const lower = (name: string) => name.toLowerCase();

/** The git that hashes large files, writing to `repo`, and an hour to do it in. */
const hashing = (repo: string) => [gitCommand('.', [`--git-dir=${join(repo, '.git')}`, filesAt('.')]), Date.now() + 3_600_000, true] as const;

/** A folder with `docs/a.md`, a folder outside it with an `a.md` too, and what reading paths in the first finds. */
function folders() {
  const [folder, outside] = [realpathSync(tempDataDir()), realpathSync(tempDataDir())];
  mkdirSync(join(folder, 'docs'));
  writeFileSync(join(folder, 'docs/a.md'), 'ours');
  writeFileSync(join(outside, 'a.md'), 'theirs');
  const into = tempDataDir();
  const repo = tempRepo();
  const read = (...paths: string[]) => copyFiles(folder, folderIdAt(folder)!, paths, into, lower, ...hashing(repo));
  return { folder, outside, into, repo, read };
}

it('copies a file, and finds a link, what is behind it, and what is gone', async () => {
  const { folder, outside, read } = folders();
  symlinkSync(outside, join(folder, 'link'));
  const found = await read('docs/a.md', 'link', 'link/a.md', 'docs/b.md', 'no/b.md', 'docs/a.md/b.md', 'docs');
  expect([...found.values()].map(({ is }) => is)).toEqual(['file', 'link', 'behind a link', 'gone', 'gone', 'gone', 'folder']);
  const [file, link] = [found.get('docs/a.md'), found.get('link')];
  expect(file?.is === 'file' && 'copy' in file && readFileSync(join(file.copy, 'docs/a.md'), 'utf8')).toBe('ours');
  expect(link?.is === 'link' && readFileSync(link.text, 'utf8')).toBe(outside);
});

it.each(['../a.md', 'docs/../../a.md', 'docs/..', '..', './docs/a.md', 'docs//a.md', '/docs/a.md', ''])('makes and opens nothing when one of the paths is %j', async (path) => {
  const { into, read } = folders();
  await expect(read('docs/a.md', path)).rejects.toThrow(`${JSON.stringify(path)} isn't a path in the folder`);
  expect(readdirSync(into)).toEqual([]);
});

it('stops at a folder a link takes the place of as it goes in', async () => {
  const { folder, outside, into, read } = folders();
  before('process', 'chdir', 'docs', `fs.renameSync('docs', 'was'); fs.symlinkSync(${JSON.stringify(outside)}, 'docs');`);
  await expect(read('docs/a.md')).rejects.toThrow(`${join(folder, 'docs')} was swapped for something else, which is not read`);
  expect(() => readFileSync(join(into, '0/docs/a.md'))).toThrow(/ENOENT/);
});

it('finds the link that takes the place of a file as it is opened, and reads nothing through it', async () => {
  const { outside, into, read } = folders();
  before('fs', 'openSync', 'a.md', `fs.unlinkSync('a.md'); fs.symlinkSync(${JSON.stringify(join(outside, 'a.md'))}, 'a.md');`);
  expect((await read('docs/a.md')).get('docs/a.md')?.is).toBe('link');
  expect(() => readFileSync(join(into, '0/docs/a.md'))).toThrow(/ENOENT/);
});

it('gives up on a name that is a link each time it is opened and a file each time the link is read', async () => {
  const { folder, read } = folders();
  before('fs', 'openSync', 'a.md', `fs.rmSync('a.md'); fs.symlinkSync('x', 'a.md');`, false);
  const open = first.script;
  before('fs', 'readlinkSync', 'a.md', `fs.rmSync('a.md'); fs.writeFileSync('a.md', 'ours');`, false);
  first.script += open;
  await expect(read('docs/a.md')).rejects.toThrow(`${join(folder, 'docs/a.md')} was swapped for something else`);
});

it('reads nothing from another folder put in the place of the one it was told of', async () => {
  const { outside, into, repo } = folders();
  await expect(copyFiles(outside, '1:1', ['a.md'], into, lower, ...hashing(repo))).rejects.toThrow(/was swapped/);
});

it('finds a pipe and a socket to be neither a file nor a folder', async () => {
  const { folder, read } = folders();
  spawnSync('mkfifo', [join(folder, 'pipe')]);
  // Killed, it leaves the socket's name behind. By a bare name, as a socket's path may be no longer than about 100 bytes.
  spawnSync(process.execPath, ['-e', "require('node:net').createServer().listen('socket', () => process.kill(process.pid, 'SIGKILL'))"], { cwd: folder });
  expect(statSync(join(folder, 'socket')).isSocket()).toBe(true);
  expect([...(await read('pipe', 'socket', 'docs/a.md')).values()].map(({ is }) => is)).toEqual(['other', 'other', 'file']);
});

it('has git hash a large file as it was opened, with no copy, whatever takes its place then', async () => {
  const { folder, outside, into, repo, read } = folders();
  const [large, theirs] = [join(folder, 'docs/large.bin'), join(outside, 'a.md')];
  writeFileSync(large, 'x'.repeat(COPIED_BYTES + 1));
  const id = git(repo, 'hash-object', large);
  before('child_process', 'spawnSync', 'git', `fs.unlinkSync('large.bin'); fs.symlinkSync(${JSON.stringify(theirs)}, 'large.bin');`);
  expect((await read('docs/large.bin')).get('docs/large.bin')).toEqual({ is: 'file', blob: id });
  expect(git(repo, 'cat-file', '-s', id)).toBe(String(COPIED_BYTES + 1));
  expect(readdirSync(join(into, '0/docs'))).toEqual([]);
});

it("says what git said when it can't hash a large file", async () => {
  const { folder, into } = folders();
  writeFileSync(join(folder, 'large.bin'), 'x'.repeat(COPIED_BYTES + 1));
  await expect(copyFiles(folder, folderIdAt(folder)!, ['large.bin'], into, lower, ...hashing(tempDataDir()))).rejects.toThrow(/git hash-object failed: fatal: not a git repository/);
});

it('copies no more at once than there is to be room for, however many names a file has, and all in the end', async () => {
  const { folder, repo } = folders();
  const names = Array.from({ length: Math.ceil(COPIES_BYTES / COPIED_BYTES) + 5 }, (_, n) => `docs/${n}`);
  writeFileSync(join(folder, names[0]!), '');
  truncateSync(join(folder, names[0]!), COPIED_BYTES);
  for (const name of names.slice(1)) linkSync(join(folder, names[0]!), join(folder, name));
  let left = names;
  let rounds = 0;
  for (; left.length > 0; rounds += 1) {
    const into = tempDataDir();
    const found = await copyFiles(folder, folderIdAt(folder)!, left, into, lower, ...hashing(repo));
    expect(readdirSync(join(into, '0/docs')).length * COPIED_BYTES).toBeLessThanOrEqual(COPIES_BYTES);
    expect(found.size).toBeGreaterThan(0);
    left = left.filter((name) => !found.has(name));
  }
  expect(rounds).toBe(2);
});

it('fails when the attributes on the way to one file leave no room for it', async () => {
  const { folder, read } = folders();
  mkdirSync(join(folder, 'docs/in'));
  writeFileSync(join(folder, 'docs/in/a.md'), 'ours');
  for (const at of ['docs', 'docs/in']) {
    writeFileSync(join(folder, at, '.gitattributes'), '');
    truncateSync(join(folder, at, '.gitattributes'), 0.625 * COPIES_BYTES);
  }
  await expect(read('docs/in/a.md')).rejects.toThrow(/the \.gitattributes files on the way are too large/);
});

it('keeps names that are one on the disk in copies of their own', () => {
  const keyOf = (name: string) => name.normalize('NFC').toLowerCase();
  expect(copiesFor(['Docs/a', 'docs/b', 'Docs/c', 'README', 'readme', 'e\u0301', '\u00e9'], keyOf)).toEqual([0, 1, 0, 0, 1, 0, 1]);
  expect(copiesFor(['a/b', 'a/c', 'd'], keyOf)).toEqual([0, 0, 0]);
});

it("asks the disk about names a few at a time, and the daemon's other work goes on meanwhile", async () => {
  let turns = 0;
  const other = setInterval(() => (turns += 1), 0);
  const keyOf = await namesOnDisk(tempDataDir(), Array.from({ length: 2000 }, (_, n) => `\u00e9${n}/x`));
  clearInterval(other);
  expect(turns).toBeGreaterThan(5);
  expect(keyOf('\u00e91')).not.toBe(keyOf('\u00e92'));
});

it('says which name the disk would not make a file for, with its control characters escaped', async () => {
  const folder = tempDataDir();
  // A folder in the file's place.
  mkdirSync(join(folder, '\u00e9\u009b\n'));
  await expect(namesOnDisk(folder, ['\u00e9\u009b\n'])).rejects.toThrow(/^couldn't make a file named "\u00e9\\u009b\\n": EISDIR$/);
});

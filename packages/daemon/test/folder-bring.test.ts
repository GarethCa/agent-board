// Files are put in a folder an agent may be writing in, through no link that leads out of it.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { filesToBring } from '../src/folder-bring.ts';
import { folderIdAt } from '../src/folder-walk.ts';
import { tempDataDir } from './helpers.ts';

/** What the process that changes the folder runs first: somebody else's step, put just before or after one of its own. */
const first = vi.hoisted(() => ({ script: '' }));
vi.mock('../src/folder-walk.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/folder-walk.ts')>();
  return { ...real, walkFolders: ((script, ...rest) => real.walkFolders(first.script + script, ...rest)) satisfies typeof real.walkFolders };
});
afterEach(() => {
  first.script = '';
});

/** Has `theirs` run once, just `when` the process does `step` (of `node:fs`) with `name` as the argument at `at`. */
function meanwhile(when: 'before' | 'after', step: 'openSync' | 'renameSync', [at, name]: [number, string], theirs: string) {
  first.script = `{
    const fs = require('node:fs');
    const real = fs.${step};
    let done = false;
    fs.${step} = (...args) => {
      const isIt = !done && String(args[${at}]) === '${name}';
      const run = () => { done = true; ${theirs} };
      if (isIt && '${when}' === 'before') run();
      const result = real(...args);
      if (isIt && '${when}' === 'after') run();
      return result;
    };
  }`;
}

/** A folder to change, with `d/old` in it; one with what to bring, `d/new`; and one outside with somebody's `old` and `new`. */
function folders() {
  const at = realpathSync(tempDataDir());
  const [folder, made, outside] = [join(at, 'folder'), join(at, 'made'), join(at, 'outside')];
  for (const each of [join(folder, 'd'), join(made, 'd'), outside]) mkdirSync(each, { recursive: true });
  writeFileSync(join(folder, 'd', 'old'), 'old\n');
  writeFileSync(join(made, 'd', 'new'), 'new\n', { mode: 0o755 });
  for (const name of ['old', 'new']) writeFileSync(join(outside, name), 'theirs\n');
  return {
    folder,
    made,
    outside,
    /** `meanwhile` runs between the look and the rest. */
    bring: async (gone: string[] = [], id = folderIdAt(folder)!, meanwhile = () => {}) => {
      const files = filesToBring(folder, id, { made, gone, lists: at });
      await files.look();
      meanwhile();
      return files.put();
    },
    expectSame: () => {
      expect(readdirSync(outside).sort()).toEqual(['new', 'old']);
      for (const name of ['old', 'new']) expect(readFileSync(join(outside, name), 'utf8')).toBe('theirs\n');
    },
  };
}

describe('files brought into a folder', () => {
  it('are copied with their modes, and those gone deleted', async () => {
    const { folder, bring } = folders();
    await bring(['d/old', 'never/there']);
    expect(readdirSync(join(folder, 'd'))).toEqual(['new']);
    expect(statSync(join(folder, 'd', 'new')).mode & 0o111).toBe(0o111);
  });

  it.each(['../outside/old', 'd/../../outside/old', '..', 'd//old'])('are not brought when one of those gone is %j', async (path) => {
    const { folder, bring, expectSame } = folders();
    await expect(bring(['d/old', path])).rejects.toThrow(`${JSON.stringify(path)} isn't a path in the folder`);
    expect(readdirSync(join(folder, 'd'))).toEqual(['old']);
    expectSame();
  });

  it('replace a link at their own name, writing nothing through it', async () => {
    const { folder, outside, bring, expectSame } = folders();
    symlinkSync(join(outside, 'new'), join(folder, 'd', 'new'));
    await bring();
    expectSame();
    expect(lstatSync(join(folder, 'd', 'new')).isFile()).toBe(true);
    expect(readFileSync(join(folder, 'd', 'new'), 'utf8')).toBe('new\n');
  });

  it.each([['brought', [], /d is in the way: move or delete it$/], ['deleted', ['e/old'], /was swapped for something else, which is not written in/]])('are not %s through a link in the place of a folder', async (_, gone, why) => {
    const { folder, outside, bring, expectSame } = folders();
    symlinkSync(outside, join(folder, gone.length > 0 ? 'e' : 'd2'));
    if (gone.length === 0) {
      renameSync(join(folder, 'd'), join(folder, 'd1'));
      renameSync(join(folder, 'd2'), join(folder, 'd'));
    }
    await expect(bring([...gone])).rejects.toThrow(why);
    expectSame();
  });

  it('are not brought into a folder that took its place', async () => {
    const { folder, outside, bring } = folders();
    await expect(bring(['d/old'], folderIdAt(outside)!)).rejects.toMatchObject({ message: expect.stringMatching(/was swapped/), changed: false });
    expect(existsSync(join(folder, 'd', 'old'))).toBe(true);
    expect(existsSync(join(folder, 'd', 'new'))).toBe(false);
  });

  it('stop at a folder with a file in it where one is to be, and take the place of an empty one', async () => {
    const { folder, bring } = folders();
    mkdirSync(join(folder, 'd', 'new', 'theirs'), { recursive: true });
    writeFileSync(join(folder, 'd', 'new', 'theirs', 'file'), 'theirs\n');
    await expect(bring(['d/old'])).rejects.toMatchObject({ message: `${join(folder, 'd/new/theirs/file')} is in the way: move or delete it`, changed: false });
    expect(readdirSync(join(folder, 'd')).sort()).toEqual(['new', 'old']);
    unlinkSync(join(folder, 'd', 'new', 'theirs', 'file'));
    await bring(['d/old']);
    expect(readdirSync(join(folder, 'd'))).toEqual(['new']);
    expect(readFileSync(join(folder, 'd', 'new'), 'utf8')).toBe('new\n');
  });

  it.each([
    ['a folder a file', ['d/new/a', 'd/new/b/c'], 'd/new'],
    ['a file a folder', ['d'], 'd/new'],
  ])('can make %s, and undo it', async (_, gone, path) => {
    const { folder, made, bring } = folders();
    unlinkSync(join(folder, 'd', 'old'));
    if (gone.length === 1) rmdirSync(join(folder, 'd'));
    for (const each of gone) {
      mkdirSync(dirname(join(folder, each)), { recursive: true });
      writeFileSync(join(folder, each), `${each}\n`);
    }
    // Copied last, and can't be: nothing may be made in the folder it goes in.
    mkdirSync(join(folder, 'z'));
    mkdirSync(join(made, 'z'));
    writeFileSync(join(made, 'z', 'last'), 'new\n');
    const before = readdirSync(folder, { recursive: true }).sort();
    chmodSync(join(folder, 'z'), 0o555);
    await expect(bring([...gone])).rejects.toMatchObject({ message: expect.stringMatching(/^EACCES: .*z\/last'$/), changed: false });
    chmodSync(join(folder, 'z'), 0o755);
    expect(readdirSync(folder, { recursive: true }).sort()).toEqual(before);
    for (const each of gone) expect(readFileSync(join(folder, each), 'utf8')).toBe(`${each}\n`);
    await bring([...gone]);
    expect(readdirSync(folder, { recursive: true }).sort()).toEqual(['d', 'd/new', 'z', 'z/last']);
    expect(readFileSync(join(folder, path), 'utf8')).toBe('new\n');
  });

  it.each([
    ['written to', 'd/new', (file: string) => writeFileSync(file, 'saved\n')],
    ['saved as a new file', 'd/new', (file: string) => { writeFileSync(`${file}~`, 'saved\n'); renameSync(`${file}~`, file); }],
    ['to be deleted, and written to', 'd/old', (file: string) => writeFileSync(file, 'saved\n')],
  ])('stop at one %s since the look, with none changed', async (_, path, save) => {
    const { folder, bring } = folders();
    writeFileSync(join(folder, 'd', 'new'), 'before\n');
    const before = { 'd/old': 'old\n', 'd/new': 'before\n', [path]: 'saved\n' };
    await expect(bring(['d/old'], undefined, () => save(join(folder, path)))).rejects.toMatchObject({
      message: `${join(folder, path)} was changed meanwhile, and is left as it is`,
      changed: false,
    });
    for (const [each, text] of Object.entries(before)) expect(readFileSync(join(folder, each), 'utf8')).toBe(text);
    expect(readdirSync(join(folder, 'd')).sort()).toEqual(['new', 'old']);
  });

  it('stop at one made since the look where none was', async () => {
    const { folder, bring } = folders();
    await expect(bring([], undefined, () => writeFileSync(join(folder, 'd', 'new'), 'saved\n'))).rejects.toMatchObject({ changed: false });
    expect(readFileSync(join(folder, 'd', 'new'), 'utf8')).toBe('saved\n');
  });

  it.each([['written to', true], ['made', false]])('stop at one %s while its new text is copied, after the last look at them all', async (_, isThere) => {
    const { folder, made, bring } = folders();
    const [file, pipe] = [join(folder, 'd', 'slow'), join(made, 'd', 'slow')];
    if (isThere) writeFileSync(file, 'before\n');
    // Opened to write only once the copy has it open to read.
    execFileSync('mkfifo', [pipe]);
    const brought = bring();
    const failed = expect(brought).rejects.toThrow(`${file} was changed meanwhile, and is left as it is`);
    const source = await open(pipe, 'w');
    writeFileSync(file, 'saved\n');
    await source.writeFile('new\n');
    await source.close();
    await failed;
    expect(readFileSync(file, 'utf8')).toBe('saved\n');
    expect(readdirSync(join(folder, 'd')).filter((name) => name.startsWith('.agent-board-'))).toEqual([]);
  });

  it('stop at one written to once some are in, and put those back', async () => {
    const { folder, made, bring } = folders();
    // Copied in the order of their names, so `new` before `slow`, which waits here.
    execFileSync('mkfifo', [join(made, 'd', 'slow')]);
    const failed = expect(bring(['d/old'])).rejects.toMatchObject({ message: `${join(folder, 'd', 'slow')} was changed meanwhile, and is left as it is`, changed: false });
    const source = await open(join(made, 'd', 'slow'), 'w');
    writeFileSync(join(folder, 'd', 'slow'), 'saved\n');
    await source.close();
    await failed;
    expect(readdirSync(join(folder, 'd')).sort()).toEqual(['old', 'slow']);
    expect(readFileSync(join(folder, 'd', 'old'), 'utf8')).toBe('old\n');
    expect(readFileSync(join(folder, 'd', 'slow'), 'utf8')).toBe('saved\n');
  });

  it.each([['brought', 'd/new', []], ['deleted', 'd/old', ['d/old']]])('put back one to be %s that was written to as it was moved aside', async (_, path, gone) => {
    const { folder, bring } = folders();
    writeFileSync(join(folder, path), 'before\n');
    const name = path.slice(2);
    meanwhile('after', 'renameSync', [0, name], `fs.appendFileSync(args[1], 'saved\\n');`);
    await expect(bring([...gone])).rejects.toMatchObject({ message: `${join(folder, path)} was changed meanwhile, and is left as it is`, changed: false });
    expect(readFileSync(join(folder, path), 'utf8')).toBe('before\nsaved\n');
    expect(readdirSync(join(folder, 'd')).filter((each) => each.startsWith('.agent-board-'))).toEqual([]);
  });

  it.each([
    ['as it was', '', 'before\n'],
    ['written to as well', `fs.appendFileSync(fs.readdirSync('.').find((each) => each.startsWith('.agent-board-') && fs.readFileSync(each, 'utf8') === 'before\\n'), 'saved\\n');`, 'before\nsaved\n'],
  ])('keep both when one is made at the name of one moved aside, %s, and say where that is', async (_, also, kept) => {
    const { folder, bring } = folders();
    writeFileSync(join(folder, 'd', 'new'), 'before\n');
    meanwhile('before', 'openSync', [0, 'new'], `fs.writeFileSync('new', 'theirs\\n'); ${also}`);
    const error = await bring().then(() => undefined, (failure: Error & { changed: boolean }) => failure);
    expect(error).toMatchObject({ changed: true });
    const aside = /is left as it is: d\/new as it was before is beside it, as (\.agent-board-[0-9a-f-]+)$/.exec(error!.message)?.[1];
    expect(readdirSync(join(folder, 'd')).sort()).toEqual([aside, 'new', 'old']);
    expect(readFileSync(join(folder, 'd', 'new'), 'utf8')).toBe('theirs\n');
    expect(readFileSync(join(folder, 'd', aside!), 'utf8')).toBe(kept);
  });

  it('leave one of them that was saved before all were in, when they are put back, and say where the one before it is', async () => {
    const { folder, made, bring } = folders();
    writeFileSync(join(folder, 'd', 'new'), 'before\n');
    execFileSync('mkfifo', [join(made, 'd', 'slow')]);
    const failure = bring().then(() => undefined, (error: Error & { changed: boolean }) => error);
    const source = await open(join(made, 'd', 'slow'), 'w');
    for (const name of ['new', 'slow']) writeFileSync(join(folder, 'd', name), 'saved\n');
    await source.close();
    const error = await failure;
    expect(error).toMatchObject({ changed: true });
    const aside = /slow was changed meanwhile, and is left as it is: d\/new has what was saved there since; d\/new as it was before is beside it, as (\S+)$/.exec(error!.message)?.[1];
    expect(readdirSync(join(folder, 'd')).sort()).toEqual([aside, 'new', 'old', 'slow']);
    expect(readFileSync(join(folder, 'd', 'new'), 'utf8')).toBe('saved\n');
    expect(readFileSync(join(folder, 'd', aside!), 'utf8')).toBe('before\n');
  });

  it('stop at an old one that a program with it open writes to once it is moved aside, and put it back with what was written', async () => {
    const { folder, made, bring } = folders();
    writeFileSync(join(folder, 'd', 'new'), 'before\n');
    const theirs = await open(join(folder, 'd', 'new'), 'a');
    // Copied after `new`, and waits here.
    execFileSync('mkfifo', [join(made, 'd', 'slow')]);
    const failed = expect(bring()).rejects.toMatchObject({ message: `${join(folder, 'd', 'new')} was changed meanwhile, and is left as it is`, changed: false });
    const source = await open(join(made, 'd', 'slow'), 'w');
    await theirs.writeFile('saved\n');
    await theirs.close();
    await source.close();
    await failed;
    expect(readdirSync(join(folder, 'd')).sort()).toEqual(['new', 'old']);
    expect(readFileSync(join(folder, 'd', 'new'), 'utf8')).toBe('before\nsaved\n');
  });

  it.each([
    ['is written to after the last look at it', `fs.appendFileSync(two, 'saved\\n');`, 'two\nsaved\n', 'and was written to meanwhile'],
    ["can't be deleted", `if (name === two) throw Object.assign(new Error('EPERM: no'), { code: 'EPERM' });`, 'two\n', '(EPERM)'],
  ])('are all in when an old one %s, which alone is left, and named', async (_, theirs, kept, why) => {
    const { folder, bring } = folders();
    for (const name of ['one', 'two', 'three']) writeFileSync(join(folder, 'd', name), `${name}\n`);
    // Before each old file is deleted, of which `two` is neither the first nor the last.
    first.script = `{
      const fs = require('node:fs');
      const real = fs.unlinkSync;
      let two;
      let done = false;
      fs.unlinkSync = (name) => {
        two ??= fs.readdirSync('.').find((each) => each.startsWith('.agent-board-') && fs.readFileSync(each, 'utf8') === 'two\\n');
        if (!done || name === two) { done = true; ${theirs} }
        return real(name);
      };
    }`;
    const left = await bring(['d/one', 'd/two', 'd/three']);
    const [aside, ...others] = readdirSync(join(folder, 'd')).sort();
    expect(others).toEqual(['new', 'old']);
    expect(left).toBe(`d/two as it was before is beside it, as ${aside}${why.startsWith('(') ? ' ' : ', '}${why}`);
    expect(readFileSync(join(folder, 'd', aside!), 'utf8')).toBe(kept);
  });

  it('are all in when a folder left empty can not be removed, which stays', async () => {
    const { folder, made, bring } = folders();
    mkdirSync(join(folder, 'closed', 'sub'), { recursive: true });
    writeFileSync(join(folder, 'closed', 'sub', 'gone'), 'before\n');
    chmodSync(join(folder, 'closed'), 0o555);
    try {
      expect(await bring(['closed/sub/gone', 'd/old'])).toBe('');
      expect(readdirSync(join(folder, 'closed', 'sub'))).toEqual([]);
      expect(readdirSync(join(folder, 'd'))).toEqual(readdirSync(join(made, 'd')));
    } finally {
      chmodSync(join(folder, 'closed'), 0o755);
    }
  });

  it('give no file outside a second name in the folder, whichever step on one of its files a link to it is swapped in before', async () => {
    let step = 0;
    for (let isSwapped = true; isSwapped; step += 1) {
      const { folder, made, outside, bring, expectSame } = folders();
      const [theirs, swapped] = [join(outside, 'new'), join(outside, '..', 'swapped')];
      // Copied last, and can't be, so that the steps that undo the others are among those tried.
      for (const each of [folder, made]) mkdirSync(join(each, 'z'));
      writeFileSync(join(made, 'z', 'last'), 'new\n');
      chmodSync(join(folder, 'z'), 0o555);
      first.script = `if (process.argv[1].startsWith('["put"')) {
        const fs = require('node:fs');
        const { lstatSync, symlinkSync, unlinkSync, writeFileSync } = fs;
        let left = ${step};
        for (const name of ['linkSync', 'openSync', 'renameSync', 'unlinkSync']) {
          const real = fs[name];
          fs[name] = (...args) => {
            const file = String(args[0]);
            if (!file.includes('/') && lstatSync(file, { throwIfNoEntry: false })?.isFile() && left-- === 0) {
              unlinkSync(file);
              symlinkSync(${JSON.stringify(theirs)}, file);
              writeFileSync(${JSON.stringify(swapped)}, '');
            }
            return real(...args);
          };
        }
      }`;
      await expect(bring(['d/old'])).rejects.toThrow();
      expectSame();
      expect(statSync(theirs).nlink, `step ${step}`).toBe(1);
      isSwapped = existsSync(swapped);
    }
    // One moved aside and put back, one brought and taken out again, and a last time with no step left.
    expect(step).toBeGreaterThan(4);
  });

  it('stop at one saved while it is written, and leave all of what was saved', async () => {
    const { folder, bring } = folders();
    // Its size is then not what was written, whichever of the two came first.
    meanwhile('after', 'openSync', [0, 'new'], `fs.writeFileSync('new', 'saved\\n');`);
    await expect(bring(['d/old'])).rejects.toMatchObject({ message: `${join(folder, 'd/new')} was changed meanwhile, and is left as it is: d/new has what was saved there since`, changed: true });
    expect(readdirSync(join(folder, 'd')).sort()).toEqual(['new', 'old']);
    expect(readFileSync(join(folder, 'd', 'new'), 'utf8')).toBe('saved\nnew\n');
  });

  it('can be a link, which is taken out again when a later one fails', async () => {
    const { folder, made, bring } = folders();
    symlinkSync('nowhere', join(made, 'd', 'link'));
    mkdirSync(join(folder, 'z'));
    mkdirSync(join(made, 'z'));
    writeFileSync(join(made, 'z', 'last'), 'new\n');
    chmodSync(join(folder, 'z'), 0o555);
    await expect(bring()).rejects.toMatchObject({ changed: false });
    expect(readdirSync(join(folder, 'd'))).toEqual(['old']);
    chmodSync(join(folder, 'z'), 0o755);
    await bring();
    expect(readlinkSync(join(folder, 'd', 'link'))).toBe('nowhere');
  });

  it('can be one deleted under a name that differs only in case', async () => {
    const { folder, bring } = folders();
    writeFileSync(join(folder, 'd', 'NEW'), 'before\n');
    await bring(['d/NEW']);
    expect(readdirSync(join(folder, 'd')).sort()).toEqual(['new', 'old']);
    expect(readFileSync(join(folder, 'd', 'new'), 'utf8')).toBe('new\n');
  });

  it('can be two names of one file', async () => {
    const { folder, bring } = folders();
    linkSync(join(folder, 'd', 'old'), join(folder, 'd', 'new'));
    await bring(['d/old']);
    expect(readdirSync(join(folder, 'd'))).toEqual(['new']);
    expect(readFileSync(join(folder, 'd', 'new'), 'utf8')).toBe('new\n');
  });
});

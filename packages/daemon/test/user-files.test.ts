import { chmodSync, linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isInside, rewriteWhole, withPlainFile } from '../src/user-files.ts';
import { namedPipe, tempDataDir } from './helpers.ts';

describe('isInside', () => {
  it('is true only of a path in the folder, whatever its name starts with', () => {
    for (const path of ['/work/tree/a', '/work/tree/a/b', '/work/tree/..drafts', '/work/tree/..drafts/a', '/work/tree/a/../b']) expect(isInside('/work/tree', path), path).toBe(true);
    for (const path of ['/work/tree', '/work/tree/', '/work', '/', '/work/other', '/work/tree-2/a', '/work/tree/../other', '/work/tree/..']) expect(isInside('/work/tree', path), path).toBe(false);
  });
});

describe('reading a plain file', () => {
  it('reads only a plain file whose path goes through no link, neither its own name nor a folder', () => {
    const folder = realpathSync(tempDataDir());
    const at = (...names: string[]) => join(folder, ...names);
    const read = (path: string) => withPlainFile(path, (file) => readFileSync(file, 'utf8'));
    mkdirSync(at('docs'));
    writeFileSync(at('docs', 'plan.md'), 'one');
    symlinkSync(at('docs', 'plan.md'), at('link.md'));
    symlinkSync(at('docs'), at('linked'));

    expect(read(at('docs', 'plan.md'))).toBe('one');
    expect(() => read(at('link.md'))).toThrow('its path goes through a link');
    expect(() => read(at('linked', 'plan.md'))).toThrow('its path goes through a link');
    expect(() => read(at('docs'))).toThrow('it is not a plain file');
    expect(() => read(namedPipe(at('pipe.md')))).toThrow('it is not a plain file');
    expect(() => read(at('missing.md'))).toThrow('ENOENT');
  });
});

describe('rewriting a plain file', () => {
  /** A worktree with `docs/plan.md`, and a folder elsewhere with a `plan.md` of its own. */
  const folders = () => {
    const worktree = realpathSync(tempDataDir());
    const outside = realpathSync(tempDataDir());
    const docs = join(worktree, 'docs');
    mkdirSync(docs);
    writeFileSync(join(docs, 'plan.md'), 'one');
    writeFileSync(join(outside, 'plan.md'), 'outside');
    return { worktree, outside, docs, path: join(docs, 'plan.md') };
  };

  it('writes what is made of the file, whole and in its mode, and leaves nothing beside it', () => {
    const { docs, path } = folders();
    chmodSync(path, 0o640);
    // A second name for the old file: still the old text, as the new one is put in its place and not written into it.
    linkSync(path, join(docs, 'before.md'));

    const stat = rewriteWhole(path, (file) => `${readFileSync(file, 'utf8')} two`);

    expect(readFileSync(path, 'utf8')).toBe('one two');
    expect(statSync(path).mode & 0o777).toBe(0o640);
    expect(stat).toMatchObject({ mtimeMs: statSync(path).mtimeMs, size: 7 });
    expect(readFileSync(join(docs, 'before.md'), 'utf8')).toBe('one');
    expect(readdirSync(docs).sort()).toEqual(['before.md', 'plan.md']);
  });

  it('writes in the folder it read from, though the folder is swapped for a link before the write', () => {
    const { worktree, outside, docs, path } = folders();
    rewriteWhole(path, () => {
      renameSync(docs, join(worktree, 'moved'));
      symlinkSync(outside, docs);
      return 'the user’s';
    });
    expect(readFileSync(join(outside, 'plan.md'), 'utf8')).toBe('outside');
    expect(readdirSync(outside)).toEqual(['plan.md']);
    expect(readFileSync(join(worktree, 'moved', 'plan.md'), 'utf8')).toBe('the user’s');
  });

  it('writes nowhere when the folder is deleted, or its folder is a link already', () => {
    const { worktree, outside, docs, path } = folders();
    expect(() =>
      rewriteWhole(path, () => {
        rmSync(docs, { recursive: true });
        symlinkSync(outside, docs);
        return 'the user’s';
      }),
    ).toThrow('ENOENT');
    expect(() => rewriteWhole(join(worktree, 'docs', 'plan.md'), () => 'the user’s')).toThrow('its path goes through a link');
    expect(readFileSync(join(outside, 'plan.md'), 'utf8')).toBe('outside');
    expect(readdirSync(outside)).toEqual(['plan.md']);
  });

  it('leaves the file as it was when nothing can be made of it', () => {
    const { docs, path } = folders();
    expect(() =>
      rewriteWhole(path, () => {
        throw new Error('it changed');
      }),
    ).toThrow('it changed');
    expect(readFileSync(path, 'utf8')).toBe('one');
    expect(readdirSync(docs)).toEqual(['plan.md']);
  });

  it('refuses on a disk that has no path to an open folder, and says so', () => {
    const { outside, docs, path } = folders();
    const refusal = "files on this disk can't be saved from here: its format doesn't let agent-board check where the file goes";
    // Stand-ins for one: nothing at such a path, and another folder at it.
    for (const through of [join(outside, 'missing'), outside]) {
      expect(() => rewriteWhole(path, () => 'the user’s', () => through)).toThrow(refusal);
    }
    expect(readFileSync(path, 'utf8')).toBe('one');
    expect(readdirSync(docs)).toEqual(['plan.md']);
    expect(readdirSync(outside)).toEqual(['plan.md']);
    expect(readFileSync(join(outside, 'plan.md'), 'utf8')).toBe('outside');
  });
});

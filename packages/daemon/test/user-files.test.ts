import { chmodSync, linkSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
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
    ).toThrow(`the folder ${docs} is gone: it was moved or deleted since the file was shown`);
    expect(() => rewriteWhole(join(worktree, 'docs', 'plan.md'), () => 'the user’s')).toThrow('its path goes through a link');
    expect(readFileSync(join(outside, 'plan.md'), 'utf8')).toBe('outside');
    expect(readdirSync(outside)).toEqual(['plan.md']);
  });

  /** What a refused `save` says, word for word. */
  const refusalOf = (save: () => unknown): string => {
    try {
      save();
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error('it was not refused');
  };
  /** Takes the permissions of the folder or file at `path` down to `mode` until the test ends. */
  const restrict = (path: string, mode: number) => {
    const before = statSync(path).mode;
    chmodSync(path, mode);
    onTestFinished(() => chmodSync(path, before));
  };

  it('names the real folder or file it has no permission for, and never the path or the file it writes through', () => {
    const { docs, path } = folders();
    restrict(docs, 0o500);
    expect(refusalOf(() => rewriteWhole(path, () => 'the user’s'))).toBe(`writing in the folder ${docs} failed: permission denied`);
    chmodSync(docs, 0o600);
    expect(refusalOf(() => rewriteWhole(path, () => 'the user’s'))).toBe(`reading the file ${path} failed: permission denied`);
    chmodSync(docs, 0o300);
    expect(refusalOf(() => rewriteWhole(path, () => 'the user’s'))).toBe(`opening the folder ${docs} failed: permission denied`);
    chmodSync(docs, 0o700);
    restrict(path, 0o000);
    expect(refusalOf(() => rewriteWhole(path, () => 'the user’s'))).toBe(`reading the file ${path} failed: permission denied`);
    expect(readdirSync(docs)).toEqual(['plan.md']);
  });

  it('says so of a file it cannot put the new one over, and leaves nothing beside it', () => {
    const { docs, path } = folders();
    const refusal = refusalOf(() =>
      rewriteWhole(path, () => {
        rmSync(path);
        mkdirSync(join(path, 'inside'), { recursive: true });
        return 'the user’s';
      }),
    );
    expect(refusal).toBe(`replacing the file ${path} failed: illegal operation on a directory`);
    expect(readdirSync(docs)).toEqual(['plan.md']);
  });

  it('says why the write failed, not why what it wrote could not be cleared away', () => {
    const { docs, path } = folders();
    restrict(docs, 0o700);
    // With no permission for the folder at all, clearing away fails too.
    const refusal = refusalOf(() =>
      rewriteWhole(path, () => {
        chmodSync(docs, 0o000);
        return 'the user’s';
      }),
    );
    expect(refusal).toBe(`writing in the folder ${docs} failed: permission denied`);
  });

  it('says the folder is gone, whenever it went', () => {
    const gone = (docs: string) => `the folder ${docs} is gone: it was moved or deleted since the file was shown`;
    const before = folders();
    rmSync(before.docs, { recursive: true });
    expect(refusalOf(() => rewriteWhole(before.path, () => 'the user’s'))).toBe(gone(before.docs));

    // As it is opened: macOS's path to it leads nowhere then.
    const opened = folders();
    const deleted = refusalOf(() =>
      rewriteWhole(opened.path, () => 'the user’s', () => {
        rmSync(opened.docs, { recursive: true });
        return join(opened.outside, 'missing');
      }),
    );
    expect(deleted).toBe(gone(opened.docs));

    // Linux's path still leads to a deleted folder, which holds nothing: a folder moved and emptied stands in for one.
    const linux = folders();
    const moved = join(linux.worktree, 'moved');
    const emptied = refusalOf(() =>
      rewriteWhole(linux.path, () => 'the user’s', () => {
        renameSync(linux.docs, moved);
        rmSync(join(moved, 'plan.md'));
        return moved;
      }),
    );
    expect(emptied).toBe(gone(linux.docs));
    expect(readdirSync(moved)).toEqual([]);

    const during = folders();
    const midway = refusalOf(() =>
      rewriteWhole(during.path, () => {
        rmSync(during.docs, { recursive: true });
        return 'the user’s';
      }),
    );
    expect(midway).toBe(gone(during.docs));
  });

  it('does not call the folder gone when it can not look for it', () => {
    const { worktree, docs, path } = folders();
    onTestFinished(() => chmodSync(worktree, 0o700));
    const save = () =>
      rewriteWhole(path, () => {
        rmSync(docs, { recursive: true });
        chmodSync(worktree, 0o000);
        return 'two';
      });
    expect(save).toThrow(`writing in the folder ${docs} failed: no such file or directory`);
  });

  it('names the file when its name is too long to save it, and leaves it as it was', () => {
    const { docs } = folders();
    const long = join(docs, `${'a'.repeat(230)}.md`);
    writeFileSync(long, 'one');
    expect(() => rewriteWhole(long, () => 'two')).toThrow(new Error(`the file ${long} can't be saved from here: its name is too long`));
    expect(readFileSync(long, 'utf8')).toBe('one');
    expect(readdirSync(docs)).toHaveLength(2);
  });

  it('says the file is gone when only it is', () => {
    const { docs, path } = folders();
    rmSync(path);
    expect(refusalOf(() => rewriteWhole(path, () => 'the user’s'))).toBe('the file is gone: it was moved or deleted since it was shown');
    expect(readdirSync(docs)).toEqual([]);
  });

  it('hands on the very error `rewrite` throws, a system one too', () => {
    const { outside, path } = folders();
    for (const thrown of [new Error('it changed'), Object.assign(new Error('ENOENT: its own words'), { errno: -2, code: 'ENOENT', syscall: 'open', path: join(outside, 'x') })]) {
      let caught: unknown;
      try {
        rewriteWhole(path, () => {
          throw thrown;
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBe(thrown);
    }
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

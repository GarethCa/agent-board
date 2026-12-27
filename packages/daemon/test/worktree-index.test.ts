// The index of a worktree, held under git's own lock and put in place from a copy, through no link.
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { withHeldIndex } from '../src/worktree-index.ts';
import { git, tempDataDir, tempRepo } from './helpers.ts';

/** A repo, where its own checkout keeps its index, and a file outside it. */
function repoOf() {
  const repo = realpathSync(tempRepo());
  const outside = join(realpathSync(tempDataDir()), 'theirs');
  writeFileSync(outside, 'theirs\n');
  return { repo, outside, index: join(repo, '.git', 'index'), lock: join(repo, '.git', 'index.lock') };
}

describe('a held index', () => {
  it('is put in place as the copy is each time, with the lock held till the end', async () => {
    const { repo, index, lock } = repoOf();
    await withHeldIndex(repo, repo, async ({ env, put }) => {
      for (const text of ['one', 'two']) {
        writeFileSync(env.GIT_INDEX_FILE, text);
        await put();
        expect(readFileSync(index, 'utf8')).toBe(text);
        expect(existsSync(lock)).toBe(true);
      }
    });
    expect(existsSync(lock)).toBe(false);
  });

  it('is put in place of a link made there meanwhile, not through it', async () => {
    const { repo, outside, index } = repoOf();
    await withHeldIndex(repo, repo, async ({ put }) => {
      rmSync(index);
      symlinkSync(outside, index);
      await put();
    });
    expect(readFileSync(outside, 'utf8')).toBe('theirs\n');
    expect(lstatSync(index).isFile()).toBe(true);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it("is not written once its lock is another's, which is left there", async () => {
    const { repo, index, lock } = repoOf();
    const before = readFileSync(index);
    const held = withHeldIndex(repo, repo, async ({ env, put }) => {
      writeFileSync(env.GIT_INDEX_FILE, 'ours');
      rmSync(lock);
      writeFileSync(lock, 'theirs');
      await put();
    });
    await expect(held).rejects.toThrow(/its index\.lock was taken away/);
    expect(readFileSync(index)).toEqual(before);
    expect(readFileSync(lock, 'utf8')).toBe('theirs');
  });
});

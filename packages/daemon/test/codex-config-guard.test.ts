import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { guardCodexConfig } from '../src/codex-config-guard.ts';
import { tempDataDir } from './helpers.ts';

function guarded(cwd: string, worktree: string) {
  const onFound = vi.fn<(path: string) => void>();
  const guard = guardCodexConfig(cwd, worktree, onFound);
  onTestFinished(() => guard.stop());
  return { guard, onFound };
}

describe('the Codex config guard', () => {
  it('reports a .codex that appears in the start folder, once', async () => {
    const worktree = tempDataDir();
    const { onFound } = guarded(worktree, worktree);

    mkdirSync(join(worktree, '.codex'));
    writeFileSync(join(worktree, '.codex', 'hooks.json'), '{}');

    await vi.waitFor(() => expect(onFound).toHaveBeenCalledWith(join(worktree, '.codex')), { timeout: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(onFound).toHaveBeenCalledTimes(1);
  });

  it('reports a .codex symlink that appears in a folder above the start folder', async () => {
    const worktree = tempDataDir();
    mkdirSync(join(worktree, 'apps', 'web'), { recursive: true });
    const { onFound } = guarded(join(worktree, 'apps', 'web'), worktree);

    symlinkSync('/nowhere', join(worktree, 'apps', '.codex'));

    await vi.waitFor(() => expect(onFound).toHaveBeenCalledWith(join(worktree, 'apps', '.codex')), { timeout: 5_000 });
  });

  it('reports one above the folder a start folder given through a link really is, even once that link has gone', async () => {
    const worktree = tempDataDir();
    mkdirSync(join(worktree, 'apps', 'web'), { recursive: true });
    const linked = join(tempDataDir(), 'web');
    symlinkSync(join(worktree, 'apps', 'web'), linked);
    const { guard, onFound } = guarded(linked, worktree);
    rmSync(linked);
    guard.check();
    expect(onFound).not.toHaveBeenCalled();

    mkdirSync(join(worktree, '.codex'));

    await vi.waitFor(() => expect(onFound).toHaveBeenCalledWith(join(worktree, '.codex')), { timeout: 5_000 });
  });

  it('reports one above where a start folder that is a link out of the worktree leads', async () => {
    const worktree = tempDataDir();
    const repo = tempDataDir();
    mkdirSync(join(repo, 'docs'));
    writeFileSync(join(repo, '.git'), 'gitdir: elsewhere');
    symlinkSync(join(repo, 'docs'), join(worktree, 'ext'));
    const { onFound } = guarded(join(worktree, 'ext'), worktree);
    expect(onFound).not.toHaveBeenCalled();

    mkdirSync(join(repo, '.codex'));

    await vi.waitFor(() => expect(onFound).toHaveBeenCalledWith(join(repo, '.codex')), { timeout: 5_000 });
  });

  it('reports one in a repo made after it started, above where a start folder that is a link out of the worktree leads', () => {
    const worktree = tempDataDir();
    const above = tempDataDir();
    mkdirSync(join(above, 'sub'));
    symlinkSync(join(above, 'sub'), join(worktree, 'out'));
    const { guard, onFound } = guarded(join(worktree, 'out'), worktree);
    // In no repo, a folder above is none of Codex's. Where the start folder is stays as it was, though its link goes.
    mkdirSync(join(above, '.codex'));
    rmSync(join(worktree, 'out'));
    guard.check();
    expect(onFound).not.toHaveBeenCalled();

    mkdirSync(join(above, '.git'));
    writeFileSync(join(above, '.git', 'HEAD'), 'ref: refs/heads/main');
    guard.check();

    expect(onFound).toHaveBeenCalledWith(join(realpathSync(above), '.codex'));
  });

  it('ignores other files, and a .codex deeper than the start folder', async () => {
    const worktree = tempDataDir();
    mkdirSync(join(worktree, 'src'));
    const { guard, onFound } = guarded(worktree, worktree);

    writeFileSync(join(worktree, 'notes.md'), 'x');
    mkdirSync(join(worktree, 'src', '.codex'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    guard.check();

    expect(onFound).not.toHaveBeenCalled();
  });

  it('finds config on a check even without a watch event, and never after it is stopped', () => {
    const worktree = tempDataDir();
    const { guard, onFound } = guarded(worktree, worktree);
    guard.stop();
    mkdirSync(join(worktree, '.codex'));
    guard.check();
    expect(onFound).not.toHaveBeenCalled();

    const other = tempDataDir();
    const second = guarded(other, other);
    second.guard.stop();
    const third = guarded(other, other);
    mkdirSync(join(other, '.codex'));
    third.guard.check();
    expect(third.onFound).toHaveBeenCalledWith(join(other, '.codex'));
  });

  it('fails closed on a folder it cannot watch', () => {
    const worktree = tempDataDir();
    const { onFound } = guarded(join(worktree, 'missing'), worktree);
    expect(onFound).toHaveBeenCalledWith(expect.stringContaining("can't be watched"));
  });

  it('fails closed on a start folder that is not in the worktree', () => {
    const elsewhere = tempDataDir();
    const { onFound } = guarded(elsewhere, tempDataDir());
    expect(onFound).toHaveBeenCalledWith(join(elsewhere, '.codex'));
  });
});

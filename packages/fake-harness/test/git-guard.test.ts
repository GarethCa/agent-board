import { afterAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { assertCoreConfigUnchanged, coreConfigOf, leakedGitVars, scrubGitEnv } from '../src/index.ts';
import { removeTempDirs, tempDir } from './run-fake.ts';

afterAll(removeTempDirs);

/** A helper as the suites write them: git run in `cwd` with whatever env it is handed. */
function initBare(cwd: string, env: NodeJS.ProcessEnv): void {
  execFileSync('git', ['-C', cwd, 'init', '--quiet', '--bare'], { env, stdio: 'ignore' });
}

function newRepo(): string {
  const repo = tempDir('git-guard-repo-');
  execFileSync('git', ['init', '--quiet', repo], { env: scrubGitEnv({ ...process.env }), stdio: 'ignore' });
  return repo;
}

describe('git guard', () => {
  it('starts the worker with no repo-locating variables', () => {
    expect(leakedGitVars(process.env)).toEqual([]);
  });

  it('refuses a helper that hands git a GIT_DIR, which would turn the repo bare', () => {
    const repo = newRepo();
    const elsewhere = tempDir('git-guard-elsewhere-');
    const before = coreConfigOf(repo);

    expect(() => initBare(elsewhere, { ...process.env, GIT_DIR: `${repo}/.git` })).toThrow(/GIT_DIR/);
    expect(() => execFileSync('sh', ['-c', 'git init --bare'], { cwd: elsewhere, env: { ...process.env, GIT_WORK_TREE: elsewhere } })).toThrow(/GIT_WORK_TREE/);

    assertCoreConfigUnchanged(repo, before);
  });

  it("lets git have a copy of a test repo's config as its GIT_COMMON_DIR, but not a repo's own folder, nor a copy for this checkout", () => {
    const repo = newRepo();
    const copyFor = (objects: string) => {
      const copy = tempDir('git-guard-copy-');
      writeFileSync(join(copy, 'config'), '[core]\n\tbare = false\n');
      symlinkSync(objects, join(copy, 'objects'));
      return copy;
    };
    const common = execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim();
    const leaked = (dir: string) => leakedGitVars({ GIT_COMMON_DIR: dir });
    expect(leaked(copyFor(join(repo, '.git', 'objects')))).toEqual([]);
    expect(leaked(join(repo, '.git'))).toEqual(['GIT_COMMON_DIR']);
    // In the temp folder, this checkout looks like any test's repo.
    if (!realpathSync(common).startsWith(realpathSync(tmpdir()) + sep)) expect(leaked(copyFor(resolve(common, 'objects')))).toEqual(['GIT_COMMON_DIR']);
    expect(leaked('/nowhere')).toEqual(['GIT_COMMON_DIR']);
    expect(leakedGitVars({ GIT_DIR: join(repo, '.git'), GIT_COMMON_DIR: copyFor(join(repo, '.git', 'objects')) })).toEqual(['GIT_DIR']);
  });

  it("lets git have the daemon's copy of an index as its GIT_INDEX_FILE, but not a repo's own index, nor one anywhere else", () => {
    const leaked = (file: string) => leakedGitVars({ GIT_INDEX_FILE: file });
    const copies = mkdtempSync(join(tmpdir(), 'git-index-'));
    onTestFinished(() => rmSync(copies, { recursive: true, force: true }));
    expect(leaked(join(copies, 'index'))).toEqual([]);
    expect(leaked(join(newRepo(), '.git', 'index'))).toEqual(['GIT_INDEX_FILE']);
    expect(leaked(join(tempDir('git-guard-other-'), 'index'))).toEqual(['GIT_INDEX_FILE']);
    expect(leaked(join(copies, 'none', 'git-index-gone', 'index'))).toEqual(['GIT_INDEX_FILE']);
    expect(leaked('.git/index')).toEqual(['GIT_INDEX_FILE']);
  });

  it("knows a test repo's config copy where the test points TMPDIR at a folder that isn't there", () => {
    const copy = tempDir('git-guard-copy-');
    writeFileSync(join(copy, 'config'), '');
    symlinkSync(join(newRepo(), '.git', 'objects'), join(copy, 'objects'));
    vi.stubEnv('TMPDIR', join(copy, 'none'));
    onTestFinished(() => void vi.unstubAllEnvs());

    expect(leakedGitVars({ GIT_COMMON_DIR: copy })).toEqual([]);
  });

  it('lets the same helper run with a scrubbed env', () => {
    const elsewhere = tempDir('git-guard-scrubbed-');

    expect(() => initBare(elsewhere, scrubGitEnv({ ...process.env, GIT_DIR: '/nowhere/.git' }))).not.toThrow();
  });

  it('fails the run when the repo goes bare behind the guard', () => {
    const repo = newRepo();
    const before = coreConfigOf(repo);
    execFileSync('git', ['-C', repo, 'config', 'core.bare', 'true'], { env: scrubGitEnv({ ...process.env }) });

    expect(() => assertCoreConfigUnchanged(repo, before)).toThrow(/core\.bare true/);
  });

  it('ignores config that is not core, which a concurrent worker legitimately writes', () => {
    const repo = newRepo();
    const before = coreConfigOf(repo);
    execFileSync('git', ['-C', repo, 'config', 'branch.x.remote', 'origin'], { env: scrubGitEnv({ ...process.env }) });

    expect(() => assertCoreConfigUnchanged(repo, before)).not.toThrow();
  });

  it('marks a config git could not read in time as unreadable, not as empty', () => {
    expect(coreConfigOf(newRepo(), 1)).toEqual({ unreadable: expect.stringMatching(/ETIMEDOUT/) });
  });

  it('skips the check, with a warning, when either snapshot could not be read, instead of reporting a leak', () => {
    const repo = newRepo();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(() => assertCoreConfigUnchanged(repo, { unreadable: 'ETIMEDOUT' })).not.toThrow();
      expect(() => assertCoreConfigUnchanged(repo, coreConfigOf(repo), 1)).not.toThrow();
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls[0]![0]).toMatch(/could not read this checkout's core git config .*ETIMEDOUT.*skipped/);
    } finally {
      warn.mockRestore();
    }
  });
});

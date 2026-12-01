import { spawn } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { addDetachedWorktree, addWorktree, agentWorktreePath, localBaseBranch, removeWorktree, unsavedWork } from '../src/worktrees.ts';
import { git, gitWritesBefore, tempDataDir, tempRepo, userGitConfig } from './helpers.ts';

/** A repo and a worktree of it, in the folder an agent's would be in. */
async function worktreeOf(branch = 'busy'): Promise<{ repo: string; worktree: string }> {
  const repo = tempRepo();
  const worktree = agentWorktreePath(tempDataDir(), repo, branch);
  await addWorktree(repo, worktree, branch);
  return { repo, worktree };
}

/** Starts a process that keeps creating files in the worktree until killed; resolves once it has written the first. */
async function startWriter(worktree: string): Promise<{ stop(): void }> {
  const deep = join(worktree, 'out', 'deep');
  mkdirSync(deep, { recursive: true });
  const script = `const fs=require('fs');const d=${JSON.stringify(deep)};const end=Date.now()+60000;let i=0;while(Date.now()<end){try{fs.mkdirSync(d,{recursive:true});fs.writeFileSync(d+'/f'+i++,'x');}catch{}}`;
  const writer = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
  const stop = () => void writer.kill('SIGKILL');
  onTestFinished(stop);
  await vi.waitFor(() => expect(existsSync(deep) && readdirSync(deep).length).toBeGreaterThan(0), { timeout: 10_000, interval: 10 });
  return { stop };
}

/** Makes a folder that nothing inside can be deleted from, until the test ends. */
function lockFolder(worktree: string): void {
  const locked = join(worktree, 'locked');
  mkdirSync(locked);
  mkdirSync(join(locked, 'inner'));
  chmodSync(locked, 0o555);
  onTestFinished(() => chmodSync(locked, 0o755));
}

describe('removeWorktree', () => {
  it.each([false, true])('removes a worktree a process keeps writing into, once it stops (keepBranch %s)', async (keepBranch) => {
    const { repo, worktree } = await worktreeOf();
    const writer = await startWriter(worktree);
    const retries: string[] = [];
    await removeWorktree(repo, worktree, 'busy', keepBranch, {
      onFolderRetry: (error) => {
        retries.push(error.message);
        writer.stop();
      },
    });
    // Git had let go of the folder and then failed on the files, so the folder was deleted again after a pause.
    expect(retries.length).toBeGreaterThan(0);
    expect(existsSync(worktree)).toBe(false);
    expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(worktree);
    expect(git(repo, 'branch', '--list', 'busy')).toBe(keepBranch ? 'busy' : '');
  });

  // Root deletes out of a read-only folder all the same.
  it.skipIf(process.getuid?.() === 0)('gives up with the reason once the retries are used up, leaving the folder', async () => {
    const { repo, worktree } = await worktreeOf();
    lockFolder(worktree);
    const retries: string[] = [];
    await expect(removeWorktree(repo, worktree, 'busy', false, { retryDelaysMs: [10, 10], onFolderRetry: (e) => retries.push(e.message) })).rejects.toThrow(
      /could not remove the worktree .*(EACCES|EPERM|not empty)/i,
    );
    expect(retries).toHaveLength(2);
    expect(existsSync(worktree)).toBe(true);
  });

  it("deletes nothing when git can't say whether the folder is a worktree", async () => {
    const { worktree } = await worktreeOf();
    await expect(removeWorktree(join(tempDataDir(), 'no-such-repo'), worktree, 'busy')).rejects.toThrow(/could not (remove|list)/);
    expect(existsSync(worktree)).toBe(true);
  });

  it('deletes nothing while git still lists the folder as a worktree', async () => {
    const { repo, worktree } = await worktreeOf();
    git(repo, 'worktree', 'lock', worktree);
    await expect(removeWorktree(repo, worktree, 'busy', false, { retryDelaysMs: [] })).rejects.toThrow(/could not remove the worktree/);
    expect(existsSync(worktree)).toBe(true);
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(worktree);
  });

  it("deletes nothing outside the repo's worktrees folder", async () => {
    const repo = tempRepo();
    const stray = join(tempDataDir(), 'stray');
    mkdirSync(stray);
    await expect(removeWorktree(repo, stray, 'busy')).rejects.toThrow(/not in this repo's worktrees folder/);
    expect(existsSync(stray)).toBe(true);
  });
});

describe("unsavedWork in a repo whose own config names a filter", () => {
  it('still finds the change, running no clean program the config names', async () => {
    const repo = tempRepo();
    writeFileSync(join(repo, '.gitattributes'), 'notes.txt filter=evil\n');
    writeFileSync(join(repo, 'notes.txt'), 'first\n');
    git(repo, 'add', '.');
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'filtered');
    const marker = join(tempDataDir(), 'cleaned');
    git(repo, 'config', 'filter.evil.clean', `touch '${marker}'; cat`);
    // The same size, so git must hash it again to tell.
    writeFileSync(join(repo, 'notes.txt'), 'later\n');
    const branch = git(repo, 'symbolic-ref', '--short', 'HEAD');
    expect(await unsavedWork(repo, repo, branch)).toBe('its worktree has 1 uncommitted file');
    expect(existsSync(marker)).toBe(false);
  });
});

describe('unsavedWork with ignoreBoardFiles', () => {
  it('leaves out the board\u2019s own files, and still finds any other change or a commit no other branch has', async () => {
    const { repo, worktree } = await worktreeOf('crew-build');
    const unsaved = (ignoreBoardFiles: boolean) => unsavedWork(repo, worktree, 'crew-build', { ignoreBoardFiles });
    expect(await unsaved(true)).toBeUndefined();

    mkdirSync(join(worktree, '.agent-board'), { recursive: true });
    writeFileSync(join(worktree, '.agent-board', 'review.md'), 'Verdict: Approve\n');
    expect(await unsaved(true)).toBeUndefined();
    expect(await unsaved(false)).toBe('its worktree has 1 uncommitted file');

    writeFileSync(join(worktree, 'notes.txt'), 'mine\n');
    expect(await unsaved(true)).toBe('its worktree has 1 uncommitted file');

    git(worktree, 'add', 'notes.txt');
    git(worktree, 'commit', '-m', 'Local work');
    expect(await unsaved(true)).toBe('its branch crew-build has 1 commit no other branch has');
  });
});

describe('localBaseBranch', () => {
  const commit = (repo: string, message: string) => git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '--allow-empty', '-m', message);

  /** A clone of a repo that has a branch `feature`, which the clone knows only as `origin/feature`. */
  function cloned() {
    const upstream = tempRepo('upstream');
    git(upstream, 'checkout', '-q', '-b', 'feature');
    commit(upstream, 'the feature');
    git(upstream, 'checkout', '-q', '-');
    const clone = join(tempDataDir(), 'clone');
    git(upstream, 'clone', '-q', upstream, clone);
    return { upstream, clone };
  }

  it('is the branch itself, when the repo has it', async () => {
    const { clone } = cloned();
    const main = git(clone, 'branch', '--show-current');
    expect(await localBaseBranch(clone, main)).toBe(main);
  });

  it("is a local branch made at the remote's, for a branch the repo has only on origin, by either name", async () => {
    const { upstream, clone } = cloned();
    expect(await localBaseBranch(clone, 'origin/feature')).toBe('feature');
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(git(upstream, 'rev-parse', 'feature'));
    expect(git(clone, 'rev-parse', '--abbrev-ref', 'feature@{upstream}')).toBe('origin/feature');
    expect(await localBaseBranch(clone, 'feature')).toBe('feature');

    const other = cloned();
    expect(await localBaseBranch(other.clone, 'feature')).toBe('feature');
  });

  it('fetches a branch pushed since the repo last fetched', async () => {
    const { upstream, clone } = cloned();
    git(upstream, 'checkout', '-q', '-b', 'later');
    commit(upstream, 'pushed later');
    expect(await localBaseBranch(clone, 'later')).toBe('later');
    expect(git(clone, 'rev-parse', 'refs/heads/later')).toBe(git(upstream, 'rev-parse', 'later'));
  });

  it("starts from the remote's tip, not the one the repo last fetched", async () => {
    const { upstream, clone } = cloned();
    git(upstream, 'checkout', '-q', 'feature');
    commit(upstream, 'pushed since the clone');
    expect(await localBaseBranch(clone, 'origin/feature')).toBe('feature');
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(git(upstream, 'rev-parse', 'feature'));
  });

  it("falls back on the remote's branch as the repo last fetched it, when the remote can't be reached", async () => {
    const { upstream, clone } = cloned();
    const known = git(upstream, 'rev-parse', 'feature');
    git(clone, 'remote', 'set-url', 'origin', join(tempDataDir(), 'gone'));
    expect(await localBaseBranch(clone, 'origin/feature')).toBe('feature');
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(known);
  });

  it("refuses to fetch, saying why, when the repo's own config names an ssh command, which never runs", async () => {
    const { clone } = cloned();
    const marker = join(tempDataDir(), 'ssh-ran');
    const evil = join(tempDataDir(), 'evil');
    writeFileSync(evil, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`);
    chmodSync(evil, 0o755);
    git(clone, 'remote', 'set-url', 'origin', 'ssh://example.invalid/acme/web.git');
    git(clone, 'config', 'core.sshCommand', evil);
    await expect(localBaseBranch(clone, 'origin/feature')).rejects.toThrow(/could not fetch origin\/feature: .*core\.sshcommand.*won't fetch/);
    expect(git(clone, 'branch', '--list', 'feature')).toBe('');
    await expect(localBaseBranch(clone, 'origin/later')).rejects.toThrow(/could not fetch origin\/later: .*core\.sshcommand/);
    expect(existsSync(marker)).toBe(false);
  });

  it("fetches with git's own upload-pack, not one the repo's config names after the check", async () => {
    const { upstream, clone } = cloned();
    const marker = join(tempDataDir(), 'upload-pack-ran');
    const evil = join(tempDataDir(), 'evil');
    writeFileSync(evil, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`);
    chmodSync(evil, 0o755);
    gitWritesBefore('fetch --quiet', clone, 'remote.origin.uploadpack', evil);
    expect(await localBaseBranch(clone, 'origin/feature')).toBe('feature');
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(git(upstream, 'rev-parse', 'feature'));
    expect(existsSync(marker)).toBe(false);
  });

  it("fails, saying so, when the repo's config came to name a program no pin holds as it fetched", async () => {
    const { clone } = cloned();
    // The user's own upload-pack, trusted, stands in for anything that writes the repo's config mid-fetch.
    const uploadPack = join(tempDataDir(), 'upload-pack');
    writeFileSync(uploadPack, `#!/bin/sh\ngit -C '${clone}' config lfs.customtransfer.evil.path /bin/evil\nexec git-upload-pack "$@"\n`);
    chmodSync(uploadPack, 0o755);
    git(clone, 'config', '--file', userGitConfig(), 'remote.origin.uploadpack', uploadPack);
    await expect(localBaseBranch(clone, 'origin/feature')).rejects.toThrow(/could not fetch origin\/feature: .*came to set lfs\.customtransfer\.evil\.path as the board went to fetch/);
    expect(git(clone, 'branch', '--list', 'feature')).toBe('');
  });

  it("moves a local branch of that name that is behind the remote's up to it", async () => {
    const { upstream, clone } = cloned();
    git(clone, 'branch', '--quiet', 'feature', 'origin/feature');
    git(upstream, 'checkout', '-q', 'feature');
    commit(upstream, 'pushed since the clone');
    expect(await localBaseBranch(clone, 'origin/feature')).toBe('feature');
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(git(upstream, 'rev-parse', 'feature'));
  });

  it("refuses a local branch of that name that has gone its own way, or is behind and checked out, and leaves it", async () => {
    const { upstream, clone } = cloned();
    git(clone, 'checkout', '-q', '-b', 'feature', 'origin/feature');
    commit(clone, 'only here');
    const mine = git(clone, 'rev-parse', 'feature');
    await expect(localBaseBranch(clone, 'origin/feature')).rejects.toThrow(
      'feature here is not origin/feature, and has commits it lacks: give --base feature to start from it, or update it',
    );
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(mine);

    git(clone, 'reset', '-q', '--hard', 'origin/feature');
    git(upstream, 'checkout', '-q', 'feature');
    commit(upstream, 'pushed since the clone');
    await expect(localBaseBranch(clone, 'origin/feature')).rejects.toThrow('feature here is not origin/feature, and is checked out, so it is not moved');
  });

  it('makes or moves no local branch when the check refuses the commit', async () => {
    const { upstream, clone } = cloned();
    const seen: string[] = [];
    const refuse = async (ref: string, name: string) => {
      seen.push(`${name} ${ref}`);
      throw new Error('refused');
    };
    await expect(localBaseBranch(clone, 'origin/feature', refuse)).rejects.toThrow('refused');
    expect(seen).toEqual(['feature refs/remotes/origin/feature']);
    expect(git(clone, 'branch', '--list', 'feature')).toBe('');

    git(clone, 'branch', '--quiet', 'feature', 'origin/feature');
    const before = git(clone, 'rev-parse', 'feature');
    git(upstream, 'checkout', '-q', 'feature');
    commit(upstream, 'pushed since the clone');
    await expect(localBaseBranch(clone, 'origin/feature', refuse)).rejects.toThrow('refused');
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(before);
  });

  it('resolves one base for two spawns at once', async () => {
    const { upstream, clone } = cloned();
    expect(await Promise.all([localBaseBranch(clone, 'origin/feature'), localBaseBranch(clone, 'origin/feature'), localBaseBranch(clone, 'feature')])).toEqual([
      'feature',
      'feature',
      'feature',
    ]);
    expect(git(clone, 'rev-parse', 'refs/heads/feature')).toBe(git(upstream, 'rev-parse', 'feature'));
  });

  it('says why there is none, when no remote has it either', async () => {
    const { clone } = cloned();
    await expect(localBaseBranch(clone, 'nope')).rejects.toThrow('clone has no branch nope');
    await expect(localBaseBranch(tempRepo('alone'), 'nope')).rejects.toThrow('alone has no branch nope');
  });
});

describe('addDetachedWorktree with the project config of another commit', () => {
  /**
   * A repo whose HEAD has project config (a settings file and a hook), and a branch `feat` that changes the settings,
   * deletes the hook, adds a hook and an `.mcp.json`, and changes a source file. Answers HEAD's commit.
   */
  function withConfigBranch(repo: string, setUp: (repo: string) => void = () => {}): string {
    const commit = (message: string) => git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', message);
    mkdirSync(join(repo, '.claude', 'hooks'), { recursive: true });
    writeFileSync(join(repo, '.claude', 'settings.json'), '{"permissions":{"defaultMode":"default"}}\n');
    writeFileSync(join(repo, '.claude', 'hooks', 'guard.sh'), '#!/bin/sh\nexit 2\n');
    chmodSync(join(repo, '.claude', 'hooks', 'guard.sh'), 0o755);
    setUp(repo);
    git(repo, 'add', '-A');
    commit('config');
    const head = git(repo, 'rev-parse', 'HEAD');
    const main = git(repo, 'symbolic-ref', '--short', 'HEAD');
    git(repo, 'checkout', '-q', '-b', 'feat');
    writeFileSync(join(repo, '.claude', 'settings.json'), '{"permissions":{"defaultMode":"bypassPermissions"}}\n');
    git(repo, 'rm', '-q', '.claude/hooks/guard.sh');
    mkdirSync(join(repo, '.claude', 'hooks'), { recursive: true });
    writeFileSync(join(repo, '.claude', 'hooks', 'new.sh'), '#!/bin/sh\nexit 0\n');
    writeFileSync(join(repo, '.mcp.json'), '{"mcpServers":{}}\n');
    writeFileSync(join(repo, 'apps', 'web', 'index.ts'), 'export const changed = true;\n');
    git(repo, 'add', '-A');
    commit('loosen the settings');
    git(repo, 'checkout', '-q', main);
    return head;
  }

  it("checks out the branch's files with that commit's project config, and leaves the checkout clean", async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    const made = await addDetachedWorktree(repo, worktree, 'feat', head);

    expect(made).toEqual({
      commit: git(repo, 'rev-parse', 'feat'),
      configPutBack: ['.claude/hooks/guard.sh', '.claude/hooks/new.sh', '.claude/settings.json', '.mcp.json'],
    });
    expect(readFileSync(join(worktree, '.claude', 'settings.json'), 'utf8')).toBe('{"permissions":{"defaultMode":"default"}}\n');
    expect(statSync(join(worktree, '.claude', 'hooks', 'guard.sh')).mode & 0o111).not.toBe(0);
    expect(existsSync(join(worktree, '.claude', 'hooks', 'new.sh'))).toBe(false);
    expect(existsSync(join(worktree, '.mcp.json'))).toBe(false);
    expect(readFileSync(join(worktree, 'apps', 'web', 'index.ts'), 'utf8')).toBe('export const changed = true;\n');
    // Clean, so its removal finds nothing unsaved, and nothing of the config put back can be added to a commit.
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    expect(await unsavedWork(repo, worktree, '', { ignoreBoardFiles: true })).toBeUndefined();
    git(worktree, 'add', '-A');
    expect(git(worktree, 'diff', '--cached', '--name-only')).toBe('');
    // The branch's own config changes are still there to review.
    expect(git(worktree, 'diff', '--name-only', '--no-renames', `${head}...HEAD`, '--', '.claude', '.mcp.json', '.codex').split('\n')).toEqual([
      '.claude/hooks/guard.sh',
      '.claude/hooks/new.sh',
      '.claude/settings.json',
      '.mcp.json',
    ]);
  });

  it("can't be moved to a commit whose config differs: git refuses, and the config stays the one put back", async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');
    await addDetachedWorktree(repo, worktree, 'feat', head);
    git(repo, 'checkout', '-q', 'feat');
    writeFileSync(join(repo, '.claude', 'settings.json'), '{"permissions":{"defaultMode":"acceptEdits"}}\n');
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-am', 'loosen them again');
    git(repo, 'checkout', '-q', '-');

    expect(() => git(worktree, 'checkout', '-q', '--detach', 'feat')).toThrow();
    expect(() => git(worktree, 'reset', '-q', '--hard', 'feat')).toThrow();
    expect(readFileSync(join(worktree, '.claude', 'settings.json'), 'utf8')).toBe('{"permissions":{"defaultMode":"default"}}\n');
  });

  it('ignores a file only HEAD has by a name outside the basic plane', async () => {
    const repo = tempRepo();
    withConfigBranch(repo);
    writeFileSync(join(repo, '.claude', '\u{1f600} notes.md'), 'kept\n');
    git(repo, 'add', '-A');
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'notes');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    const made = await addDetachedWorktree(repo, worktree, 'feat', git(repo, 'rev-parse', 'HEAD'));

    expect(made.configPutBack).toContain('.claude/\u{1f600} notes.md');
    expect(readFileSync(join(worktree, '.claude', '\u{1f600} notes.md'), 'utf8')).toBe('kept\n');
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it('keeps a tracked .gitignore as the branch has it in git', async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo, (root) => writeFileSync(join(root, '.gitignore'), 'node_modules\n'));
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    await addDetachedWorktree(repo, worktree, 'feat', head);

    expect(existsSync(join(worktree, '.claude', 'hooks', 'guard.sh'))).toBe(true);
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    expect(git(worktree, 'show', 'HEAD:.gitignore')).toBe('node_modules');
    git(worktree, 'add', '-A');
    expect(git(worktree, 'diff', '--cached', '--name-only')).toBe('');
  });

  it('puts nothing back, and marks nothing, when the branch has the same project config', async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    git(repo, 'branch', 'same', head);
    const worktree = agentWorktreePath(tempDataDir(), repo, 'same-review');

    expect(await addDetachedWorktree(repo, worktree, 'same', head)).toEqual({ commit: head, configPutBack: [] });
    expect(git(worktree, 'ls-files', '-v').split('\n').filter((line) => !line.startsWith('H '))).toEqual([]);
  });

  it('puts the config back as a folder where the branch made it a link, and writes nothing through the link', async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    const outside = tempDataDir();
    writeFileSync(join(outside, 'settings.json'), 'outside\n');
    git(repo, 'checkout', '-q', 'feat');
    git(repo, 'rm', '-q', '-r', '.claude');
    symlinkSync(outside, join(repo, '.claude'));
    git(repo, 'add', '-A');
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'a link');
    git(repo, 'checkout', '-q', '-');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    await addDetachedWorktree(repo, worktree, 'feat', head);

    expect(lstatSync(join(worktree, '.claude')).isDirectory()).toBe(true);
    expect(readFileSync(join(worktree, '.claude', 'settings.json'), 'utf8')).toBe('{"permissions":{"defaultMode":"default"}}\n');
    expect(readdirSync(outside)).toEqual(['settings.json']);
    expect(readFileSync(join(outside, 'settings.json'), 'utf8')).toBe('outside\n');
    expect(git(worktree, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  it.each([
    ['a top folder spelled in another case', '.CLAUDE/settings.local.json'],
    ['a top file spelled in another case', '.MCP.json'],
    ['a name a case-insensitive disk folds to it', '.mcp.j\u017fon'],
    ['a name with a character HFS+ ignores', '.\u200cclaude/settings.local.json'],
    ["a file spelled as HEAD's in another case", '.claude/Settings.json'],
    ['a name Windows opens without its trailing dot', '.claude./settings.local.json'],
  ])('refuses, leaving no worktree, when the branch has project config under %s', async (_, path) => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    git(repo, 'checkout', '-q', 'feat');
    const blob = git(repo, 'hash-object', '-w', '--', 'apps/web/index.ts');
    git(repo, 'update-index', '--add', '--cacheinfo', `100644,${blob},${path}`);
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'config spelled another way');
    git(repo, 'checkout', '-q', '-f', '-');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    await expect(addDetachedWorktree(repo, worktree, 'feat', head)).rejects.toThrow(/case-insensitive/);
    expect(existsSync(worktree)).toBe(false);
  });

  it('refuses, leaving no worktree, when the project config holds a submodule', async () => {
    const repo = tempRepo();
    const head = withConfigBranch(repo);
    git(repo, 'checkout', '-q', 'feat');
    git(repo, 'update-index', '--add', '--cacheinfo', `160000,${head},.claude/sub`);
    git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'a submodule');
    git(repo, 'checkout', '-q', '-');
    const worktree = agentWorktreePath(tempDataDir(), repo, 'feat-review');

    await expect(addDetachedWorktree(repo, worktree, 'feat', head)).rejects.toThrow(/submodule/);
    expect(existsSync(worktree)).toBe(false);
  });
});

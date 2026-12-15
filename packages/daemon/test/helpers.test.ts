import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { git, startTestDaemon, tempDataDir, tempRepo } from './helpers.ts';

describe('tempRepo', () => {
  // First in the file: the repo every copy comes from is made by the first call.
  it('leaves no git running in the background as it makes the repo it copies', () => {
    const trace = join(tempDataDir(), 'trace.json');
    vi.stubEnv('GIT_TRACE2_EVENT', trace);
    try {
      tempRepo();
    } finally {
      vi.unstubAllEnvs();
    }
    // A commit's auto maintenance runs detached: it would still be changing `.git/objects` as later tests copy it.
    expect(readFileSync(trace, 'utf8')).not.toMatch(/"argv":\["[^"]*git","maintenance"/);
  });

  it('gives each call a repo of its own, with one commit and a clean tree', () => {
    const first = tempRepo();
    const second = tempRepo('other');
    expect(first.endsWith('/monorepo')).toBe(true);
    expect(second.endsWith('/other')).toBe(true);
    expect(existsSync(join(first, 'apps', 'web', 'index.ts'))).toBe(true);
    expect(git(first, 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(git(first, 'status', '--porcelain')).toBe('');

    writeFileSync(join(first, 'new.txt'), 'x\n');
    git(first, 'add', '.');
    git(first, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'second');
    expect(git(first, 'rev-list', '--count', 'HEAD')).toBe('2');
    expect(git(second, 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(git(tempRepo(), 'rev-list', '--count', 'HEAD')).toBe('1');
  });
});

describe('a test’s folders and its daemon', () => {
  it('keeps folders made after its daemon until the daemon has stopped, then removes them', async () => {
    // Cleanups run last registered first, so a folder made after the daemon would go while its agents still write there.
    const atStop = { repo: false, dir: false, stopped: false };
    const made = { repo: '', dir: '' };
    // Registered first, so it runs after every cleanup below.
    onTestFinished(() => {
      expect(atStop).toEqual({ repo: true, dir: true, stopped: true });
      expect(existsSync(made.repo)).toBe(false);
      expect(existsSync(made.dir)).toBe(false);
    });

    const daemon = await startTestDaemon();
    Object.assign(made, { repo: tempRepo(), dir: tempDataDir() });
    void daemon.closed.then(() => Object.assign(atStop, { repo: existsSync(made.repo), dir: existsSync(made.dir), stopped: true }));
  });
});

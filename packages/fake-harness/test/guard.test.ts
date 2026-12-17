import { afterAll, describe, expect, it } from 'vitest';
import { exec, execFile, execFileSync, execSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeBinDir, fakeHarnessEnv, type HarnessName } from '../src/index.ts';
import { boundSync, installHarnessGuard, SYNC_LAUNCH_TIMEOUT_ENV } from '../src/guard.ts';
import { removeTempDirs, tempDir } from './run-fake.ts';

afterAll(removeTempDirs);

/** Stands in for a real install, e.g. ~/.local/bin/claude. Never actually run. */
function pretendRealInstall(name: HarnessName): string {
  const path = join(tempDir('real-bin-'), name);
  writeFileSync(path, '#!/bin/sh\necho REAL HARNESS RAN\n');
  chmodSync(path, 0o755);
  return path;
}

describe('harness guard', () => {
  it('refuses to spawn claude or codex from a plain test environment', () => {
    expect(() => spawnSync('claude', ['--version'])).toThrow(/real claude/);
    expect(() => spawn('codex', ['--version'])).toThrow(/real codex/);
    expect(() => execFileSync('claude')).toThrow(/real claude/);
  });

  it('refuses a real binary reached by absolute path', () => {
    const real = pretendRealInstall('claude');

    expect(() => execFile(real, () => {})).toThrow(/real claude/);
  });

  it('refuses a real binary found on a PATH passed in spawn options', () => {
    const real = pretendRealInstall('codex');

    expect(() => spawnSync('codex', { env: { PATH: join(real, '..') } })).toThrow(/real codex/);
  });

  it('refuses a real binary run through a shell that carries its own PATH', () => {
    const realDir = join(pretendRealInstall('claude'), '..');
    const env = { PATH: `${realDir}:/usr/bin:/bin` };

    expect(() => execFileSync('/bin/sh', ['-c', 'claude --version'], { env })).toThrow(/real claude/);
    expect(() => spawnSync('claude --version', { shell: true, env })).toThrow(/real claude/);
    expect(() => execSync('FOO=1 claude --version', { env })).toThrow(/real claude/);
    expect(() => exec(`echo hi && ${pretendRealInstall('codex')}`, { env }, () => {})).toThrow(/real codex/);
  });

  it('keeps the tripwire first on a PATH the caller rebuilt, so scripts it runs still hit it', () => {
    const realDir = join(pretendRealInstall('claude'), '..');
    const script = join(tempDir('script-'), 'run.sh');
    writeFileSync(script, 'command -v claude\n');

    const found = execFileSync('/bin/sh', [script], { env: { PATH: `${realDir}:/usr/bin:/bin` }, encoding: 'utf8' }).trim();

    expect(found).toBe(join(process.env.AGENT_BOARD_HARNESS_GUARD_DIR!, 'claude'));
  });

  it('still lets the fakes win when the caller put them on PATH', () => {
    const env = fakeHarnessEnv({ scenario: 'output', home: tempDir('fake-home-'), base: { PATH: '/usr/bin:/bin' } });

    const found = execFileSync('/bin/sh', ['-c', 'command -v claude'], { env, encoding: 'utf8' }).trim();

    expect(found).toBe(join(fakeBinDir, 'claude'));
  });

  it('leaves a caller env without PATH on the default system path, plus the tripwire', () => {
    const result = spawnSync('/bin/sh', ['-c', 'ls / > /dev/null && command -v claude'], { env: { FOO: '1' }, encoding: 'utf8' });

    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(join(process.env.AGENT_BOARD_HARNESS_GUARD_DIR!, 'claude'));
    expect(spawnSync('sh', ['-c', 'true'], { env: { FOO: '1' } }).error).toBeUndefined();
  });

  it('allows shell text that only mentions claude or codex outside command position', () => {
    const env = { PATH: `${join(pretendRealInstall('claude'), '..')}:/usr/bin:/bin` };

    expect(() => execSync('echo claude is great', { env })).not.toThrow();
    expect(() => execFileSync('/bin/sh', ['-c', 'echo x | grep -c claude || true'], { env })).not.toThrow();
    expect(() => execSync('command -v claude', { env })).not.toThrow();
    expect(() => execSync('echo "run claude; then codex" > /dev/null', { env })).not.toThrow();
  });

  it('refuses claude or codex in command position anywhere in shell text', () => {
    const env = { PATH: `${join(pretendRealInstall('claude'), '..')}:/usr/bin:/bin` };

    for (const script of ['true && claude', 'echo $(claude -p hi)', 'X=1 Y=2 claude', 'exec claude', 'env FOO=1 claude', 'command claude', 'nohup claude &']) {
      expect(() => execSync(script, { env }), script).toThrow(/real claude/);
    }
  });

  it('refuses a harness launched through env with its own PATH assignment', () => {
    const realDir = join(pretendRealInstall('claude'), '..');

    expect(() => execFileSync('/usr/bin/env', [`PATH=${realDir}`, 'claude'])).toThrow(/real claude/);
    expect(() => execSync(`env PATH=${realDir} claude`)).toThrow(/real claude/);
  });

  it('names who ran a real binary: the folder it ran in and the commands above it', () => {
    // A guard of its own, so the hit it expects doesn't fail this run.
    const own = installHarnessGuard({});
    try {
      const cwd = realpathSync(tempDir('caller-'));
      const script = join(cwd, 'leaky-start.sh');
      writeFileSync(script, `'${join(own.tripwireDir, 'claude')}' --model opus 'a\\cb tail'\ntrue\n`);

      execFileSync('/bin/sh', [script], { cwd, stdio: 'ignore' });

      const [hit, caller] = own.hits();
      expect(hit).toBe(`claude (cwd ${cwd}) --model opus a\\cb tail`);
      expect(caller).toContain(`/bin/sh ${script} < `);
    } finally {
      rmSync(own.tripwireDir, { recursive: true, force: true });
    }
  });

  it('still names the commands above a real binary whose terminal closes as it runs', async () => {
    const own = installHarnessGuard({});
    try {
      const child = spawn('/bin/sh', [join(own.tripwireDir, 'claude')], { stdio: 'ignore' });
      const exited = once(child, 'exit');
      await expect.poll(() => own.hits().length, { interval: 1, timeout: 10_000 }).toBeGreaterThan(0);
      child.kill('SIGHUP');

      expect(await exited).toEqual([127, null]);
      expect(own.hits()[1]).toMatch(/^ {2}started by: \S/);
    } finally {
      rmSync(own.tripwireDir, { recursive: true, force: true });
    }
  });

  it('fails the whole run when a real binary is reached where child_process cannot see it (inside a script file)', () => {
    const fixture = fileURLToPath(new URL('./fixtures/guard-escape', import.meta.url));
    const vitest = fileURLToPath(new URL('../../../node_modules/vitest/vitest.mjs', import.meta.url));

    const result = spawnSync(process.execPath, [vitest, 'run', '--root', fixture], { encoding: 'utf8' });

    expect(result.status).not.toBe(0);
    expect(result.stdout + result.stderr).toMatch(/harness guard: .*claude/);
  }, 30_000);
});

describe('the bound on a blocking launch', () => {
  it('gives a sync launch with no timeout of its own one, killing what is still running when it fires', () => {
    expect(boundSync({ cwd: '/tmp' }, 500)).toEqual({ cwd: '/tmp', timeout: 500, killSignal: 'SIGKILL' });
  });

  it("keeps a launch's own timeout and kill signal", () => {
    expect(boundSync({ timeout: 3000 }, 500)).toEqual({ timeout: 3000 });
    expect(boundSync({ killSignal: 'SIGTERM' }, 500)).toEqual({ timeout: 500, killSignal: 'SIGTERM' });
  });

  it('ends every guarded sync launch that blocks past the bound, and leaves a launch with its own timeout to it', () => {
    const fixture = fileURLToPath(new URL('./fixtures/sync-bound/launch.ts', import.meta.url));
    const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', fixture], {
      encoding: 'utf8',
      env: { ...process.env, [SYNC_LAUNCH_TIMEOUT_ENV]: '300' },
      timeout: 30_000,
    });
    expect(result.stderr).toBe('');
    const ended = JSON.parse(result.stdout) as Record<string, { code: string; ms: number }>;

    for (const launch of ['execFileSync', 'execSync', 'execSyncNoOptions', 'spawnSync']) {
      expect(ended[launch], launch).toMatchObject({ code: 'ETIMEDOUT' });
      expect(ended[launch]!.ms, launch).toBeLessThan(5_000);
    }
    expect(ended.ownTimeout).toMatchObject({ code: 'ETIMEDOUT' });
    expect(ended.ownTimeout!.ms).toBeGreaterThanOrEqual(1_400);
    expect(ended.unbounded).toMatchObject({ code: 'returned' });
    expect(ended.unbounded!.ms).toBeGreaterThanOrEqual(900);
  }, 30_000);
});

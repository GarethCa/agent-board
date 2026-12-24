/** Two accounts of one CLI, each in its own config folder: signing in, signed-in state, usage and limits. */
import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACCOUNT_FILE, SIGN_IN_RESULTS } from '../src/accounts.ts';
import { REAL_HOME_ENV } from '../src/home-guard.ts';
import { fakeHarnessEnv, setFakeAccount, type HarnessName } from '../src/index.ts';
import { GUARD_DIR_PREFIX } from '../src/paths.ts';
import { readJsonl, removeTempDirs, runFake, startFake, tempDir, untilStdout, type RunFakeResult } from './run-fake.ts';

afterAll(removeTempDirs);

const CLIS = {
  claude: { folderVar: 'CLAUDE_CONFIG_DIR', status: ['auth', 'status', '--json'], signIn: ['auth', 'login'] },
  codex: { folderVar: 'CODEX_HOME', status: ['login', 'status'], signIn: ['login'] },
} as const;

/** A home, and a second account's folder, not made yet; `folder` undefined is the first account's. */
function twoAccounts(harness: HarnessName) {
  const home = tempDir('accounts-home-');
  const second = join(home, 'accounts', 'second');
  const run = (args: readonly string[], folder?: string, env: Record<string, string> = {}): Promise<RunFakeResult> =>
    runFake(harness, { scenario: 'output', args: [...args], home, env: { ...env, ...(folder === undefined ? {} : { [CLIS[harness].folderVar]: folder }) } });
  const signedIn = async (folder?: string, env?: Record<string, string>): Promise<boolean> => {
    const result = await run(CLIS[harness].status, folder, env);
    if (harness === 'claude') expect(JSON.parse(result.stdout)).toMatchObject({ loggedIn: result.code === 0 });
    return result.code === 0;
  };
  const signIn = (folder?: string, env?: Record<string, string>) => run(CLIS[harness].signIn, folder, env);
  return { home, first: join(home, `.${harness}`), second, run, signedIn, signIn };
}

describe.each<HarnessName>(['claude', 'codex'])('two %s accounts', (harness) => {
  it('signs in to one folder and leaves the others as they were', async () => {
    const { home, second, signedIn, signIn } = twoAccounts(harness);
    const third = join(home, 'accounts', 'third');
    expect([await signedIn(), await signedIn(second), await signedIn(third)]).toEqual([true, false, false]);

    expect((await signIn(second)).code).toBe(0);

    expect([await signedIn(), await signedIn(second), await signedIn(third)]).toEqual([true, true, false]);
    expect(await signedIn(`${second}/`)).toBe(true);
  });

  it('marks the folder with nothing that looks like a sign-in secret', async () => {
    const { second, signIn } = twoAccounts(harness);
    await signIn(second);

    expect(readdirSync(second)).toEqual([ACCOUNT_FILE]);
    expect(ACCOUNT_FILE).not.toMatch(/auth|credential|token|secret/i);
    expect(JSON.parse(readFileSync(join(second, ACCOUNT_FILE), 'utf8'))).toEqual({ signedIn: true });
  });

  it('counts the first account as the first one when its folder is named', async () => {
    const { first, signedIn } = twoAccounts(harness);
    expect(await signedIn(first)).toBe(true);
  });

  it('counts an empty folder variable as unset', async () => {
    const { first, signedIn, signIn } = twoAccounts(harness);
    expect(await signedIn('')).toBe(true);
    expect((await signIn('')).code).toBe(0);
    expect(readdirSync(first)).toEqual([ACCOUNT_FILE]);
  });

  it('stays signed out everywhere with FAKE_HARNESS_LOGGED_OUT, whatever a sign-in does', async () => {
    const { second, signedIn, signIn } = twoAccounts(harness);
    const env = { FAKE_HARNESS_LOGGED_OUT: '1' };
    expect([await signedIn(undefined, env), await signedIn(second, env)]).toEqual([false, false]);

    expect([(await signIn(undefined, env)).code, (await signIn(second, env)).code]).toEqual([0, 0]);
    expect([await signedIn(undefined, env), await signedIn(second, env)]).toEqual([false, false]);
  });

  it('can be cancelled, then tried again, whatever the other folder does', async () => {
    const { home, second, signedIn, signIn } = twoAccounts(harness);
    const third = join(home, 'accounts', 'third');
    setFakeAccount(second, { signIn: 'cancelled' });

    expect((await signIn(second)).code).toBe(SIGN_IN_RESULTS[harness].cancelled!.exitCode);
    expect(await signedIn(second)).toBe(false);
    expect((await signIn(third)).code).toBe(0);

    setFakeAccount(second, { signIn: 'succeeds' });
    expect((await signIn(second)).code).toBe(0);
    expect(await signedIn(second)).toBe(true);
  });

  it('ends every sign-in as the run says, for a folder that says nothing itself', async () => {
    const { home, second, signedIn, signIn } = twoAccounts(harness);
    const env = { FAKE_HARNESS_SIGN_IN: fakeHarnessEnv({ scenario: 'output', home, signIn: 'cancelled' }).FAKE_HARNESS_SIGN_IN! };

    expect((await signIn(second, env)).code).not.toBe(0);
    expect(await signedIn(second)).toBe(false);
  });

  it('can hang, signing nothing in, until it is stopped', async () => {
    const { home, second, signedIn } = twoAccounts(harness);
    setFakeAccount(second, { signIn: 'hangs' });
    const { child, done } = startFake(harness, { scenario: 'output', args: [...CLIS[harness].signIn], home, env: { [CLIS[harness].folderVar]: second } });
    onTestFinished(() => void child.kill('SIGKILL'));
    await untilStdout(child, 'browser');
    child.stdin.end();

    expect(await Promise.race([done.then(() => 'ended'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 300))])).toBe('waiting');
    expect(await signedIn(second)).toBe(false);
    child.kill('SIGTERM');
    await done;
    expect(child.signalCode).toBe('SIGTERM');
  });

  it('can be signed out, then in again', async () => {
    const { first, signedIn, signIn } = twoAccounts(harness);
    setFakeAccount(first, { signedIn: false });
    expect(await signedIn()).toBe(false);
    await signIn();
    expect(await signedIn()).toBe(true);
  });

  it('refuses a sign-in or a status aimed at the real home, by link too, and records each', async () => {
    const real = tempDir('pretend-real-home-');
    const realFolder = join(real, `.${harness}`);
    mkdirSync(realFolder);
    const link = join(tempDir('link-'), 'innocent');
    symlinkSync(realFolder, link);
    const guard = mkdtempSync(join(tmpdir(), GUARD_DIR_PREFIX));
    onTestFinished(() => rmSync(guard, { recursive: true, force: true }));
    const log = join(guard, 'hits.log');
    writeFileSync(log, '');
    const { signIn, run } = twoAccounts(harness);
    const env = { [REAL_HOME_ENV]: real, AGENT_BOARD_HARNESS_GUARD_DIR: guard };

    const results = [await signIn(realFolder, env), await signIn(link, env), await signIn(join(link, 'new'), env), await run(CLIS[harness].status, realFolder, env)];

    expect(results.map((result) => result.code)).toEqual([2, 2, 2, 2]);
    for (const result of results) expect(result.stderr).toContain("the user's real");
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(4);
    expect(readdirSync(realFolder)).toEqual([]);
  });

  it('refuses a link to a real folder that does not exist yet, and makes nothing there', async () => {
    const real = tempDir('pretend-real-home-');
    const link = join(tempDir('link-'), 'dangling');
    symlinkSync(join(real, `.${harness}`), link);
    const guard = mkdtempSync(join(tmpdir(), GUARD_DIR_PREFIX));
    onTestFinished(() => rmSync(guard, { recursive: true, force: true }));
    const log = join(guard, 'hits.log');
    writeFileSync(log, '');
    const { signIn, run } = twoAccounts(harness);
    const env = { [REAL_HOME_ENV]: real, AGENT_BOARD_HARNESS_GUARD_DIR: guard };

    const results = [await signIn(link, env), await run(CLIS[harness].status, link, env)];
    // A disk that ignores case (macOS) makes this the same folder.
    if (process.platform === 'darwin') results.push(await signIn(join(real, `.${harness.toUpperCase()}`), env));

    expect(results.map((result) => result.code)).toEqual(results.map(() => 2));
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(results.length);
    expect(readdirSync(real)).toEqual([]);
  });

  it('reaches its limit, and is freed of it, while a session runs', async () => {
    const { home, second } = twoAccounts(harness);
    const { child, done } = startFake(harness, { scenario: 'output', home, env: { [CLIS[harness].folderVar]: second } });
    onTestFinished(() => void child.kill('SIGKILL'));
    const turn = async (prompt: string, shows: string) => {
      const shown = untilStdout(child, shows, 15_000);
      child.stdin.write(`${prompt}\n`);
      await shown;
    };

    // The first prompt plays the scenario; those after it are plain turns.
    await turn('one\ntwo', 'Done: two.');
    setFakeAccount(second, { atLimit: true });
    await turn('three', '429');
    setFakeAccount(second, { atLimit: false });
    await turn('four', 'Done: four.');

    child.stdin.end();
    const { code, stdout } = await done;
    expect(code).toBe(0);
    expect(stdout).not.toContain('Done: three.');
  }, 60_000);

  it('fails every turn at its limit in one folder only', async () => {
    const { second, run } = twoAccounts(harness);
    setFakeAccount(second, { atLimit: true });
    const prompt = harness === 'claude' ? ['-p', 'go'] : ['exec', 'go'];

    expect((await run(prompt, second)).stdout).toContain('429');
    expect((await run(prompt)).stdout).not.toContain('429');
    setFakeAccount(second, { atLimit: false });
    expect((await run(prompt, second)).stdout).not.toContain('429');
  });
});

describe("a folder's state", () => {
  it('is replaced whole, so a session reading it never sees half of it', () => {
    const folder = tempDir('account-');
    setFakeAccount(folder, { signIn: 'cancelled' });
    const file = join(folder, ACCOUNT_FILE);
    const reading = openSync(file, 'r');
    onTestFinished(() => closeSync(reading));

    setFakeAccount(folder, { atLimit: true });

    expect(JSON.parse(readFileSync(reading, 'utf8'))).toEqual({ signIn: 'cancelled' });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ signIn: 'cancelled', atLimit: true });
    expect(readdirSync(folder)).toEqual([ACCOUNT_FILE]);
  });
});

describe('what a sign-in can do', () => {
  it("stops at OpenAI's device limit for Codex, which Claude has none of", async () => {
    const codex = twoAccounts('codex');
    setFakeAccount(codex.second, { signIn: 'device-limit' });
    const result = await codex.signIn(codex.second);
    expect(result.code).toBe(SIGN_IN_RESULTS.codex['device-limit']!.exitCode);
    expect(result.stderr).toMatch(/device/);
    expect(await codex.signedIn(codex.second)).toBe(false);

    const claude = twoAccounts('claude');
    setFakeAccount(claude.second, { signIn: 'device-limit' });
    expect(await claude.signIn(claude.second)).toMatchObject({ code: 2, stderr: expect.stringContaining('device-limit') });
  });

  it('refuses to set the state of a folder in the real home', () => {
    const real = tempDir('pretend-real-home-');
    expect(() => setFakeAccount(join(real, '.claude'), { signedIn: true }, { [REAL_HOME_ENV]: real })).toThrow(/real/);
    expect(existsSync(join(real, '.claude'))).toBe(false);
  });
});

/** The usage each run of a status line that appends its input to `file` was passed; a line still being written is left out. */
function claudeFigures(file: string): unknown[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').slice(0, -1).filter(Boolean).map((line) => (JSON.parse(line) as { rate_limits: unknown }).rate_limits);
}

/** The usage in each `token_count` event of the one Codex session in `folder`. */
function codexFigures(folder: string): unknown[] {
  const sessions = join(folder, 'sessions');
  const rollout = existsSync(sessions) ? readdirSync(sessions, { recursive: true, encoding: 'utf8' }).find((path) => path.endsWith('.jsonl')) : undefined;
  if (rollout === undefined) return [];
  return readJsonl(join(sessions, rollout)).map((line) => line.payload as { type?: string; rate_limits?: unknown }).filter((payload) => payload.type === 'token_count').map((payload) => payload.rate_limits);
}

describe('usage per folder', () => {
  it("passes Claude's status line its own folder's figures, and the run's to a folder with none", async () => {
    const { home, second, run } = twoAccounts('claude');
    const out = join(home, 'status-line.jsonl');
    const settings = JSON.stringify({ statusLine: { type: 'command', command: `cat >> '${out}'; echo >> '${out}'` } });
    const figures = (used: number) => ({ five_hour: { used_percentage: used } });
    setFakeAccount(second, { rateLimits: figures(91) });

    await run(['-p', '--settings', settings, 'go'], second, { FAKE_HARNESS_RATE_LIMITS: JSON.stringify(figures(12)) });
    await run(['-p', '--settings', settings, 'go'], undefined, { FAKE_HARNESS_RATE_LIMITS: JSON.stringify(figures(12)) });

    expect(claudeFigures(out)).toEqual([figures(91), figures(12)]);
  });

  it("writes Codex's own folder's figures in its rollout, and the run's for a folder with none", async () => {
    const { first, second, run } = twoAccounts('codex');
    const figures = (used: number) => ({ limit_id: 'codex', primary: { used_percent: used, window_minutes: 300, resets_at: 1794087033 }, secondary: null });
    setFakeAccount(second, { rateLimits: figures(91) });
    const env = { FAKE_HARNESS_CODEX_RATE_LIMITS: JSON.stringify(figures(12)) };
    await run(['exec', 'go'], second, env);
    await run(['exec', 'go'], undefined, env);

    expect([codexFigures(second).at(-1), codexFigures(first).at(-1)]).toEqual([figures(91), figures(12)]);
  });

  it.each<HarnessName>(['claude', 'codex'])('follows a change while a %s session runs', async (harness) => {
    const { home, second } = twoAccounts(harness);
    const out = join(home, 'status-line.jsonl');
    const settings = JSON.stringify({ statusLine: { type: 'command', command: `cat >> '${out}'; echo >> '${out}'` } });
    const seen = () => (harness === 'claude' ? claudeFigures(out) : codexFigures(second)).at(-1);
    setFakeAccount(second, { rateLimits: { used: 12 } });
    const { child, done } = startFake(harness, { scenario: 'output', args: harness === 'claude' ? ['--settings', settings] : [], home, env: { [CLIS[harness].folderVar]: second } });
    onTestFinished(() => void child.kill('SIGKILL'));

    child.stdin.write('one\n');
    await expect.poll(seen, { timeout: 15_000 }).toEqual({ used: 12 });
    setFakeAccount(second, { rateLimits: { used: 91 } });
    child.stdin.write('two\n');
    await expect.poll(seen, { timeout: 15_000 }).toEqual({ used: 91 });

    child.stdin.end();
    expect((await done).code).toBe(0);
  }, 60_000);
});

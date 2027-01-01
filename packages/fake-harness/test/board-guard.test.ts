import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BOARD_SESSION_VARS, fakeHarnessEnv, RUN_KNOBS, scrubBoardEnv, scrubPlaywrightEnv } from '../src/index.ts';

/** What a board hands an agent it starts, as an agent's own test run would inherit it. */
const boardSessionEnv = {
  AGENT_BOARD_HOOK_URL: 'http://127.0.0.1:9/hooks',
  AGENT_BOARD_HOOK_TOKEN: 'hook-token',
  AGENT_BOARD_SOCKET: '/nowhere/daemon.sock',
  AGENT_BOARD_IDENTITY: 'board-token',
  AGENT_BOARD_ZONE_ID: 'zone',
  AGENT_BOARD_SESSION_ID: 'session',
};

const checkLocal = readFileSync(fileURLToPath(new URL('../../../scripts/check-local.sh', import.meta.url)), 'utf8');

/** What sh makes of `words` in `env`, once scripts/check-local.sh has scrubbed it. */
function afterScrub(words: string, env: Record<string, string>): string {
  const scrub = /^if \[ -n "\$\{AGENT_BOARD_FORCED_HYPERLINK.*?^done$/ms.exec(checkLocal)?.[0];
  expect(scrub).toBeDefined();
  return spawnSync('sh', ['-c', `${scrub}\nprintf '%s' ${words}`], { env: { PATH: process.env.PATH!, ...env }, encoding: 'utf8' }).stdout;
}

describe('board guard', () => {
  it('starts the worker with none of an enclosing board\'s session variables', () => {
    expect(BOARD_SESSION_VARS.filter((name) => process.env[name] !== undefined)).toEqual([]);
  });

  it('keeps only the run knobs at the start of a run', () => {
    const env = scrubBoardEnv({ ...boardSessionEnv, AGENT_BOARD_DATA_DIR: '/real/app', AGENT_BOARD_GATE: '1', AGENT_BOARD_E2E_WORKERS: '2', PATH: '/bin' });
    expect(env).toEqual({ AGENT_BOARD_GATE: '1', AGENT_BOARD_E2E_WORKERS: '2', PATH: '/bin' });
  });

  it("drops the FORCE_HYPERLINK an enclosing board gave its agent, but keeps a user's own", () => {
    expect(scrubBoardEnv({ FORCE_HYPERLINK: '1', AGENT_BOARD_FORCED_HYPERLINK: '1', PATH: '/bin' })).toEqual({ PATH: '/bin' });
    expect(scrubBoardEnv({ FORCE_HYPERLINK: '0', PATH: '/bin' })).toEqual({ FORCE_HYPERLINK: '0', PATH: '/bin' });
  });

  it("leaves the board's session variables out of the fakes' environment, unless the test hands them in", () => {
    const before = { ...process.env };
    Object.assign(process.env, boardSessionEnv);
    try {
      const env = fakeHarnessEnv({ scenario: 'output', home: '/tmp/home' });
      expect(BOARD_SESSION_VARS.filter((name) => env[name] !== undefined)).toEqual([]);
      const own = fakeHarnessEnv({ scenario: 'output', home: '/tmp/home', base: { AGENT_BOARD_HOOK_URL: 'http://127.0.0.1:1/hooks' } });
      expect(own.AGENT_BOARD_HOOK_URL).toBe('http://127.0.0.1:1/hooks');
    } finally {
      for (const name of BOARD_SESSION_VARS) {
        if (before[name] === undefined) delete process.env[name];
        else process.env[name] = before[name];
      }
    }
  });

  it("drops the enclosing board's variables in Vitest's global setup, before any worker starts", () => {
    const fixture = fileURLToPath(new URL('./fixtures/board-env', import.meta.url));
    const vitest = fileURLToPath(new URL('../../../node_modules/vitest/vitest.mjs', import.meta.url));
    const env = { ...process.env, ...boardSessionEnv, AGENT_BOARD_DATA_DIR: '/real/app', AGENT_BOARD_E2E_WORKERS: '2' };

    const result = spawnSync(process.execPath, [vitest, 'run', '--root', fixture], { encoding: 'utf8', env });

    expect(result.stdout + result.stderr).toMatch(/2 passed/);
    expect(result.status).toBe(0);
  }, 30_000);

  it('keeps the same run knobs in scripts/check-local.sh', () => {
    const kept = /^ {4}(AGENT_BOARD_[A-Z0-9_ |]+)\) ;;$/m.exec(checkLocal)?.[1]?.split(' | ');
    expect(kept).toEqual([...RUN_KNOBS]);
  });

  it('keeps a forced Vitest worker count through the scrub in scripts/check-local.sh, so a gate can set it', () => {
    const env = { AGENT_BOARD_VITEST_WORKERS: '1', AGENT_BOARD_SOCKET: '/live/board.sock' };
    expect(afterScrub('"${AGENT_BOARD_VITEST_WORKERS:-unset} ${AGENT_BOARD_SOCKET:-unset}"', env)).toBe('1 unset');
  });

  it("drops a visual pictures folder left in the shell, so a gate compares with the baselines, and keeps it in Playwright's own setup", () => {
    const env = { AGENT_BOARD_VISUAL_PICTURES: '/pictures', AGENT_BOARD_SOCKET: '/live/board.sock' };
    expect(afterScrub('"${AGENT_BOARD_VISUAL_PICTURES:-unset}"', env)).toBe('unset');
    expect(scrubBoardEnv({ ...env })).toEqual({});
    expect(scrubPlaywrightEnv({ ...env })).toEqual({ AGENT_BOARD_VISUAL_PICTURES: '/pictures' });
    expect(scrubPlaywrightEnv({ AGENT_BOARD_SOCKET: '/live/board.sock' })).toEqual({});
  });

  it("drops agent-board's own FORCE_HYPERLINK with its marker in scripts/check-local.sh, and keeps a user's", () => {
    const kept = '"${FORCE_HYPERLINK:-unset}"';
    expect(afterScrub(kept, { FORCE_HYPERLINK: '1', AGENT_BOARD_FORCED_HYPERLINK: '1' })).toBe('unset');
    expect(afterScrub(kept, { FORCE_HYPERLINK: '1' })).toBe('1');
  });
});

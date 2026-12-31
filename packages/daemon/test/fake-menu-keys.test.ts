import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeBinDir, fakeHarnessEnv, RATE_LIMIT_CREDITS_ROW, RATE_LIMIT_MENU_TITLE } from '@agent-board/fake-harness';
import { expect, it, onTestFinished } from 'vitest';
import { createNodePtyBackend } from '../src/node-pty-backend.ts';

// A key pressed at a menu the fake has only just drawn. The fake's switch to raw mode is slowed down here, so a menu
// drawn before the switch loses the key every time on macOS, as it did now and then on a busy machine. The
// steps' delay matters: the key is lost only once the fake has been waiting on its terminal.

const SLOW_RAW_MODE = `
import { ReadStream } from 'node:tty';
const setRawMode = ReadStream.prototype.setRawMode;
ReadStream.prototype.setRawMode = function (raw) {
  if (raw && !this.isRaw) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  return setRawMode.call(this, raw);
};
`;

/** Runs a fake in a terminal, pressing `press` each time it draws `menu`, until it shows `done`: how often it pressed. */
async function pressAt(menu: string, press: string, done: string, fake: { name: 'claude' | 'codex'; args: string[]; env: Omit<Parameters<typeof fakeHarnessEnv>[0], 'home'> }): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), 'ab-menu-keys-'));
  const backend = createNodePtyBackend();
  onTestFinished(() => {
    for (const terminal of backend.list()) backend.kill(terminal.id, 'SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  });
  const slow = join(dir, 'slow-raw-mode.mjs');
  writeFileSync(slow, SLOW_RAW_MODE);
  const env = fakeHarnessEnv({ stepDelayMs: 50, home: dir, base: { PATH: process.env.PATH ?? '/usr/bin:/bin', NODE_OPTIONS: `--import=${slow}` }, ...fake.env });
  backend.spawn({ id: 'fake', command: join(fakeBinDir, fake.name), args: fake.args, cwd: dir, env: { ...env, TERM: 'xterm-256color' } as Record<string, string>, cols: 100, rows: 30 });

  let output = '';
  let pressed = 0;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`stuck after pressing ${pressed} times; output so far: ${JSON.stringify(output)}`)), 15_000);
    backend.attach('fake', {
      onData: (data) => {
        output += data;
        if (output.split(menu).length - 1 > pressed) {
          pressed += 1;
          backend.write('fake', press);
        }
        if (!output.includes(done)) return;
        clearTimeout(timer);
        resolve();
      },
      onExit: () => {},
    });
  });
  return pressed;
}

it("reads a key typed the moment Codex's edit prompt is drawn", async () => {
  const pressed = await pressAt('Would you like to make the following edits?', 'y', 'Edits made: 3 of 3.', {
    name: 'codex',
    args: ['--dangerously-bypass-hook-trust', 'edit'],
    env: { scenario: 'patch-permission' },
  });

  expect(pressed).toBe(3);
});

// As Codex's source has it (see `codexAsksAnything`), for the tests of what the board types at it.
it.each([
  ['drops a paste at its edit prompt, an `a` in it too, and takes the key after it', '\x1b[200~a\r\x1b[201~y', 3],
  ['takes Enter there as its first row, a yes', '\r', 3],
  ["takes an `a` typed there for the session's, so the second edit of a file is not asked about", 'a', 2],
])('Codex %s', async (_what, press, times) => {
  const pressed = await pressAt('Would you like to make the following edits?', press, 'Edits made: 3 of 3.', {
    name: 'codex',
    args: ['--dangerously-bypass-hook-trust', 'edit'],
    env: { scenario: 'patch-permission' },
  });

  expect(pressed).toBe(times);
});

it("reads a pick typed the moment Claude's usage-limit menu is drawn, while its StopFailure hook still runs", async () => {
  const hooks = { hooks: { StopFailure: [{ hooks: [{ type: 'command', command: 'sleep 0.5' }] }] } };
  const pressed = await pressAt(RATE_LIMIT_MENU_TITLE, '\x1b[B\r', `Picked ${RATE_LIMIT_CREDITS_ROW}`, {
    name: 'claude',
    args: ['--settings', JSON.stringify(hooks), 'go on'],
    env: { scenario: 'rate-limit', rateLimitScreen: 'menu' },
  });

  expect(pressed).toBe(1);
});

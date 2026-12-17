import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { claudeHookSettings, startHookRecorder } from '../src/index.ts';
import { removeTempDirs, runFake, tempDir } from './run-fake.ts';

/**
 * Loaded into the fake before its own code: logs each call to `getHashes` and `fetch`, in order, and whether `tls`, which
 * starts the thread that parses the root certificates as it loads, was loaded by then.
 */
const LOG_CALLS = `
import { appendFileSync } from 'node:fs';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
const tls = () => (process.moduleLoadList.includes('NativeModule tls') ? ' after tls' : '');
const log = (name) => appendFileSync(process.env.CALLS_LOG, name + tls() + '\\n');
const { getHashes } = crypto;
crypto.getHashes = () => { log('getHashes'); return getHashes(); };
syncBuiltinESMExports();
const { fetch } = globalThis;
globalThis.fetch = (...args) => { log('fetch'); return fetch(...args); };
`;

describe('the first fetch of a fake', () => {
  afterAll(removeTempDirs);

  // The freeze itself needs a signal within microseconds, about one start in a hundred, so this checks what prevents it.
  it('comes after its hash algorithms are listed, with no certificate thread yet to contend for their lock', async () => {
    const dir = tempDir('first-fetch-');
    const preload = join(dir, 'log-calls.mjs');
    const calls = join(dir, 'calls.txt');
    writeFileSync(preload, LOG_CALLS);
    const recorder = await startHookRecorder();
    try {
      const { code } = await runFake('claude', {
        scenario: 'output',
        args: ['--settings', JSON.stringify(claudeHookSettings(recorder.url)), 'fix the tests'],
        env: { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, CALLS_LOG: calls },
      });
      expect(code).toBe(0);
      expect(recorder.events.map((event) => event.hook_event_name)).toContain('UserPromptSubmit');
    } finally {
      await recorder.close();
    }
    const order = readFileSync(calls, 'utf8').trim().split('\n');
    expect(order).toContain('fetch');
    expect(order[0]).toBe('getHashes');
  });
});

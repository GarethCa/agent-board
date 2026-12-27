import { describe, expect, it } from 'vitest';
import type { CredentialStore } from '@agent-board/tracker';
import { createMemoryCredentialStore } from '@agent-board/tracker/testing';
import { createChannelSecrets } from './secrets.ts';

const DETAILS = '{"topic":"mine","note":"spaces, ? and %"}';
/** The same, as base64 worked out by hand (`printf … | base64`). */
const DETAILS_KEPT = 'eyJ0b3BpYyI6Im1pbmUiLCJub3RlIjoic3BhY2VzLCA/IGFuZCAlIn0=';

function setup(credentials: CredentialStore = createMemoryCredentialStore(), timeoutMs = 1000) {
  const lines: string[] = [];
  return { credentials, lines, secrets: createChannelSecrets({ credentials, log: (line) => void lines.push(line), timeoutMs }) };
}

/** A keychain whose calls wait until they are let go. */
function slowKeychain() {
  const inner = createMemoryCredentialStore();
  const waiting: (() => void)[] = [];
  const state = { slow: false };
  const turn = () => (state.slow ? new Promise<void>((resolve) => waiting.push(resolve)) : Promise.resolve());
  const credentials: CredentialStore = {
    get: async (account) => (await turn(), inner.get(account)),
    set: async (account, secret) => (await turn(), inner.set(account, secret)),
    delete: async (account) => (await turn(), inner.delete(account)),
  };
  return {
    credentials,
    inner,
    slow: () => (state.slow = true),
    async answer() {
      state.slow = false;
      for (const go of waiting.splice(0)) go();
      await new Promise((resolve) => setTimeout(resolve, 10));
    },
  };
}

describe("a channel's secret", () => {
  it('is one keychain item of its own, in characters the keychain takes', async () => {
    const { credentials, secrets } = setup();
    await secrets.put('c1', DETAILS);
    expect(await credentials.get('notice-c1')).toBe(DETAILS_KEPT);
    expect(secrets.held('c1')).toBe(DETAILS);
  });

  it('is read once, then held in memory', async () => {
    const credentials = createMemoryCredentialStore();
    await credentials.set('notice-c1', DETAILS_KEPT);
    let reads = 0;
    const { secrets } = setup({ ...credentials, get: (account) => (reads++, credentials.get(account)) });
    expect(secrets.held('c1')).toBeUndefined();
    expect(await Promise.all([secrets.read('c1'), secrets.read('c1')])).toEqual([DETAILS, DETAILS]);
    expect(await secrets.read('c1')).toBe(DETAILS);
    expect(reads).toBe(1);
  });

  it('is undefined when the keychain says it has none, and is asked for again the next time', async () => {
    const { credentials, secrets } = setup();
    expect(await secrets.read('c1')).toBeUndefined();
    await credentials.set('notice-c1', DETAILS_KEPT);
    expect(await secrets.read('c1')).toBe(DETAILS);
  });

  it('fails to be read, in words of our own, while the keychain does not answer', async () => {
    const keychain = slowKeychain();
    await keychain.credentials.set('notice-c1', DETAILS_KEPT);
    const { secrets } = setup(keychain.credentials, 20);
    keychain.slow();
    await expect(secrets.read('c1')).rejects.toThrow('the keychain did not answer');
    await keychain.answer();
    expect(await secrets.read('c1')).toBe(DETAILS);
  });

  it("says nothing of a failing keychain's own words, in what it throws or logs", async () => {
    const fail = () => Promise.reject(new Error('security: MARK'));
    const { secrets, lines } = setup({ get: fail, set: fail, delete: fail });
    for (const call of [secrets.read('c1'), secrets.put('c1', DETAILS)]) {
      const error = await call.then(
        () => undefined,
        (thrown: Error) => thrown,
      );
      expect(error).toBeInstanceOf(Error);
      expect(`${error!.stack} ${String(error!.cause)}`).not.toContain('MARK');
    }
    expect(await secrets.forget('c1')).toBe(false);
    expect(lines.join('\n')).not.toContain('MARK');
    expect(lines).toHaveLength(1);
  });

  it('is deleted again if the keychain takes it after its caller was told it failed', async () => {
    const keychain = slowKeychain();
    const { secrets } = setup(keychain.credentials, 20);
    keychain.slow();
    await expect(secrets.put('c1', DETAILS)).rejects.toThrow('the keychain did not answer');
    await keychain.answer();
    expect(await keychain.inner.get('notice-c1')).toBeUndefined();
    expect(secrets.held('c1')).toBeUndefined();
  });

  it('is gone from the keychain and memory once forgotten, a read under way too', async () => {
    const { credentials, secrets } = setup();
    await secrets.put('c1', DETAILS);
    const reading = secrets.read('c1');
    expect(await secrets.forget('c1')).toBe(true);
    await reading;
    expect(secrets.held('c1')).toBeUndefined();
    expect(await credentials.get('notice-c1')).toBeUndefined();
  });

  it('is refused when it is longer than a keychain item may be', async () => {
    const { credentials, secrets } = setup();
    await expect(secrets.put('c1', 'x'.repeat(2049))).rejects.toThrow('too long');
    expect(await credentials.get('notice-c1')).toBeUndefined();
    await secrets.put('c1', 'x'.repeat(2048));
  });
});

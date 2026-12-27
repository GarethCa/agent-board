import { connect, type Server, type Socket } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import type { ProxyConfig, Session, WebContents } from 'electron';
import { keepContentsOffline, keepSessionOffline } from './offline';

/** Every server the module under test has made. */
const made: Server[] = [];
vi.mock('node:net', async (importActual) => {
  const actual = await importActual<typeof import('node:net')>();
  return {
    ...actual,
    createServer: (onConnection: (socket: Socket) => void) => {
      const server = actual.createServer(onConnection);
      made.push(server);
      return server;
    },
  };
});

/** A session with only what is set on it, and what it was given. */
function fakeSession(setProxy: (config: ProxyConfig) => Promise<void> = async () => {}) {
  const given: ProxyConfig[] = [];
  const session = {
    setProxy: (config: ProxyConfig) => {
      given.push(config);
      return setProxy(config);
    },
  };
  return { given, session: session as unknown as Session };
}

/** What a client that says hello at `port` hears before its connection is gone. */
const answerAt = (port: number) =>
  new Promise<string>((resolve) => {
    let heard = '';
    const client = connect(port, '127.0.0.1', () => client.write('hello'));
    client.on('data', (data) => (heard += String(data)));
    client.on('error', () => {});
    client.on('close', () => resolve(heard));
  });

const portOf = (config: ProxyConfig | undefined) => Number(/^http:\/\/127\.0\.0\.1:(\d+)$/.exec(config?.proxyRules ?? '')?.[1]);

describe('a page kept offline', () => {
  it("sends its session's connections, those to this machine among them, to a port that refuses them", async () => {
    const { given, session } = fakeSession();
    await keepSessionOffline(session);
    expect(given).toEqual([{ mode: 'fixed_servers', proxyRules: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/), proxyBypassRules: '<-loopback>' }]);
    expect(await answerAt(portOf(given[0]))).toBe('');
    // Still held after the first it refused.
    expect(await answerAt(portOf(given[0]))).toBe('');
  });

  it('shares one port between every session', async () => {
    const [first, second] = [fakeSession(), fakeSession()];
    await Promise.all([keepSessionOffline(first.session), keepSessionOffline(second.session)]);
    expect(portOf(first.given[0])).toBeGreaterThan(0);
    expect(second.given).toEqual(first.given);
  });

  it('is ready only once its session has taken it, and says so when it could not', async () => {
    let taken = () => {};
    const slow = fakeSession(() => new Promise((resolve) => (taken = resolve)));
    let ready = false;
    const waiting = keepSessionOffline(slow.session).then(() => (ready = true));
    await expect.poll(() => slow.given.length).toBe(1);
    expect(ready).toBe(false);
    taken();
    await waiting;
    await expect(keepSessionOffline(fakeSession(() => Promise.reject(new Error('not taken'))).session)).rejects.toThrow('not taken');
  });

  it('keeps its port through errors after it opened, and has a new one once it closed', async () => {
    const [before, still, after] = [fakeSession(), fakeSession(), fakeSession()];
    await keepSessionOffline(before.session);
    const server = made.at(-1)!;
    for (const message of ['one', 'another']) server.emit('error', new Error(message));
    await keepSessionOffline(still.session);
    expect(still.given).toEqual(before.given);
    expect(await answerAt(portOf(still.given[0]))).toBe('');
    await new Promise((resolve) => server.close(resolve));
    await keepSessionOffline(after.session);
    expect(made.at(-1)).not.toBe(server);
    expect(await answerAt(portOf(after.given[0]))).toBe('');
  });

  it("holds its page to its session's proxy", () => {
    let policy = '';
    keepContentsOffline({ setWebRTCIPHandlingPolicy: (given: string) => void (policy = given) } as unknown as WebContents);
    expect(policy).toBe('disable_non_proxied_udp');
  });
});

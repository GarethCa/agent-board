import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createNodeDeps, type SafeFetchDeps } from '../safe-fetch.ts';
import { createPost, type Destination } from './post.ts';

const LAN_ADDRESS_OF_THIS_MAC = '192.168.1.20';
const message = { headers: { authorization: 'Bearer tk_secret' }, body: '{"topic":"t"}' };
const signal = () => new AbortController().signal;

/** A post over fake DNS and a fake network, recording what it was asked to connect to. */
function fakeNetwork(dns: Record<string, string[] | Error> = {}, answer: () => Response | Promise<Response> = () => new Response('ok')) {
  const connections: string[] = [];
  const deps: SafeFetchDeps = {
    resolve: async (host) => {
      const found = dns[host] ?? [];
      if (found instanceof Error) throw found;
      return found;
    },
    send: async (url, addresses, init) => {
      connections.push(`${init.method} ${url.href} @ ${addresses.join(', ')}`);
      return answer();
    },
  };
  const post = createPost({ deps, ownAddresses: () => [LAN_ADDRESS_OF_THIS_MAC, '2a00:1:2::20'], timeoutMs: 50 });
  return { connections, post: (to: Destination) => post(to, message, signal()) };
}

const open = (url: string): Destination => ({ url, ownNetwork: false });
const ticked = (url: string): Destination => ({ url, ownNetwork: true });
const NOT_ALLOWED = { outcome: 'refused', reason: 'address-not-allowed' };

describe('where a channel may send', () => {
  it('posts to a public https address, at the address it resolved', async () => {
    const { post, connections } = fakeNetwork({ 'ntfy.example.com': ['93.184.216.34'] });
    expect(await post(open('https://ntfy.example.com/'))).toEqual({ outcome: 'sent' });
    expect(connections).toEqual(['POST https://ntfy.example.com/ @ 93.184.216.34']);
  });

  it.each([
    'http://ntfy.example.com/',
    'ftp://ntfy.example.com/',
    'not a url',
    'https://user:pass@example.com/',
    'https://localhost/',
    'https://localhost./',
    'https://nas.local./',
    'https://ntfy.localhost/',
    'https://nas.local/',
    'https://127.0.0.1/',
    'https://2130706433/',
    'https://[::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://169.254.169.254/latest/meta-data/',
    'https://192.168.1.10/',
    'https://10.0.0.1/',
  ])('refuses %s without the tick, and connects to nothing', async (url) => {
    const { post, connections } = fakeNetwork({ 'ntfy.example.com': ['93.184.216.34'], 'nas.local': ['192.168.1.10'] });
    expect(await post(open(url))).toEqual(NOT_ALLOWED);
    expect(connections).toEqual([]);
  });

  it.each(['http://nas.local/', 'https://nas.local/', 'http://192.168.1.10:8080/', 'http://[fd12:3456::1]/'])('sends to %s once ticked', async (url) => {
    const { post, connections } = fakeNetwork({ 'nas.local': ['192.168.1.10'] });
    expect(await post(ticked(url))).toEqual({ outcome: 'sent' });
    expect(connections).toHaveLength(1);
  });

  it.each([
    'http://localhost/',
    'https://ntfy.localhost/',
    'http://127.0.0.1/',
    'http://0.0.0.0/',
    'http://[::1]/',
    'http://169.254.169.254/',
    'http://[fe80::1]/',
    'http://[fd00:ec2::254]/',
    `http://${LAN_ADDRESS_OF_THIS_MAC}/`,
    'ftp://nas.local/',
  ])('refuses %s even ticked', async (url) => {
    const { post, connections } = fakeNetwork({ localhost: ['127.0.0.1'], 'ntfy.localhost': ['127.0.0.1'], 'nas.local': ['192.168.1.10'] });
    expect(await post(ticked(url))).toEqual(NOT_ALLOWED);
    expect(connections).toEqual([]);
  });

  it('allows http to a ticked host only while that is on the own network', async () => {
    const { post, connections } = fakeNetwork({ 'ntfy.example.com': ['93.184.216.34'] });
    expect(await post(ticked('http://ntfy.example.com/'))).toMatchObject({ reason: 'address-not-allowed' });
    expect(connections).toEqual([]);
  });

  // A hotel's or a VPN's name server can answer so for a while: nothing is sent, and the channel isn't stopped for it.
  it.each([
    ['a private address', false, ['10.0.0.5']],
    ['this machine', false, ['127.0.0.1']],
    ['a public and a private one', false, ['93.184.216.34', '10.0.0.5']],
    ['this machine, ticked', true, ['127.0.0.1']],
    ["this machine's own address on the network, ticked", true, [LAN_ADDRESS_OF_THIS_MAC]],
    ["this machine's own public address", false, ['2a00:1:2:0::20']],
    ['a private and a metadata one, ticked', true, ['192.168.1.10', '169.254.169.254']],
  ])('connects to nothing for a name that resolves to %s, and tries again later', async (_what, ownNetwork, addresses) => {
    const { post, connections } = fakeNetwork({ 'sneaky.example.com': addresses });
    expect(await post({ url: 'https://sneaky.example.com/', ownNetwork })).toEqual({ outcome: 'retry', reason: 'address-not-allowed' });
    expect(connections).toEqual([]);
  });
});

describe('a name with several addresses', () => {
  it.each([
    [['fe80::1c2d', '192.168.1.10']],
    [['fe80::1c2d%en0', 'fd12:3456::1']],
  ])('leaves a link-local one out of %j on the own network, and sends to the other', async (addresses) => {
    const { post, connections } = fakeNetwork({ 'nas.local': addresses });
    expect(await post(ticked('http://nas.local/'))).toEqual({ outcome: 'sent' });
    expect(connections).toEqual([`POST http://nas.local/ @ ${addresses[1]}`]);
  });

  it.each([
    ['only link-local ones, ticked', true, ['fe80::1c2d']],
    ['a link-local one and this machine, ticked', true, ['fe80::1c2d', '192.168.1.10', '127.0.0.1']],
    ['a link-local one, without the tick', false, ['fe80::1c2d', '93.184.216.34']],
  ])('connects to nothing for %s', async (_what, ownNetwork, addresses) => {
    const { post, connections } = fakeNetwork({ 'ntfy.example.com': addresses });
    expect(await post({ url: 'https://ntfy.example.com/', ownNetwork })).toEqual({ outcome: 'retry', reason: 'address-not-allowed' });
    expect(connections).toEqual([]);
  });
});

describe('what the server answers', () => {
  const answered = async (status: number, headers: Record<string, string> = {}) => {
    const { post, connections } = fakeNetwork({ 'ntfy.example.com': ['93.184.216.34'] }, () => new Response(null, { status, headers }));
    const result = await post(open('https://ntfy.example.com/'));
    expect(connections).toHaveLength(1);
    return result;
  };

  it.each([
    [200, { outcome: 'sent' }],
    [204, { outcome: 'sent' }],
    [401, { outcome: 'refused', reason: 'refused' }],
    [403, { outcome: 'refused', reason: 'refused' }],
    [404, { outcome: 'refused', reason: 'not-found' }],
    [410, { outcome: 'refused', reason: 'not-found' }],
    [400, { outcome: 'refused', reason: 'not-accepted' }],
    [413, { outcome: 'refused', reason: 'not-accepted' }],
    [304, { outcome: 'refused', reason: 'redirected' }],
    [408, { outcome: 'retry', reason: 'timed-out' }],
    [429, { outcome: 'retry', reason: 'too-many-requests' }],
    [500, { outcome: 'retry', reason: 'server-error' }],
    [503, { outcome: 'retry', reason: 'server-error' }],
  ])('takes %i for %o', async (status, result) => {
    expect(await answered(status)).toEqual(result);
  });

  it.each([301, 302, 303, 307, 308])('refuses a %i, and never follows it', async (status) => {
    expect(await answered(status, { location: 'https://elsewhere.example.com/' })).toEqual({ outcome: 'refused', reason: 'redirected' });
  });

  it('passes on the wait a server asks for, in seconds or as a date', async () => {
    expect(await answered(429, { 'retry-after': '120' })).toEqual({ outcome: 'retry', reason: 'too-many-requests', afterMs: 120_000 });
    expect(await answered(503, { 'retry-after': '7' })).toEqual({ outcome: 'retry', reason: 'server-error', afterMs: 7_000 });
    expect(await answered(408, { 'retry-after': '30' })).toEqual({ outcome: 'retry', reason: 'timed-out', afterMs: 30_000 });
    const dated = (await answered(429, { 'retry-after': new Date(Date.now() + 90_000).toUTCString() })) as { afterMs: number };
    expect(dated.afterMs).toBeGreaterThan(80_000);
    expect(dated.afterMs).toBeLessThanOrEqual(90_000);
  });

  it.each(['soon', '-5', new Date(0).toUTCString(), ''])('ignores a wait of %j', async (wait) => {
    expect(await answered(429, { 'retry-after': wait })).toEqual({ outcome: 'retry', reason: 'too-many-requests' });
  });
});

describe('no answer', () => {
  it('tries again after no connection, no address or a failed look-up, with none of their words', async () => {
    const down = fakeNetwork({ 'ntfy.example.com': ['93.184.216.34'] }, () => Promise.reject(new Error('connect ECONNREFUSED tk_secret')));
    expect(await down.post(open('https://ntfy.example.com/'))).toEqual({ outcome: 'retry', reason: 'no-connection' });
    expect(await fakeNetwork().post(open('https://ntfy.example.com/'))).toEqual({ outcome: 'retry', reason: 'no-connection' });
    expect(await fakeNetwork({ 'ntfy.example.com': new Error('ENOTFOUND') }).post(open('https://ntfy.example.com/'))).toEqual({ outcome: 'retry', reason: 'no-connection' });
  });

  it('gives up on a name server that never answers', async () => {
    const post = createPost({ deps: { resolve: () => new Promise(() => {}), send: async () => new Response('ok') }, timeoutMs: 50 });
    expect(await post(open('https://ntfy.example.com/'), message, signal())).toEqual({ outcome: 'retry', reason: 'timed-out' });
  });

  it('gives up on a server that never answers', async () => {
    const { post } = fakeNetwork({ 'ntfy.example.com': ['93.184.216.34'] }, () => new Promise(() => {}));
    expect(await post(open('https://ntfy.example.com/'))).toEqual({ outcome: 'retry', reason: 'timed-out' });
  });
});

describe('over the real transport', () => {
  /** A server on 127.0.0.1 that answers a request it has read by `answer`, with what it heard and whether the connection closed. */
  async function listening(answer: (response: ServerResponse) => void, host = '127.0.0.1') {
    const heard: { method?: string; url?: string; headers: IncomingHttpHeaders; body: string }[] = [];
    let closed = () => {};
    let arrived = () => {};
    const closing = new Promise<void>((resolve) => (closed = resolve));
    const arriving = new Promise<void>((resolve) => (arrived = resolve));
    const server = createServer((req, res) => {
      let body = '';
      res.on('close', closed);
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        heard.push({ method: req.method, url: req.url, headers: req.headers, body });
        arrived();
        answer(res);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, host, resolve));
    onTestFinished(() => {
      server.closeAllConnections();
      server.close();
    });
    return { heard, closing, arriving, port: (server.address() as AddressInfo).port };
  }
  const posting = (addresses = ['127.0.0.1']) => createPost({ deps: { ...createNodeDeps(), resolve: async () => addresses }, allowThisMac: true });

  it('posts its headers and body over http to a host it may, and hangs up at the status', async () => {
    // An answer that never ends.
    const { heard, closing, port } = await listening((res) => void res.writeHead(200).write('{'));
    expect(await posting()(ticked(`http://ntfy.test:${port}/`), message, signal())).toEqual({ outcome: 'sent' });
    expect(heard).toEqual([{ method: 'POST', url: '/', headers: expect.objectContaining({ host: `ntfy.test:${port}`, authorization: 'Bearer tk_secret', 'content-length': '13' }), body: '{"topic":"t"}' }]);
    await closing;
  });

  it('hangs up as its caller gives up', async () => {
    const { arriving, closing, port } = await listening(() => {});
    const caller = new AbortController();
    const sending = posting()(ticked(`http://ntfy.test:${port}/`), message, caller.signal);
    await arriving;
    caller.abort();
    expect(await sending).toMatchObject({ outcome: 'retry' });
    await closing;
  });

  // Nothing has 127.0.0.2: macOS leaves a connection to it without an answer, Linux refuses it, and neither lets it off
  // this machine.
  it.each([
    ['takes no connection', '::1'],
    ['never answers', '127.0.0.2'],
  ])('goes on to the next address when the first %s, and sends once', async (_what, first) => {
    const { heard, port } = await listening((res) => void res.end());
    expect(await posting([first, '127.0.0.1'])(ticked(`http://ntfy.test:${port}/`), message, signal())).toEqual({ outcome: 'sent' });
    expect(heard).toHaveLength(1);
  });

  it('goes to no other address once one was connected to, which may have the notification', async () => {
    // On every address of this machine.
    const { heard, port } = await listening((res) => void res.socket!.destroy(), '::');
    expect(await posting(['::1', '127.0.0.1'])(ticked(`http://ntfy.test:${port}/`), message, signal())).toEqual({ outcome: 'retry', reason: 'no-connection' });
    expect(heard).toHaveLength(1);
  });

  it('says there was no connection once no address takes one', async () => {
    const { port } = await listening(() => {});
    expect(await posting(['::1', '::1'])(ticked(`http://ntfy.test:${port}/`), message, signal())).toEqual({ outcome: 'retry', reason: 'no-connection' });
  });
});

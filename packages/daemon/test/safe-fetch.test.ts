import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { abortable, addressReach, createNodeDeps, createSafeFetch, type SafeFetchDeps } from '../src/safe-fetch.ts';

const init = () => ({ signal: new AbortController().signal, redirect: 'follow' as const, headers: {} });

/** A safe fetch over fake DNS and a fake network, recording what it was asked to connect to. */
function fakeNetwork(
  dns: Record<string, string[]>,
  pages: Record<string, () => Response>,
): { fetch: ReturnType<typeof createSafeFetch>; connections: string[] } {
  const connections: string[] = [];
  const deps: SafeFetchDeps = {
    resolve: async (host) => dns[host] ?? [],
    send: async (url, addresses) => {
      connections.push(`${url.href} @ ${addresses.join(', ')}`);
      return pages[url.href]?.() ?? new Response('', { status: 404 });
    },
  };
  return { fetch: createSafeFetch(deps), connections };
}

const redirect = (to: string) => () => new Response(null, { status: 302, headers: { location: to } });
const ok = (body = 'ok') => () => new Response(body, { status: 200 });

describe('addressReach', () => {
  it.each([
    ['this machine', '127.0.0.1'],
    ['this machine, any of its loopbacks', '127.8.8.8'],
    ['this machine by its unspecified address', '0.0.0.0'],
    ['this machine over IPv6', '::1'],
    ['this machine, IPv4 in IPv6', '::ffff:127.0.0.1'],
    ['this machine, IPv4 in IPv6 as a URL writes it', '::ffff:7f00:1'],
    ['this machine through NAT64', '64:ff9b::7f00:1'],
    ['this machine through 6to4', '2002:7f00:1::'],
    ['link-local', '169.254.10.1'],
    ['link-local over IPv6', 'fe80::1'],
    ['link-local with its interface', 'fe80::1%en0'],
    ['cloud metadata', '169.254.169.254'],
    ['cloud metadata in a private range', 'fd00:ec2::254'],
    ['cloud metadata in the carrier range', '100.100.100.200'],
    ['multicast', '224.0.0.1'],
    ['broadcast', '255.255.255.255'],
    ['no address', 'not an address'],
    ['the unspecified IPv6 address', '::'],
    ['this machine in an IPv4-compatible address', '::7f00:1'],
    ['this machine in an IPv4-compatible address written with dots', '::127.0.0.1'],
  ])('never reaches %s (%s)', (_what, address) => {
    expect(addressReach(address)).toBe('never');
  });

  it.each(['10.1.2.3', '172.16.0.1', '192.168.1.10', '100.64.0.1', '172.31.255.255', 'fd00::1', 'fd12:3456::1', '::ffff:10.0.0.1', '::ffff:192.168.1.10', '::ffff:c0a8:10a'])('takes %s for the user\'s own network', (address) => {
    expect(addressReach(address)).toBe('own-network');
  });

  it.each(['93.184.216.34', '1.1.1.1', '172.15.0.1', '172.32.0.1', '2606:2800:220:1:248:1893:25c8:1946', '::ffff:93.184.216.34'])('takes %s for the open internet', (address) => {
    expect(addressReach(address)).toBe('public');
  });
});

describe('abortable', () => {
  it('takes care of a promise that fails after its signal had already aborted', async () => {
    const unhandled: unknown[] = [];
    const hear = (reason: unknown) => void unhandled.push(reason);
    process.on('unhandledRejection', hear);
    onTestFinished(() => void process.off('unhandledRejection', hear));
    await expect(abortable(Promise.reject(new Error('late')), AbortSignal.abort())).rejects.toThrow('aborted');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(unhandled).toEqual([]);
  });
});

describe('createSafeFetch', () => {
  it('fetches a public https page at the address it resolved', async () => {
    const { fetch, connections } = fakeNetwork({ 'example.com': ['93.184.216.34'] }, { 'https://example.com/': ok('hi') });
    expect(await (await fetch('https://example.com/', init())).text()).toBe('hi');
    expect(connections).toEqual(['https://example.com/ @ 93.184.216.34']);
  });

  it('refuses local names, private addresses written out, and names that resolve to them', async () => {
    const { fetch, connections } = fakeNetwork({ 'sneaky.example.com': ['10.0.0.5'], 'mixed.example.com': ['93.184.216.34', '127.0.0.1'] }, {});
    for (const url of [
      'https://localhost/',
      'https://app.localhost/',
      'https://printer.local/',
      'https://db.internal/',
      'https://127.0.0.1/',
      'https://[::1]/',
      'https://169.254.169.254/latest/meta-data/',
      'https://192.168.1.10/admin',
      'https://sneaky.example.com/',
      'https://mixed.example.com/',
      'https://unresolvable.example.com/',
    ]) {
      await expect(fetch(url, init()), url).rejects.toThrow();
    }
    expect(connections).toEqual([]);
  });

  it('refuses http, whatever it is', async () => {
    const { fetch } = fakeNetwork({ 'example.com': ['93.184.216.34'] }, {});
    await expect(fetch('http://example.com/', init())).rejects.toThrow('not an https URL');
  });

  it('follows a redirect between public pages, and checks the host of each hop', async () => {
    const { fetch, connections } = fakeNetwork(
      { 'a.example.com': ['93.184.216.34'], 'b.example.com': ['93.184.216.35'], 'evil.example.com': ['93.184.216.36'] },
      {
        'https://a.example.com/': redirect('https://b.example.com/page'),
        'https://b.example.com/page': ok('arrived'),
        'https://evil.example.com/': redirect('https://127.0.0.1:8080/admin'),
      },
    );

    expect(await (await fetch('https://a.example.com/', init())).text()).toBe('arrived');
    await expect(fetch('https://evil.example.com/', init())).rejects.toThrow('private network');
    expect(connections).not.toContainEqual(expect.stringContaining('127.0.0.1'));
  });

  it('refuses a redirect to http or to a private name, and stops a redirect loop', async () => {
    const { fetch } = fakeNetwork(
      { 'a.example.com': ['93.184.216.34'] },
      {
        'https://a.example.com/down': redirect('http://a.example.com/'),
        'https://a.example.com/local': redirect('https://localhost/'),
        'https://a.example.com/loop': redirect('https://a.example.com/loop'),
      },
    );
    await expect(fetch('https://a.example.com/down', init())).rejects.toThrow('not an https URL');
    await expect(fetch('https://a.example.com/local', init())).rejects.toThrow('local name');
    await expect(fetch('https://a.example.com/loop', init())).rejects.toThrow('too many redirects');
  });
});

describe('createSafeFetch over the real transport', () => {
  // A real https server on 127.0.0.1 with its own certificate for `pinned.example.com`, a name nothing resolves: the
  // fake resolver sends it to the server, so the request only arrives if the connection goes to the address checked.
  const NAME = 'pinned.example.com';
  /** A second name in the certificate, which no kept connection of another test is for. */
  const UNUSED_NAME = 'unused.example.com';
  let dir: string;
  let server: Server;
  let cert: string;
  let port: number;
  const connectedTo: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ab-safe-fetch-'));
    execFileSync('openssl', [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', `/CN=${NAME}`],
      ...['-addext', `subjectAltName=DNS:${NAME},DNS:${UNUSED_NAME}`, '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')],
    ], { stdio: 'ignore' });
    cert = readFileSync(join(dir, 'cert.pem'), 'utf8');
    server = createServer({ key: readFileSync(join(dir, 'key.pem')), cert }, (req, res) => {
      connectedTo.push(`${req.headers.host} ${req.url}`);
      if (req.url === '/hop') res.writeHead(302, { location: `https://${NAME}:${port}/page` }).end();
      else res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Served for real</title>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const nodeDeps = () => ({ ...createNodeDeps({ ca: cert }), resolve: async () => ['127.0.0.1'] });

  it('connects to the checked address, with the name in the certificate and a redirect followed', async () => {
    const fetch = createSafeFetch(nodeDeps(), { allowPrivate: true });

    const response = await fetch(`https://${NAME}:${port}/hop`, init());

    expect(await response.text()).toBe('<title>Served for real</title>');
    expect(connectedTo.slice(-2)).toEqual([`${NAME}:${port} /hop`, `${NAME}:${port} /page`]);
  });

  it('is refused by the guard unless the test allows this machine', async () => {
    const before = connectedTo.length;
    await expect(createSafeFetch(nodeDeps())(`https://${NAME}:${port}/page`, init())).rejects.toThrow('private network');
    expect(connectedTo.length).toBe(before);
  });

  it('goes on to the next address when the first takes no connection, with the name in the certificate', async () => {
    const response = await createNodeDeps({ ca: cert }).send(new URL(`https://${UNUSED_NAME}:${port}/page`), ['::1', '127.0.0.1'], init());
    expect(await response.text()).toBe('<title>Served for real</title>');
  });

  it('refuses a certificate it was not told to trust', async () => {
    const untrusting = { ...createNodeDeps(), resolve: async () => ['127.0.0.1'] };
    await expect(createSafeFetch(untrusting, { allowPrivate: true })(`https://${NAME}:${port}/page`, init())).rejects.toThrow();
  });
});

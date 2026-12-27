import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Readable } from 'node:stream';
import type { FetchLike } from './link-metadata.ts';

/** Addresses no request of the daemon's goes to, whatever the user allowed: this machine, and what answers for it. */
const NEVER = new BlockList();
/** A private network's: the user's own, which a channel of theirs may be on. */
const OWN_NETWORK = new BlockList();
for (const [ranges, list] of [
  [
    [
      ['0.0.0.0', 8], // "this" network
      ['100.100.100.200', 32], // a cloud metadata service, in the carrier-grade range
      ['127.0.0.0', 8], // loopback
      ['169.254.0.0', 16], // link-local, and most cloud metadata services
      ['192.0.0.0', 24], // protocol assignments, a metadata service among them
      ['224.0.0.0', 4], // multicast
      ['240.0.0.0', 4], // reserved, and broadcast
    ],
    NEVER,
  ],
  [
    [
      ['10.0.0.0', 8],
      ['100.64.0.0', 10], // carrier-grade NAT, and tailnets
      ['172.16.0.0', 12],
      ['192.168.0.0', 16],
      ['198.18.0.0', 15], // benchmarking
    ],
    OWN_NETWORK,
  ],
] as const) {
  for (const [network, prefix] of ranges) list.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 96], // unspecified, loopback, and the deprecated IPv4-compatible form (::127.0.0.1)
  ['64:ff9b::', 96], // NAT64: may embed a private IPv4 address
  ['64:ff9b:1::', 48], // NAT64 within a network
  ['100::', 64], // discard-only
  ['2001::', 32], // Teredo: embeds an IPv4 address
  ['2002::', 16], // 6to4: embeds an IPv4 address
  ['fd00:ec2::254', 128], // cloud metadata services, in the unique local range
  ['fd20:ce::254', 128],
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local, long deprecated
  ['ff00::', 8], // multicast
] as const) {
  NEVER.addSubnet(network, prefix, 'ipv6');
}
OWN_NETWORK.addSubnet('fc00::', 7, 'ipv6'); // unique local

/**
 * Where an address is: on the open internet (`public`), on a private network (`own-network`), or somewhere no request
 * should go even when the user allowed their own network (`never`): this machine, link-local, a cloud's metadata.
 */
export type AddressReach = 'public' | 'own-network' | 'never';

export function addressReach(address: string): AddressReach {
  const bare = address.replace(/%.*$/, '');
  const family = isIP(bare);
  if (family === 0) return 'never'; // not an address at all: don't connect to it
  // An IPv4 address written in IPv6 (`::ffff:10.0.0.1`) is that IPv4 address.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(bare);
  if (mapped) return addressReach(mapped[1]!);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(bare);
  if (hex) {
    const high = parseInt(hex[1]!, 16);
    const low = parseInt(hex[2]!, 16);
    return addressReach(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  const kind = family === 4 ? 'ipv4' : 'ipv6';
  if (NEVER.check(bare, kind)) return 'never';
  return OWN_NETWORK.check(bare, kind) ? 'own-network' : 'public';
}

/** Whether `address` (an IPv4 or IPv6 literal) is somewhere the open internet doesn't reach: this machine, or a private network. */
const isPrivateAddress = (address: string): boolean => addressReach(address) !== 'public';

/** Host names that are local whatever they resolve to. */
export const LOCAL_NAME = /(^|\.)(localhost|local|internal|localdomain|home\.arpa)$/i;

export interface SafeRequest {
  signal: AbortSignal;
  headers: Record<string, string>;
  /** A GET without one. */
  method?: 'GET' | 'POST';
  body?: string;
}

export interface SafeFetchDeps {
  /** The addresses a host name has. */
  resolve(host: string): Promise<string[]>;
  /**
   * Makes one request, with no redirects followed, to the first of `addresses` that takes a connection. The caller has
   * checked each of them.
   */
  send(url: URL, addresses: readonly string[], init: SafeRequest): Promise<Response>;
}

/** The host a URL names, an IPv6 address without its brackets. */
export const hostOf = (url: URL): string => url.hostname.replace(/^\[|\]$/g, '');

/** The addresses the host has: itself, if it is one. A slow answer is bound by `signal`. */
export const addressesOf = async (host: string, deps: Pick<SafeFetchDeps, 'resolve'>, signal: AbortSignal): Promise<string[]> =>
  isIP(host) ? [host] : await abortable(deps.resolve(host), signal);

export interface SafeFetchOptions {
  /**
   * Lets a fetch reach this machine and private networks. Only for a test that serves a page from 127.0.0.1; the daemon
   * never sets it.
   */
  allowPrivate?: boolean;
}

/** `promise`, or a rejection as soon as `signal` aborts: a slow DNS answer is bound by the fetch's timeout too. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    // It may fail yet, with nobody left to hear it.
    promise.catch(() => {});
    return Promise.reject(new Error('aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** How many redirects a fetch follows. */
const MAX_REDIRECTS = 5;

/**
 * A `fetch` for pages the user didn't choose to trust (a pasted link's page and its icon): https only, never to this
 * machine or a private network. The host is resolved and checked, the request goes to the address checked (so DNS can't
 * answer differently a moment later), and each redirect is followed by hand and checked the same way, up to
 * `MAX_REDIRECTS`. It rejects when a URL isn't allowed.
 */
export function createSafeFetch(deps: SafeFetchDeps = createNodeDeps(), options: SafeFetchOptions = {}): FetchLike {
  return async (start, init) => {
    let url = new URL(start);
    for (let hops = 0; ; hops++) {
      if (url.protocol !== 'https:') throw new Error(`not an https URL: ${url.href}`);
      const host = hostOf(url);
      if (!options.allowPrivate && LOCAL_NAME.test(host)) throw new Error(`${host} is a local name`);
      const addresses = await addressesOf(host, deps, init.signal);
      if (addresses.length === 0) throw new Error(`${host} has no address`);
      if (!options.allowPrivate && addresses.some(isPrivateAddress)) {
        throw new Error(`${host} is on this machine or a private network`);
      }
      const response = await deps.send(url, [addresses[0]!], { signal: init.signal, headers: init.headers });
      const location = response.headers.get('location');
      if (response.status < 300 || response.status >= 400 || location === null) return response;
      await response.body?.cancel().catch(() => {});
      if (hops >= MAX_REDIRECTS) throw new Error('too many redirects');
      url = new URL(location, url);
    }
  };
}

export interface NodeDepsOptions {
  /** Certificate authorities to trust instead of the system's, for a test server with its own certificate. */
  ca?: string | Buffer;
}

/**
 * Has Node go on to the next address when one refuses, or takes no connection within a second: its own 250 ms would leave
 * a good address on a slow link for one that is down. The request is written only once connected, so it is made once.
 * Node's types have these for a socket alone, but a request hands them on to its own.
 */
const EACH_ADDRESS = { autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 1000 };

/** The real DNS and https, or http for a URL its caller allowed that: what link cards and notification channels send with. */
export function createNodeDeps(options: NodeDepsOptions = {}): SafeFetchDeps {
  return {
    resolve: async (host) => (await lookup(host, { all: true })).map((entry) => entry.address),
    send: (url, addresses, init) =>
      new Promise((resolve, reject) => {
        const checked = addresses.map((address) => ({ address, family: isIP(address) }));
        const req = (url.protocol === 'http:' ? httpRequest : httpsRequest)(
          url,
          {
            method: init.method ?? 'GET',
            headers: init.headers,
            signal: init.signal,
            ca: options.ca,
            ...EACH_ADDRESS,
            // The connection goes to an address that was checked; the URL's host still names the TLS certificate.
            // Node asks for every address (`all`) when it may try several, and then wants a list.
            lookup: (_host, lookupOptions, callback) => {
              if (lookupOptions.all) {
                (callback as (error: null, addresses: { address: string; family: number }[]) => void)(null, checked);
              } else {
                (callback as (error: null, address: string, family: number) => void)(null, checked[0]!.address, checked[0]!.family);
              }
            },
          },
          (res) => {
            const headers = new Headers();
            for (const [name, value] of Object.entries(res.headers)) {
              if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
            }
            const status = res.statusCode ?? 502;
            const bodyless = status < 200 || status === 204 || status === 205 || status === 304;
            resolve(new Response(bodyless ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), { status, headers }));
          },
        );
        req.on('error', reject);
        // Whole in one write, so Node gives its length rather than chunks it.
        req.end(init.body);
      }),
  };
}

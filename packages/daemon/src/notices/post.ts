// The one way a channel sends over the network: a POST to an address that passed the rules of ADR 0041, answered with
// a reason from the fixed list, never with what the server or the network said.
import { networkInterfaces } from 'node:os';
import { isIP } from 'node:net';
import { abortable, addressesOf, addressReach, createNodeDeps, hostOf, LOCAL_NAME, type SafeFetchDeps } from '../safe-fetch.ts';
import type { SendResult } from './channels.ts';

/** Where a channel sends. `ownNetwork`: the user said this host is on their own network, which allows it and plain http to it. */
export interface Destination {
  url: string;
  ownNetwork: boolean;
}

export type Post = (to: Destination, message: { headers: Record<string, string>; body: string }, signal: AbortSignal) => Promise<SendResult>;

export interface PostOptions {
  deps?: SafeFetchDeps;
  /** This machine's own addresses on its networks, which are as much this machine as loopback is. */
  ownAddresses?(): string[];
  /** Lets it reach this machine. Only for a test whose server is on 127.0.0.1; the daemon never sets it. */
  allowThisMac?: boolean;
  timeoutMs?: number;
}

const POST_TIMEOUT_MS = 10_000;

const interfaceAddresses = (): string[] => Object.values(networkInterfaces()).flatMap((each) => (each ?? []).map(({ address }) => address));

/** An address written one way only, so two spellings of it compare equal. */
const canonical = (address: string): string => {
  const bare = address.replace(/%.*$/, '');
  return isIP(bare) === 6 ? hostOf(new URL(`http://[${bare}]`)) : bare;
};

/** The URL if it may be sent to by how it is written; what its name resolves to is checked as it is sent. */
export function allowedUrl({ url, ownNetwork }: Destination, allowThisMac = false): URL | undefined {
  if (!URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && !(ownNetwork && parsed.protocol === 'http:')) return undefined;
  if (parsed.username !== '' || parsed.password !== '') return undefined;
  if (allowThisMac) return parsed;
  const host = hostOf(parsed).replace(/\.$/, '');
  if (/(^|\.)localhost$/i.test(host)) return undefined;
  if (!ownNetwork && LOCAL_NAME.test(host)) return undefined;
  if (isIP(host) !== 0) {
    const reach = addressReach(host);
    if (reach === 'never' || (reach === 'own-network' && !ownNetwork)) return undefined;
  }
  return parsed;
}

/** The wait a server asks for, in seconds or until a date. */
function askedWait(response: Response): { afterMs?: number } {
  const asked = response.headers.get('retry-after')?.trim() ?? '';
  const afterMs = /^\d+$/.test(asked) ? Number(asked) * 1000 : /^[A-Z][a-z]{2}, /.test(asked) ? Date.parse(asked) - Date.now() : NaN;
  return Number.isFinite(afterMs) && afterMs > 0 ? { afterMs } : {};
}

/** What a status says of the channel: whether it may go through later, or never as the channel is. */
function resultOf(response: Response): SendResult {
  const { status } = response;
  if (status >= 200 && status < 300) return { outcome: 'sent' };
  if (status >= 300 && status < 400) return { outcome: 'refused', reason: 'redirected' };
  if (status === 408) return { outcome: 'retry', reason: 'timed-out', ...askedWait(response) };
  if (status === 429) return { outcome: 'retry', reason: 'too-many-requests', ...askedWait(response) };
  if (status === 401 || status === 403) return { outcome: 'refused', reason: 'refused' };
  if (status === 404 || status === 410) return { outcome: 'refused', reason: 'not-found' };
  if (status >= 400 && status < 500) return { outcome: 'refused', reason: 'not-accepted' };
  return { outcome: 'retry', reason: 'server-error', ...askedWait(response) };
}

/** A link-local IPv6 address, `fe80::/10`: a computer at home announces its own beside the one to use. */
const LINK_LOCAL = /^fe[89ab][0-9a-f]:/i;

/**
 * The POST every channel sends with. The address is checked as it is written, its name resolved, each answer checked,
 * and the request made once, to the first of them that takes a connection. On the user's own network a link-local
 * answer is left out, not held against the others. A redirect is refused, never followed, so what is sent goes to no
 * other host. It never rejects, and gives up after 10 seconds; nothing of the answer is read but its status and
 * `Retry-After`.
 */
export function createPost({ deps = createNodeDeps(), ownAddresses = interfaceAddresses, allowThisMac = false, timeoutMs = POST_TIMEOUT_MS }: PostOptions = {}): Post {
  return async (to, message, signal) => {
    const url = allowedUrl(to, allowThisMac);
    if (url === undefined) return { outcome: 'refused', reason: 'address-not-allowed' };
    const timeout = AbortSignal.timeout(timeoutMs);
    const either = AbortSignal.any([signal, timeout]);
    try {
      const answers = await addressesOf(hostOf(url), deps, either);
      if (answers.length === 0) return { outcome: 'retry', reason: 'no-connection' };
      const addresses = to.ownNetwork ? answers.filter((address) => !LINK_LOCAL.test(address)) : answers;
      const mine = new Set(ownAddresses().map(canonical));
      const allowed = (address: string) => {
        const reach = addressReach(address);
        if (reach === 'never' || mine.has(canonical(address))) return false;
        return reach === 'own-network' ? to.ownNetwork : url.protocol === 'https:';
      };
      // A name's answer can be a hotel's or a VPN's for a while, so it is asked again; an address written out can't change.
      if (addresses.length === 0 || (!allowThisMac && !addresses.every(allowed))) return { outcome: isIP(hostOf(url)) === 0 ? 'retry' : 'refused', reason: 'address-not-allowed' };
      const response = await abortable(deps.send(url, addresses, { method: 'POST', signal: either, ...message }), either);
      const result = resultOf(response);
      void response.body?.cancel().catch(() => {});
      return result;
    } catch {
      return { outcome: 'retry', reason: timeout.aborted ? 'timed-out' : 'no-connection' };
    }
  };
}

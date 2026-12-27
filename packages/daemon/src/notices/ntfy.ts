// The ntfy channel: a phone's or a computer's ntfy app shows what is posted to a topic on an ntfy server. The topic is a
// secret as its token is, for whoever knows it reads what is sent, so both go only in a request's body and headers.
import { invalidParams, optionalBooleanParam, optionalStringParam } from '../params.ts';
import { UNLESS_OWN_NETWORK, type NtfySettings } from '../protocol.ts';
import { outsideId, outsideWords, parsedSecret, TEST_WORDS, type OutsideKind } from './outside.ts';
import { allowedUrl, type Post } from './post.ts';

/**
 * Where a channel sends, with its topic and token: what the keychain keeps, in one piece. The address is with the token
 * so that nothing but this, not a changed database either, can say where the token goes.
 */
export interface NtfyDetails {
  /** The server's address alone, `https://ntfy.sh`: no path. */
  server: string;
  /** The user ticked that it is on their own network. */
  ownNetwork: boolean;
  topic: string;
  token?: string;
}

const TOPIC = /^[-_A-Za-z0-9]{1,64}$/;
const TOKEN = /^[\x21-\x7e]{1,512}$/;

/** The server a user typed, as its address alone. An error never repeats what they typed: it may hold a password. */
function serverOf(typed: string, ownNetwork: boolean, allowThisMac: boolean): URL {
  const text = typed.trim();
  const url = allowedUrl({ url: text, ownNetwork }, allowThisMac);
  if (url === undefined) {
    const ticked = !ownNetwork && allowedUrl({ url: text, ownNetwork: true }, allowThisMac) !== undefined;
    throw invalidParams(ticked ? `server must be an https address on the internet, ${UNLESS_OWN_NETWORK}` : 'server must be another computer’s address, such as https://ntfy.sh');
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') throw invalidParams('server must be an address alone, such as https://ntfy.sh, without the topic');
  return url;
}

/** The host of an address `ntfyDetails` made; undefined for one it didn't. */
const hostname = (server: string) => (URL.canParse(server) ? new URL(server).hostname : undefined);

/** What a channel was saved with: its settings, and the secrets if the keychain still has them for that server. */
type SavedDetails = Pick<NtfyDetails, 'server' | 'ownNetwork'> & Partial<Pick<NtfyDetails, 'topic' | 'token'> & Pick<NtfySettings, 'tokenSaved'>>;

/**
 * What the user typed for a channel (`server`, `topic`, `token`, `ownNetwork`), checked, over what was `saved`. What
 * they left out stays as saved, and a null `token` takes it away. But a saved topic or token goes only to the server it
 * was saved for, and the own network's tick only to its host. A secret that is needed and not there is asked for again.
 */
export function ntfyDetails(fields: Record<string, unknown>, saved?: SavedDetails, allowThisMac = false): NtfyDetails {
  const typed = optionalStringParam(fields, 'server') ?? saved?.server;
  if (typed === undefined) throw invalidParams('server must be a string');
  const sameHost = saved !== undefined && URL.canParse(typed.trim()) && new URL(typed.trim()).hostname === hostname(saved.server);
  const ownNetwork = optionalBooleanParam(fields, 'ownNetwork') ?? (sameHost && saved.ownNetwork);
  const server = serverOf(typed, ownNetwork, allowThisMac).origin;
  const kept = saved?.server === server ? saved : undefined;

  const token = fields.token === null ? undefined : (optionalStringParam(fields, 'token') ?? kept?.token);
  if (token === undefined && fields.token === undefined && (saved?.token !== undefined || saved?.tokenSaved === true)) throw invalidParams('token must be given again');
  if (token !== undefined && !TOKEN.test(token)) throw invalidParams('token must be letters, digits and signs, without spaces');

  const topic = optionalStringParam(fields, 'topic') ?? kept?.topic;
  if (topic === undefined) throw invalidParams(saved === undefined ? 'topic must be a string' : 'topic must be given again');
  if (!TOPIC.test(topic)) throw invalidParams('topic must be 1 to 64 letters, digits, - or _');
  return { server, ownNetwork, topic, ...(token === undefined ? {} : { token }) };
}

/** The settings of a channel's that aren't secret, as the database keeps them. */
const ntfySettings = ({ server, ownNetwork, token }: NtfyDetails): NtfySettings => ({ server, ownNetwork, tokenSaved: token !== undefined });

/** A channel's details as the keychain gave them; undefined without them, or if they are for another address than its settings say. */
function savedNtfy(settings: unknown, secret: string | undefined): NtfyDetails | undefined {
  const details = parsedSecret(secret) as Partial<NtfyDetails> | undefined;
  const { server, ownNetwork } = (settings ?? {}) as Partial<NtfySettings>;
  if (typeof details?.server !== 'string' || typeof details.topic !== 'string' || details.server !== server || details.ownNetwork !== ownNetwork) return undefined;
  return details as NtfyDetails;
}

/** The settings alone, without what the keychain has. */
function settingsOf(settings: unknown): NtfySettings {
  const { server, ownNetwork, tokenSaved } = settings as NtfySettings;
  return { server, ownNetwork, tokenSaved };
}

export function createNtfy({ post, now, allowThisMac = false }: { post: Post; now: () => number; allowThisMac?: boolean }): OutsideKind {
  const publish = ({ server, ownNetwork, topic, token }: NtfyDetails, words: { title: string; message: string; sequence_id?: string }, signal: AbortSignal) =>
    post(
      { url: `${server}/`, ownNetwork },
      { headers: { 'content-type': 'application/json', ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) }, body: JSON.stringify({ topic, ...words }) },
      signal,
    );
  return {
    defaultName: 'ntfy',
    addressField: 'server',
    check(fields, saved) {
      const details = ntfyDetails(fields, saved && (savedNtfy(saved.settings, saved.secret) ?? settingsOf(saved.settings)), allowThisMac);
      return { settings: ntfySettings(details), secret: JSON.stringify(details) };
    },
    view(settings, secret) {
      const topic = savedNtfy(settings, secret)?.topic;
      return { ntfy: { ...settingsOf(settings), ...(topic === undefined ? {} : { topic }) } };
    },
    async send(notice, settings, secret, signal) {
      const details = savedNtfy(settings, secret);
      if (details === undefined) return { outcome: 'refused', reason: 'no-secret' };
      const { title, body } = outsideWords(notice, now());
      // By its id a phone shows one that was sent twice once.
      return publish(details, { title, message: body, sequence_id: outsideId(notice.id) }, signal);
    },
    test: (secret, signal) => publish(JSON.parse(secret) as NtfyDetails, { title: TEST_WORDS.title, message: TEST_WORDS.body }, signal),
  };
}

// The webhook channel: a POST to an address the user pasted, as Slack or Discord takes it or as plain JSON. Whoever has the
// address can post there, so all of it is the secret: it goes only in the request and the keychain, its host too.
import { randomUUID } from 'node:crypto';
import { invalidParams, oneOf, optionalBooleanParam, optionalStringParam } from '../params.ts';
import { UNLESS_OWN_NETWORK, WEBHOOK_FORMATS, type WebhookFormat, type WebhookSettings } from '../protocol.ts';
import type { Notice } from './channels.ts';
import { outsideId, outsideWords, parsedSecret, shortLine, TEST_WORDS, type OutsideKind } from './outside.ts';
import { allowedUrl, type Post } from './post.ts';

/** All of a webhook, as the keychain keeps it. */
export interface WebhookDetails extends WebhookSettings {
  url: string;
}

/** The longest address, which leaves it room in a keychain item. Slack's and Discord's are under 200. */
const MAX_URL = 1000;

/** The address a user typed. An error never repeats it. */
function urlOf(typed: string, ownNetwork: boolean, allowThisMac: boolean): string {
  const url = typed.trim();
  const allowed = allowedUrl({ url, ownNetwork }, allowThisMac);
  if (allowed !== undefined && allowed.href.length > MAX_URL) throw invalidParams('url is too long');
  if (allowed !== undefined) return allowed.href;
  const ticked = !ownNetwork && allowedUrl({ url, ownNetwork: true }, allowThisMac) !== undefined;
  throw invalidParams(ticked ? `url must be an https address on the internet, ${UNLESS_OWN_NETWORK}` : 'url must be another computer’s https address');
}

const hostname = (url: string | undefined) => (url !== undefined && URL.canParse(url.trim()) ? new URL(url.trim()).hostname : undefined);

/**
 * What the user typed for a webhook (`url`, `sends`, `ownNetwork`), checked, over what was `saved`: without its `url` if
 * the keychain no longer has it. The own network's tick stays only with the host it was given for.
 */
export function webhookDetails(fields: Record<string, unknown>, saved?: WebhookSettings & { url?: string }, allowThisMac = false): WebhookDetails {
  const typed = optionalStringParam(fields, 'url');
  const url = typed ?? saved?.url;
  if (url === undefined) throw invalidParams(saved === undefined ? 'url must be a string' : 'url must be given again');
  const sends = fields.sends === undefined && saved !== undefined ? saved.sends : oneOf(fields, 'sends', WEBHOOK_FORMATS);
  const sameHost = saved?.url !== undefined && hostname(url) === hostname(saved.url);
  const ownNetwork = optionalBooleanParam(fields, 'ownNetwork') ?? (sameHost && saved.ownNetwork);
  return { url: urlOf(url, ownNetwork, allowThisMac), sends, ownNetwork };
}

const settingsOf = (settings: unknown): WebhookSettings => {
  const { sends, ownNetwork } = settings as WebhookSettings;
  return { sends, ownNetwork };
};

/** A webhook as the keychain gave it; undefined without it, or if it was saved with other settings than the database has. */
function savedWebhook(settings: unknown, secret: string | undefined): WebhookDetails | undefined {
  const kept = parsedSecret(secret);
  const { sends, ownNetwork } = settingsOf(settings);
  return typeof kept?.url === 'string' && kept.sends === sends && kept.ownNetwork === ownNetwork ? { url: kept.url, sends, ownNetwork } : undefined;
}

/**
 * Slack and Discord may make a link of an address by themselves: one without a scheme too, an IP address, and a file's
 * name that ends as a site's does (`README.md`). With a space of no width in it, it should stay text.
 */
const unlinked = (text: string) => text.replace(/:(?=\/\/)|(?<=mailto):|\.(?=[\p{L}\p{N}])/giu, '$&\u200b');

/** Slack reads links and mentions only between `<` and `>`. */
const forSlack = (text: string) => unlinked(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Discord reads Markdown, whose links can say one address and open another. */
const forDiscord = (text: string) => unlinked(text.replace(/[\\*_~`|<>#[\]()]/g, '\\$&'));

/** The fields of the plain JSON, as `docs/webhook-json.md` promises them. One may be added, never changed. */
interface PlainJson {
  id: string;
  event: string;
  title: string;
  body: string;
  agent: string | null;
  board: string | null;
  url: string | null;
  happenedAt: string;
}

function plainJson(notice: Notice): PlainJson {
  const { notification } = notice;
  const { name, url } = 'sessionId' in notification ? notification : {};
  const board = 'board' in notification ? notification.board : undefined;
  return {
    id: outsideId(notice.id),
    event: notice.event,
    ...outsideWords(notice),
    agent: name === undefined ? null : shortLine(name),
    board: board === undefined ? null : shortLine(board),
    url: url ?? null,
    happenedAt: notice.at,
  };
}

/** The body for Slack or Discord. Two short lines, so even with every character escaped they are well within Discord's 2,000. */
const chatBody = (sends: Exclude<WebhookFormat, 'json'>, { title, body }: { title: string; body: string }) =>
  sends === 'slack' ? { text: `${forSlack(title)}\n${forSlack(body)}` } : { content: `${forDiscord(title)}\n${forDiscord(body)}`, allowed_mentions: { parse: [] } };

export function createWebhook({ post, now, allowThisMac = false }: { post: Post; now: () => number; allowThisMac?: boolean }): OutsideKind {
  const publish = ({ url, ownNetwork }: WebhookDetails, body: object, signal: AbortSignal) =>
    post({ url, ownNetwork }, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, signal);
  return {
    defaultName: 'Webhook',
    addressField: 'url',
    check(fields, saved) {
      const details = webhookDetails(fields, saved && (savedWebhook(saved.settings, saved.secret) ?? settingsOf(saved.settings)), allowThisMac);
      return { settings: settingsOf(details), secret: JSON.stringify(details) };
    },
    view: (settings) => ({ webhook: settingsOf(settings) }),
    async send(notice, settings, secret, signal) {
      const details = savedWebhook(settings, secret);
      if (details === undefined) return { outcome: 'refused', reason: 'no-secret' };
      return publish(details, details.sends === 'json' ? plainJson(notice) : chatBody(details.sends, outsideWords(notice, now())), signal);
    },
    async test(secret, signal) {
      const details = JSON.parse(secret) as WebhookDetails;
      const plain: PlainJson = { id: outsideId(randomUUID()), event: 'test', ...TEST_WORDS, agent: null, board: null, url: null, happenedAt: new Date(now()).toISOString() };
      return publish(details, details.sends === 'json' ? plain : chatBody(details.sends, TEST_WORDS), signal);
    },
  };
}

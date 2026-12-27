// What the Alerts page says of a notification channel: its name, its state in a line, and why it isn't sending. Pure.
import { BANNERS_CHANNEL, type NoticeChannel, type NoticeEvent, type NoticeReason, type NoticeRoute, type WebhookFormat } from '@agent-board/daemon/protocol';

export const EVENT_NAMES: Record<NoticeEvent, string> = { 'needs-you': 'Needs you', finished: 'Finished work', stuck: 'Stuck items', merged: 'Merges' };

export const channelName = ({ id, name }: Pick<NoticeChannel, 'id' | 'name'>): string => (id === BANNERS_CHANNEL ? 'macOS banners' : name);

const TROUBLE: Record<NoticeReason, string> = {
  'no-connection': 'No connection',
  'timed-out': 'No answer in time',
  'server-error': 'The server had a problem',
  'too-many-requests': 'The server asked to wait',
  refused: 'Refused the access token',
  'not-found': 'Nothing at that address',
  'not-accepted': 'The server did not accept it',
  redirected: 'The server points to another address, which is never followed',
  'address-not-allowed': 'Notifications can’t go to that address',
  'no-secret': 'The saved details can’t be used. Enter them again',
  failed: 'It could not be sent',
};

/** Who takes what a webhook sends, by its format. */
export const TAKERS: Record<WebhookFormat, string> = { slack: 'Slack', discord: 'Discord', json: 'The server' };

/** What of a channel, or of one being tried, its trouble is told by. */
export interface Taker {
  ntfy?: { tokenSaved: boolean };
  webhook?: { sends: WebhookFormat };
}

/** Why a channel, or a test of one, did not send, as a sentence without its full stop. */
export function troubleWords(reason: NoticeReason | null, { ntfy, webhook }: Taker): string {
  if (webhook !== undefined && reason === 'not-found') return `${TAKERS[webhook.sends]} says it is gone`;
  if (webhook !== undefined && reason === 'refused') return `${TAKERS[webhook.sends]} refused the address`;
  if (reason === 'refused' && ntfy?.tokenSaved !== true) return 'The server asks for an access token';
  return TROUBLE[reason ?? 'failed'];
}

/** What a saved channel's row says of a test that was sent. */
export const testSentWords = ({ webhook }: Taker): string => (webhook === undefined ? 'Test sent. Check your phone.' : `Test sent. ${TAKERS[webhook.sends]} took it.`);

const clock = (date: Date) => date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** "14:31" today, "yesterday 17:40", else "3 Dec 09:15". */
export function whenWords(iso: string, now: Date): string {
  const at = new Date(iso);
  if (at.toDateString() === now.toDateString()) return clock(at);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (at.toDateString() === yesterday.toDateString()) return `yesterday ${clock(at)}`;
  return `${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${clock(at)}`;
}

/** When the next try is: "in 2 min", or "now" as it falls due. */
function untilWords(iso: string, now: Date): string {
  const seconds = Math.round((Date.parse(iso) - now.getTime()) / 1000);
  if (seconds <= 0) return 'now';
  return seconds < 60 ? `in ${seconds} s` : `in ${Math.round(seconds / 60)} min`;
}

/** The line under a channel's name. Only a channel that needs the user is a warning: a dropped connection fixes itself. */
export function channelNote(channel: NoticeChannel, events: readonly NoticeRoute[], now: Date): { text: string; warning: boolean } {
  const { state, reason, waiting, lastSentAt, nextTryAt } = channel;
  const since = waiting[0]?.at;
  if (state === 'refused') {
    const waits = since === undefined ? '' : ` ${waiting.length} waiting since ${whenWords(since, now)}.`;
    return { text: `${troubleWords(reason, channel)}.${waits}`, warning: true };
  }
  if (state === 'trying') {
    const next = nextTryAt === null ? '' : `, next try ${untilWords(nextTryAt, now)}`;
    return { text: `${troubleWords(reason, channel)}. ${waiting.length} waiting${next}.`, warning: false };
  }
  const held = waiting.find((notice) => notice.heldUntil !== null)?.heldUntil;
  if (held) return { text: `${waiting.length} waiting until ${whenWords(held, now)}`, warning: false };
  if (!events.some(({ channels }) => channels.includes(channel.id))) return { text: 'Nothing is sent here', warning: false };
  if (lastSentAt !== null) return { text: `Last sent ${whenWords(lastSentAt, now)}`, warning: false };
  return { text: channel.id === BANNERS_CHANNEL ? 'On' : 'Nothing sent yet', warning: false };
}

/** What removing a channel takes away: a sentence for each event that would then go nowhere. */
export const leftNowhere = (events: readonly NoticeRoute[], channelId: string): string[] =>
  events.filter(({ channels }) => channels.length === 1 && channels[0] === channelId).map(({ event }) => `${EVENT_NAMES[event]} will not be sent anywhere.`);

/** The events ticked as a channel is added: those that go to at least one channel now. */
export const tickedAtFirst = (events: readonly NoticeRoute[]): NoticeEvent[] => events.filter(({ channels }) => channels.length > 0).map(({ event }) => event);

/** The note of a channel just added, until it sends or stops: when the test of what was typed went out, if one did. */
export const addedNote = (testedAt: string | undefined, now: Date): string => (testedAt === undefined ? 'Added.' : `Added. Test sent ${whenWords(testedAt, now)}.`);

// What the channels that leave this Mac share: how one is checked and kept, and how much of a notification it may say.
import { createHash } from 'node:crypto';
import { plainLine } from '../params.ts';
import type { AgentNotification, NoticeChannel } from '../protocol.ts';
import { withoutDirectionMarks } from '../text-words.ts';
import { bodyAt, type ChannelKind, type Notice, type SendResult } from './channels.ts';

/** What is kept of a channel: its settings in the database, and all of it, in one piece, in the keychain. */
export interface KeptChannel {
  settings: object;
  secret: string;
}

/** A kind of channel the user adds. */
export interface OutsideKind extends ChannelKind {
  /** What a channel is called that was given no name. */
  defaultName: string;
  /** The field to blame when what is kept is too long: the others have a longest of their own. */
  addressField: string;
  /** What the user typed, checked, over what was saved; its `secret` is undefined if the keychain has none. Throws in words that never repeat what was typed. */
  check(fields: Record<string, unknown>, saved?: { settings: unknown; secret: string | undefined }): KeptChannel;
  /** The channel's own part of a view, without its secrets; those that may be shown, too, if `secret` is given. */
  view(settings: unknown, secret?: string): Pick<NoticeChannel, 'ntfy' | 'webhook'>;
  /** Sends a few fixed words, to try what `check` gave. */
  test(secret: string, signal: AbortSignal): Promise<SendResult>;
}

export type OutsideKinds = Record<Exclude<NoticeChannel['kind'], 'banners'>, OutsideKind>;

export const TEST_WORDS = { title: 'agent-board', body: 'This is a test. Notifications will look like this.' };

/** The most of a notification's words that leave this Mac, in characters. */
const MAX_LINE = 200;

/** Cut to what may leave this Mac: one line, not a long one, and with no mark that would turn it round where it is read. */
export function shortLine(text: string): string {
  const chars = [...plainLine(withoutDirectionMarks(text))];
  return chars.length <= MAX_LINE ? chars.join('') : `${chars.slice(0, MAX_LINE - 1).join('')}…`;
}

/** What may be said of a notification outside this Mac: for a permission prompt the tool alone, never its command or file. */
const wordsOf = (notification: { body: string } & Partial<Pick<AgentNotification, 'kind' | 'tool'>>) =>
  notification.kind === 'permission' ? (notification.tool ?? 'A permission prompt') : notification.body;

/** The notification's title and line as they may leave this Mac. Given `now`, a late one's line leads with the time it happened. */
export function outsideWords(notice: Notice, now?: number): { title: string; body: string } {
  const notification = { ...notice.notification, body: wordsOf(notice.notification) };
  return { title: shortLine(notification.title), body: shortLine(now === undefined ? notification.body : bodyAt({ ...notice, notification }, now)) };
}

/** What a notification is called outside, the same each time it is sent, so that one sent twice can be told. */
export const outsideId = (noticeId: string) => createHash('sha256').update(noticeId).digest('hex').slice(0, 32);

/** What the keychain gave, as the object it should be; undefined if it isn't one. */
export function parsedSecret(secret: string | undefined): Record<string, unknown> | undefined {
  if (secret === undefined) return undefined;
  try {
    const kept: unknown = JSON.parse(secret);
    return typeof kept === 'object' && kept !== null ? (kept as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

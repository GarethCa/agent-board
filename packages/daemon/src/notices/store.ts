import type { DatabaseSync } from 'node:sqlite';
import { DELIVERED_KEPT_MS } from '../outbox.ts';
import type { AnyNotification, NoticeChannel, NoticeChannelState, NoticeEvent, NoticeReason } from '../protocol.ts';
import type { NoticeSubject } from './channels.ts';

/** What a notification is made of, and what it is about: how one answered before it was sent is known. News of a channel is about the channel, by id. */
export interface NoticeContent {
  about: string;
  notification: AnyNotification;
}

/** Something new to tell the user, and when it happened if that is known: else it just has. */
export interface ToldNotice extends NoticeContent {
  event: NoticeEvent;
  at: string | undefined;
}

/** A notification waiting for a channel. */
export interface WaitingRow extends NoticeContent {
  id: number;
  key: string;
  event: NoticeSubject;
  /** When what it tells of happened. */
  at: string;
  /** When it was written down, as it became news, in ms. */
  writtenAt: number;
  /** When the quiet hours it waits for end, in ms; undefined when it isn't held. */
  heldUntil: number | undefined;
  tries: number;
  nextTryAt: number | undefined;
}

export interface ChannelRow {
  id: string;
  kind: NoticeChannel['kind'];
  name: string;
  config: unknown;
  state: NoticeChannelState;
  reason: NoticeReason | null;
  lastSentAt: string | null;
}

interface OutboxRecord {
  id: number;
  key: string;
  event: NoticeSubject;
  content: string;
  at: string;
  written_at: string;
  hold_until: string | null;
  tries: number;
  next_try_at: string | null;
}

interface ChannelRecord extends Omit<ChannelRow, 'config' | 'lastSentAt'> {
  config: string;
  last_sent_at: string | null;
}

export type NoticeStore = ReturnType<typeof createNoticeStore>;

const iso = (ms: number | undefined) => (ms === undefined ? null : new Date(ms).toISOString());
const ms = (at: string | null) => (at === null ? undefined : Date.parse(at));

const waitingRow = (row: OutboxRecord): WaitingRow => ({
  id: row.id,
  key: row.key,
  event: row.event,
  ...(JSON.parse(row.content) as NoticeContent),
  at: row.at,
  writtenAt: Date.parse(row.written_at),
  heldUntil: ms(row.hold_until),
  tries: row.tries,
  nextTryAt: ms(row.next_try_at),
});

const channelRow = ({ id, kind, name, config, state, reason, last_sent_at }: ChannelRecord): ChannelRow => ({ id, kind, name, config: JSON.parse(config), state, reason, lastSentAt: last_sent_at });

/**
 * The notifications' channels and outbox (`notice_channels`, `notice_outbox`). A row is written before it is sent, and
 * its key keeps the same notification from being added twice. What it said, which can be a command with a secret in it,
 * goes as it is sent; the key goes a day later, as another is sent or the store opens.
 */
export function createNoticeStore(db: DatabaseSync, now: () => number) {
  const insert = db.prepare('INSERT INTO notice_outbox (key, channel_id, event, content, at, written_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING');
  const waiting = db.prepare("SELECT * FROM notice_outbox WHERE channel_id = ? AND state = 'waiting' ORDER BY id");
  const hold = db.prepare('UPDATE notice_outbox SET hold_until = ? WHERE id = ?');
  const failed = db.prepare('UPDATE notice_outbox SET tries = tries + 1, next_try_at = ? WHERE id = ?');
  const sent = db.prepare("UPDATE notice_outbox SET state = 'sent', content = '', sent_at = ?, hold_until = NULL, next_try_at = NULL WHERE id = ?");
  const sendNow = db.prepare("UPDATE notice_outbox SET tries = 0, next_try_at = NULL WHERE channel_id = ? AND state = 'waiting'");
  const remove = db.prepare('DELETE FROM notice_outbox WHERE id = ?');
  const channels = db.prepare('SELECT * FROM notice_channels ORDER BY position, id');
  const channel = db.prepare('SELECT * FROM notice_channels WHERE id = ?');
  const setState = db.prepare('UPDATE notice_channels SET state = ?, reason = ? WHERE id = ?');
  const setSent = db.prepare('UPDATE notice_channels SET last_sent_at = ? WHERE id = ?');
  const addChannel = db.prepare('INSERT INTO notice_channels (id, kind, name, config, position) VALUES (?, ?, ?, ?, (SELECT max(position) + 1 FROM notice_channels))');
  const setChannel = db.prepare('UPDATE notice_channels SET name = ?, config = ? WHERE id = ?');
  // What waits for it goes with it.
  const removeChannel = db.prepare('DELETE FROM notice_channels WHERE id = ?');
  const removeOld = db.prepare("DELETE FROM notice_outbox WHERE state = 'sent' AND sent_at < ?");
  const prune = () => void removeOld.run(iso(now() - DELIVERED_KEPT_MS));
  prune();

  return {
    /** Writes a notification down for a channel; false if one with its key was already. */
    add: (key: string, channelId: string, event: NoticeSubject, content: NoticeContent, at: string): boolean => Number(insert.run(key, channelId, event, JSON.stringify(content), at, iso(now())).changes) > 0,
    /** What waits for the channel, oldest first. */
    waiting: (channelId: string): WaitingRow[] => (waiting.all(channelId) as unknown as OutboxRecord[]).map(waitingRow),
    hold: (id: number, until: number | undefined) => void hold.run(iso(until), id),
    failed: (id: number, nextTryAt: number | undefined) => void failed.run(iso(nextTryAt), id),
    sent(id: number): void {
      sent.run(iso(now()), id);
      prune();
    },
    /** Forgets the waits between tries, so the channel's next is tried at once. */
    sendNow: (channelId: string) => void sendNow.run(channelId),
    remove: (id: number) => void remove.run(id),
    channels: (): ChannelRow[] => (channels.all() as unknown as ChannelRecord[]).map(channelRow),
    channel(id: string): ChannelRow | undefined {
      const row = channel.get(id) as ChannelRecord | undefined;
      return row === undefined ? undefined : channelRow(row);
    },
    /** Adds a channel, last. Its `config` must hold no secret. */
    addChannel: ({ id, kind, name, config }: Pick<ChannelRow, 'id' | 'kind' | 'name' | 'config'>) => void addChannel.run(id, kind, name, JSON.stringify(config)),
    setChannel: (id: string, { name, config }: Pick<ChannelRow, 'name' | 'config'>) => void setChannel.run(name, JSON.stringify(config), id),
    removeChannel: (id: string) => void removeChannel.run(id),
    setState: (id: string, state: NoticeChannelState, reason: NoticeReason | null = null) => void setState.run(state, reason, id),
    setSent: (id: string) => void setSent.run(iso(now()), id),
  };
}

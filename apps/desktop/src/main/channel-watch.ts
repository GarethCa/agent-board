// Tells the user of each notification channel that was added or changed, so that none is there without their knowing.
// The app sees to it by itself, from what the daemon says is there and its own record of what it told them: a banner
// the daemon sent would go to any program that asks for them first (ADR 0041).
import { join } from 'node:path';
import { BANNERS_CHANNEL, type ChannelNotification, type NoticeChannel, type WebhookFormat } from '@agent-board/daemon/protocol';
import { readJsonFile, writeJsonFile } from './json-file';

export interface ChannelWatch {
  /** Takes the channels as they are now, and tells of each that is new or not as it was. */
  seen(channels: readonly NoticeChannel[]): void;
}

interface ChannelWatchOptions {
  dataDir: string;
  /** Shows a banner, and calls `onShown` once the user was shown it. */
  show(news: ChannelNotification, onShown: () => void): void;
}

const WEBHOOK_TO: Record<WebhookFormat, string> = { slack: 'a Slack webhook', discord: 'a Discord webhook', json: 'a webhook' };

/** Where a channel sends. A webhook's address is secret, host and all, so of that only the kind is said. */
function whereTo({ ntfy, webhook }: NoticeChannel): string {
  if (webhook !== undefined) return WEBHOOK_TO[webhook.sends];
  const server = ntfy?.server ?? '';
  return URL.canParse(server) ? new URL(server).host : server;
}

/** That a channel was added, or changed, and where it sends now: its server, never its topic or a webhook's address. */
function newsOf(change: 'added' | 'changed', channel: NoticeChannel): ChannelNotification {
  const { id, name } = channel;
  return {
    title: `A channel was ${change}: ${name}`,
    body: `It sends to ${whereTo(channel)}. If this wasn’t you, ${change === 'added' ? 'remove it' : 'check it'} in Settings › Alerts.`,
    channelId: id,
  };
}

/** What differs once a channel was changed. Its topic and token, or a webhook's address, are secret, so of a change to those it has only the revision. */
const markOf = ({ revision, ntfy }: NoticeChannel) => JSON.stringify([revision, ntfy?.server, ntfy?.ownNetwork]);

/** The marks as they were saved. Without a record that can be read there are none, so every channel is told of. */
function load(file: string): Map<string, string> {
  const saved = readJsonFile(file);
  if (typeof saved !== 'object' || saved === null) return new Map();
  return new Map(Object.entries(saved).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

export function createChannelWatch({ dataDir, show }: ChannelWatchOptions): ChannelWatch {
  const file = join(dataDir, 'told-channels.json');
  /** Each channel's mark as the user was last shown it, by its id. */
  const told = load(file);
  /** Its mark as a banner last tried to show it, so one the system doesn't show is tried once a run. */
  const tried = new Map<string, string>();

  const save = () => {
    try {
      writeJsonFile(file, Object.fromEntries(told));
    } catch (error) {
      // They are told again as the app next opens: better than not at all.
      console.error('agent-board: could not write down which notification channels the user was told of:', error);
    }
  };

  return {
    seen(channels) {
      const added = channels.filter((channel) => channel.id !== BANNERS_CHANNEL);
      const gone = [...told.keys()].filter((id) => !added.some((channel) => channel.id === id));
      for (const id of gone) told.delete(id);
      if (gone.length > 0) save();
      for (const channel of added) {
        const mark = markOf(channel);
        if (told.get(channel.id) === mark || tried.get(channel.id) === mark) continue;
        tried.set(channel.id, mark);
        show(newsOf(told.has(channel.id) ? 'changed' : 'added', channel), () => {
          told.set(channel.id, mark);
          save();
        });
      }
    },
  };
}

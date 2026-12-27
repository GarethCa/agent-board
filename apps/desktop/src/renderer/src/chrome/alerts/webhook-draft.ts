// What is typed in the webhook form, as the calls that test, add or change a channel. Pure. The address is never part of
// the draft: it is read from its input as a call is made, and goes with it.
import type { NewWebhookChannel, NoticeChannel, NoticeChannelChange, WebhookFormat } from '@agent-board/daemon/protocol';
import { hostOf, parsedUrl } from './channel-draft';

export interface WebhookDraft {
  name: string;
  sends: WebhookFormat;
}

/** The format a pasted address says by itself: undefined for one that isn't Slack's or Discord's. */
export function formatOf(address: string): WebhookFormat | undefined {
  const url = parsedUrl(address);
  if (url === undefined) return undefined;
  if (/^hooks\.slack(-gov)?\.com$/.test(url.hostname)) return 'slack';
  if (/^((ptb|canary)\.)?discord(app)?\.com$/.test(url.hostname) && url.pathname.startsWith('/api/')) return 'discord';
  return undefined;
}

/** Where the format shown came from: a new form's own, a saved channel's, or pressed by hand. */
export type FormatFrom = 'start' | 'saved' | 'pressed';

/**
 * The format to show once `address` is typed. One pressed by hand always stays. Else Slack's and Discord's addresses pick
 * their own, and any other whole address picks plain JSON for a new channel and leaves a saved one's.
 */
export function sendsTo(address: string, sends: WebhookFormat, from: FormatFrom): WebhookFormat {
  if (from === 'pressed') return sends;
  return formatOf(address) ?? (from === 'saved' || hostOf(address) === undefined ? sends : 'json');
}

/** `name`: what it is called if nothing is typed. */
export const newWebhook = (draft: WebhookDraft, name: string, address: string, ownNetwork: boolean): NewWebhookChannel => ({
  kind: 'webhook',
  name: draft.name.trim() || name,
  url: address.trim(),
  sends: draft.sends,
  ...(ownNetwork && { ownNetwork }),
});

/**
 * Only what differs from the saved channel, but a typed address always goes with the format and tick shown beside it: left
 * out, the daemon would use the channel's as they are now, which another client may have changed since the form opened.
 * `address`: what was typed, undefined to keep the saved one. A name left empty stays as saved.
 */
export function webhookChange(draft: WebhookDraft, saved: Pick<NoticeChannel, 'name' | 'webhook'>, address: string | undefined, ownNetwork: boolean): NoticeChannelChange {
  const name = draft.name.trim();
  return {
    ...(name !== '' && name !== saved.name && { name }),
    ...(address !== undefined ? { url: address.trim(), sends: draft.sends, ownNetwork } : draft.sends !== saved.webhook?.sends && { sends: draft.sends }),
  };
}

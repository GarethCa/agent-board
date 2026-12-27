// What the user is told of a channel that stopped sending. Pure; the words name nothing of where it sends.
import type { ChannelNotification, NoticeChannel, NoticeReason, WebhookFormat } from '../protocol.ts';

/** What stops a channel, by the reasons that do. */
const STOPPED_BY: Partial<Record<NoticeReason, string>> = {
  refused: 'Its server did not accept the access token for this topic.',
  'not-found': 'Its server has nothing at that address.',
  'not-accepted': 'Its server did not accept a notification.',
  redirected: 'Its server points to another address, which is never followed.',
  'address-not-allowed': 'Its address is one that notifications can’t go to.',
  'no-secret': 'Its saved details can’t be used. Enter them again.',
};

/** Who a webhook sends to, by the format it was given. */
const WEBHOOK_TAKER: Record<WebhookFormat, string> = { slack: 'Slack', discord: 'Discord', json: 'Its server' };

function reasonWords(reason: NoticeReason | null, { ntfy, webhook }: Pick<NoticeChannel, 'ntfy' | 'webhook'>): string {
  if (webhook !== undefined && reason === 'not-found') return `${WEBHOOK_TAKER[webhook.sends]} says its address is gone.`;
  if (webhook !== undefined && reason === 'refused') return `${WEBHOOK_TAKER[webhook.sends]} did not accept its address.`;
  if (reason === 'refused' && ntfy?.tokenSaved !== true) return 'Its server asks for an access token.';
  return (reason === null ? undefined : STOPPED_BY[reason]) ?? 'Its server refused a notification.';
}

/** That a channel stopped until the user acts, and why. */
export function stoppedNews(name: string, reason: NoticeReason | null, channel: Pick<NoticeChannel, 'ntfy' | 'webhook'>): ChannelNotification {
  return { title: `${name} is not sending`, body: `${reasonWords(reason, channel)} Open Settings › Alerts to put it right.` };
}

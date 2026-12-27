import { AppWindowMac, Smartphone, Webhook } from 'lucide-react';
import type { NoticeChannel } from '@agent-board/daemon/protocol';

const ICONS = { banners: AppWindowMac, ntfy: Smartphone, webhook: Webhook } satisfies Record<NoticeChannel['kind'], unknown>;

/** The picture of a kind of channel. */
export function ChannelIcon({ kind }: { kind: NoticeChannel['kind'] }) {
  const Icon = ICONS[kind];
  return <Icon aria-hidden />;
}

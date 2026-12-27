import type { DaemonLink } from '@agent-board/daemon/client';
import type { DaemonMethods, QuietHours } from '@agent-board/daemon/protocol';
import { NOTICE_IPC } from '../preload/api';
import { forwardEvents } from './broadcast';
import { passthrough } from './passthrough';

/** The notices IPC the preload's `notices` API calls. Which connection draws the banners is `followAgents`' to ask, never a window's. */
export function registerNoticeIpc(daemon: DaemonLink): void {
  forwardEvents(daemon, ['notices.updated'], NOTICE_IPC.changed);

  passthrough(daemon, NOTICE_IPC.get, 'notices.get');
  passthrough(daemon, NOTICE_IPC.setEvent, 'notices.setEvent', (params: DaemonMethods['notices.setEvent']['params']) => params);
  passthrough(daemon, NOTICE_IPC.setQuietHours, 'notices.setQuietHours', (change: Partial<QuietHours>) => change);
  passthrough(daemon, NOTICE_IPC.retry, 'notices.retry', (channelId: string) => ({ channelId }));
  passthrough(daemon, NOTICE_IPC.drop, 'notices.drop', (channelId: string, id?: string) => ({ channelId, id }));
  passthrough(daemon, NOTICE_IPC.addChannel, 'notices.addChannel', (params: DaemonMethods['notices.addChannel']['params']) => params);
  passthrough(daemon, NOTICE_IPC.updateChannel, 'notices.updateChannel', (params: DaemonMethods['notices.updateChannel']['params']) => params);
  passthrough(daemon, NOTICE_IPC.removeChannel, 'notices.removeChannel', (channelId: string) => ({ channelId }));
  passthrough(daemon, NOTICE_IPC.test, 'notices.test', (params: DaemonMethods['notices.test']['params']) => params);
}

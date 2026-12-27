import type { NotificationSettings } from '@agent-board/daemon/protocol';
import { useDaemonSettings } from '../../followed-setting';

type OnError = (action: string) => (error: unknown) => void;

/**
 * The notification settings that are no channel's or event's, and the call that changes them. The daemon keeps them, so
 * every window agrees. `disabled` only until they are read: a control disabled while it saves would lose the focus.
 */
export function useNotificationSettings(onError: OnError) {
  const settings = useDaemonSettings(onError, 'read the notification settings');
  const change = (changed: Partial<NotificationSettings>) => void window.agentBoard.flowEdges.setSettings(changed).catch(onError('change the notification settings'));
  return { settings, disabled: settings === undefined, change };
}

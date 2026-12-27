import { NOTIFICATION_DEFAULTS } from '@agent-board/daemon/protocol';
import { Button, Hint, Switch } from '../../ui';
import { useNotificationSettings } from './use-notification-settings';

/**
 * The set-up of this Mac's own banners: whether they come while the app is in front. Saved as it is switched. Without
 * `onClose` it is open because a search found it: there is nothing to close, and it leaves the focus in the search.
 */
export function BannersForm({ onError, onClose }: { onError: (action: string) => (error: unknown) => void; onClose?: (() => void) | undefined }) {
  const { settings, disabled, change } = useNotificationSettings(onError);
  return (
    <div className="alerts-form" role="group" aria-label="Set up macOS banners">
      <Switch
        label="Also while agent-board is in front"
        checked={settings?.notifyInFront ?? NOTIFICATION_DEFAULTS.notifyInFront}
        disabled={disabled}
        onChange={(event) => change({ notifyInFront: event.target.checked })}
      />
      <Hint>Off: only the pill changes while you are looking at the board.</Hint>
      <Hint>A click on a banner opens the agent. Whether macOS shows them is set in System Settings › Notifications.</Hint>
      {onClose !== undefined && (
        <div className="alerts-foot">
          <Button autoFocus size="sm" onClick={() => onClose()}>
            Done
          </Button>
        </div>
      )}
    </div>
  );
}

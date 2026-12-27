import { NOTIFICATION_DEFAULTS } from '@agent-board/daemon/protocol';
import { Choice, Choices, Fieldset, Readout, Tag } from '../../ui';
import { mutedAgentsText } from '../notify-when';
import { useNotificationSettings } from './use-notification-settings';

type OnError = (action: string) => (error: unknown) => void;

/**
 * Settings › Alerts › Needs you list: what the needs-you inbox lists, explicit requests only (the default) or every
 * finished turn too, and how many agents are muted, which notify of nothing but still show in the list.
 */
export function NeedsYouListSetting({ muted, onError }: { muted: number; onError: OnError }) {
  const { settings, disabled, change } = useNotificationSettings(onError);
  return (
    <>
      <Fieldset legend="Needs you shows">
        <Choices aria-label="Needs you shows">
          <Choice
            name="needs-you-shows"
            label={
              <>
                Explicit requests only <Tag tone="accent">default</Tag>
              </>
            }
            detail="Questions, permission prompts and agents that flag you."
            checked={(settings?.needsYouShows ?? NOTIFICATION_DEFAULTS.needsYouShows) === 'explicit'}
            disabled={disabled}
            onChange={() => change({ needsYouShows: 'explicit' })}
          />
          <Choice
            name="needs-you-shows"
            label="Explicit requests and finished turns"
            detail="As before: every agent whose turn ended counts as well."
            checked={settings?.needsYouShows === 'turns'}
            disabled={disabled}
            onChange={() => change({ needsYouShows: 'turns' })}
          />
        </Choices>
      </Fieldset>
      <Readout label="Muted agents" data-testid="muted-agents" hint="Mute a tile from its ⋯ menu. It never notifies, but it still shows in the list.">
        {mutedAgentsText(muted)}
      </Readout>
    </>
  );
}

import { setViewSetting, useViewSettings } from '../board/view-settings';
import { MOST_KEPT_CHATS, MOST_KEPT_TERMINALS } from '../session/keep-off-screen';
import { Hint, Switch } from '../ui';

/**
 * Settings › Advanced › Terminals: whether an open pane's terminal and chat view stay alive while they are off screen
 * (session/kept-terminals.ts, session/kept-chats.ts). On by default. Its saved key is still the terminals' own, so a
 * window that kept terminals keeps both. Every window follows a change: turned off, it lets go of the ones it kept.
 */
export function KeepTerminalsSetting() {
  const { keepTerminals } = useViewSettings();
  return (
    <>
      <Switch label="Keep sessions while off screen" checked={keepTerminals} onChange={(event) => setViewSetting('keepTerminals', event.target.checked)} />
      <Hint>
        Up to {MOST_KEPT_TERMINALS} terminals and {MOST_KEPT_CHATS} chats, the last you saw, stay ready while they are off screen, so moving back to them doesn&apos;t stutter. It uses
        more memory: turn it off if your machine is short of it.
      </Hint>
    </>
  );
}

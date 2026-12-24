import { useId } from 'react';
import { CircleCheck, Rows3 } from 'lucide-react';
import { Button, Popover, Segmented, Switch, ToolButton } from '../ui';
import { setIncludeAgents, useHasAgentMessages, useIncludeAgents } from './chat-filter';
import { CHAT_LOOKS, LookPreview } from './chat-looks';
import { CHAT_STYLES, setChatStyle, useChatStyle } from './chat-style';
import { ChatWidthSlider } from './ChatWidthSlider';
import type { WidthPlace } from './chat-width';
import { CHAT_THEME_LABELS, CHAT_THEMES, setChatTheme, useChatTheme, type ChatTheme } from './chat-theme';

interface ChatViewButtonProps {
  sessionId: string;
  /** Where the chat is: its width's slider sets the width there. */
  widthPlace: WidthPlace;
  /** In the Captain's panel: an icon alone, and no colours, as the chat there follows the app. */
  captain?: boolean;
  /** Over the Simplified design's Timeline: no looks, as it is drawn one way. */
  rail?: boolean;
}

/** How a chat is shown, from over it: its look and its colours, for every chat, how wide its words run, for every chat where it is, and whose messages, for this one. */
export function ChatViewButton({ sessionId, widthPlace, captain = false, rail = false }: ChatViewButtonProps) {
  return (
    <Popover
      aria-label="View"
      align="end"
      className="chat-view-menu"
      content={<ChatViewMenu sessionId={sessionId} widthPlace={widthPlace} captain={captain} rail={rail} />}
      onOpenAutoFocus={focusPicked}
    >
      {captain ? (
        <ToolButton size="sm" icon={<Rows3 />} label="View" hint="How the chat looks" />
      ) : (
        <Button variant="ghost" size="sm" icon={<Rows3 />} tooltip="How the chat looks">
          <span className="chat-view-word">View</span>
        </Button>
      )}
    </Popover>
  );
}

/** Opens on the look in use, where the arrow keys go on from, and not on the first. */
function focusPicked(event: Event): void {
  const picked = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>('input[type="radio"]:checked');
  if (picked == null) return;
  event.preventDefault();
  picked.focus();
}

const COLOURS = CHAT_THEMES.map((id) => ({ id, label: CHAT_THEME_LABELS[id] }));

/** What the View button opens. */
export function ChatViewMenu({ sessionId, widthPlace, captain, rail }: Required<ChatViewButtonProps>) {
  const name = useId();
  const style = useChatStyle();
  const theme = useChatTheme();
  const include = useIncludeAgents(sessionId);
  const held = useHasAgentMessages(sessionId);
  return (
    <>
      {!rail && (
        <fieldset>
          <legend>Look</legend>
          <div className="chat-view-looks">
            {CHAT_STYLES.map((each) => (
              <label key={each} className="chat-view-look">
                <input type="radio" className="visually-hidden" name={name} checked={each === style} onChange={() => setChatStyle(each)} />
                <LookPreview look={each} />
                {each === style && <CircleCheck className="chat-view-look-mark" aria-hidden />}
                {CHAT_LOOKS[each].name}
              </label>
            ))}
          </div>
          <ChatWidthSlider look={style} place={widthPlace} className="chat-view-width" />
        </fieldset>
      )}
      {captain ? (
        <p>Colours follow the app here.</p>
      ) : (
        <fieldset>
          <legend>Chat colours</legend>
          <Segmented<ChatTheme> aria-label="Chat colours" options={COLOURS} value={theme} onChange={setChatTheme} />
        </fieldset>
      )}
      {held && <Switch checked={include} onChange={(event) => setIncludeAgents(sessionId, event.target.checked)} label="Messages from other agents, in this chat" />}
    </>
  );
}

import { CHAT_LOOKS, LookPreview } from '../session/chat-looks';
import { CHAT_STYLES, DEFAULT_CHAT_STYLE, setChatStyle, useChatStyle } from '../session/chat-style';
import { WIDTH_PLACES } from '../session/chat-width';
import { ChatWidthSlider } from '../session/ChatWidthSlider';
import { Fieldset, Hint, Tag } from '../ui';

/** Settings › Agents › Chat: the look every chat view is drawn in, each shown small, and how wide its words run on the board and in full screen. The View menu over a chat picks the same. */
export function ChatStyleSetting() {
  const style = useChatStyle();
  return (
    <Fieldset legend="Look">
      <div className="chat-look-cards" role="radiogroup" aria-label="Chat look">
        {CHAT_STYLES.map((each) => (
          <label key={each} className="chat-look-card">
            <input type="radio" className="visually-hidden" name="chat-style" checked={style === each} onChange={() => setChatStyle(each)} />
            <LookPreview look={each} />
            <span className="chat-look-name">
              {CHAT_LOOKS[each].name}
              {each === DEFAULT_CHAT_STYLE && <Tag tone="accent">default</Tag>}
            </span>
            <span className="chat-look-about">{CHAT_LOOKS[each].about}</span>
          </label>
        ))}
      </div>
      {WIDTH_PLACES.map((place) => (
        <ChatWidthSlider key={place} look={style} place={place} />
      ))}
      <Hint>
        How wide the words run in the look picked, from Narrow, about 60 characters a line, to Full, the whole pane: on the board, for a tile opened in place,
        and in full screen, for a pop-up or a window. While only one of the two is set, the other follows it. Each look keeps its own. While exactly one look has
        been set, the others take its widths too; otherwise a look you haven't set keeps its own width. The message box keeps its width.
      </Hint>
    </Fieldset>
  );
}

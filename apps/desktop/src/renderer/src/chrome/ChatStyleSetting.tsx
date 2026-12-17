import { CHAT_LOOKS, LookPreview } from '../session/chat-looks';
import { CHAT_STYLES, DEFAULT_CHAT_STYLE, setChatStyle, useChatStyle } from '../session/chat-style';
import { Fieldset, Tag } from '../ui';

/** Settings › Agents › Chat: the look every chat view is drawn in, each shown small. The View menu over a chat picks the same. */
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
    </Fieldset>
  );
}

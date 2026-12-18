import { Slider } from '../ui';
import { CHAT_LOOKS } from './chat-looks';
import type { ChatStyle } from './chat-style';
import { CHAT_WIDTH_FULL, CHAT_WIDTH_NARROW, CHAT_WIDTH_STEP, chatWidthText, setChatWidth, shownChatWidth, useChatWidths } from './chat-width';

/** How wide a look's words run, from Narrow to Full: in a chat's View menu and in Settings beside the look. Every open chat follows it as it moves. */
export function ChatWidthSlider({ look, className }: { look: ChatStyle; className?: string }) {
  const width = shownChatWidth(look, useChatWidths());
  return (
    <Slider
      className={className}
      label={`${CHAT_LOOKS[look].name} width`}
      start="Narrow"
      end="Full"
      min={CHAT_WIDTH_NARROW}
      max={CHAT_WIDTH_FULL}
      step={CHAT_WIDTH_STEP}
      value={width}
      aria-valuetext={chatWidthText(width)}
      onChange={(event) => setChatWidth(look, event.currentTarget.valueAsNumber)}
    />
  );
}

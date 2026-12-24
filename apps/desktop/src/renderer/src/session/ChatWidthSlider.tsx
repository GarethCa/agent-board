import { useEffect, useRef } from 'react';
import { Slider } from '../ui';
import type { ChatStyle } from './chat-style';
import { CHAT_WIDTH_FULL, CHAT_WIDTH_NARROW, CHAT_WIDTH_STEP, chatWidthText, endChatWidthPreview, keepChatWidthPreview, previewChatWidth, setChatWidth, useShownChatWidth, WIDTH_PLACE_LABELS, type WidthPlace } from './chat-width';

/**
 * How wide a look's words run in one place, from Narrow to Full: in a chat's View menu and in Settings beside the look.
 * A drag previews the width in that place alone and is kept as it is let go; a step from the keyboard is kept at once.
 */
export function ChatWidthSlider({ look, place, className }: { look: ChatStyle; place: WidthPlace; className?: string }) {
  const width = useShownChatWidth(look, place);
  const dragging = useRef(false);
  const end = (finish: () => void) => {
    dragging.current = false;
    finish();
  };
  // Closed mid-drag (Escape): what was previewed is not kept.
  useEffect(
    () => () => {
      if (dragging.current) endChatWidthPreview();
    },
    [],
  );
  return (
    <Slider
      className={className}
      label={WIDTH_PLACE_LABELS[place]}
      start="Narrow"
      end="Full"
      min={CHAT_WIDTH_NARROW}
      max={CHAT_WIDTH_FULL}
      step={CHAT_WIDTH_STEP}
      value={width}
      aria-valuetext={chatWidthText(width)}
      onPointerDown={() => (dragging.current = true)}
      onPointerUp={() => end(keepChatWidthPreview)}
      onPointerCancel={() => end(endChatWidthPreview)}
      onChange={(event) => (dragging.current ? previewChatWidth : setChatWidth)(look, place, event.currentTarget.valueAsNumber)}
    />
  );
}

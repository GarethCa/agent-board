import { ChevronsDownUp, ChevronsUpDown, Rows3 } from 'lucide-react';
import type { MenuEntry } from '../ui';
import type { ChatHead } from './ChatControls';
import { setIncludeAgents, useHasAgentMessages, useIncludeAgents } from './chat-filter';
import { CHAT_LOOKS } from './chat-looks';
import { CHAT_STYLES, setChatStyle, useChatStyle } from './chat-style';
import { CHAT_WIDTH_FULL, CHAT_WIDTH_NARROW, CHAT_WIDTH_STEP, chatWidthText, endChatWidthPreview, previewChatWidth, setChatWidth, useShownChatWidth, WIDTH_PLACE_LABELS } from './chat-width';
import { CHAT_THEME_LABELS, CHAT_THEMES, setChatTheme, useChatTheme } from './chat-theme';

/**
 * The chat's controls as one row of its header's ⋯, opening a menu of its own: what Expand all and View do (the look and its width among them), which a
 * narrow header has no room for. Nothing while no chat shows.
 */
export function useChatViewEntries(chat: ChatHead | undefined): MenuEntry[] {
  const style = useChatStyle();
  const theme = useChatTheme();
  const widthPlace = chat?.widthPlace ?? 'fullScreen';
  const width = useShownChatWidth(style, widthPlace);
  const include = useIncludeAgents(chat?.sessionId ?? '');
  const held = useHasAgentMessages(chat?.sessionId ?? '');
  if (chat === undefined) return [];
  const { sessionId, runs, onRuns, rail } = chat;
  const expanded = runs === 'expanded';
  return [
    {
      label: 'Chat view',
      icon: <Rows3 />,
      entries: [
        { label: expanded ? 'Collapse all' : 'Expand all', icon: expanded ? <ChevronsDownUp /> : <ChevronsUpDown />, onSelect: () => onRuns(expanded ? 'collapsed' : 'expanded') },
        ...(rail
          ? []
          : [
              { heading: 'Look' },
              ...CHAT_STYLES.map((each) => ({ label: CHAT_LOOKS[each].name, checked: each === style, onSelect: () => setChatStyle(each) })),
              {
                label: WIDTH_PLACE_LABELS[widthPlace],
                value: width,
                min: CHAT_WIDTH_NARROW,
                max: CHAT_WIDTH_FULL,
                step: CHAT_WIDTH_STEP,
                format: chatWidthText,
                onChange: (picked: number) => previewChatWidth(style, widthPlace, picked),
                onCommit: (picked: number) => {
                  setChatWidth(style, widthPlace, picked);
                  endChatWidthPreview();
                },
                onCancel: endChatWidthPreview,
              },
            ]),
        { heading: 'Chat colours' },
        ...CHAT_THEMES.map((each) => ({ label: CHAT_THEME_LABELS[each], checked: each === theme, onSelect: () => setChatTheme(each) })),
        ...(held ? ['separator' as const, { label: include ? 'Hide messages from other agents' : 'Show messages from other agents', onSelect: () => setIncludeAgents(sessionId, !include) }] : []),
      ],
    },
  ];
}

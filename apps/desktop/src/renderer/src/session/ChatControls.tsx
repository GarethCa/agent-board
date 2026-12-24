import { ChevronsDownUp, ChevronsUpDown } from 'lucide-react';
import { ToolButton } from '../ui';
import type { RunsMode } from './chat';
import type { ChatRunsShow } from './chat-runs-show';
import type { WidthPlace } from './chat-width';
import { ChatViewButton } from './ChatViewButton';

export interface ChatControlsProps {
  sessionId: string;
  /** Where the chat is, for its width: on the board, or in full screen. */
  widthPlace: WidthPlace;
  /** What Expand all or Collapse all last did to the chat. */
  runs: RunsMode;
  /** Whether Expand all always shows, or waits for the pointer over the chat or its header (the setting). */
  runsShow: ChatRunsShow;
  onRuns(mode: RunsMode): void;
  /** In the Captain's panel, whose chat follows the app's colours and whose header has room for icons alone. */
  captain?: boolean;
  /** Over the Simplified design's Timeline, which is drawn one way whatever the look. */
  rail?: boolean;
}

/** What a window's header needs of the chat its body shows, to hold the chat's controls. */
export type ChatHead = Pick<ChatControlsProps, 'sessionId' | 'widthPlace' | 'runs' | 'onRuns' | 'rail'>;

/** The chat's own controls, while the chat shows: Expand all, which turns to Collapse all once pressed, and View. */
export function ChatControls({ sessionId, widthPlace, runs, runsShow, onRuns, captain, rail }: ChatControlsProps) {
  const expanded = runs === 'expanded';
  return (
    <span className="chat-controls">
      <span className="chat-runs-actions" data-shows={runsShow}>
        <ToolButton
          size="sm"
          icon={expanded ? <ChevronsDownUp /> : <ChevronsUpDown />}
          label={expanded ? 'Collapse all' : 'Expand all'}
          hint={expanded ? 'Close every call and run of calls' : 'Open every call and run of calls'}
          onClick={() => onRuns(expanded ? 'collapsed' : 'expanded')}
        />
      </span>
      <ChatViewButton sessionId={sessionId} widthPlace={widthPlace} captain={captain} rail={rail} />
    </span>
  );
}

import { useRef, useState, type ReactNode } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import { AgentView } from '../board/agent-view/AgentView';
import type { PopupSplit } from '../board/popup-split';
import { frostedClasses } from '../board/paused';
import { useBoardCommands } from '../board/commands';
import { tileNodeId } from '../board/tiles';
import { leaveToTile, useLeaveKeys } from '../keys/escape-hatch';
import { useExtendedShortcuts } from '../keys/extended-shortcuts';
import { useNeedsYouShows } from '../needs-you-setting';
import { useViewSettingsLoaded } from '../board/view-settings';
import { EDGES } from '../windows/window-frame';
import { agentWindowFrame } from './agent-window-frame';
import { ShownWindowCloseProvider, useCloseKey } from './close-key';
import { dropKey } from './shell-moves';
import type { AttachState } from './TerminalPane';
import { MINIMISE_TIP, useMinimiseOnClickOutside, useNavKeys, useWindowFrame, type BoardFrame, type WindowNav } from './window-chrome';

interface AgentSessionWindowProps {
  agent: Agent;
  /** Every agent on the board, to split the window with one. */
  agents: readonly Agent[];
  /** The sessions popped out into windows of their own, which it can't split with. */
  popped: readonly string[];
  /** Closes the window. The session keeps running. */
  onClose(): void;
  onMinimise(): void;
  minimiseTip?: string | undefined;
  pin?: { pinned: boolean; onToggle(): void } | undefined;
  notice?: ReactNode;
  nav?: WindowNav | undefined;
  frame: BoardFrame;
}

/**
 * An agent's session window on the board: its pop-up's view, the same header, Chat |
 * Terminal switch, row of tabs and ⋯, in a window the board places, sizes and steps through its zone with. Closing or
 * minimising it detaches; the session keeps running.
 */
export function AgentSessionWindow(props: AgentSessionWindowProps) {
  // Not drawn before the saved settings are read: it would draw with the defaults first, then change.
  return useViewSettingsLoaded() ? <AgentSessionWindowShown {...props} /> : null;
}

function AgentSessionWindowShown({ agent, agents, popped, onClose, onMinimise, minimiseTip = MINIMISE_TIP, pin, notice, nav, frame }: AgentSessionWindowProps) {
  const root = useRef<HTMLDivElement>(null);
  const [attach, setAttach] = useState<AttachState>('attaching');
  const [split, setSplit] = useState<PopupSplit>();
  const shows = useNeedsYouShows();
  // The header takes the focus (⌘J's way out) only with the extended keys on; off, a click on it leaves the focus as before.
  const extended = useExtendedShortcuts();
  const board = useBoardCommands();
  const placed = useWindowFrame(root, frame);
  useNavKeys(nav);
  useMinimiseOnClickOutside(root, onMinimise);
  // ⌘Esc from anywhere in it goes back to its tile, as × does; Esc from its header (⌘J has the focus there) minimises it.
  useLeaveKeys(root, { leave: onClose, select: board.selectNode }, { leave: onMinimise });
  // ⌘W closes the window, from anywhere in the board's window.
  const closeOnBoard = useCloseKey(root, onClose);
  return (
    <div
      ref={root}
      role="dialog"
      aria-label="Session window"
      className={frostedClasses('session-window session-window-board session-window-agent', agent, shows)}
      data-testid="session-window"
      data-session-id={agent.sessionId}
      // A tab, pane or shell tile dropped on it, header too, joins its tabs.
      data-tab-drop={dropKey({ kind: 'agent', id: agent.sessionId })}
      data-state={attach}
      data-maximised={placed.maximised}
      data-split={split !== undefined || undefined}
      style={placed.style}
    >
      {EDGES.map((edge) => (
        <span key={edge} className={`session-window-edge session-window-edge-${edge}`} data-edge={edge} onPointerDown={(event) => placed.startResize(event, edge)} />
      ))}
      <ShownWindowCloseProvider value={closeOnBoard}>
      <AgentView
        agent={agent}
        nodeId={tileNodeId('agent', agent.sessionId)}
        onClose={onClose}
        root={root}
        splitting={{ split, onSplit: setSplit, agents, popped: popped.filter((id) => id !== agent.sessionId) }}
        frame={agentWindowFrame({
          agent,
          nav,
          pin,
          onMinimise: () => leaveToTile(root.current, onMinimise),
          minimiseTip,
          maximise: { maximised: placed.maximised, toggle: placed.toggleMaximised },
          onClose,
          root,
          notice,
          onAttachState: setAttach,
          headTabIndex: extended ? -1 : undefined,
          onHeadDoubleClick: placed.onHeaderDoubleClick,
        })}
      />
      </ShownWindowCloseProvider>
    </div>
  );
}

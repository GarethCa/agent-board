import type { MouseEvent, ReactNode, RefObject } from 'react';
import type { Agent, NeedsYouShows } from '@agent-board/daemon/protocol';
import { ArrowDownToLine, Maximize2, Minimize2, Pin } from 'lucide-react';
import type { AgentViewFrame } from '../board/agent-view/AgentView';
import { BackToTileButton } from '../board/BackToTile';
import { GateControls } from '../gate/GateControls';
import { gated } from '../gate/gate-view';
import { IconButton } from '../ui';
import type { AttachState } from './TerminalPane';
import { NavButtons, NavCount, ZonePopUp, zoneMenuRows, type WindowNav } from './window-chrome';

/** What an agent's session window on the board gives its view to draw it framed as a window. */
export interface AgentWindowFrameInput {
  agent: Agent;
  simplified: boolean;
  /** What counts as needing the user, for the statuses in its zone's list. */
  shows: NeedsYouShows;
  /** Steps through the other sessions of its zone. */
  nav?: WindowNav | undefined;
  /** Whether it is pinned to the dock, and a toggle for that: given only while the Dock setting is Only what I pin. */
  pin?: { pinned: boolean; onToggle(): void } | undefined;
  onMinimise?: (() => void) | undefined;
  minimiseTip: string;
  /** Maximise or Restore for its size. */
  maximise?: { maximised: boolean; toggle(): void } | undefined;
  onClose(): void;
  root: RefObject<HTMLElement | null>;
  notice: ReactNode;
  onAttachState(state: AttachState): void;
  headTabIndex: number | undefined;
  onHeadDoubleClick(event: MouseEvent): void;
}

/**
 * An agent's session window as its view's frame: the view's own header, row and ⋯ (which has Pop out and Delete), with
 * the window's steps through its zone first, its merge gate with the work, and its window buttons as icons (Pin,
 * Minimise, Maximise) before ⋯, then – back to its tile. Under the Simplified design its steps are the zone's pop-up, and its gate a technical detail.
 */
export function agentWindowFrame({
  agent,
  simplified,
  shows,
  nav,
  pin,
  onMinimise,
  minimiseTip,
  maximise,
  onClose,
  root,
  notice,
  onAttachState,
  headTabIndex,
  onHeadDoubleClick,
}: AgentWindowFrameInput): AgentViewFrame {
  const gate = gated(agent) && <GateControls agent={agent} visible />;
  return {
    start:
      nav === undefined ? undefined : simplified ? (
        <ZonePopUp nav={nav} sessionId={agent.sessionId} />
      ) : (
        <>
          <NavButtons nav={nav} />
          <NavCount nav={nav} />
        </>
      ),
    work:
      gate &&
      (simplified ? (
        // Its merge gate stays a technical detail until the steps strip takes its place.
        <span className="session-window-gate" data-technical-detail>
          {gate}
        </span>
      ) : (
        gate
      )),
    buttons: (
      <>
        {pin && (
          <IconButton
            icon={<Pin />}
            size="sm"
            aria-pressed={pin.pinned}
            aria-label={pin.pinned ? 'Unpin from the dock' : 'Pin to the dock'}
            tooltip={pin.pinned ? 'Pinned to the dock: minimised, it stays there' : 'Pin to the dock, to keep it there once minimised'}
            onClick={pin.onToggle}
          />
        )}
        {onMinimise && <IconButton icon={<ArrowDownToLine />} size="sm" onClick={onMinimise} aria-label="Minimise session window" tooltip={minimiseTip} />}
        {maximise && (
          <IconButton
            icon={maximise.maximised ? <Minimize2 /> : <Maximize2 />}
            size="sm"
            onClick={maximise.toggle}
            aria-label={maximise.maximised ? 'Restore session window' : 'Maximise session window'}
            tooltip={maximise.maximised ? 'Restore: back to the size it had' : 'Maximise: fill the board'}
          />
        )}
      </>
    ),
    closer: <BackToTileButton from={root} leave={onClose} label="Close session window" />,
    // Its ⋯ is the pop-up's, Pop out and Delete there, with its zone's rows above Delete.
    menuZone: nav && zoneMenuRows(nav, agent.sessionId, simplified, shows),
    menuEnd: [],
    drops: [],
    notice,
    onAttachState,
    headTabIndex,
    onHeadDoubleClick,
    onBoard: true,
    windowAsks: true,
  };
}

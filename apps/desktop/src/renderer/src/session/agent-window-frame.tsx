import type { MouseEvent, ReactNode, RefObject } from 'react';
import type { Agent } from '@agent-board/daemon/protocol';
import type { AgentViewFrame } from '../board/agent-view/AgentView';
import { BackToTileButton } from '../board/BackToTile';
import { GateControls } from '../gate/GateControls';
import { gated } from '../gate/gate-view';
import type { AttachState } from './TerminalPane';
import { MaximiseButton, minimiseEntry, NavButtons, NavCount, PinButton, zoneMenuRows, type WindowNav } from './window-chrome';

/** What an agent's session window on the board gives its view to draw it framed as a window. */
export interface AgentWindowFrameInput {
  agent: Agent;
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
 * An agent's session window as its view's frame: the view's own header, row and ⋯ (which has Pop out, Minimise and Delete), with
 * the window's steps through its zone first, its merge gate with the work, and its window buttons as icons (Pin,
 * Maximise) before ⋯, then × back to its tile.
 */
export function agentWindowFrame({
  agent,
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
  return {
    start: nav && (
      <>
        <NavButtons nav={nav} />
        <NavCount nav={nav} />
      </>
    ),
    work: gated(agent) && <GateControls agent={agent} visible />,
    buttons: (
      <>
        {pin && <PinButton {...pin} />}
        {maximise && <MaximiseButton maximised={maximise.maximised} onToggle={maximise.toggle} />}
      </>
    ),
    closer: <BackToTileButton from={root} leave={onClose} />,
    // Its ⋯ is the pop-up's, Pop out and Delete there, with its zone's rows and Minimise above Delete.
    menuZone: nav && zoneMenuRows(nav),
    menuEnd: onMinimise ? [minimiseEntry(onMinimise, minimiseTip)] : [],
    drops: [],
    notice,
    onAttachState,
    headTabIndex,
    onHeadDoubleClick,
    onBoard: true,
    windowAsks: true,
  };
}

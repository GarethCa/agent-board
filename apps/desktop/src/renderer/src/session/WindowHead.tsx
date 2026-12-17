import type { MouseEvent, ReactNode } from 'react';
import type { Agent, Harness, Shell } from '@agent-board/daemon/protocol';
import { HUMAN_STATUS_LABELS, humanStatus } from '@agent-board/daemon/human-status';
import { Ticket } from 'lucide-react';
import { useSimplified } from '../design';
import { useNeedsYouShows } from '../needs-you-setting';
import { agentPill } from '../states';
import { StatusPill } from '../ui';
import { FrostMark, FrozenOr } from '../board/FrostMark';
import { HarnessMark } from '../board/HarnessMark';
import { StatusMark } from '../board/StatusMark';
import { SessionName } from './SessionName';

/** Who a window header is for: a session (an agent, a shell or an external session). */
export interface WindowIdentity {
  kind: 'session';
  /** Its mark; none for a window of joined tabs or under the Simplified design. */
  harness?: Harness | 'shell' | undefined;
  agent?: Agent | undefined;
  shell?: Shell | undefined;
  name: string;
  title: string;
  /** The board node whose F2 and menu renames open its name field. */
  nodeId?: string | undefined;
  /** Going up, it opens the name field. */
  renameAsk?: number | undefined;
  /** After its name: its status pill or mark, as the place draws it. */
  status?: ReactNode;
}

/** How a header sits in its place: what it is to the window around it, not what it shows. */
export interface WindowHeadFrame {
  /** The place's own classes, after `session-window-head`. */
  className?: string | undefined;
  /** In a window of its own it drags the window, as a title bar does. */
  dragsWindow?: boolean | undefined;
  tabIndex?: number | undefined;
  onDoubleClick?: ((event: MouseEvent) => void) | undefined;
}

export interface WindowHeadProps extends WindowHeadFrame {
  /** Before the identity: a window's back and forward, or its zone. */
  lead?: ReactNode;
  identity: WindowIdentity;
  /** After the identity, before the fill: its branch or folder, its count, its chat's controls. */
  facts?: ReactNode;
  /** The buttons, at the end. */
  children?: ReactNode;
}

/** A double-click on the header itself: React also sends up one made in a menu its buttons open, which is drawn outside it. */
const onItsOwn = (onDoubleClick: (event: MouseEvent) => void) => (event: MouseEvent) => {
  if (event.currentTarget.contains(event.target as Node)) onDoubleClick(event);
};

/**
 * Every window's header, in a pop-up, a tile opened in place, a session window and a pop-out: what it is for (a
 * session's mark, name and status), its facts, a fill to double-click, then its buttons.
 */
export function WindowHead({ className, dragsWindow, tabIndex, onDoubleClick, lead, identity, facts, children }: WindowHeadProps) {
  return (
    <header className={className === undefined ? 'session-window-head' : `session-window-head ${className}`} data-drag-region={dragsWindow || undefined} tabIndex={tabIndex} onDoubleClick={onDoubleClick && onItsOwn(onDoubleClick)}>
      {lead}
      {identity.harness !== undefined && <HarnessMark className="session-window-mark" harness={identity.harness} />}
      <SessionName agent={identity.agent} shell={identity.shell} name={identity.name} title={identity.title} nodeId={identity.nodeId} ask={identity.renameAsk} />
      {/* Laid out as the header's own items; it marks the status out, so the header's rules size its pill alone. */}
      {identity.status && <span className="session-window-head-status">{identity.status}</span>}
      {facts}
      <span className="session-window-head-fill" />
      {children}
    </header>
  );
}

/** A huddle's issue, after its chat's name in its header: its id with the ticket mark, as its tile's chip shows it. */
export function IssueChip({ id }: { id: string }) {
  return (
    <span className="huddle-id" data-testid="ticket-id">
      <Ticket aria-hidden />
      {id}
    </span>
  );
}

/**
 * An agent's status in its header: a mark under the Simplified design, else a pill; `look: 'pill'` keeps the pill in
 * both, for a window of joined tabs. `frost` puts a paused agent's frost mark before it and its frozen chip in its
 * place, as every header but the pop-up's does.
 */
export function AgentStatus({ agent, frost = false, look = 'auto' }: { agent: Agent; frost?: boolean; look?: 'auto' | 'pill' }) {
  const shows = useNeedsYouShows();
  const simplified = useSimplified();
  const human = humanStatus(agent, shows).status;
  const pill = agentPill(agent, shows);
  // Each has its words on hover: a narrow header leaves the dot or the mark alone.
  const status = simplified && look === 'auto' ? <StatusMark status={human} title={HUMAN_STATUS_LABELS[human]} /> : <StatusPill {...pill} title={pill.label} />;
  if (!frost) return status;
  return (
    <>
      <FrostMark agent={agent} chipped />
      <FrozenOr agent={agent}>{status}</FrozenOr>
    </>
  );
}

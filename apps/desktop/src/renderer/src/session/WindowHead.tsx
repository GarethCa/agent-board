import type { MouseEvent, ReactNode } from 'react';
import type { Agent, Harness, Shell } from '@agent-board/daemon/protocol';
import { humanStatus } from '@agent-board/daemon/human-status';
import { Ticket } from 'lucide-react';
import { useSimplified } from '../design';
import { useNeedsYouShows } from '../needs-you-setting';
import { agentPill } from '../states';
import { StatusPill } from '../ui';
import { FrostMark, FrozenOr } from '../board/FrostMark';
import { HarnessMark } from '../board/HarnessMark';
import { StatusMark } from '../board/StatusMark';
import { SessionName } from './SessionName';

/** Who a window header is for: a session (an agent, a shell or an external session), or a ticket. */
export type WindowIdentity =
  | {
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
  | {
      kind: 'ticket';
      id: string | undefined;
      title: string;
      /** The title's class: the pop-up's, or a tile's, whose long title has no rename pencil to keep room for. */
      titleClassName: string;
    };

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

/**
 * Every window's header, in a pop-up, a tile opened in place, a session window and a pop-out: what it is for (a
 * session's mark, name and status, or a ticket's id and title), its facts, a fill to double-click, then its buttons.
 */
export function WindowHead({ className, dragsWindow, tabIndex, onDoubleClick, lead, identity, facts, children }: WindowHeadProps) {
  return (
    <header className={className === undefined ? 'session-window-head' : `session-window-head ${className}`} data-drag-region={dragsWindow || undefined} tabIndex={tabIndex} onDoubleClick={onDoubleClick}>
      {lead}
      {identity.kind === 'ticket' ? (
        <>
          {identity.id !== undefined && (
            <span className="ticket-tile-id" data-testid="ticket-id">
              <Ticket aria-hidden />
              {identity.id}
            </span>
          )}
          <span className={identity.titleClassName} title={identity.title}>
            {identity.title}
          </span>
        </>
      ) : (
        <>
          {identity.harness !== undefined && <HarnessMark className="session-window-mark" harness={identity.harness} />}
          <SessionName agent={identity.agent} shell={identity.shell} name={identity.name} title={identity.title} nodeId={identity.nodeId} ask={identity.renameAsk} />
          {/* Laid out as the header's own items; it marks the status out, so the header's rules size its pill alone. */}
          {identity.status && <span className="session-window-head-status">{identity.status}</span>}
        </>
      )}
      {facts}
      <span className="session-window-head-fill" />
      {children}
    </header>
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
  const status = simplified && look === 'auto' ? <StatusMark status={humanStatus(agent, shows).status} /> : <StatusPill {...agentPill(agent, shows)} />;
  if (!frost) return status;
  return (
    <>
      <FrostMark agent={agent} />
      <FrozenOr agent={agent}>{status}</FrozenOr>
    </>
  );
}

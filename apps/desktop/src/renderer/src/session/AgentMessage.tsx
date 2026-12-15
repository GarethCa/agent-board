import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowRightFromLine, ChevronDown, Clock, Inbox, Info, LayoutGrid, Mail, Reply, type LucideIcon } from 'lucide-react';
import type { MessageKind, MessageSender } from '@agent-board/daemon/protocol';
import { Captain, Sender } from '../board/Character';
import { agentMessageParts, fromNoAgent, isLong, messageKindLabel, senderHead, senderTone, type SenderTone } from './agent-message';
import { MessageText, useChatSetting } from './chat-parts';

const KIND_ICONS: Record<MessageKind, LucideIcon> = { send: Mail, reply: Reply, 'hand-off': ArrowRightFromLine, clock: Clock, intake: Inbox, board: LayoutGrid };

/** The colour family of the sender of a message, as the chat knows them. */
export function useSenderTone(from: MessageSender): SenderTone {
  const look = useChatSetting().senderLook?.(from.ref);
  return fromNoAgent(from) ? 'board' : senderTone(look);
}

/**
 * The sender's character, standing: the Captain in its tricorn where the chat dresses it, else its harness's. A clock,
 * an intake flow or the board has no character: its kind's icon stands in.
 */
function SenderFigure({ tone, Kind }: { tone: SenderTone; Kind: LucideIcon }) {
  const { captainHat } = useChatSetting();
  if (tone === 'board') {
    return (
      <span className="chat-agent-figure chat-agent-badge" data-testid="sender-badge" aria-hidden>
        <Kind />
      </span>
    );
  }
  return (
    <span className="chat-agent-figure" aria-hidden>
      {tone === 'captain' && captainHat ? <Captain size="avatar" /> : <Sender harness={tone === 'codex' ? 'codex' : 'claude'} />}
    </span>
  );
}

/**
 * A message another agent sent (its `send`, hand-off or reply), drawn apart from the user's own: the sender's
 * character beside a bubble tinted in its colour, headed "From …" and the kind it came as. A clock's run and the
 * board's own notice are drawn the same way, in the board's grey, under their icon and name. Past a few lines it folds,
 * with Show all; what the board added for the receiver (how to answer, a hand-off's head) is under the info badge.
 */
export function AgentMessage({ text, from, at }: { text: string; from: MessageSender; at?: string }) {
  return <AgentBubble text={text} from={from} tone={useSenderTone(from)} at={at} />;
}

/** `AgentMessage` for a caller that has the sender's colour already. */
export function AgentBubble({ text, from, tone, at }: { text: string; from: MessageSender; tone: SenderTone; at?: string }) {
  const { body, aside } = agentMessageParts(text, from);
  const [open, setOpen] = useState(false);
  // Long by its lines until it shows how many it takes at the width the chat has: folded to the clamp, it overflows it.
  const [overflows, setOverflows] = useState(isLong(body));
  const long = open || overflows;
  const textRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element || open) return;
    const measure = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [body, open]);
  const [told, setTold] = useState(false);
  const Kind = KIND_ICONS[from.kind];
  return (
    <div className="chat-agent" data-testid="chat-agent-message" data-sender={tone} data-kind={from.kind} data-at={at}>
      <SenderFigure tone={tone} Kind={Kind} />
      <div className="chat-agent-bubble">
        <div className="chat-agent-head">
          <b>{senderHead(from)}</b>
          <span className="chat-agent-kind">
            <Kind aria-hidden />
            {messageKindLabel(from)}
          </span>
          {aside !== undefined && (
            <button type="button" className="chat-agent-info" aria-label="What the receiver was also told" aria-expanded={told} data-testid="chat-agent-info" onClick={() => setTold(!told)}>
              <Info aria-hidden />
            </button>
          )}
        </div>
        {told && aside !== undefined && <p className="chat-agent-aside" data-testid="chat-agent-aside">{aside}</p>}
        <div ref={textRef} className="chat-agent-text" data-collapsed={!open}>
          <MessageText text={body} />
        </div>
        {long && (
          <button type="button" className="chat-agent-more" aria-expanded={open} data-testid="chat-agent-more" onClick={() => setOpen(!open)}>
            {open ? 'Show less' : 'Show all'}
            <ChevronDown aria-hidden data-open={open} />
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * One line for the messages a chat leaves out while it shows only the user's own: "agent messages", or plain
 * "messages" when a clock's run or the board's notice is among them.
 */
export function HiddenAgents({ count, notAgents = false }: { count: number; notAgents?: boolean }) {
  const { onShowAgents } = useChatSetting();
  return (
    <p className="chat-agents-hidden" data-testid="chat-agents-hidden">
      {count} {notAgents ? '' : 'agent '}
      {count === 1 ? 'message' : 'messages'} hidden ·{' '}
      <button type="button" onClick={onShowAgents}>
        Show
      </button>
    </p>
  );
}

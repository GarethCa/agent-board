import { useRef, useState, type RefObject } from 'react';
import { Bot, Workflow } from 'lucide-react';
import type { Agent, Whiteboard } from '@agent-board/daemon/protocol';
import { agentAtWork } from '../session/chat';
import { composerBlock } from '../session/composer-block';
import { MID_TURN } from '../session/sent-messages';
import { Button, ErrorText, Field, Popover, Select, Textarea, useToast } from '../ui';
import { useAction } from '../use-action';
import { MarkdownIcon } from './MarkdownIcon';
import { agentsToAsk, askMessage, type StartKind } from './sheet-starts';
import { huddleOf } from './whiteboard-moves';

interface SheetStartsProps {
  whiteboard: Whiteboard;
  agents: readonly Agent[];
  /** The board it is on; its huddle's, for one in a huddle. */
  boardId: string | undefined;
  /** Whether anything is drawn on it: then there is nothing to start, but a request being written stays. */
  drawn: boolean;
  /** Whether the pointer is busy with a tool, which draws over them. */
  busy?: boolean;
  onStart(kind: StartKind): void;
}

/** On a blank whiteboard: draw, or start with a card, or ask an agent to. Over the paper, which takes a press between them. */
export function SheetStarts({ whiteboard, agents, boardId, drawn, busy = false, onStart }: SheetStartsProps) {
  const toast = useToast();
  const sending = useAction();
  const [asking, setAsking] = useState(false);
  const [picked, setPicked] = useState<string>();
  const [text, setText] = useState('');
  const words = useRef<HTMLTextAreaElement>(null);
  if (drawn && !asking) return null;

  const chat = huddleOf(whiteboard, agents);
  const offered = agentsToAsk(agents, chat?.boardId ?? boardId);
  const to = offered.find(({ sessionId }) => sessionId === (picked ?? chat?.sessionId));
  const send = () => {
    if (to === undefined || composerBlock(to) !== undefined || text.trim() === '' || sending.busy) return;
    sending.run(
      () => window.agentBoard.agents.answer(to.sessionId, askMessage(whiteboard, text)),
      ({ queued }) => {
        setAsking(false);
        setText('');
        toast.show({ tone: 'success', message: queued ? `${to.name} gets it once its session starts` : `Asked ${to.name} to draw` });
      },
    );
  };
  return (
    <div className="whiteboard-says whiteboard-starts" data-testid="whiteboard-empty" data-drawn={drawn || undefined} data-busy={busy || undefined}>
      <span>Draw here, or start with</span>
      {/* The board opens what is double-clicked and picks what is clicked, also from the box, which is in here to React. */}
      <div className="whiteboard-starts-row nodrag" onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
        <Button size="sm" icon={<Workflow />} onClick={() => onStart('mermaid')}>
          Mermaid
        </Button>
        <Button size="sm" icon={<MarkdownIcon />} onClick={() => onStart('markdown')}>
          Markdown
        </Button>
        <Popover
          aria-label="Ask an agent to draw"
          align="center"
          open={asking}
          // Kept while it is sent, so a refusal is seen.
          onOpenChange={(open) => !sending.busy && setAsking(open)}
          onOpenAutoFocus={(event) => {
            if (to === undefined) return;
            event.preventDefault();
            words.current?.focus();
          }}
          content={<AskBox offered={offered} to={to} onTo={setPicked} text={text} onText={setText} words={words} busy={sending.busy} error={sending.error} onSend={send} />}
        >
          <Button size="sm" icon={<Bot />} disabled={offered.length === 0 && !asking} title={offered.length === 0 ? 'No agent is running on this board' : undefined}>
            Ask an agent
          </Button>
        </Popover>
      </div>
    </div>
  );
}

interface AskBoxProps {
  offered: readonly Agent[];
  to: Agent | undefined;
  onTo(sessionId: string): void;
  text: string;
  onText(text: string): void;
  words?: RefObject<HTMLTextAreaElement | null>;
  busy: boolean;
  error: string | undefined;
  onSend(): void;
}

/** Why `agent` can't be asked now, or when it gets what it is asked, if not at once. */
function askHint(agent: Agent): string | undefined {
  return composerBlock(agent)?.reason ?? (agentAtWork(agent) ? `It is busy: your message is ${MID_TURN[agent.harness]}.` : undefined);
}

/** Which agent, and what to draw. */
export function AskBox({ offered, to, onTo, text, onText, words, busy, error, onSend }: AskBoxProps) {
  return (
    <form
      className="whiteboard-ask"
      data-testid="whiteboard-ask"
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
      // The board's menu is not for in here.
      onContextMenu={(event) => event.stopPropagation()}
    >
      <Field label="Agent" hint={to === undefined ? undefined : askHint(to)}>
        <Select size="sm" value={to?.sessionId ?? ''} onChange={(event) => onTo(event.target.value)}>
          <option value="" disabled>
            Pick an agent
          </option>
          {offered.map(({ sessionId, name }) => (
            <option key={sessionId} value={sessionId}>
              {name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="What to draw">
        <Textarea
          ref={words}
          rows={3}
          value={text}
          placeholder="How an order moves from cart to paid"
          onChange={(event) => onText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            onSend();
          }}
        />
      </Field>
      {error !== undefined && <ErrorText>Could not send it: {error}</ErrorText>}
      <Button type="submit" variant="primary" size="sm" loading={busy} disabled={to === undefined || composerBlock(to) !== undefined || text.trim() === ''}>
        Send
      </Button>
    </form>
  );
}

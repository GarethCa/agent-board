import { memo } from 'react';
import { HARNESS_LABELS } from '@agent-board/daemon/protocol';
import { X } from 'lucide-react';
import { toolKind, toolLine, type ChatItem, type ToolCall } from './chat';
import { CallDetail, FoldLine, StreamItem, timesOf, useOpenCalls } from './ChatStream';
import { callName, callStatus, ToolIcon, useChatSetting, useOpen } from './chat-parts';
import { chatTurns, turnWork, type ChatBeat, type ChatTurn } from './chat-turns';

/**
 * The conversation a turn at a time, for the looks that set the agent's work apart from its words: Side notes puts it in a
 * margin beside what came of it, Document under the answer. Memoised, as `ChatStream` is.
 */
export const ChatTurns = memo(function ChatTurns({ items, work }: { items: ChatItem[]; work: 'margin' | 'foot' }) {
  const turns = chatTurns(items);
  const Turn = work === 'margin' ? NotesTurn : PageTurn;
  return turns.map((turn, index) => (
    <section key={turn.key} className="chat-turn">
      <Turn turn={turn} newest={index === turns.length - 1 ? items.at(-1) : undefined} />
    </section>
  ));
});

interface TurnProps {
  turn: ChatTurn;
  /** The conversation's last item, in the turn that has it: its calls can still be running. */
  newest: ChatItem | undefined;
}

/** A turn of Side notes: the user's message across the top, then each reply with the work behind it beside it. */
function NotesTurn({ turn, newest }: TurnProps) {
  const { harness } = useChatSetting();
  return (
    <>
      {turn.opener && <StreamItem item={turn.opener} last={false} />}
      {turn.beats.map((beat, index) => (
        <NotesStep key={beat.key} beat={beat} newest={newest} by={index === 0 ? HARNESS_LABELS[harness] : undefined} />
      ))}
    </>
  );
}

function NotesStep({ beat, newest, by }: { beat: ChatBeat; newest: ChatItem | undefined; by: string | undefined }) {
  const { lanes, atWork } = useChatSetting();
  const name = by !== undefined && <p className="chat-who">{by}</p>;
  return (
    <div className="chat-step">
      {/* In one column the work is under the name of whoever did it. */}
      {!lanes && name}
      {beat.work.length > 0 && (
        <div className="chat-aside">
          {beat.work.map((item) => (
            <StreamItem key={item.key} item={item} last={item === newest} />
          ))}
        </div>
      )}
      <div className="chat-main">
        {lanes && name}
        {lanes && beat.work.map((item) => item.kind === 'tools' && <OpenedCalls key={item.key} item={item} going={atWork && item === newest} />)}
        {beat.said.map((item) => (
          <StreamItem key={item.key} item={item} last={item === newest} />
        ))}
      </div>
    </div>
  );
}

/** The calls a click opened in the margin, which has no room for what they hold: each over the reply beside it. */
function OpenedCalls({ item, going }: { item: Extract<ChatItem, { kind: 'tools' }>; going: boolean }) {
  return useOpenCalls(item.rows).map((call) => <OpenedCall key={call.id} call={call} going={going} />);
}

function OpenedCall({ call, going }: { call: ToolCall; going: boolean }) {
  const [, setOpen] = useOpen(call.id, false);
  const name = callName(call);
  const { detail } = toolLine(call);
  return (
    <section className="chat-opened" aria-label={`${name} ${detail}`} data-status={callStatus(call, going)} data-opened={call.id} data-testid="chat-opened">
      <div className="chat-opened-head">
        <ToolIcon name={call.name} />
        <b>{name}</b>
        {/* A command is what it opens to, whole. */}
        {toolKind(call.name) !== 'shell' && <span className="chat-call-target">{detail}</span>}
        <button
          type="button"
          className="chat-opened-close"
          aria-label={`Close ${name}`}
          onClick={(event) => {
            // The line it was opened from takes the keyboard back.
            event.currentTarget.closest('.chat-step')?.querySelector<HTMLElement>(`[data-call="${CSS.escape(call.id)}"] .chat-call-line`)?.focus({ preventScroll: true });
            setOpen(false);
          }}
        >
          <X aria-hidden />
        </button>
      </div>
      <div className="chat-call-body">
        <CallDetail call={call} />
      </div>
    </section>
  );
}

/** A turn of Document: the user's message as the heading, the answer, and all the work behind it in one line at its foot. */
function PageTurn({ turn, newest }: TurnProps) {
  return (
    <>
      {turn.opener && <StreamItem item={turn.opener} last={false} />}
      {turn.beats.flatMap((beat) => beat.said).map((item) => (
        <StreamItem key={item.key} item={item} last={item === newest} />
      ))}
      <PageWork turn={turn} newest={newest} />
    </>
  );
}

function PageWork({ turn, newest }: TurnProps) {
  const { atWork, liveCallId, toggled } = useChatSetting();
  const work = turnWork(turn, liveCallId);
  // A call opened while it was the live one stays in sight once it is tucked in here.
  const [open, setOpen] = useOpen(`work ${turn.key}`, work.calls.some((call) => toggled?.get(call.id)));
  if (work.steps === 0) return null;
  const going = atWork && newest !== undefined;
  // Only its newest calls can still be running.
  const runningRows = going && newest.kind === 'tools' ? newest.rows : [];
  const statuses = work.calls.map((call) => callStatus(call, runningRows.includes(call)));
  return (
    <div className="chat-work" data-testid="chat-work" data-at={timesOf(work.calls)}>
      <FoldLine
        open={open}
        onOpen={setOpen}
        said={`${going ? 'So far' : 'How it got there'}: ${work.steps} ${work.steps === 1 ? 'step' : 'steps'}`}
        statuses={statuses}
        ms={work.ms}
      />
      {open && (
        <div className="chat-work-steps">
          {work.items.map((item) => (
            <StreamItem key={item.key} item={item} last={item === newest} />
          ))}
        </div>
      )}
    </div>
  );
}

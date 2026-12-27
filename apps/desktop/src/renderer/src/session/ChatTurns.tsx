import { memo } from 'react';
import { Layers } from 'lucide-react';
import { plural } from '@agent-board/daemon/text-words';
import type { ChatItem } from './chat';
import { Beat, FoldLine, RunRow, StreamItem, timesOf } from './ChatStream';
import { callStatus, useChatSetting, useOpen } from './chat-parts';
import { ShellChips } from './ShellBadge';
import { chatTurns, tallyWords, turnWork, workTally, type ChatTurn } from './chat-turns';

/**
 * The conversation a turn at a time, for Folded, which sets the agent's work apart from its words: all of a turn's work
 * in one summary above the reply. Memoised, as `ChatStream` is.
 */
export const ChatTurns = memo(function ChatTurns({ items }: { items: ChatItem[] }) {
  const turns = chatTurns(items);
  return turns.map((turn, index) => (
    <section key={turn.key} className="chat-turn">
      <FoldedTurn turn={turn} newest={index === turns.length - 1 ? items.at(-1) : undefined} />
    </section>
  ));
});

interface TurnProps {
  turn: ChatTurn;
  /** The conversation's last item, in the turn that has it: its calls can still be running. */
  newest: ChatItem | undefined;
}

/** All of a turn's work, its plans and questions kept apart, and whether its summary is open. */
function useTurnWork({ turn, newest }: TurnProps) {
  const { atWork, liveCallId, toggled } = useChatSetting();
  const work = turnWork(turn, liveCallId, true);
  // A call opened while it was the live one stays in sight once it is tucked in here.
  const id = `work ${turn.key}`;
  const [open, setOpen] = useOpen(id, work.calls.some((call) => toggled?.get(call.id)));
  const going = atWork && newest !== undefined;
  // Only its newest calls can still be running.
  const runningRows = going && newest.kind === 'tools' ? newest.rows : [];
  const statuses = work.calls.map((call) => callStatus(call, runningRows.includes(call)));
  return { id, work, open, setOpen, runningRows, statuses };
}

/**
 * A turn of Folded: the user's message, then all the work behind the reply in one summary that opens to a list, its plans
 * and questions each in full under it, then the reply.
 */
function FoldedTurn(props: TurnProps) {
  const { turn, newest } = props;
  const folded = useTurnWork(props);
  return (
    <>
      {turn.opener && <StreamItem item={turn.opener} last={false} />}
      <FoldedWork {...folded} />
      {folded.work.apart.map((call) => (
        <Beat key={call.id} part="act">
          <RunRow row={call} going={folded.runningRows.includes(call)} />
        </Beat>
      ))}
      {turn.beats.flatMap((beat) => beat.said).map((item) => (
        <StreamItem key={item.key} item={item} last={item === newest} />
      ))}
    </>
  );
}

function FoldedWork({ id, work, open, setOpen, runningRows, statuses }: ReturnType<typeof useTurnWork>) {
  const { liveCallId } = useChatSetting();
  if (work.steps === 0) return null;
  const tally = tallyWords(workTally(work.calls)).join(' · ');
  const listed = (row: (typeof runningRows)[number]) => row.kind !== 'call' || (row.id !== liveCallId && !work.apart.includes(row));
  return (
    <div className="chat-work chat-folded" data-testid="chat-work" data-at={timesOf(work.calls)}>
      <FoldLine
        open={open}
        onOpen={setOpen}
        said={
          <>
            <Layers className="chat-folded-icon" aria-hidden />
            <b>{plural(work.steps, 'step')}</b>
            {tally !== '' && <span className="chat-folded-tally">{tally}</span>}
          </>
        }
        statuses={statuses}
        ms={work.ms}
      />
      {!open && <ShellChips calls={work.calls.filter((call) => !work.apart.includes(call))} foldedIn={id} />}
      {open && (
        <ol className="chat-folded-steps">
          {work.items.map((item) =>
            item.kind === 'thinking' ? (
              <li key={item.key}>
                <StreamItem item={item} last={false} />
              </li>
            ) : (
              item.rows.filter(listed).map((row) => (
                <li key={row.kind === 'call' ? row.id : row.key}>
                  <RunRow row={row} going={runningRows.includes(row)} />
                </li>
              ))
            ),
          )}
        </ol>
      )}
    </div>
  );
}

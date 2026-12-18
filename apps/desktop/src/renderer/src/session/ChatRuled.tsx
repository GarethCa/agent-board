import { memo, useMemo } from 'react';
import type { ChatItem, SubagentMessage, ToolCall } from './chat';
import { workRuns, type WorkRun } from './chat-chips';
import { useChatSetting } from './chat-parts';
import { Beat, RunRow, StreamItem, Thinking, timesOf } from './ChatStream';

/**
 * The conversation in the ruled looks, Thread and Hover: its words as in the stream, and each stretch of work between
 * them hung off a rule down its left, every thought, call and message between agents a small line of its own. Thread
 * shows each line's result and time; Hover shows them, and the whole of what a line ran or opened, while the pointer
 * or the keyboard is on the run (`chat-looks.css`).
 */
export const RuledStream = memo(function RuledStream({ items }: { items: ChatItem[] }) {
  const { atWork } = useChatSetting();
  const runs = useMemo(() => workRuns(items), [items]);
  return runs.map((run, index) => {
    const last = index === runs.length - 1;
    return run.kind === 'work' ? <RuledRun key={run.key} run={run} going={atWork && last} /> : <StreamItem key={run.key} item={run} last={last} />;
  });
});

type Line = Extract<ChatItem, { kind: 'thinking' }> | ToolCall | SubagentMessage;

/** A run's lines, in the order they came. `except` is the call the live state draws, left to it. */
function ruledLines(run: WorkRun, except: string | undefined): Line[] {
  return run.items.flatMap((item): Line[] => (item.kind === 'thinking' ? [item] : item.rows.filter((row) => row.kind !== 'call' || row.id !== except)));
}

function RuledRun({ run, going }: { run: WorkRun; going: boolean }) {
  const { liveCallId } = useChatSetting();
  const lines = ruledLines(run, liveCallId);
  if (lines.length === 0) return null;
  const calls = lines.filter((line) => line.kind === 'call');
  return (
    <Beat part="act">
      {/* The `at` of each call: the one a search hit names is in it. */}
      <div className="chat-ruled" data-testid="chat-ruled" data-at={timesOf(calls)}>
        {lines.map((line) =>
          line.kind === 'thinking' ? <Thinking key={line.key} item={line} /> : <RunRow key={line.kind === 'call' ? line.id : line.key} row={line} going={going} />,
        )}
      </div>
    </Beat>
  );
}

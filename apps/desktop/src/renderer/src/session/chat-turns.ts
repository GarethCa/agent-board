// The conversation in turns, for the looks that don't draw it as one stream: what opened each turn, and the replies to it,
// each with the work it came from.

import type { ChatItem, ToolCall } from './chat';
import { runSummary } from './run-summary';

/** Thinking or a run of calls: what a look may draw apart from the words. */
export type WorkItem = Extract<ChatItem, { kind: 'thinking' | 'tools' }>;

/** Some work, and what was said after it: either may be empty. */
export interface ChatBeat {
  key: string;
  work: WorkItem[];
  said: ChatItem[];
}

export interface ChatTurn {
  key: string;
  /** The message it answers; none for the start of a conversation read from partway. */
  opener?: ChatItem;
  beats: ChatBeat[];
}

const isWork = (item: ChatItem): item is WorkItem => item.kind === 'thinking' || item.kind === 'tools';

/** Anyone's message opens a turn, and so does the line that stands for the agents' messages a chat hides. */
const opens = (item: ChatItem): boolean => item.kind === 'user' || item.kind === 'agents-hidden';

export function chatTurns(items: readonly ChatItem[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const item of items) {
    if (opens(item)) {
      turns.push({ key: item.key, opener: item, beats: [] });
      continue;
    }
    let turn = turns.at(-1);
    if (turn === undefined) turns.push((turn = { key: item.key, beats: [] }));
    let beat = turn.beats.at(-1);
    if (beat === undefined || (isWork(item) && beat.said.length > 0)) turn.beats.push((beat = { key: item.key, work: [], said: [] }));
    if (isWork(item)) beat.work.push(item);
    else beat.said.push(item);
  }
  return turns;
}

export interface TurnWork {
  items: WorkItem[];
  calls: ToolCall[];
  /** Each thought, each call and each message between agents. */
  steps: number;
  /** How long the thinking and the runs took, without the time between them. */
  ms: number | undefined;
}

/** All of a turn's work, for one line. `except` is the call the live state stands for, which is drawn there. */
export function turnWork(turn: ChatTurn, except?: string): TurnWork {
  const items = turn.beats.flatMap((beat) => beat.work);
  const rows = items.flatMap((item) => (item.kind === 'tools' ? [item.rows.filter((row) => row.kind !== 'call' || row.id !== except)] : []));
  const runs = rows.map((run) => run.filter((row) => row.kind === 'call'));
  const thoughts = items.filter((item) => item.kind === 'thinking');
  const summaries = runs.map(runSummary);
  const times = [...thoughts.map((thought) => thought.ms), ...summaries.map((summary) => summary.ms)].filter((ms) => ms !== undefined);
  const calls = runs.flat();
  return {
    items,
    calls,
    steps: thoughts.length + rows.flat().length,
    ms: times.length === 0 ? undefined : times.reduce((sum, ms) => sum + ms, 0),
  };
}

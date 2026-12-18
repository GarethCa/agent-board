// The conversation in turns, for the looks that don't draw it as one stream: what opened each turn, and the replies to it,
// each with the work it came from.

import { toolKind, type ChatItem, type ToolCall } from './chat';
import { fileOf, runSummary } from './run-summary';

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

export const isWork = (item: ChatItem): item is WorkItem => item.kind === 'thinking' || item.kind === 'tools';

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
  /** Its plans and questions, when a look keeps them in full apart from the rest: left out of `calls` and `steps`. */
  apart: ToolCall[];
  /** Each thought, each call and each message between agents. */
  steps: number;
  /** How long the thinking and the runs took, without the time between them. */
  ms: number | undefined;
}

/** A plan or a question, which has more to show than a line of work holds: the looks that fold work keep it in full. */
export const standsAlone = (call: ToolCall) => toolKind(call.name) === 'plan' || toolKind(call.name) === 'ask';

/**
 * All of a turn's work, for one line. `except` is the call the live state stands for, which is drawn there. With `keepApart`,
 * its plans and questions are set apart from the rest.
 */
export function turnWork(turn: ChatTurn, except?: string, keepApart = false): TurnWork {
  const items = turn.beats.flatMap((beat) => beat.work);
  const all = items.flatMap((item) => (item.kind === 'tools' ? [item.rows.filter((row) => row.kind !== 'call' || row.id !== except)] : []));
  const apart = keepApart ? all.flat().filter((row): row is ToolCall => row.kind === 'call' && standsAlone(row)) : [];
  const rows = all.map((run) => run.filter((row) => row.kind !== 'call' || !apart.includes(row)));
  const runs = rows.map((run) => run.filter((row) => row.kind === 'call'));
  const thoughts = items.filter((item) => item.kind === 'thinking');
  const summaries = runs.map(runSummary);
  const times = [...thoughts.map((thought) => thought.ms), ...summaries.map((summary) => summary.ms)].filter((ms) => ms !== undefined);
  const calls = runs.flat();
  return {
    items,
    calls,
    apart,
    steps: thoughts.length + rows.flat().length,
    ms: times.length === 0 ? undefined : times.reduce((sum, ms) => sum + ms, 0),
  };
}

export interface WorkTally {
  edits: number;
  /** The files edited or written, each once. */
  files: number;
  runs: number;
}

/** What some calls changed and ran, for the Folded look's summary. */
export function workTally(calls: readonly ToolCall[]): WorkTally {
  const edits = calls.filter((call) => toolKind(call.name) === 'edit' || toolKind(call.name) === 'write');
  return {
    edits: edits.length,
    files: new Set(edits.map((call) => fileOf(call.input) ?? call.id)).size,
    runs: calls.filter((call) => toolKind(call.name) === 'shell').length,
  };
}

/** A count and its noun, `1 edit` or `3 edits`. */
export const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** A tally in words, without what it did none of: `3 edits in 2 files`, `1 run`. */
export function tallyWords({ edits, files, runs }: WorkTally): string[] {
  return [edits > 0 && `${counted(edits, 'edit')} in ${counted(files, 'file')}`, runs > 0 && counted(runs, 'run')].filter((words) => words !== false);
}

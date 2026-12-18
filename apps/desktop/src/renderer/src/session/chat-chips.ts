// The Chips look's work: each thought, call and message between agents a small chip, and a run of them one row that wraps.
// What `ChatStream.tsx` draws for it is worked out here.

import { runOpen, toolKind, toolLine, type ChatItem, type RunsMode, type SubagentMessage, type ToolCall } from './chat';
import { isWork, standsAlone, type WorkItem } from './chat-turns';

/** Thinking and runs of calls in a row, which the look draws as one row of chips. */
export interface WorkRun {
  kind: 'work';
  key: string;
  items: WorkItem[];
}

/** The conversation with each stretch of work between its words gathered into one run. */
export function workRuns(items: readonly ChatItem[]): (ChatItem | WorkRun)[] {
  const out: (ChatItem | WorkRun)[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (!isWork(item)) out.push(item);
    else if (last?.kind === 'work') last.items.push(item);
    else out.push({ kind: 'work', key: `work ${item.key}`, items: [item] });
  }
  return out;
}

export type Chip = { kind: 'thinking'; key: string; item: Extract<ChatItem, { kind: 'thinking' }> } | { kind: 'call'; key: string; call: ToolCall } | { kind: 'message'; key: string; message: SubagentMessage };

/** A row of chips, or a plan or question, which has more to show than a chip holds and keeps its own line. */
export type ChipPart = { kind: 'chips'; key: string; chips: Chip[] } | { kind: 'alone'; key: string; call: ToolCall };

/** A run's chips, in rows broken by its plans and questions. `except` is the call the live state draws, left to it. */
export function chipParts(items: readonly WorkItem[], except?: string): ChipPart[] {
  const parts: ChipPart[] = [];
  const add = (chip: Chip) => {
    const last = parts.at(-1);
    if (last?.kind === 'chips') last.chips.push(chip);
    else parts.push({ kind: 'chips', key: `chips ${chip.key}`, chips: [chip] });
  };
  for (const item of items) {
    if (item.kind === 'thinking') {
      add({ kind: 'thinking', key: item.key, item });
      continue;
    }
    for (const row of item.rows) {
      if (row.kind === 'subagent-message') add({ kind: 'message', key: row.key, message: row });
      else if (row.id === except) continue;
      else if (standsAlone(row)) parts.push({ kind: 'alone', key: row.id, call: row });
      else add({ kind: 'call', key: row.id, call: row });
    }
  }
  return parts;
}

const FILE_KINDS = new Set(['read', 'edit', 'write']);

/** What a call's chip says: a file by its name, a subagent by its type and task, else what it ran or looked for. */
export function chipLabel(call: ToolCall): string {
  const kind = toolKind(call.name);
  const { label, detail } = toolLine(call);
  if (detail === '') return label;
  if (FILE_KINDS.has(kind)) return detail.split('/').filter(Boolean).at(-1) ?? detail;
  if (kind === 'subagent') return `${label}: ${detail}`;
  if (kind === 'mcp') return `${label} ${detail}`;
  return detail;
}

/** Whether a chip opens to anything: a thought with no words in it doesn't. */
export const opens = (chip: Chip) => chip.kind !== 'thinking' || chip.item.text !== '';

/**
 * The one chip of a row that is open, if any, given how each was last clicked (`undefined` if never). A chip clicked open
 * wins; else, under Expand all, the first not clicked shut.
 */
export function openChip(keys: readonly string[], runs: RunsMode, clicked: (key: string) => boolean | undefined): string | undefined {
  return keys.find((key) => clicked(key) === true) ?? keys.find((key) => runOpen(runs, clicked(key), false));
}

/** What opening `key` does to a row: it opens, and every other chip that would show open is clicked shut. */
export function openingChip(keys: readonly string[], runs: RunsMode, clicked: (key: string) => boolean | undefined, key: string): [string, boolean][] {
  return [...keys.filter((other) => other !== key && runOpen(runs, clicked(other), false)).map((other): [string, boolean] => [other, false]), [key, true]];
}

// Tool calls in words: what one is doing while it runs, and a run of them as the one line the chat folds it to, with what was
// done and how long it took.

import { msBetween, toolKind, toolLine, type SubagentMessage, type ToolCall, type ToolKind } from './chat';

export interface RunSummary {
  /** In words: `Read 4 files, searched once, ran 1 command`. */
  sentence: string;
  /** For a dense look: `6 calls: 4 read, 1 search, 1 run`. */
  short: string;
  /** From the first call to the last result. */
  ms: number | undefined;
}

type Deed = 'read' | 'edit' | 'write' | 'shell' | 'search' | 'web' | 'subagent' | 'tool' | 'plan' | 'ask';

const DEED: Partial<Record<ToolKind, Deed>> = { mcp: 'tool', other: 'tool' };

const some = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;
const times = (count: number): string => (count === 1 ? 'once' : count === 2 ? 'twice' : `${count} times`);

const WORDS: Record<Deed, { sentence: (count: number) => string; short: string }> = {
  read: { sentence: (count) => `read ${some(count, 'file')}`, short: 'read' },
  edit: { sentence: (count) => `edited ${some(count, 'file')}`, short: 'edit' },
  write: { sentence: (count) => `wrote ${some(count, 'file')}`, short: 'write' },
  shell: { sentence: (count) => `ran ${some(count, 'command')}`, short: 'run' },
  search: { sentence: (count) => `searched ${times(count)}`, short: 'search' },
  web: { sentence: (count) => `looked on the web ${times(count)}`, short: 'web' },
  subagent: { sentence: (count) => `started ${some(count, 'agent')}`, short: 'agent' },
  tool: { sentence: (count) => `used ${some(count, 'tool')}`, short: 'tool' },
  plan: { sentence: (count) => `wrote ${some(count, 'plan')}`, short: 'plan' },
  ask: { sentence: (count) => `asked ${some(count, 'question')}`, short: 'question' },
};

export function runSummary(calls: readonly ToolCall[]): RunSummary {
  const deeds = new Map<Deed, ToolCall[]>();
  for (const call of calls) {
    const kind = toolKind(call.name);
    const deed = DEED[kind] ?? (kind as Deed);
    deeds.set(deed, [...(deeds.get(deed) ?? []), call]);
  }
  const sentence = [...deeds].map(([deed, done]) => WORDS[deed].sentence(countOf(deed, done))).join(', ');
  return {
    sentence: sentence.charAt(0).toUpperCase() + sentence.slice(1),
    short: `${some(calls.length, 'call')}: ${[...deeds].map(([deed, done]) => `${done.length} ${WORDS[deed].short}`).join(', ')}`,
    ms: msBetween(calls[0]?.at, lastResult(calls)),
  };
}

/** Files are counted once each, however often the run went back to one; anything else by its calls. */
function countOf(deed: Deed, calls: readonly ToolCall[]): number {
  if (deed !== 'read' && deed !== 'edit' && deed !== 'write') return calls.length;
  return new Set(calls.map((call) => fileOf(call.input) ?? call.id)).size;
}

function fileOf(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const { file_path: file, notebook_path: notebook } = input as Record<string, unknown>;
  return typeof file === 'string' ? file : typeof notebook === 'string' ? notebook : undefined;
}

/** When the last result came: calls made side by side can end in any order. */
function lastResult(calls: readonly ToolCall[]): string | undefined {
  return calls.flatMap((call) => call.result?.at ?? []).sort((one, other) => Date.parse(other) - Date.parse(one))[0];
}

type Row = ToolCall | SubagentMessage;

/** What the chat draws of a run: calls folded together, and by themselves the plans and questions in it, which have more to show. */
export type RunPart = { kind: 'fold'; key: string; rows: Row[] } | { kind: 'alone'; key: string; row: Row };

export function runParts(rows: readonly Row[]): RunPart[] {
  const parts: Row[][] = [];
  let folding: Row[] | undefined;
  for (const row of rows) {
    if (row.kind === 'call' && (toolKind(row.name) === 'plan' || toolKind(row.name) === 'ask')) {
      parts.push([row]);
      folding = undefined;
    } else if (folding === undefined) parts.push((folding = [row]));
    else folding.push(row);
  }
  return parts.map((part) => {
    const row = part[0]!;
    const key = row.kind === 'call' ? row.id : row.key;
    return part.length === 1 ? { kind: 'alone', key, row } : { kind: 'fold', key: `run ${key}`, rows: part };
  });
}

const DOING: Record<ToolKind, string> = {
  read: 'Reading',
  edit: 'Editing',
  write: 'Writing',
  shell: 'Running',
  search: 'Searching for',
  web: 'Looking up',
  subagent: 'Running an agent:',
  mcp: 'Using',
  plan: 'Writing a plan:',
  ask: 'Asking',
  other: 'Using',
};

/** A call still going, in words: `Running` and `pnpm test`, `Using` and `linear get_issue ACME-12`. */
export function doing(call: ToolCall): { verb: string; target: string } {
  const kind = toolKind(call.name);
  const { label, detail } = toolLine(call);
  const named = kind === 'mcp' || kind === 'other' || detail === '';
  return { verb: detail === '' && kind !== 'other' && kind !== 'mcp' ? 'Using' : DOING[kind], target: named ? [label, detail].filter(Boolean).join(' ') : detail };
}

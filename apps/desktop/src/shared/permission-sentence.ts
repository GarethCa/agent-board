// How a permission prompt reads: one plain sentence per tool from a fixed table, and the raw tool and input for any other.

import { changeOf, patchChange, type AskedChange } from './asked-change';
import { visibleText } from './visible-text';

/** What a permission prompt carries of the call, whatever shows it. */
export interface PromptCall {
  toolName: string;
  toolInput: unknown;
}

export interface PermissionSentence {
  /** What the call does, in a plain sentence: "Run a command", "Change a file". */
  sentence: string;
  /** What it does it to: the command, the path, the address; the raw input for a tool without a sentence. */
  detail: string;
  /**
   * What else of the input changes what Allow lets through, a line each in plain words: a command run outside the
   * sandbox, an edit of every match. None where `detail` and `change` are all of it.
   */
  rest: readonly string[];
  /** What a call that changes a file would write, line by line; none for any other, or one whose input reads raw. */
  change?: AskedChange;
  /** Whether the tool is in the table; the others read as "Use <tool>" with their raw input. */
  known: boolean;
}

/** The one-line sentence for each tool the table covers, and where in its input the thing it acts on is. */
const TOOLS: Record<string, { sentence: string; field: string }> = {
  Bash: { sentence: 'Run a command', field: 'command' },
  Edit: { sentence: 'Change a file', field: 'file_path' },
  MultiEdit: { sentence: 'Change a file', field: 'file_path' },
  NotebookEdit: { sentence: 'Change a notebook', field: 'notebook_path' },
  Write: { sentence: 'Write a file', field: 'file_path' },
  WebFetch: { sentence: 'Read a web page', field: 'url' },
};

const field = (input: unknown, name: string): string | undefined => {
  if (typeof input !== 'object' || input === null) return undefined;
  const value = (input as Record<string, unknown>)[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
};

/** A field's line where it is true; none where it is false, which is how the call runs anyway. Anything else reads raw. */
const when = (line: string) => (value: unknown) => (value === true ? line : value === false ? null : undefined);

/** What the agent says of its call, which the sentence and the chat say: no line of its own. */
const said = (value: unknown) => (typeof value === 'string' || value === null ? null : undefined);

/** A known tool's other fields in plain words: null for one with nothing to say, undefined for a value not as expected. */
const FIELD_LINES: Record<string, (value: unknown) => string | null | undefined> = {
  'Bash.description': said,
  'apply_patch.description': said,
  'Bash.dangerouslyDisableSandbox': when('Runs outside the sandbox'),
  'Bash.run_in_background': when('Runs in the background'),
  'Bash.timeout': (value) => (typeof value === 'number' ? `Stopped after ${value / 1_000} s` : undefined),
  'Edit.replace_all': when('Replaces every match in the file'),
  'WebFetch.prompt': (value) => (typeof value === 'string' ? `Asks of the page: ${value}` : undefined),
};

/** A known tool's `input` but for the fields `shown`, a line each; one with no words of its own reads by its name, whole. */
const otherFields = (toolName: string, input: unknown, shown: readonly string[]): string[] =>
  Object.entries(input as Record<string, unknown>).flatMap(([name, value]) => {
    if (shown.includes(name)) return [];
    const line = FIELD_LINES[`${toolName}.${name}`]?.(value);
    if (line === null) return [];
    return [line ?? `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`];
  });

/** A path on one line, whatever is in it, so none of it reads as a line of the prompt's own. */
const onOneLine = (path: string): string => path.replaceAll('\n', '⟨U+000A⟩').replaceAll('\t', '⟨U+0009⟩');

/** `sentence` with why the agent makes the call, where it says so beside it. */
const withWhy = (sentence: string, input: unknown): string => {
  const why = field(input, 'description');
  return why === undefined ? sentence : `${sentence}: ${visibleText(`${why.charAt(0).toLowerCase()}${why.slice(1)}`)}`;
};

/** Codex's patch, which its `command` holds whole: the files it names, a line each, over every line of it. */
function patchSentence({ toolName, toolInput }: PromptCall): PermissionSentence | undefined {
  const patch = toolName === 'apply_patch' ? patchChange(field(toolInput, 'command') ?? '') : undefined;
  if (patch === undefined) return undefined;
  return {
    sentence: withWhy(patch.files.length === 1 ? 'Change a file' : 'Change files', toolInput),
    detail: patch.files.map(onOneLine).join('\n'),
    rest: [
      ...patch.deletes.map((path) => `Deletes ${onOneLine(path)}`),
      ...patch.moves.map(({ from, to }) => `Moves ${onOneLine(from)} to ${onOneLine(to)}`),
      ...otherFields(toolName, toolInput, ['command']),
    ],
    change: patch.change,
    known: true,
  };
}

/** Each call's sentence as worked out once: a card draws again with each second of its countdown, however long its change. */
const sentences = new WeakMap<PromptCall, PermissionSentence>();

/** The prompt as a sentence and the thing it acts on. A tool outside the table, or a call without its field, reads raw. */
export function permissionSentence(call: PromptCall): PermissionSentence {
  const known = sentences.get(call) ?? sentenceOf(call);
  sentences.set(call, known);
  return known;
}

function sentenceOf(call: PromptCall): PermissionSentence {
  const patch = patchSentence(call);
  if (patch !== undefined) return patch;
  const tool = TOOLS[call.toolName];
  const detail = tool === undefined ? undefined : field(call.toolInput, tool.field);
  if (tool === undefined || detail === undefined) {
    const whole = JSON.stringify(call.toolInput ?? {});
    const raw = whole === '{}' ? '' : whole;
    return { sentence: `Use ${call.toolName}`, detail: raw, rest: [], known: false };
  }
  const changed = changeOf(call.toolName, call.toolInput);
  return {
    sentence: call.toolName === 'Bash' ? withWhy(tool.sentence, call.toolInput) : tool.sentence,
    detail: tool.field.endsWith('_path') ? onOneLine(detail) : detail,
    rest: otherFields(call.toolName, call.toolInput, [tool.field, ...(changed?.fields ?? [])]),
    change: changed?.change,
    known: true,
  };
}

// The call a subagent is making now, from its own `PreToolUse` hook (ADR-0004): the tool, and a few plain words of what on.
import { basename } from 'node:path';
import { isObject } from './json.ts';
import type { SubagentDoing } from './protocol.ts';
import { CLAUDE_ID, plainLine } from './workflow-launch.ts';

/** The longest detail, in characters: a line of a small box. */
export const MAX_DOING_DETAIL = 120;

/** What of each tool's input says what it is at. A tool not listed is told by its name alone. */
const DETAIL_OF: ReadonlyMap<string, (input: Record<string, unknown>) => unknown> = new Map([
  ...['Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit'].map((tool) => [tool, fileName] as const),
  ...['Grep', 'Glob'].map((tool) => [tool, (input: Record<string, unknown>) => input.pattern] as const),
  ...['WebSearch', 'ToolSearch'].map((tool) => [tool, (input: Record<string, unknown>) => input.query] as const),
  ...['Agent', 'Task'].map((tool) => [tool, (input: Record<string, unknown>) => input.description] as const),
  ['Bash', (input) => input.command],
  ['WebFetch', (input) => siteOf(input.url)],
  ['Skill', (input) => input.skill],
]);

function fileName(input: Record<string, unknown>): string | undefined {
  const path = input.file_path ?? input.notebook_path;
  return typeof path === 'string' ? basename(path) : undefined;
}

/** A page's site alone: the rest of an address may hold a key. */
function siteOf(url: unknown): string | undefined {
  return typeof url === 'string' ? URL.parse(url)?.host : undefined;
}

/** The call a `PreToolUse` says is starting; undefined when it names no tool. */
function doingIn(payload: Record<string, unknown>): SubagentDoing | undefined {
  const tool = typeof payload.tool_name === 'string' ? plainLine(payload.tool_name) : '';
  if (tool === '') return undefined;
  const { tool_input: input, tool_use_id: call } = payload;
  const found = isObject(input) ? DETAIL_OF.get(tool)?.(input) : undefined;
  const line = typeof found === 'string' ? plainLine(found, MAX_DOING_DETAIL + 1) : '';
  const letters = Array.from(line);
  const detail = letters.length > MAX_DOING_DETAIL ? `${letters.slice(0, MAX_DOING_DETAIL - 1).join('')}…` : line;
  return { tool, ...(detail !== '' && { detail }), ...(typeof call === 'string' && CLAUDE_ID.test(call) && { toolUseId: call }) };
}

/** What a subagent is doing after a hook fired inside it: nothing once that call, or its turn, is over. */
export function doingAfterHook(doing: SubagentDoing | undefined, payload: Record<string, unknown>): SubagentDoing | undefined {
  switch (payload.hook_event_name) {
    case 'PreToolUse':
      return doingIn(payload);
    case 'PostToolUse':
    case 'PostToolUseFailure':
      // Another of the calls it made at once may end first.
      return doing?.toolUseId !== undefined && typeof payload.tool_use_id === 'string' && payload.tool_use_id !== doing.toolUseId ? doing : undefined;
    case 'Stop':
    case 'StopFailure':
      return undefined;
    default:
      return doing;
  }
}

import { stripVTControlCharacters } from 'node:util';
import { isObject } from './json.ts';

// What a Claude agent's Workflow call says of the run it started: its hook and its transcript give the same result
// (ADR-0004). A workflow's script and its agents write much of this, so every name and size is bounded here.

/** A workflow running in the background, as the call that launched it says. */
export interface WorkflowLaunch {
  /** Claude's id for it as a background task, which the notice of its end names. */
  taskId: string;
  /** Its run's id, and its folder's name. */
  runId: string;
  name: string;
}

/** Claude's tool that runs a workflow. */
export const WORKFLOW_TOOL = 'Workflow';

/** Claude's ids, for a task, a session and an agent: nothing that could name another folder. */
export const CLAUDE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const RUN_ID = /^wf_[A-Za-z0-9-]{1,64}$/;

/** The longest name, phase or label kept, in characters. */
const MAX_NAME = 200;
/** The most phases of one workflow. */
export const MAX_PHASES = 30;
/** How much of a script is read for its phases, which it opens with. */
const MAX_SCRIPT = 64 * 1024;

const UNPRINTABLE = /[\p{C}\u2028\u2029]/gu;

/** The text as one line of plain characters, at most `max` of them. */
export function plainLine(text: string, max = MAX_NAME): string {
  // Cut first, with room for what is taken out, so a huge text costs little.
  const line = stripVTControlCharacters(text.slice(0, max * 8)).replace(/\s+/g, ' ').replace(UNPRINTABLE, '').trim();
  return Array.from(line).slice(0, max).join('');
}

/** The run a Workflow call's result says it launched; undefined for any other result, or one whose ids are not ids. */
export function workflowLaunch(result: unknown): WorkflowLaunch | undefined {
  if (!isObject(result) || result.status !== 'async_launched' || result.taskType !== 'local_workflow') return undefined;
  const { taskId, runId, workflowName } = result;
  if (typeof taskId !== 'string' || !CLAUDE_ID.test(taskId) || typeof runId !== 'string' || !RUN_ID.test(runId)) return undefined;
  return { taskId, runId, name: (typeof workflowName === 'string' ? plainLine(workflowName) : '') || 'Workflow' };
}

/** One token of a script: a comment, a string, a word, or any other character. */
const TOKEN = /\s+|\/\/[^\n]*|\/\*(?:[^]*?\*\/)?|'(?:[^'\\\n]|\\[^])*'|"(?:[^"\\\n]|\\[^])*"|`(?:[^`\\]|\\[^])*`|[\w$]+|[^]/y;

/**
 * The phases a Workflow call's script plans: the titles in the `meta` it opens with, which Claude Code requires to be a
 * plain literal. Read as text and never run, so a title that isn't a plain string is left out.
 */
export function plannedPhases(input: unknown): string[] {
  if (!isObject(input) || typeof input.script !== 'string') return [];
  const script = input.script.slice(0, MAX_SCRIPT);
  const opening = /\bexport\s+const\s+meta\s*=\s*(?=\{)/.exec(script);
  if (opening === null) return [];
  const titles = new Set<string>();
  /** The objects and lists it is inside, each object with the key it is at. */
  const inside: { list: boolean; key: string }[] = [];
  let last = '';
  TOKEN.lastIndex = opening.index + opening[0].length;
  for (let match = TOKEN.exec(script); match !== null && titles.size < MAX_PHASES; match = TOKEN.exec(script)) {
    const token = match[0];
    // A comment or a string that never closes: the script was cut short, or is not one.
    if (token === '/*' || token === "'" || token === '"' || token === '`') break;
    if (/^(?:\s|\/[/*])/.test(token)) continue;
    if (token === '{' || token === '[') {
      inside.push({ list: token === '[', key: '' });
    } else if (token === '}' || token === ']') {
      inside.pop();
      if (inside.length === 0) break;
    } else if (token === ':') {
      inside.at(-1)!.key = literal(last) ?? last;
    } else if (last === ':' && isPhaseTitle(inside)) {
      const title = plainLine(literal(token) ?? '');
      if (title !== '') titles.add(title);
    }
    last = token;
  }
  TOKEN.lastIndex = 0;
  return [...titles];
}

/** Whether it is at `title` of an object in the list `phases` of the outermost object. */
function isPhaseTitle(inside: readonly { list: boolean; key: string }[]): boolean {
  const [meta, phases, phase] = inside;
  return inside.length === 3 && meta!.key === 'phases' && phases!.list && !phase!.list && phase!.key === 'title';
}

/** The text of a string token; undefined for any other, or a template with something put in. */
function literal(token: string): string | undefined {
  if (!/^['"`]/.test(token) || (token.startsWith('`') && token.includes('${'))) return undefined;
  return token.slice(1, -1).replace(/\\(?:u([0-9a-fA-F]{4})|([^]))/g, (_, code: string | undefined, character: string | undefined) => {
    if (code !== undefined) return String.fromCharCode(Number.parseInt(code, 16));
    return character === 'n' || character === 't' || character === 'r' ? ' ' : character!;
  });
}

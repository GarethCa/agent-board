// The list a / opens in the message box: what is in it, what typing finds, when it opens, and what its keys do.
// `SkillList.tsx` draws it, and `use-skill-list.ts` holds it for a box.
import type { AgentSkill, Harness } from '@agent-board/daemon/protocol';

/** Where a skill or command comes from: its project, the user's own folder, a plugin, or the harness itself. */
export type SkillSource = AgentSkill['from'] | 'command' | 'terminal';

/** What goes before a skill's name for a harness to run it. A / opens the list for either. */
export const SIGNS = { claude: '/', codex: '$' } as const satisfies Record<Harness, string>;

/** Codex's own commands, sent with a / where its skills have a $: as its public source names them (`slash_command.rs`), less those for debugging it. */
const CODEX_COMMANDS: ReadonlySet<string> = new Set(
  `model presets daybreak ide permissions keymap vim setup-default-sandbox experimental approve memories skills import hooks review rename
  new archive delete resume fork worktree app init compact config recap plan voice goal persistent agents subagents dot side btw copy export
  raw tui diff mention status daemon rc remote warnings cd pwd cwd usage title statusline theme pets pet mcp apps plugins logout quit exit
  feedback ps stop clean clear`.split(/\s+/),
);

/** What runs a skill, as the list's words name it. */
export const RUNNERS: Record<Harness, string> = { claude: 'Claude Code', codex: 'Codex' };

export interface SkillEntry {
  /** What goes before its name. */
  sign: '/' | '$';
  /** As typed after the sign, its plugin's name before a colon: `release:notes`. */
  name: string;
  description: string | null;
  /** What it says to type after its name, as it words it: `[what to keep]`. */
  expects: string | null;
  source: SkillSource;
  /** It is the user's own, and the project's of the same name can't be reached for it. */
  hidesProject: boolean;
}

const own = (name: string, source: 'built-in' | 'command' | 'terminal', description: string, expects: string | null = null): SkillEntry => ({ sign: SIGNS.claude, name, description, expects, source, hidesProject: false });

/** What comes with Claude Code and isn't a file to read: skills, and commands that work outside its terminal. */
const BUILT_IN: readonly SkillEntry[] = [
  own('code-review', 'built-in', 'Reviews your changes for bugs', '[low, medium or high]'),
  own('simplify', 'built-in', 'Looks for code to reuse or cut'),
  own('security-review', 'built-in', 'Checks the branch’s changes for security holes'),
  own('compact', 'command', 'Sums up the conversation so far, to free up room', '[what to keep]'),
  own('clear', 'command', 'Starts a fresh conversation'),
  own('init', 'command', 'Writes a CLAUDE.md for the project'),
  own('plan', 'command', 'Has it write a plan before any change', '[what to plan]'),
  own('goal', 'command', 'Keeps it working until something is true', '[when it’s done]'),
];

const inTerminal = (name: string, description: string) => own(name, 'terminal', description);

/** Commands that open a screen of the harness's own, which only its terminal shows. */
const IN_TERMINAL: Record<Harness, readonly SkillEntry[]> = {
  claude: [
    inTerminal('config', 'Settings'),
    inTerminal('login', 'Sign in to another account'),
    inTerminal('model', 'Pick the model'),
    inTerminal('permissions', 'What it may do without asking'),
    inTerminal('mcp', 'Its connected servers'),
    inTerminal('context', 'What fills its memory now'),
    inTerminal('usage', 'How much of your plan is used'),
    inTerminal('resume', 'Go back to an older conversation'),
    inTerminal('rewind', 'Undo to an earlier point'),
    inTerminal('hooks', 'Scripts that run on its events'),
  ],
  codex: [
    inTerminal('model', 'Pick the model'),
    inTerminal('permissions', 'What it may do without asking'),
    inTerminal('status', 'This session’s settings and usage'),
    inTerminal('review', 'Pick what to review'),
    inTerminal('resume', 'Go back to an older conversation'),
  ],
};

/** The harness's commands that only its terminal shows, but for one a skill of the same name and sign stands in for. */
export const terminalEntries = (harness: Harness, entries: readonly SkillEntry[]): SkillEntry[] =>
  IN_TERMINAL[harness].filter(({ sign, name }) => !entries.some((entry) => entry.sign === sign && entry.name === name));

/** Those that act on the conversation so far, which an agent about to be started (`fresh`) has none of. */
const ON_CONVERSATION: ReadonlySet<string> = new Set(['compact', 'clear']);

/** The skills read for an agent, a Claude one's with Claude Code's own: one of the same name that was read stands in for it. */
export function skillEntries(read: readonly AgentSkill[], harness: Harness, fresh = false): SkillEntry[] {
  const sign = SIGNS[harness];
  const entries = read.map(({ name, description, expects, from, hidesProject = false }) => ({ sign, name, description, expects, source: from, hidesProject }));
  if (harness !== 'claude') return entries;
  const names = new Set(read.map((skill) => skill.name));
  return [...entries, ...BUILT_IN.filter((entry) => !names.has(entry.name) && !(fresh && ON_CONVERSATION.has(entry.name)))];
}

/** Where a name's own part starts, past its plugin's: 8 in `release:notes`. */
export const ownStart = (name: string): number => name.lastIndexOf(':') + 1;

/** Whose it is, in the panel's words: a plugin's skill names its plugin. */
export function sourceWords({ name, source }: Pick<SkillEntry, 'name' | 'source'>): string {
  switch (source) {
    case 'project':
      return 'Project';
    case 'yours':
      return 'Yours';
    case 'plugin':
      return ownStart(name) === 0 ? 'Plugin' : name.slice(0, ownStart(name) - 1);
    case 'built-in':
      return 'Comes with it';
    case 'command':
      return 'Command';
    case 'terminal':
      return 'Terminal only';
  }
}

/** How many times each skill was sent from the board, by its name; one never sent isn't in it. */
export type Uses = ReadonlyMap<string, number>;

const NO_USES: Uses = new Map();

/** How many of the most used come first in a list with nothing typed. */
const MOST_USED = 5;

export type SkillGroup = 'Most used' | 'A to Z' | 'Opens in Terminal';

/** A row of the list: an entry, and the letters of its name that were typed. */
export interface SkillRow {
  entry: SkillEntry;
  /** The heading it is under, if any. */
  group?: SkillGroup;
  mark?: { start: number; end: number };
}

const compare = new Intl.Collator('en', { sensitivity: 'base', numeric: true }).compare;
const byName = (a: SkillEntry, b: SkillEntry) => compare(a.name.slice(ownStart(a.name)), b.name.slice(ownStart(b.name))) || compare(a.name, b.name);

/** Found only by a word of its description. */
const BY_DESCRIPTION = 5;

/** How well `query` finds an entry, 0 the best, and where in its name; nothing when it doesn't. */
function found({ name, description, source }: SkillEntry, query: string): { rank: number; at?: number } | undefined {
  const full = name.toLowerCase();
  const start = ownStart(full);
  const last = full.slice(start);
  if (full === query) return { rank: 0, at: 0 };
  if (last === query) return { rank: 0, at: start };
  if (last.startsWith(query)) return { rank: 1, at: start };
  if (full.startsWith(query)) return { rank: 2, at: 0 };
  for (let at = full.indexOf(query, 1); at !== -1; at = full.indexOf(query, at + 1)) {
    if (/[-:]/.test(full[at - 1]!)) return { rank: 3, at };
  }
  const inside = query.length >= 2 ? last.indexOf(query) : -1;
  if (inside !== -1) return { rank: 4, at: start + inside };
  if (source !== 'terminal' && query.length >= 3 && (description ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(query))) return { rank: BY_DESCRIPTION };
  return undefined;
}

/**
 * The rows for what is typed after the /. With nothing typed, the most used and then the rest by name, without those that
 * open in Terminal; else what it finds, the best first, of two as good the more used, and those that open in Terminal last.
 */
export function findSkills(entries: readonly SkillEntry[], typed: string, uses: Uses = NO_USES): SkillRow[] {
  const count = ({ name }: SkillEntry) => uses.get(name) ?? 0;
  const byUse = (a: SkillEntry, b: SkillEntry) => count(b) - count(a) || byName(a, b);
  if (typed === '') {
    const here = entries.filter((entry) => entry.source !== 'terminal');
    const most = here.filter((entry) => count(entry) > 0).sort(byUse).slice(0, MOST_USED);
    const rest = here.filter((entry) => !most.includes(entry)).sort(byName);
    return [...most.map((entry): SkillRow => ({ entry, group: 'Most used' })), ...rest.map((entry): SkillRow => ({ entry, group: 'A to Z' }))];
  }
  const query = typed.toLowerCase();
  const last = (entry: SkillEntry) => (entry.source === 'terminal' ? 1 : 0);
  const hits = entries.flatMap((entry) => {
    const hit = found(entry, query);
    return hit === undefined ? [] : [{ entry, ...hit }];
  });
  // Three letters start a word of many a description: those are left out while a skill's name has them. A command that
  // opens in Terminal is no reason to: it comes after every skill.
  const named = query.length === 3 && hits.some((hit) => hit.rank < BY_DESCRIPTION && last(hit.entry) === 0);
  return (named ? hits.filter((hit) => hit.rank < BY_DESCRIPTION) : hits)
    .sort((a, b) => last(a.entry) - last(b.entry) || a.rank - b.rank || byUse(a.entry, b.entry))
    .map(({ entry, at }) => ({ entry, ...(last(entry) && { group: 'Opens in Terminal' as const }), ...(at !== undefined && { mark: { start: at, end: at + query.length } }) }));
}

/** The row selected before any is moved to: the first, or the command that opens in Terminal once its whole name is typed. */
export const firstSelected = (rows: readonly SkillRow[], typed: string): number =>
  Math.max(0, rows.findIndex(({ entry }) => entry.source === 'terminal' && entry.name === typed));

/** The words a box held as + opened the list: they become the picked skill's details, or go back as they were. */
export interface KeptWords {
  text: string;
  caret: [start: number, end: number];
  details: string;
}

const NAME = String.raw`[\p{L}\p{N}_.:-]`;
const TYPED = new RegExp(`^/(${NAME}*)$`, 'u');
const LED = new RegExp(`^([/$])(${NAME}+)(?=\\s|$)`, 'u');

/** What follows the name being typed while `kept` waits behind it. */
const behind = (kept: KeptWords | undefined) => (kept === undefined || kept.details === '' ? '' : ` ${kept.details}`);

/** The box as + opens the list in it: a / with the kept words behind it, and where the caret goes. */
export const openedWith = (kept: KeptWords): { text: string; caret: number } => ({ text: `/${behind(kept)}`, caret: 1 });

/** The name being typed after a / that starts the box, '' for the / alone; nothing when the box holds anything else, such as a path. */
export function typedName(text: string, kept?: KeptWords): string | undefined {
  const rest = behind(kept);
  return text.endsWith(rest) ? TYPED.exec(text.slice(0, text.length - rest.length))?.[1] : undefined;
}

/** The box with an entry picked: its name, a space and the kept words. */
export const pickedText = (entry: Pick<SkillEntry, 'sign' | 'name'>, kept?: KeptWords): string => `${entry.sign}${entry.name} ${kept?.details ?? ''}`;

/**
 * Whether the list stays shut for a change to the box: once shut (Esc, a click away, a pick), until a / starts it anew;
 * and for a paste, which may be a path.
 */
export function staysShut(shut: boolean, before: string, after: string, pasted: boolean): boolean {
  if (after === '') return false;
  if (pasted) return true;
  return shut && after !== '/' && before.startsWith('/');
}

/** What a box holds of its list, besides its words. */
export interface ListState {
  /** Shut by Esc, a click away or a pick. */
  shut: boolean;
  kept?: KeptWords;
  /** The name picked that the box still starts with: Backspace takes it off whole, as it came. */
  picked?: string;
}

/** The state for an empty box, sent or cleared: the next / opens the list, with nothing of the last message's behind it. */
export const FRESH: ListState = { shut: false };

/** The state after a change to the box's words. */
export function changedList(list: ListState, before: string, after: string, pasted: boolean): ListState {
  if (after === '') return FRESH;
  if (list.kept !== undefined && !pasted && typedName(after, list.kept) !== undefined) return list;
  // The kept words themselves were changed: they are the box's own again.
  const shut = list.kept !== undefined || staysShut(list.shut, before, after, pasted);
  return list.picked !== undefined && LED.exec(after)?.[2] === list.picked ? { shut, picked: list.picked } : { shut };
}

/** The entry whose name starts `text`, typed in full. */
export function ledBy(text: string, entries: readonly SkillEntry[]): SkillEntry | undefined {
  const [, sign, name] = LED.exec(text) ?? [];
  return name === undefined ? undefined : entries.find((entry) => entry.sign === sign && entry.name === name);
}

/** Whether `text` may start with the name of a skill of the harness's, which only its list tells. */
export const mayLead = (text: string, harness: Harness): boolean => LED.exec(text)?.[1] === SIGNS[harness];

/**
 * The skill's name `text` starts with, whichever sign is before it: `known`, the last one the box was led by, or one in
 * `entries` with details after it, as one typed that far is whole. Nothing for any other words.
 */
export function carriedName(text: string, known: string | undefined, entries: readonly SkillEntry[] = []): string | undefined {
  const name = LED.exec(text)?.[2];
  if (name === undefined || name === known) return name;
  return text.length > name.length + 1 && entries.some((entry) => entry.name === name) ? name : undefined;
}

/** How many characters of a message are its skill's name and the sign before it: none for a command of the session's own. */
export function skillLength(text: string, entries: readonly SkillEntry[]): number {
  const entry = ledBy(text, entries);
  return entry === undefined || entry.source === 'command' ? 0 : entry.name.length + 1;
}

/**
 * What a key does to an open list; nothing when it is the box's own, as Enter is in a box it sends (`sends`) with the name
 * typed in full: a skill's, or one of Codex's own commands, which it doesn't list. Any other name with another sign than the
 * / typed is picked first, which gives it its sign, and one that opens in Terminal is always picked, which takes it there.
 */
export type SkillKey = 'up' | 'down' | 'pick' | 'close';

export function skillKey(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'metaKey' | 'ctrlKey' | 'isComposing'>,
  { rows, selected, typed, sends }: { rows: readonly SkillRow[]; selected: number; typed: string; sends: boolean },
): SkillKey | undefined {
  if (event.isComposing || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return undefined;
  if (event.key === 'Escape') return 'close';
  const row = rows[selected];
  if (row === undefined) return undefined;
  switch (event.key) {
    case 'ArrowUp':
      return 'up';
    case 'ArrowDown':
      return 'down';
    case 'Tab':
      return 'pick';
    case 'Enter':
      // Capitals are told apart, so a name in other letters is picked first, not sent.
      if (!sends || row.entry.source === 'terminal') return 'pick';
      return (row.entry.sign === '/' ? row.entry.name === typed : selected === firstSelected(rows, typed) && CODEX_COMMANDS.has(typed)) ? undefined : 'pick';
    default:
      return undefined;
  }
}

/** Whether Backspace takes the whole name off: right after the one picked, with no details typed. */
export function takesNameOff(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'metaKey' | 'ctrlKey' | 'isComposing'>,
  text: string,
  [start, end]: [start: number, end: number],
  picked: string | undefined,
): boolean {
  if (event.key !== 'Backspace' || event.isComposing || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false;
  return picked !== undefined && start === end && start > picked.length && /^[/$]/.test(text) && text.slice(1).trimEnd() === picked;
}

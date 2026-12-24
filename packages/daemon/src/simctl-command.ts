// Which simulators a shell command drives, read from the command's text: enough of the shell's grammar (quotes, chains,
// substitutions, comments, here-documents) to tell a `simctl boot` that ran from the same words in a string. Pure: what
// it finds is only a hint, which `simulator-tiles.ts` checks against the simulators there are.

/** The simctl commands that put something on a simulator's screen; each takes the device first. */
const DRIVES = new Set(['boot', 'install', 'launch']);
/** What may stand before `simctl` and still run it: the shell's own words, and commands that run another. */
const RUNNERS = new Set(['xcrun', 'sudo', 'env', 'time', 'nohup', 'exec', 'command', 'arch', 'timeout', 'gtimeout', 'if', 'then', 'else', 'elif', 'while', 'until', 'do', '!', '{']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);

/** What may stand after `simctl create` in a pipe and still print the device it made. */
const FILTERS = new Set(['tail', 'head', 'tr', 'grep', 'sed', 'awk', 'tee']);
/** What a command in the condition of an `if` starts with: it always runs. */
const CONDITION = new Set(['if', '!']);

/** A device the command itself made, with `simctl create <created>`. */
export interface CreatedDevice {
  created: string;
}

/** A device as a command names it: a udid, a name or `booted`; one it made itself; null for one only the shell knows. */
export type NamedDevice = string | CreatedDevice | null;

/** A word of a command, unquoted. `expands`: part of it is the shell's to fill in (a variable, a substitution). */
interface Word {
  text: string;
  expands: boolean;
  /** The name given to the device whose `simctl create` fills the word in, in a substitution. */
  created?: Word;
}

/** A simple command. `piped`: it reads what the one before it printed. */
interface Command {
  words: Word[];
  piped: boolean;
}

/** What a command does with simulators. */
interface Found {
  driven: NamedDevice[];
  created: (string | null)[];
}

/** The devices `command` boots, installs on or launches on, each once. */
export function simulatorsDriven(command: string): NamedDevice[] {
  const byKey = new Map(foundIn(command, 0).driven.map((device) => [JSON.stringify(device), device]));
  return [...byKey.values()];
}

/** The names `command` gives the devices it makes, each once; null for one only the shell knows. */
export function simulatorsCreated(command: string): (string | null)[] {
  return [...new Set(foundIn(command, 0).created)];
}

/** How many commands deep, one inside another, are read: more than anyone writes, and few enough to never run out of stack. */
const MOST_NESTED = 20;

function foundIn(command: string, depth: number): Found {
  // Most commands never touch a simulator: this is all they cost.
  if (!command.includes('simctl')) return { driven: [], created: [] };
  /** The variables the command itself set so far. */
  const set = new Map<string, Word>();
  const found = commandsIn(command, depth).map(({ words }) => {
    const filled = words.map((word) => filledIn(word, set));
    remember(filled, set);
    return foundBy(filled, depth);
  });
  return { driven: found.flatMap(({ driven }) => driven), created: found.flatMap(({ created }) => created) };
}

/** `word` with its variable's value, when it is one variable whose value `set` has. */
function filledIn(word: Word, set: ReadonlyMap<string, Word>): Word {
  if (word.created !== undefined) return { ...word, created: filledIn(word.created, set) };
  const [, assigned = '', plain, braced] = (word.expands && /^(\w+=)?\$(?:(\w+)|\{(\w+)\})$/.exec(word.text)) || [];
  const value = set.get(plain ?? braced ?? '');
  return value === undefined ? word : { ...value, text: assigned + value.text };
}

/** Notes in `set` the variables that `words` sets for the commands after it: `NAME=value`, exported or not. */
function remember(words: Word[], set: Map<string, Word>): void {
  const ran = words.slice(words.findIndex((word) => !CONDITION.has(word.text)));
  const assignments = ran[0]?.text === 'export' ? ran.slice(1) : ran;
  if (!assignments.every((word) => /^\w+=/.test(word.text))) return;
  for (const word of assignments) {
    const name = word.text.slice(0, word.text.indexOf('='));
    const text = word.text.slice(name.length + 1);
    // One the shell fills in is known only when it is the device the command made, with no text beside it.
    if (word.expands && (word.created === undefined || text !== '')) set.delete(name);
    else set.set(name, { ...word, text });
  }
}

const baseName = (word: Word | undefined) => word?.text.split('/').at(-1) ?? '';

/** The words after `simctl` in `words`, if that is what they run. */
function simctlIn(words: Word[]): Word[] | undefined {
  const at = words.findIndex((word) => baseName(word) === 'simctl');
  return at === -1 || !words.slice(0, at).every(mayPrecede) ? undefined : words.slice(at + 1);
}

/** The name that `words`, a `simctl create`, gives the device it makes; undefined for any other command. */
function createdBy(words: Word[]): Word | undefined {
  const [subcommand, ...rest] = simctlIn(words) ?? [];
  return subcommand?.text === 'create' ? rest.find((word) => !word.text.startsWith('-')) : undefined;
}

/** `word`, a device's or its name's, as the command says it. */
function deviceIn(word: Word): NamedDevice {
  if (!word.expands) return word.text;
  // Text beside the substitution makes it something other than the device that was made.
  return word.created === undefined || word.created.expands || word.text !== '' ? null : { created: word.created.text };
}

function foundBy(words: Word[], depth: number): Found {
  const none: Found = { driven: [], created: [] };
  const shell = words.findIndex((word) => SHELLS.has(baseName(word)));
  if (shell !== -1 && words.slice(0, shell).every(mayPrecede)) {
    const script = words.findIndex((word, at) => at > shell && /^-\w*c$/.test(word.text));
    return script === -1 ? none : foundIn(words.slice(script + 1).map((word) => word.text).join(' '), depth + 1);
  }
  const name = createdBy(words);
  if (name !== undefined) return { driven: [], created: [name.expands ? null : name.text] };
  // An option before the subcommand (`--set`) means another set of devices.
  const [subcommand, ...rest] = simctlIn(words) ?? [];
  if (subcommand === undefined || !DRIVES.has(subcommand.text)) return none;
  const device = rest.find((word) => !word.text.startsWith('-'));
  return device === undefined ? none : { driven: [deviceIn(device)], created: [] };
}

/** Whether `word` may stand before a command that still runs: a runner, its options and their values, or a variable set for it. */
function mayPrecede(word: Word, at: number, words: Word[]): boolean {
  return RUNNERS.has(baseName(word)) || /^-/.test(word.text) || /^\w+=/.test(word.text) || /^\d+[smhd]?$/.test(word.text) || /^--?sdk$/.test(words[at - 1]?.text ?? '');
}

/** The simple commands in `script`, in the order they start, those inside `$(…)` and backquotes among them. */
function commandsIn(script: string, depth: number): Command[] {
  if (depth > MOST_NESTED) return [];
  const commands: Command[] = [];
  let words: Word[] = [];
  let piped = false;
  let word: Word | undefined;
  /** The ends of the here-documents whose text starts on the next line. */
  let hereDocs: string[] = [];
  let at = 0;

  const add = (text: string, expands = false) => {
    word ??= { text: '', expands: false };
    word.text += text;
    word.expands ||= expands;
  };
  const endWord = () => {
    if (word !== undefined) words.push(word);
    word = undefined;
  };
  const endCommand = () => {
    endWord();
    if (words.length === 0) return;
    commands.push({ words, piped });
    words = [];
    piped = false;
  };
  /** Reads the `$(…)` or backquoted command at `at`: its commands are found too, and what it prints is unknown, but for the device a `simctl create` makes. */
  const substitution = () => {
    const quoted = script[at] === '`';
    const start = at + (quoted ? 1 : 2);
    const end = quoted ? closing(script, start, '`') : closingParen(script, start);
    const inside = commandsIn(script.slice(start, end), depth + 1);
    commands.push(...inside);
    // Only the first thing to fill the word in may say what it is.
    const created = word?.expands !== true && inside.slice(1).every((each) => each.piped && FILTERS.has(baseName(each.words[0]))) ? createdBy(inside[0]?.words ?? []) : undefined;
    add('', true);
    if (created === undefined) delete word!.created;
    else word!.created = created;
    at = end + 1;
  };
  const substitutes = () => script[at] === '`' || script.startsWith('$(', at);

  while (at < script.length) {
    const char = script[at]!;
    if (char === '\\') {
      // A line carried on: the two halves are one.
      if (script[at + 1] !== '\n') add(script[at + 1] ?? '');
      at += 2;
    } else if (char === "'") {
      const end = closing(script, at + 1, "'", false);
      add(script.slice(at + 1, end));
      at = end + 1;
    } else if (char === '"') {
      add('');
      at += 1;
      while (at < script.length && script[at] !== '"') {
        if (substitutes()) substitution();
        else if (script[at] === '\\' && /["\\$`\n]/.test(script[at + 1] ?? '')) {
          if (script[at + 1] !== '\n') add(script[at + 1]!);
          at += 2;
        } else {
          add(script[at]!, expandsAt(script, at));
          at += 1;
        }
      }
      at += 1;
    } else if (substitutes()) substitution();
    else if (char === '#' && word === undefined) {
      while (at < script.length && script[at] !== '\n') at += 1;
    } else if (script.startsWith('<<', at) && !script.startsWith('<<<', at)) {
      const mark = hereDocAt(script, at);
      if (mark !== undefined) hereDocs.push(mark.end);
      endWord();
      at += mark?.length ?? 2;
    } else if (char === '\n') {
      endCommand();
      at += 1;
      for (const end of hereDocs) at = afterHereDoc(script, at, end);
      hereDocs = [];
    } else if (/[;|()]/.test(char) || (char === '&' && script[at - 1] !== '>' && script[at + 1] !== '>')) {
      endCommand();
      piped = char === '|' && script[at - 1] !== '|' && script[at + 1] !== '|';
      at += 1;
    } else if (/\s/.test(char)) {
      endWord();
      at += 1;
    } else {
      add(char, expandsAt(script, at));
      at += 1;
    }
  }
  endCommand();
  return commands;
}

/** Whether a variable starts at `at`, one of the shell's own (`$$`, `$?`) too. */
const expandsAt = (script: string, at: number) => script[at] === '$' && /[\w{@*$?!#-]/.test(script[at + 1] ?? '');

/** Where the next `mark` from `from` is, one after a backslash skipped if `escapes`; the end of `script` without one. */
function closing(script: string, from: number, mark: string, escapes = true): number {
  let at = from;
  while (at < script.length && script[at] !== mark) at += escapes && script[at] === '\\' ? 2 : 1;
  return Math.min(at, script.length);
}

/**
 * Where the `)` that closes a `$(` whose inside starts at `from` is, passing over what is quoted, commented or in a
 * here-document, and pairs inside. `depth` is how many quoted substitutions it is in.
 */
function closingParen(script: string, from: number, depth = 0): number {
  let open = 1;
  let hereDocs: string[] = [];
  let at = from;
  while (at < script.length) {
    const char = script[at]!;
    const mark = script.startsWith('<<', at) && !script.startsWith('<<<', at) ? hereDocAt(script, at) : undefined;
    if (mark !== undefined) {
      hereDocs.push(mark.end);
      at += mark.length;
      continue;
    }
    if (char === '\n' && hereDocs.length > 0) {
      at += 1;
      for (const end of hereDocs) at = afterHereDoc(script, at, end);
      hereDocs = [];
      continue;
    }
    if (char === '\\') at += 1;
    else if (char === "'") at = closing(script, at + 1, "'", false);
    else if (char === '"') at = closingQuote(script, at + 1, depth);
    else if (char === '#' && /[\s;(]/.test(script[at - 1] ?? '')) at = closing(script, at, '\n', false) - 1;
    else if (char === '(') open += 1;
    else if (char === ')' && --open === 0) return at;
    at += 1;
  }
  return script.length;
}

/** Where the `"` that closes a string whose inside starts at `from` is, passing over the substitutions in it. */
function closingQuote(script: string, from: number, depth: number): number {
  let at = from;
  while (at < script.length && script[at] !== '"') {
    if (script.startsWith('$(', at) && depth < MOST_NESTED) at = closingParen(script, at + 2, depth + 1) + 1;
    else at += script[at] === '\\' ? 2 : 1;
  }
  return Math.min(at, script.length);
}

/** The here-document announced by the `<<` at `at`: the line it ends with, and how long the announcement is. */
function hereDocAt(script: string, at: number): { end: string; length: number } | undefined {
  const mark = /<<-?[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|()<>'"]+))/y;
  mark.lastIndex = at;
  const found = mark.exec(script);
  return found === null ? undefined : { end: found[1] ?? found[2] ?? found[3]!, length: found[0].length };
}

/** Where the line after the here-document that starts at `from` and ends with a line `end` starts. */
function afterHereDoc(script: string, from: number, end: string): number {
  let at = from;
  while (at < script.length) {
    const next = script.indexOf('\n', at);
    const line = script.slice(at, next === -1 ? undefined : next);
    at = next === -1 ? script.length : next + 1;
    if (line.trim() === end) break;
  }
  return at;
}

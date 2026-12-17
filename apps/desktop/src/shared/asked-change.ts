// What a file tool's call would change, as the lines of a diff: what a permission prompt shows beside its Allow, and what
// the chat draws for an edit it made. Nothing is left out: an input not as expected has no change here, and reads raw.

import { plural } from '@agent-board/daemon/text-words';

export interface ChangeLine {
  /**
   * A line put in, taken out or kept as it is; a patch's own line about the ones after it (`mark`); or the app's words on
   * the change (`note`), which are never drawn as the file's text is.
   */
  kind: 'added' | 'removed' | 'kept' | 'mark' | 'note';
  text: string;
}

export interface AskedChange {
  lines: readonly ChangeLine[];
  /** How much it changes, for a row that is closed: "12 lines", "+3 −2", "2 edits, +3 −2". */
  counts: string;
}

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A text's lines; a line break at its end ends its last line and starts no other. */
const linesOf = (kind: ChangeLine['kind'], text: string): ChangeLine[] =>
  text === '' ? [] : text.replace(/\n$/, '').split('\n').map((line) => ({ kind, text: line }));

const note = (text: string): ChangeLine => ({ kind: 'note', text });

const count = (lines: readonly ChangeLine[], kind: ChangeLine['kind']): number => lines.filter((line) => line.kind === kind).length;
/** How many lines go in and come out: "+3 −2". */
export const inAndOut = (lines: readonly ChangeLine[]): string => `+${count(lines, 'added')} −${count(lines, 'removed')}`;

const NO_LAST_BREAK = note('No line break at the end');

/** A file's whole new text. */
function newFile(text: string): AskedChange {
  const lines = linesOf('added', text);
  const end = text === '' ? [note('The file would be empty')] : text.endsWith('\n') ? [] : [NO_LAST_BREAK];
  return { lines: [...lines, ...end], counts: plural(lines.length, 'line') };
}

/** What a notebook edit does to its cell: new text for it, as with no mode, a new cell, or the cell deleted. */
function cellChange(mode: unknown, text: unknown): AskedChange | undefined {
  if (mode === 'delete' && (text === undefined || typeof text === 'string')) {
    return { lines: [note('Deletes the cell'), ...(text ? [note('The text sent with it is not used')] : [])], counts: 'Deletes the cell' };
  }
  if (typeof text !== 'string' || (mode !== undefined && mode !== 'replace' && mode !== 'insert')) return undefined;
  const lines = linesOf('added', text);
  const inserts = mode === 'insert';
  const does = note(inserts ? 'Puts in a new cell' : "Replaces the cell's text, which is not shown here");
  const count = plural(lines.length, 'line');
  return { lines: [does, ...lines, ...(text === '' ? [note('The cell would be empty')] : [])], counts: inserts ? `New cell, ${count}` : count };
}

/** An edit's lines out, then in; a line break it adds or takes out at the end, which no line shows, is said. */
function editLines(out: string, into: string): ChangeLine[] {
  if (out === '' && into === '') return [note('No text to take out or put in')];
  if (out === '') return [...linesOf('added', into), ...(into.endsWith('\n') ? [] : [NO_LAST_BREAK])];
  const [had, has] = [out.endsWith('\n'), into.endsWith('\n')];
  const end = into === '' || had === has ? [] : [note(has ? 'Adds a line break at the end' : 'Takes out the line break at the end')];
  return [...linesOf('removed', out), ...linesOf('added', into), ...end];
}

const EDIT_FIELDS = new Set(['old_string', 'new_string', 'replace_all']);

/** Several edits of one file, each under its number; none if any of them has something these lines wouldn't show. */
function severalEdits(edits: unknown): AskedChange | undefined {
  if (!Array.isArray(edits) || edits.length === 0) return undefined;
  const lines: ChangeLine[] = [];
  for (const [index, edit] of edits.entries()) {
    if (!isFields(edit) || Object.keys(edit).some((name) => !EDIT_FIELDS.has(name))) return undefined;
    const { old_string: out, new_string: into, replace_all: all = false } = edit;
    if (typeof out !== 'string' || typeof into !== 'string' || typeof all !== 'boolean') return undefined;
    lines.push(note(`Edit ${index + 1} of ${edits.length}${all ? ', replaces every match in the file' : ''}`), ...editLines(out, into));
  }
  return { lines, counts: `${plural(edits.length, 'edit')}, ${inAndOut(lines)}` };
}

/** The change a file tool's call would make, and the fields of its input that it shows all of. */
export function changeOf(toolName: string, input: unknown): { change: AskedChange; fields: readonly string[] } | undefined {
  if (!isFields(input)) return undefined;
  switch (toolName) {
    case 'Write':
      return typeof input.content === 'string' ? { change: newFile(input.content), fields: ['content'] } : undefined;
    case 'NotebookEdit': {
      const change = cellChange(input.edit_mode, input.new_source);
      return change && { change, fields: ['new_source', 'edit_mode'] };
    }
    case 'Edit': {
      if (typeof input.old_string !== 'string' || typeof input.new_string !== 'string') return undefined;
      const lines = editLines(input.old_string, input.new_string);
      return { change: { lines, counts: inAndOut(lines) }, fields: ['old_string', 'new_string'] };
    }
    case 'MultiEdit': {
      const change = severalEdits(input.edits);
      return change && { change, fields: ['edits'] };
    }
    default:
      return undefined;
  }
}

/** A patch as Codex's `apply_patch` takes it: every line of it, the files it names, and those it deletes or moves. */
export interface PatchChange {
  change: AskedChange;
  files: readonly string[];
  deletes: readonly string[];
  moves: readonly { from: string; to: string }[];
}

const PATCH_LINES: Record<string, ChangeLine['kind']> = { '+': 'added', '-': 'removed', ' ': 'kept' };

const PATCH_HEADER = /^\*\*\* (Add File|Update File|Delete File|Move to): ?(.*)$/s;

/**
 * A header as Codex reads one: indented or not, but for within an update, where a line with a space before it is the
 * file's text, kept. Nothing after its path counts.
 */
const headerOf = (line: string, inUpdate: boolean) =>
  PATCH_HEADER.exec(line.replace(/\p{White_Space}+$/u, '').replace(inUpdate ? '' : /^\p{White_Space}+/u, ''));

/** A patch's change; undefined for text that names no file to change, or a blank one, which Codex refuses. */
export function patchChange(patch: string): PatchChange | undefined {
  const files = new Set<string>();
  const deletes: string[] = [];
  const moves: { from: string; to: string }[] = [];
  let inUpdate = false;
  /** The file whose update began on the line before, the one place a move of it can stand. */
  let updating: string | undefined;
  const lines = patch.replace(/\n$/, '').split('\n').map((line): ChangeLine => {
    const [, does, path = ''] = headerOf(line, inUpdate) ?? [];
    const from = updating;
    updating = does === 'Update File' ? path : undefined;
    if (does === 'Move to') {
      if (from !== undefined) moves.push({ from, to: path });
    } else if (does !== undefined) {
      inUpdate = does === 'Update File';
      files.add(path);
      if (does === 'Delete File') deletes.push(path);
    }
    const kind = does === undefined ? PATCH_LINES[line.charAt(0)] : undefined;
    return kind === undefined ? { kind: 'mark', text: line } : { kind, text: line.slice(1) };
  });
  if (files.size === 0 || files.has('') || moves.some(({ to }) => to === '')) return undefined;
  return { change: { lines, counts: inAndOut(lines) }, files: [...files], deletes, moves };
}

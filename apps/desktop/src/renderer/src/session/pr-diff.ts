// A PR tab's diff: a file's unified diff hunks, as GitHub gives them, line by line. Pure.

/** One line of a file's diff, with its line numbers on the side it is on. */
export type DiffLine =
  | { kind: 'hunk'; text: string }
  | { kind: 'context'; text: string; old: number; new: number }
  | { kind: 'deletion'; text: string; old: number }
  | { kind: 'addition'; text: string; new: number }
  /** git's "\ No newline at end of file". */
  | { kind: 'note'; text: string };

/** A hunk's header: where it starts on each side. */
const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The lines of a file's unified diff hunks, each numbered on its side. */
export function diffLines(patch: string): DiffLine[] {
  if (patch === '') return [];
  let old = 0;
  let next = 0;
  return patch.split('\n').map((line): DiffLine => {
    const hunk = HUNK.exec(line);
    if (hunk !== null) {
      old = Number(hunk[1]);
      next = Number(hunk[2]);
      return { kind: 'hunk', text: line };
    }
    const text = line.slice(1);
    if (line.startsWith('+')) return { kind: 'addition', text, new: next++ };
    if (line.startsWith('-')) return { kind: 'deletion', text, old: old++ };
    if (line.startsWith('\\')) return { kind: 'note', text: line };
    return { kind: 'context', text, old: old++, new: next++ };
  });
}

/**
 * The row of `lines` that shows line `line` of the file as it is now. None for a line the diff leaves out: a deletion
 * numbered so is another line, as the two sides' numbers part at the first change.
 */
export function lineIndex(lines: readonly DiffLine[], line: number): number | undefined {
  const index = lines.findIndex((each) => 'new' in each && each.new === line);
  return index === -1 ? undefined : index;
}

/** A place in a pull request's diff: a file, and a line of it if one is meant. */
export interface DiffPlace {
  file: string;
  line?: number;
}

/** What a jump to `place` lands on: the file, by its name now or before, and the line's row where the diff shows it. */
export function diffTarget(files: readonly { path: string; previousPath?: string; patch?: string }[], place: DiffPlace): { path: string; row?: number } | undefined {
  const file = files.find((each) => each.path === place.file) ?? files.find((each) => each.previousPath === place.file);
  if (file === undefined) return undefined;
  const row = file.patch === undefined || place.line === undefined ? undefined : lineIndex(diffLines(file.patch), place.line);
  return { path: file.path, ...(row === undefined ? {} : { row }) };
}

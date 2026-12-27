// The files a Codex edit touches, read from the patch its `apply_patch` permission request carries (ADR-0004).
import { resolve } from 'node:path';

/** The files a patch touches, as Codex names them where it asks: absolute, each once, sorted; and its grant in words. */
export interface CodexPatch {
  files: readonly string[];
  /** What allowing its edits for the session grants, for a button ("edits to src/a.ts"). */
  grant: string;
}

const HEADER = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/;

/** A patch for another environment than the agent's own: its paths are not of this machine. */
const ENVIRONMENT = /^\s*\*\*\* Environment ID:/m;

/** How many files a grant names; one of more says how many there are. */
const NAMED_FILES = 2;

/**
 * The patch a Codex permission request `payload` asks to apply, or null for any other call and for one whose files
 * can't be read. Its headers are read as Codex reads them: indented or not, but for within an update, where an indented
 * line is the file's text, and a move only straight after the header of its update. A move's target is a file it
 * touches too. Reading one wrong only withholds the session choice: Codex's own list of them must match
 * (`codexSessionKey`) before a key is typed.
 */
export function codexPatch(payload: Record<string, unknown>): CodexPatch | null {
  const { tool_name: tool, tool_input: input, cwd } = payload;
  if (tool !== 'apply_patch' || typeof cwd !== 'string' || typeof input !== 'object' || input === null) return null;
  const patch = (input as { command?: unknown }).command;
  if (typeof patch !== 'string' || ENVIRONMENT.test(patch)) return null;
  const named = new Set<string>();
  let inUpdate = false;
  let updateJustBegan = false;
  for (const line of patch.split('\n')) {
    const header: readonly string[] = HEADER.exec(inUpdate ? line.trimEnd() : line.trim()) ?? [];
    const [, does, path] = header;
    const moves = updateJustBegan;
    updateJustBegan = does === 'Update File';
    if (path === undefined || (does === 'Move to' && !moves)) continue;
    if (does !== 'Move to') inUpdate = does === 'Update File';
    named.add(path);
  }
  if (named.size === 0) return null;
  const files = [...new Set([...named].map((path) => resolve(cwd, path)))].sort();
  return { files, grant: named.size > NAMED_FILES ? `edits to these ${named.size} files` : `edits to ${[...named].join(', ')}` };
}

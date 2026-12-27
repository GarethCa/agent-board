import { imageProblem } from '../board/items/paste';

/** What a key does in the composer: sends the message, makes a new line in it, or nothing of the composer's own. */
export type ComposerKey = 'send' | 'newline' | undefined;

/**
 * Enter sends; Shift+Enter and Option+Enter make a new line, as in an agent's terminal. An Enter that ends an
 * input method's composition only ends it.
 */
export function composerKey(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'metaKey' | 'ctrlKey' | 'isComposing'>): ComposerKey {
  if (event.key !== 'Enter' || event.isComposing || event.metaKey || event.ctrlKey) return undefined;
  return event.shiftKey || event.altKey ? 'newline' : 'send';
}

/** Characters a shell reads specially: whitespace, quotes, its operators, globs and comments. */
const SHELL_SPECIAL = /[\s'"`\\$!&;|<>()*?[\]#{}]/g;

/**
 * A file's path as a terminal pastes a dropped file: each character a shell would read specially (a space, as in
 * `Application Support`) escaped with a backslash, so the harness reads it as one path. Letters of any script stay.
 */
export function droppedPath(path: string): string {
  return path.replace(SHELL_SPECIAL, (character) => `\\${character}`);
}

/**
 * The image files a paste brought, in order. None when it was text or something else, and none when it also carries
 * text: a copy from a spreadsheet or a document puts a picture beside its text, and the text is what was copied.
 */
export function pastedImages(data: Pick<DataTransfer, 'files' | 'getData'> | null): File[] {
  if (data === null || data.getData('text/plain') !== '') return [];
  return [...data.files].filter((file) => file.type.startsWith('image/'));
}

/** Keeps an image where an agent can read it: its shell-escaped path. Refuses one the app would refuse. */
export async function keepImage(file: File): Promise<string> {
  const problem = imageProblem(file);
  if (problem !== undefined) throw new Error(problem);
  return droppedPath(await window.agentBoard.agents.pasteImage(await file.arrayBuffer()));
}

/** Keeps `files` as `keepImage` does: their paths, in order. Refuses them all when it would refuse one. */
export async function keepPastedImages(files: File[]): Promise<string[]> {
  const problem = files.map((file) => imageProblem(file)).find((each) => each !== undefined);
  if (problem !== undefined) throw new Error(problem);
  const paths: string[] = [];
  for (const file of files) paths.push(await keepImage(file));
  return paths;
}

// What a whiteboard's history strip says each change did. No React here, so it is unit-tested.
import type { WhiteboardChange, WhiteboardItemKind, WhiteboardTouched } from '@agent-board/daemon/protocol';
import { authorName } from './sections';

/** What one with no words of its own is called, and several. */
const NOUNS: Record<WhiteboardItemKind, [one: string, many: string]> = {
  sticky: ['a note', 'notes'],
  text: ['some text', 'texts'],
  shape: ['a shape', 'shapes'],
  connector: ['a line', 'lines'],
  pen: ['a pen stroke', 'pen strokes'],
  section: ['a section', 'sections'],
  image: ['an image', 'images'],
  agent: ['an agent chip', 'agent chips'],
  mermaid: ['a diagram', 'diagrams'],
  markdown: ['a document', 'documents'],
  code: ['some code', 'pieces of code'],
};
/** The most things named in one line. */
const MAX_NAMED = 3;

/** "Daemon, Store and 2 lines", for what a change did one thing to: `count` in all, of which `touched` are known. */
function things(touched: readonly WhiteboardTouched[], count: number): string {
  const unnamed = Map.groupBy(touched.filter(({ name }) => name === ''), ({ kind }) => kind);
  const parts = [
    ...touched.filter(({ name }) => name !== '').map(({ name }) => ({ says: name, stands: 1 })),
    ...[...unnamed].map(([kind, all]) => ({ says: all.length === 1 ? NOUNS[kind][0] : `${all.length} ${NOUNS[kind][1]}`, stands: all.length })),
  ].slice(0, MAX_NAMED);
  const rest = count - parts.reduce((sum, { stands }) => sum + stands, 0);
  if (parts.length === 0) return count === 1 ? '1 thing' : `${count} things`;
  const says = [...parts.map((part) => part.says), ...(rest > 0 ? [`${rest} more`] : [])];
  return says.length === 1 ? says[0]! : `${says.slice(0, -1).join(', ')} and ${says.at(-1)}`;
}

/** What `change` did, after who did it: "added Daemon, Store and 2 lines". `undone` is the change it undid, if that is known. */
export function changeSays({ title, added, edited, removed, touched, undoes }: WhiteboardChange, undone?: WhiteboardChange): string {
  if (undoes !== null) {
    if (undone === undefined) return 'undid an earlier change';
    // Undoing an undo does the first one again.
    const { by } = undone;
    return `undid: ${by.kind === 'user' ? 'you' : authorName(by)} ${undone.undoes === null ? changeSays(undone) : 'undid a change'}`;
  }
  const did = (what: WhiteboardTouched['what'], count: number, verb: string) => (count === 0 ? [] : [`${verb} ${things(touched.filter((each) => each.what === what), count)}`]);
  const clauses = [...did('added', added, 'added'), ...did('edited', edited, 'changed'), ...did('removed', removed, 'deleted'), ...(title === null ? [] : [`named it “${title}”`])];
  return clauses.length === 0 ? 'changed nothing' : clauses.join('; ');
}

/** Why the picked change's "Undo this change" is off, or undefined when it isn't. */
export function undoOff(shown: WhiteboardChange): string | undefined {
  if (shown.undoneBy !== null) return 'This has been undone already';
  if (!shown.undoable) return 'Nothing of it is left to undo: it is too old, or has been changed since';
  return undefined;
}

/** What picking `change` is for, on its tick. */
export const pickSays = (change: WhiteboardChange): string => (undoOff(change) === undefined ? 'Pick it to see or undo it' : 'Pick it to see it');

/** The change the strip shows: the one picked, while there is one, or else the latest. `changes` are oldest first. */
export const shownChange = (changes: readonly WhiteboardChange[], picked: number | undefined): WhiteboardChange | undefined =>
  changes.find((each) => each.change === picked) ?? changes.at(-1);

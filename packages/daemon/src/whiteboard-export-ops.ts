// `agent-board whiteboard export`: the one way an agent's export becomes a file. It runs in the agent's own
// shell, held to its sandbox and permission prompts as its other commands are; a tool runs in the daemon, so none does this.
import { extname } from 'node:path';
import { BoardError, readCards, type BoardSession, type BoardView } from './board-ops.ts';
import { checkOut, checkOutFolder, outPlace, setupNamed, writeOut, writeOutFolder } from './export-out.ts';
import { plural } from './text-words.ts';
import { exportedPart } from './whiteboard-ops.ts';
import { apart, fileName, SOURCE_KINDS, sourcesIn } from './whiteboard-scope.ts';

const KINDS = { '.png': 'png', '.svg': 'svg', '.pdf': 'pdf', '.mmd': 'mermaid', '.md': 'markdown' } as const;
type ExportKind = (typeof KINDS)[keyof typeof KINDS];
export const EXPORT_ENDINGS = Object.keys(KINDS);

/** What a file called `out` is exported as, by its ending. */
export function exportKind(out: string): ExportKind | undefined {
  const ending = extname(out).toLowerCase();
  return Object.hasOwn(KINDS, ending) ? KINDS[ending as keyof typeof KINDS] : undefined;
}

const sizeText = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** What `work` with the disk makes, its refusals said as the command's own. */
function onDisk<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw new BoardError((error as Error).message);
  }
}

/** Exports the whiteboard `ref` names, or its `section`, to `out`, an absolute path whose ending `exportKind` knows. */
export async function exportWhiteboard(session: BoardSession, ref: string, { out, section, replace }: { out: string; section: string | undefined; replace: boolean }): Promise<BoardView> {
  const kind = exportKind(out)!;
  const { ask, name, items, scope } = await exportedPart(session, ref, section);
  // The daemon's word for where the caller works, not the caller's.
  const me = (await readCards(session)).agents.find((agent) => agent.sessionId === session.caller?.tileId);
  if (me === undefined) throw new BoardError('only an agent exports a whiteboard this way: export it from its ⋯ menu');
  const place = onDisk(() => outPlace(me.worktree, out, me.cwd));

  // Each is checked before the daemon is asked, which logs it as exported, and the write looks again.
  if (kind === 'mermaid' || kind === 'markdown') {
    const folderPlace = () => outPlace(me.worktree, out.slice(0, -extname(out).length), me.cwd);
    onDisk(() => (sourcesIn(scope, items, kind).length > 1 ? checkOutFolder(folderPlace()) : checkOut(place, replace)));
    const files = await session.client.call('board.whiteboardSource', { ...ask, kind });
    const [only] = files;
    if (files.length === 1 && only !== undefined) {
      onDisk(() => writeOut(place, Buffer.from(only.text), replace));
      return { text: `Wrote ${place.path}: the source of the one block in ${name}.`, json: { path: place.path } };
    }
    const folder = onDisk(folderPlace);
    const ending = SOURCE_KINDS[kind];
    // A block's own heading, which anyone may have written, never makes it a file an agent is set up by.
    const titles = files.map((file) => fileName(file.name, 'Source')).map((title) => (setupNamed(`${title}.${ending}`) === undefined ? title : `${title} source`));
    const names = apart(titles).map((each) => `${each}.${ending}`);
    onDisk(() => writeOutFolder(folder, files.map(({ text }, at) => ({ name: names[at]!, text }))));
    return { text: `Wrote ${plural(files.length, 'file')} in the new folder ${folder.path}: the source of each block in ${name}.\n${names.map((each) => `  ${each}`).join('\n')}`, json: { path: folder.path, files: names } };
  }

  onDisk(() => checkOut(place, replace));
  const { data, scale } = await session.client.call('board.exportWhiteboard', { ...ask, format: kind });
  const bytes = Buffer.from(data, 'base64');
  onDisk(() => writeOut(place, bytes, replace));
  const small = scale < 1 ? ` It is drawn at ${Number(scale.toFixed(2))}× to fit.` : '';
  return { text: `Wrote ${place.path} (${sizeText(bytes.length)}): ${name}.${small}`, json: { path: place.path, bytes: bytes.length, scale } };
}

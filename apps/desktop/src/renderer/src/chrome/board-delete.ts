import type { Agent, BoardItem, Shell, Zone } from '@agent-board/daemon/protocol';
import { listed, plural } from '@agent-board/daemon/text-words';

/** Each board's delete has a toast of its own, so a second delete keeps the first one's Undo. */
export const deleteToastId = (boardId: string) => `board delete ${boardId}`;

/** What is on a board, for Delete's confirm: its agents (`live` of them not ended), shell tiles, zones and items. */
export interface BoardContents {
  agents: number;
  live: number;
  shells: number;
  zones: number;
  items: number;
  /** Whether every item is a note, so the confirm says notes rather than items. */
  notesOnly: boolean;
}

/** A sentence with its count in bold, as the confirm draws it. */
export interface DeleteSentence {
  before: string;
  strong: string;
  rest: string;
}

/**
 * What is on board `id` of every board's lists. A tab goes with its owner and is not counted; a huddle's helper is an
 * agent of its own, which a close or a move takes too.
 */
export function boardContents(id: string, lists: { agents: readonly Agent[]; shells: readonly Shell[]; zones: readonly Zone[]; items: readonly BoardItem[] }): BoardContents {
  const agents = lists.agents.filter((agent) => agent.boardId === id);
  const items = lists.items.filter((item) => item.boardId === id && item.huddle === null);
  return {
    agents: agents.length,
    live: agents.filter((agent) => agent.endedAt === null || agent.state === 'hibernated').length,
    shells: lists.shells.filter((shell) => shell.boardId === id && shell.owner === null).length,
    zones: lists.zones.filter((zone) => zone.boardId === id).length,
    items: items.length,
    notesOnly: items.every((item) => item.kind === 'sticky'),
  };
}

/** Whether Delete must ask what becomes of the board's agents and shells: move them or close them. */
export function asksMoveOrClose(contents: BoardContents): boolean {
  return contents.agents + contents.shells > 0;
}

/** Its zones and items, named: "2 zones and 5 notes". */
function zonesAndItems(contents: BoardContents): string[] {
  return [
    ...(contents.zones > 0 ? [plural(contents.zones, 'zone')] : []),
    ...(contents.items > 0 ? [contents.notesOnly ? plural(contents.items, 'note') : plural(contents.items, 'item')] : []),
  ];
}

/**
 * The confirm's line for a board with agents or shells: "It has **3 live agents**, 1 shell and 5 notes." The bold part is
 * its agents (live ones called so when every one is), else its shells.
 */
export function deleteLiveSentence(contents: BoardContents): DeleteSentence {
  const agents = contents.agents === 0 ? undefined : contents.live === contents.agents ? plural(contents.agents, 'live agent') : plural(contents.agents, 'agent');
  const shells = contents.shells === 0 ? undefined : plural(contents.shells, 'shell');
  const [strong, ...others] = [agents, shells].filter((part) => part !== undefined);
  const rest = [...others, ...zonesAndItems(contents)];
  return { before: 'It has ', strong: strong!, rest: rest.length === 0 ? '.' : `${rest.length === 1 ? ' and ' : ', '}${listed(rest)}.` };
}

/** The confirm's line for a board with no agents or shells: "No live agents. Its 4 notes go too." */
export function deletePlainSentence(contents: BoardContents): string {
  const goes = zonesAndItems(contents);
  return goes.length === 0 ? 'Nothing is on it.' : `No live agents. Its ${listed(goes)} go${goes.length === 1 && goes[0]!.startsWith('1 ') ? 'es' : ''} too.`;
}

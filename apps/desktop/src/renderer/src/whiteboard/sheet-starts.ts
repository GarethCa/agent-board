// The ways to start a blank whiteboard: a card put on it, or an agent asked to draw. No React component here, so it is
// unit-tested.
import type { Agent, Whiteboard } from '@agent-board/daemon/protocol';
import type { WhiteboardStart } from '../../../preload/api';
import { shared } from '../board/items/queue-board';

/** The cards one is started with. */
export type StartKind = WhiteboardStart;

/** Who can be asked to draw on a whiteboard on board `boardId`: the agents running there, by name. All that run before it is known. */
export const agentsToAsk = (agents: readonly Agent[], boardId: string | undefined): Agent[] =>
  agents.filter((agent) => agent.endedAt === null && (boardId === undefined || agent.boardId === boardId)).sort((a, b) => a.name.localeCompare(b.name));

/**
 * What an agent asked to draw on a whiteboard is sent: which one, by the ref its tools take, and the user's words. Not
 * its title: an agent can write that, and the message is read as the user's own words.
 */
export const askMessage = ({ id }: Pick<Whiteboard, 'id'>, text: string): string => `Draw into whiteboard:${id.slice(0, 8)}: ${text.trim()}`;

/** How long a start waits for its sheet to open: one that never did must not surprise whoever opens it later. */
export const START_WAITS_MS = 10_000;

interface Start {
  id: string;
  kind: StartKind;
  at: number;
}
const asked = shared<Start>();

/** Has the sheet of whiteboard `id`, open or about to be, start with a card of `kind`. */
export const askStart = (id: string, kind: StartKind): void => asked.set({ id, kind, at: Date.now() });
/** The start asked of whiteboard `id`, which only the first to take it gets. */
export function takeStart(id: string): StartKind | undefined {
  const start = asked.get();
  if (start?.id !== id) return undefined;
  asked.set(undefined);
  return Date.now() - start.at < START_WAITS_MS ? start.kind : undefined;
}
/** The start waiting to be taken, if any. */
export const useAskedStart = asked.use;

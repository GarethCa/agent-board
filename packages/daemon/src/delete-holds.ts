/**
 * Deleted sessions held behind an Undo: an ended agent or shell the app deletes without asking leaves the board at once,
 * and is removed only once its time is up. Until then nothing of it is touched: its rows, its transcript, its lines
 * and its place are as they were, and only the daemon's own code can see it. The holds are in memory: a daemon that
 * stops removes what they hold first, and one that crashes leaves each session whole, back on the board at the next start.
 */
import { randomBytes } from 'node:crypto';
import type { Clock } from './clock.ts';
import { invalidParams } from './params.ts';
import { TILE_DELETE_UNDO_MS, type Agent, type DaemonEvent, type Shell } from './protocol.ts';

/** What leaves the board with a deleted tile: the tile, its tabs, and the agents that go with it. */
export interface HeldTiles {
  agents: Pick<Agent, 'sessionId' | 'boardId'>[];
  shells: Pick<Shell, 'id' | 'boardId'>[];
}

/** The agent or shell that was deleted: its id, and its name to tell the user by. */
export interface Deleted {
  id: string;
  name: string;
}

export interface DeleteHoldOptions {
  clock: Clock;
  /** Tells the clients alone: to the rest of the daemon a held session is still there. */
  tellClients(event: DaemonEvent): void;
  /** Tells everyone of an agent or a shell again, as it is now; nothing if it is gone. */
  announceAgent(sessionId: string): void;
  announceShell(shellId: string): void;
  /** Whether the agent, or a pane of the shell, runs. */
  agentRuns(sessionId: string): boolean;
  shellRuns(shellId: string): boolean;
  log(line: string): void;
}

export interface DeleteHolds {
  /**
   * Takes `tiles`, which `deleted` goes with, off the board, and calls `remove` once their time is up. The answer puts
   * them back until then, but for any that an earlier delete holds: those stay that one's.
   */
  hold(deleted: Deleted, tiles: HeldTiles, remove: () => Promise<unknown>): string;
  /**
   * Whether a delete of `id`, held or not, takes the agent `other` along: not one that another delete held first, which
   * goes or comes back by that one alone, nor one put back since by its Undo.
   */
  takes(id: string, other: string): boolean;
  /** The undo of the delete that holds the agent or shell `id`, while it can still be undone. */
  undoOf(id: string): string | undefined;
  /** Puts back what `undo` holds, or has put back already; fails with `invalidParams` once it is going or gone. */
  undo(undo: string): void;
  /** Whether the agent or shell `id` is held, so off the board to all but the daemon itself. */
  holds(id: string): boolean;
  /** Whether the clients hear `event`: not of a held tile. One that something started again is back on the board first. */
  heard(event: DaemonEvent): boolean;
  /** Removes now what each delete that holds an agent or shell `which` picks does, all by default, and waits for one already going. */
  finish(which?: (id: string) => boolean): Promise<void>;
}

interface Hold {
  undo: string;
  deleted: Deleted;
  tiles: HeldTiles;
  remove: () => Promise<unknown>;
  cancel: () => void;
  /** Its removal, once it is under way: too late to undo. */
  removing?: Promise<void>;
}

export function createDeleteHolds(options: DeleteHoldOptions): DeleteHolds {
  const { clock, tellClients, log } = options;
  const holds = new Map<string, Hold>();
  /** The delete that holds each agent and shell, by its id: the first, where two would. */
  const holding = new Map<string, Hold>();
  /** The undos of what is back on the board: asked of one again, there is nothing left to do. */
  const back = new Set<string>();
  const idsOf = ({ agents, shells }: HeldTiles) => [...agents.map((agent) => agent.sessionId), ...shells.map((shell) => shell.id)];

  /** Lets go of what `hold` holds, and tells everyone of what is still there. */
  const release = (hold: Hold) => {
    hold.cancel();
    holds.delete(hold.undo);
    for (const id of idsOf(hold.tiles)) holding.delete(id);
    for (const { sessionId } of hold.tiles.agents) options.announceAgent(sessionId);
    for (const { id } of hold.tiles.shells) options.announceShell(id);
  };
  /** Puts back what `hold` holds, for good. */
  const putBack = (hold: Hold) => {
    back.add(hold.undo);
    release(hold);
  };

  const removeNow = (hold: Hold): Promise<void> => {
    hold.cancel();
    return (hold.removing ??= (async () => {
      try {
        await hold.remove();
        release(hold);
      } catch (error) {
        const reason = (error as Error).message;
        log(`kept ${hold.deleted.name} rather than delete it: ${reason}`);
        // What a refused delete left is back on the board, and then the clients hear why.
        putBack(hold);
        tellClients({ type: 'tile.deleteRefused', ...hold.deleted, reason });
      }
    })());
  };

  return {
    hold(deleted, going, remove) {
      // What an earlier delete holds stays its own to remove or put back.
      const tiles = { agents: going.agents.filter(({ sessionId }) => !holding.has(sessionId)), shells: going.shells.filter(({ id }) => !holding.has(id)) };
      const undo = `del_${randomBytes(9).toString('base64url')}`;
      const hold: Hold = { undo, deleted, tiles, remove, cancel: clock.setTimer(() => void removeNow(hold), TILE_DELETE_UNDO_MS) };
      holds.set(undo, hold);
      for (const id of idsOf(tiles)) holding.set(id, hold);
      for (const { sessionId, boardId } of tiles.agents) tellClients({ type: 'agent.removed', sessionId, boardId });
      for (const { id, boardId } of tiles.shells) tellClients({ type: 'shell.removed', shellId: id, boardId });
      return undo;
    },
    takes: (id, other) => holding.get(other) === holding.get(id),
    undoOf(id) {
      const hold = holding.get(id);
      return hold === undefined || hold.removing !== undefined ? undefined : hold.undo;
    },
    undo(undo) {
      if (back.has(undo)) return;
      const hold = holds.get(undo);
      if (hold === undefined || hold.removing !== undefined) throw invalidParams('its ten seconds are up');
      putBack(hold);
    },
    holds: (id) => holding.has(id),
    heard(event) {
      const id =
        event.type === 'agent.updated' ? event.agent.sessionId
        : event.type === 'shell.updated' ? event.shell.id
        : event.type === 'agent.removed' ? event.sessionId
        : event.type === 'shell.removed' ? event.shellId
        : undefined;
      const hold = id === undefined ? undefined : holding.get(id);
      if (hold === undefined) return true;
      const { agents, shells } = hold.tiles;
      const running = agents.some((agent) => options.agentRuns(agent.sessionId)) || shells.some((shell) => options.shellRuns(shell.id));
      if (hold.removing !== undefined || !running) return false;
      log(`kept ${hold.deleted.name} rather than delete it: it was started again`);
      putBack(hold);
      return true;
    },
    async finish(which = () => true) {
      await Promise.all([...holds.values()].filter((hold) => idsOf(hold.tiles).some(which)).map(removeNow));
    },
  };
}

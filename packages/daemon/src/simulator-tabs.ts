// The tab a huddle gets for a simulator one of its agents drives, in place of the tile of `simulator-tiles.ts`: the
// device goes in its chat's window layout, where the huddle's pop-up shows it as a tab. Stands between the tiles and the
// daemon's calls, so which command drove which device is worked out in one place. The tab goes once its device is off.
// The user moves the phone between the two: out of the pop-up onto a tile of its own, and back.
import type { DatabaseSync } from 'node:sqlite';
import type { Size } from './board-layout.ts';
import { keyedQueue } from './keyed-queue.ts';
import type { PlacementTurn } from './orchestrator-layout.ts';
import { invalidParams, paramsObject, stringParam } from './params.ts';
import { RpcMethodError, type RpcHandlers } from './rpc.ts';
import {
  SIMULATOR_ERROR,
  SIMULATOR_TILE_SIZE,
  type Agent,
  type BoardItem,
  type BoardPlace,
  type DaemonCall,
  type DaemonMethod,
  type DaemonMethods,
  type SimulatorDevice,
  type SimulatorDriver,
  type SimulatorItemData,
  type SimulatorsState,
  type WindowOwner,
} from './protocol.ts';
import { paneOfSurface, surfaceKey, windowPanes, type SimulatorSurface, type WindowLayout } from './window-layout.ts';

/** The calls that take a tab out of a window: the window's own save of its layout, and a move out of it. */
type LayoutMethods = Pick<DaemonMethods, 'shell.windowLayout' | 'shell.setWindowLayout' | 'shell.moveSurface'>;

export interface SimulatorTabsOptions {
  db: DatabaseSync;
  log(message: string): void;
  call: DaemonCall;
  agent(sessionId: string): Agent | undefined;
  /** The device the simulator tile `id` shows. */
  shownBy(id: unknown): string | undefined;
  /** `driver` drove device `udid`, on a tile or in a tab. */
  drove(udid: string, driver: SimulatorDriver): void;
  /** Where a tile of `size` goes beside the tile of `sessionId`; undefined for one not on the board. */
  place(sessionId: string, size: Size): Promise<BoardPlace | undefined>;
  placementTurn: PlacementTurn;
}

/** The moves of a phone between its huddle's pop-up and the board. */
type MoveMethods = Pick<DaemonMethods, 'simulators.putOnBoard' | 'simulators.bringBack'>;

export interface SimulatorTabs {
  /** The daemon's calls as the tiles make them: a tile about to be shown by itself for a huddle's agent becomes its huddle's tab. */
  readonly call: DaemonCall;
  /** The shells' calls, with a simulator's tab closed in an agent's window noted as they are served. */
  noting<Context>(handlers: RpcHandlers<LayoutMethods, Context>): Pick<RpcHandlers<LayoutMethods, Context>, 'shell.setWindowLayout' | 'shell.moveSurface'>;
  /**
   * The simulators as just listed: one that is off leaves every agent's window, open or not, and may come back to one
   * that closed its tab.
   */
  listed(simulators: SimulatorsState): void;
  /** Makes the tiles that came from a huddle gone since the user's own, with no pop-up to go back to. */
  freeOfGone(): Promise<void>;
  /** The calls that move a phone out of a huddle's pop-up onto the board, and back. */
  handlers<Context>(): RpcHandlers<MoveMethods, Context>;
}

type SimulatorTile = Omit<BoardItem, 'data'> & { data: SimulatorItemData };

const isOn = ({ state }: SimulatorDevice): boolean => state === 'booted' || state === 'booting';

const simulatorsIn = (layout: WindowLayout | null): SimulatorSurface[] =>
  layout === null ? [] : windowPanes(layout).flatMap((pane) => pane.tabs.filter((tab) => tab.kind === 'simulator'));

export function createSimulatorTabs(options: SimulatorTabsOptions): SimulatorTabs {
  const { db, log } = options;
  const selectHolders = db.prepare(`SELECT owner_id FROM window_layouts WHERE owner_kind = 'agent' AND layout LIKE '%"simulator"%' ORDER BY rowid`);
  /** The simulator tiles on every board, the huddles' own too. */
  const allTiles = async (): Promise<SimulatorTile[]> =>
    (await options.call('item.list', { allBoards: true })).flatMap((item) => (item.kind === 'simulator' ? [{ ...item, data: item.data as unknown as SimulatorItemData }] : []));
  const tilesOf = async (udid: string): Promise<SimulatorTile[]> => (await allTiles()).filter(({ data }) => data.udid === udid);
  /** Each device's moves, one at a time, whichever huddles ask. */
  const moving = keyedQueue();
  /** The devices that are on, as last listed. */
  let on = new Set<string>();
  /** The agents whose windows each device's tab was closed in since it came on. */
  const closed = new Map<string, Set<string>>();

  const noteClosed = (owner: WindowOwner, udids: readonly string[]) => {
    if (owner.kind !== 'agent') return;
    // One that is off leaves its windows by itself: that is no close.
    for (const udid of udids) if (on.has(udid)) closed.set(udid, (closed.get(udid) ?? new Set()).add(owner.id));
  };

  /** Takes the devices that are off out of the agents' windows as kept: one that is open has perhaps done so itself. */
  const clearOff = async (): Promise<void> => {
    for (const { owner_id: id } of selectHolders.all() as { owner_id: string }[]) {
      const owner: WindowOwner = { kind: 'agent', id };
      for (const surface of simulatorsIn(await options.call('shell.windowLayout', { owner }))) {
        // One put on the board, from any huddle, keeps its tab, for the phone to come back to.
        if (on.has(surface.udid) || (await tilesOf(surface.udid)).some(({ data }) => data.huddle != null)) continue;
        await options.call('shell.moveSurface', { surface, from: owner, to: null }).catch((error: unknown) => log(`could not close the tab of simulator ${surface.udid}: ${(error as Error).message}`));
      }
    }
  };

  /** The chat of the huddle `sessionId` is in; undefined for an agent in none, or whose chat has gone. */
  const chatOf = (sessionId: string): string | undefined => {
    const agent = options.agent(sessionId);
    const chat = agent === undefined || agent.huddleChat ? agent?.sessionId : agent.huddle;
    return chat == null ? undefined : options.agent(chat)?.sessionId;
  };

  const show = async (udid: string, chat: string): Promise<void> => {
    const surface: SimulatorSurface = { kind: 'simulator', udid };
    const owner = { kind: 'agent', id: chat } as const;
    const layout = await options.call('shell.windowLayout', { owner });
    const shown = layout !== null && paneOfSurface(layout, surfaceKey(surface)) !== undefined;
    if (!shown && closed.get(udid)?.has(chat) !== true) await options.call('shell.moveSurface', { surface, from: null, to: { owner } });
  };

  /** The agent whose window's tab is moved: the chat of the huddle of `sessionId`, or that agent itself in none. */
  const ownerOf = (sessionId: string): Agent => {
    const agent = options.agent(chatOf(sessionId) ?? sessionId);
    if (agent === undefined) throw invalidParams(`there is no agent ${sessionId}`);
    return agent;
  };

  const moveParams = (params: unknown) => {
    const read = paramsObject(params);
    return { udid: stringParam(read, 'udid'), owner: ownerOf(stringParam(read, 'sessionId')) };
  };

  const putOnBoard = (udid: string, owner: Agent): Promise<BoardItem> =>
    options.placementTurn(owner.zoneId, async () => {
      const layout = await options.call('shell.windowLayout', { owner: { kind: 'agent', id: owner.sessionId } });
      if (!simulatorsIn(layout).some((surface) => surface.udid === udid)) throw invalidParams(`simulator ${udid} is no tab of ${owner.name}`);
      // Not `byItself`: it is the user's now, and never turns into a tab or shows another device by itself.
      const from = { huddle: { sessionId: owner.sessionId, name: owner.name }, byItself: null };
      const tiles = await tilesOf(udid);
      // One the user has beside the huddles stays where it is. One on another board or level, or out from another
      // huddle, can't be seen from here or is another's: it makes way for one beside this huddle.
      const there = tiles.find(({ huddle, boardId, data }) => huddle === null && boardId === owner.boardId && (data.huddle == null || data.huddle.sessionId === owner.sessionId));
      const others = tiles.filter((tile) => tile !== there);
      const clearOthers = async () => {
        for (const { id } of others) await options.call('item.delete', { id });
      };
      if (there !== undefined) {
        const kept = await options.call('item.update', { id: there.id, data: from });
        await clearOthers();
        return kept;
      }
      const device = (await options.call('simulators.list', undefined)).devices.find((each) => each.udid === udid);
      if (device === undefined) throw invalidParams(`there is no simulator ${udid}`);
      const data: SimulatorItemData = { udid, deviceName: device.name, lastDriver: device.lastDriver ?? null, ...from };
      const spot = (await options.place(owner.sessionId, SIMULATOR_TILE_SIZE)) ?? { zoneId: owner.zoneId, x: 0, y: 0, boardId: owner.boardId };
      const made = await options.call('item.create', { kind: 'simulator', ...spot, ...SIMULATOR_TILE_SIZE, data: { ...data } });
      await clearOthers();
      return made;
    });

  const bringBack = async (udid: string, owner: Agent): Promise<null> => {
    // Out from any huddle: every one with it as a tab shows it as away, and may ask for it.
    const out = (await tilesOf(udid)).filter(({ data }) => data.huddle != null);
    if (out.length === 0) return null;
    const device = (await options.call('simulators.list', undefined)).devices.find((each) => each.udid === udid);
    // A window keeps no tab of one that is off, so the phone would be in neither place.
    if (device === undefined || !isOn(device)) throw new RpcMethodError(SIMULATOR_ERROR.notBooted, `${device?.name ?? out[0]!.data.deviceName} is off: boot it first, then bring it back`);
    // Asked for by the user, so a tab closed meanwhile comes back. It is there before the tile goes: the phone is never in neither place.
    closed.get(udid)?.delete(owner.sessionId);
    await show(udid, owner.sessionId);
    for (const { id } of out) await options.call('item.delete', { id });
    return null;
  };

  /** Shows the tile that `data` is for as a tab instead, if a huddle's agent drove it; false when it stays a tile. */
  const asTab = async (data: Partial<SimulatorItemData>): Promise<boolean> => {
    const { udid, lastDriver, byItself } = data;
    if (byItself !== true || udid === undefined || lastDriver == null) return false;
    const chat = chatOf(lastDriver.sessionId);
    if (chat === undefined) return false;
    await show(udid, chat);
    return true;
  };

  return {
    async call<M extends DaemonMethod>(method: M, params: DaemonMethods[M]['params']): Promise<DaemonMethods[M]['result']> {
      if (method !== 'item.create' && method !== 'item.update') return options.call(method, params);
      const { id, data = {} } = params as { id?: string; data?: Partial<SimulatorItemData> };
      const udid = data.udid ?? options.shownBy(id);
      if (udid !== undefined && data.lastDriver != null) options.drove(udid, data.lastDriver);
      // The tiles use nothing of the item they make, so a tab in its place answers with none.
      return (await asTab(data)) ? (undefined as unknown as DaemonMethods[M]['result']) : options.call(method, params);
    },
    noting: (handlers) => ({
      async 'shell.setWindowLayout'(params, context) {
        // Read by the shells' own calls first, which refuse params that aren't right.
        const before = await handlers['shell.windowLayout'](params, context);
        const kept = await handlers['shell.setWindowLayout'](params, context);
        const left = new Set(simulatorsIn(kept).map(({ udid }) => udid));
        noteClosed(params.owner, simulatorsIn(before).flatMap(({ udid }) => (left.has(udid) ? [] : [udid])));
        return kept;
      },
      async 'shell.moveSurface'(params, context) {
        const moved = await handlers['shell.moveSurface'](params, context);
        const { surface, from, to } = params;
        if (surface.kind === 'simulator' && from !== null && to === null) noteClosed(from, [surface.udid]);
        return moved;
      },
    }),
    listed({ devices }) {
      // None listed yet, or no Xcode to list them: nothing says a device is off.
      if (devices.length === 0) return;
      on = new Set(devices.filter(isOn).map(({ udid }) => udid));
      for (const udid of closed.keys()) if (!on.has(udid)) closed.delete(udid);
      void clearOff().catch((error: unknown) => log(`could not close the tabs of simulators that are off: ${(error as Error).message}`));
    },
    async freeOfGone() {
      for (const { id, data } of await allTiles()) {
        if (data.huddle != null && options.agent(data.huddle.sessionId) === undefined) await options.call('item.update', { id, data: { huddle: null } });
      }
    },
    handlers: () => ({
      'simulators.putOnBoard': async (params) => {
        const { udid, owner } = moveParams(params);
        return moving(udid, () => putOnBoard(udid, owner));
      },
      'simulators.bringBack': async (params) => {
        const { udid, owner } = moveParams(params);
        return moving(udid, () => bringBack(udid, owner));
      },
    }),
  };
}

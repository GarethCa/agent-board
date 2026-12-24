// The simulator tiles agents get by themselves: an agent's hooks say it ran a command that boots, installs on or launches
// on a simulator (`simctl-command.ts`), Xcode's list says which booted device that is, and the device gets a tile right
// of that agent, or the tile it has says who drove it last. A tile made here whose device has shut down is used again. Nothing polls: simctl is asked once for each such command, once more before one that makes the device it drives, and as a tile is removed.
import type { DatabaseSync } from 'node:sqlite';
import type { Size } from './board-layout.ts';
import type { Clock } from './clock.ts';
import type { PlacementTurn } from './orchestrator-layout.ts';
import { SIMULATOR_TILE_SIZE, type Agent, type BoardPlace, type DaemonCall, type SimulatorDevice, type SimulatorItemData } from './protocol.ts';
import { simulatorsCreated, simulatorsDriven, type NamedDevice } from './simctl-command.ts';

export interface SimulatorTilesOptions {
  db: DatabaseSync;
  call: DaemonCall;
  /** Where a tile of `size` goes beside the agent's; undefined for an agent with no tile. */
  place(sessionId: string, size: Size): Promise<BoardPlace | undefined>;
  placementTurn: PlacementTurn;
  agent(sessionId: string): Agent | undefined;
  /** Whether agents' simulators are shown by themselves: Settings' `placeSimulatorTiles`. */
  on(): boolean;
  clock: Clock;
  /** The simulators there are, on or not; undefined with no Xcode. */
  udids(): Promise<ReadonlySet<string> | undefined>;
  log(message: string): void;
}

/** A shell command an agent's hooks report. */
export interface AgentCommand {
  sessionId: string;
  command: string;
  /** The harness's id for the call, the same before and after it. */
  callId: string | undefined;
  /** The agent's subagent that runs it; undefined for the agent itself. */
  subagent: string | undefined;
}

export interface SimulatorTiles {
  /**
   * The agent is about to run `command`. For one that makes a simulator and drives it, resolves once the simulators
   * there are before it are known, or after `SNAPSHOT_HOLD_MS`: the command waits for that. Undefined for any other.
   */
  starting(command: AgentCommand): Promise<void> | undefined;
  /** The agent ran `command`: any simulator it drove gets its tile, or its tile the agent's name. `goesOn`: it still runs, in the background. */
  ran(command: AgentCommand, goesOn: boolean): void;
  /**
   * The turn of the agent, or of its `subagent`, is over, or a new one began: a command of its that nothing said the end
   * of (denied, interrupted) isn't running, unless it was left in the background. A Codex agent's may be: Codex says
   * nothing of a command still running in its session, and a message sent mid-turn looks like a new turn.
   */
  turnEnded(sessionId: string, subagent: string | undefined): void;
  /** The agent's process ended, and its commands with it. */
  sessionEnded(sessionId: string): void;
  /** The device that board item `id` shows, if it is a simulator tile. */
  shownBy(id: unknown): string | undefined;
  /** The device that goes off the board with item `id`: none for a tile from a huddle's pop-up, whose phone is back in its tab there. */
  goneWith(id: unknown): string | undefined;
  /** The user, or an agent, took the tile of device `udid` off the board: none comes back by itself while it stays on. With the setting off this is not remembered, as none would come back. */
  removed(udid: string): void;
  /** Changes no more tiles, as the daemon shuts down. */
  close(): void;
}

/** The longest a command waits for the simulators to be listed: under the 5 s a harness gives its hook. */
const SNAPSHOT_HOLD_MS = 3_000;
/**
 * How long a command whose end may never be told counts as running: one left in the background (or that may be, in Codex),
 * or a subagent's, as a subagent cut off with its agent's turn says nothing. Any other counts until it, its turn or its
 * agent ends.
 */
const LONGEST_UNSEEN_MS = 60 * 60_000;

/** A command that makes simulators, from before it runs until its own are looked for. */
interface Making {
  sessionId: string;
  subagent: string | undefined;
  /** `running`; `left` in the background; `ended`, its own being looked for. */
  stage: 'running' | 'left' | 'ended';
  /** When it started, or was left in the background. */
  since: number;
  /** The names it gives them; null for one only the shell knows. */
  names: (string | null)[];
  /** The udids there were before it ran; undefined if they couldn't be listed or weren't asked for. */
  before: Promise<ReadonlySet<string> | undefined>;
  /** Another agent's command that may make one of the same name ran at the same time: a new device may be either's. */
  contested: boolean;
}

interface Tile {
  id: string;
  data: SimulatorItemData;
}

export function createSimulatorTiles(options: SimulatorTilesOptions): SimulatorTiles {
  const selectTiles = options.db.prepare("SELECT id, data FROM board_items WHERE kind = 'simulator' ORDER BY rowid");
  /** The last command's work. One at a time, in the order they ran: so a device gets one tile, and the last to drive it is the last named. */
  let last = Promise.resolve();
  let closed = false;
  /** The devices whose tile was removed while they were on, until they are seen off. */
  const hidden = new Set<string>();

  /** The commands that make simulators and are running, by agent and call. */
  const making = new Map<string, Making>();
  const keyOf = ({ sessionId, command, callId }: AgentCommand) => JSON.stringify([sessionId, callId ?? command]);

  const mayShareName = (one: Making, other: Making) =>
    one.names.some((name) => name === null || other.names.includes(name)) || other.names.includes(null);

  const tiles = (): Tile[] => (selectTiles.all() as { id: string; data: string }[]).map(({ id, data }) => ({ id, data: JSON.parse(data) as SimulatorItemData }));

  /**
   * The device among those `on` that a command by the agent meant by `named` (see `simulatorsDriven`). Where several fit
   * (`booted` with two booted), or only the shell knows which (null), the one this agent drove last; undefined when that
   * doesn't settle it: the only one booted may be someone else's.
   */
  const deviceNamed = (named: string | null, on: SimulatorDevice[], sessionId: string): SimulatorDevice | undefined => {
    const fits = named === null || named === 'booted' ? on : on.filter((device) => device.name === named || device.udid.toLowerCase() === named.toLowerCase());
    if (named !== null && fits.length <= 1) return fits[0];
    // The devices say it of one shown as a huddle's tab, which has no tile; the tiles, of one driven before the daemon started.
    const driven = new Set(tiles().flatMap(({ data }) => (data.lastDriver?.sessionId === sessionId ? [data.udid] : [])));
    const own = fits.filter((device) => device.lastDriver?.sessionId === sessionId || driven.has(device.udid));
    return own.length === 1 ? own[0] : undefined;
  };

  /**
   * Shows `device`, of those `on`, as driven by `agent`: on the tiles it has, else on the one made for a simulator of this
   * agent's that has since shut down (so one that boots a new simulator each run doesn't pile them up), else on a new one.
   */
  const show = async (device: SimulatorDevice, agent: Agent, on: SimulatorDevice[]): Promise<void> => {
    const lastDriver = { sessionId: agent.sessionId, name: agent.name };
    const shown = tiles().filter(({ data }) => data.udid === device.udid);
    for (const { id, data } of shown) {
      if (data.lastDriver?.sessionId !== lastDriver.sessionId || data.lastDriver.name !== lastDriver.name) await options.call('item.update', { id, data: { lastDriver } });
    }
    if (shown.length > 0) hidden.delete(device.udid);
    if (shown.length > 0 || hidden.has(device.udid)) return;
    const data: SimulatorItemData = { udid: device.udid, deviceName: device.name, lastDriver, byItself: true };
    const spare = tiles().find((tile) => tile.data.byItself === true && tile.data.lastDriver?.sessionId === agent.sessionId && !on.some((each) => each.udid === tile.data.udid));
    if (spare !== undefined) {
      await options.call('item.update', { id: spare.id, data: { ...data } });
      return;
    }
    await options.placementTurn(agent.zoneId, async () => {
      const spot = (await options.place(agent.sessionId, SIMULATOR_TILE_SIZE)) ?? { zoneId: agent.zoneId, x: 0, y: 0, boardId: agent.boardId };
      if (closed) return;
      await options.call('item.create', { kind: 'simulator', ...spot, ...SIMULATOR_TILE_SIZE, data: { ...data } });
    });
  };

  const isOn = (device: SimulatorDevice) => device.state === 'booted' || device.state === 'booting';

  /** Every device there is now. One no longer on may have its tile come back. */
  const listDevices = async (): Promise<SimulatorDevice[]> => {
    if (closed) return [];
    const { devices } = await options.call('simulators.list', undefined);
    for (const udid of hidden) if (!devices.some((device) => device.udid === udid && isOn(device))) hidden.delete(udid);
    return devices;
  };

  /**
   * The device of `devices` that a command made with the name `created`: the only one so named that wasn't there before
   * it, on or not. Undefined when it may be another agent's, or when there is none.
   */
  const deviceMade = async (created: string, devices: SimulatorDevice[], run: Making | undefined): Promise<SimulatorDevice | undefined> => {
    const before = await run?.before;
    if (run === undefined || before === undefined || run.contested) return undefined;
    const made = devices.filter((device) => device.name === created && !before.has(device.udid));
    return made.length === 1 ? made[0] : undefined;
  };

  const drove = async (sessionId: string, named: NamedDevice[], run: Making | undefined): Promise<void> => {
    const devices = await listDevices();
    const on = devices.filter(isOn);
    // Read now, as the setting may have been turned off since the command ran.
    if (!options.on()) return;
    for (const name of named) {
      const agent = closed ? undefined : options.agent(sessionId);
      if (agent === undefined) return;
      const device = typeof name === 'object' && name !== null ? await deviceMade(name.created, devices, run) : deviceNamed(name, on, sessionId);
      if (device !== undefined && isOn(device)) await show(device, agent, on);
    }
  };

  return {
    starting(call) {
      const names = simulatorsCreated(call.command);
      if (names.length === 0 || closed) return undefined;
      const now = options.clock.now();
      for (const [key, run] of making) {
        const unseen = run.stage === 'left' || (run.stage === 'running' && run.subagent !== undefined);
        if (unseen && now - run.since > LONGEST_UNSEEN_MS) making.delete(key);
      }
      const drivesItsOwn = simulatorsDriven(call.command).some((device) => typeof device === 'object' && device !== null);
      const asks = drivesItsOwn && options.on();
      const before = !asks
        ? Promise.resolve(undefined)
        : options.udids().catch((error: unknown) => {
            options.log(`could not list the simulators before ${call.sessionId} made one: ${(error as Error).message}`);
            return undefined;
          });
      // Kept with the setting off too: it may be turned on while the command runs, beside another agent's.
      const run: Making = { sessionId: call.sessionId, subagent: call.subagent, stage: 'running', since: now, names, before, contested: false };
      for (const other of making.values()) {
        if (other.sessionId === run.sessionId || !mayShareName(run, other)) continue;
        other.contested = true;
        run.contested = true;
      }
      making.set(keyOf(call), run);
      if (!asks) return undefined;
      return new Promise((resolve) => {
        const cancel = options.clock.setTimer(resolve, SNAPSHOT_HOLD_MS);
        void before.then(() => {
          cancel();
          resolve();
        });
      });
    },
    ran(call, goesOn) {
      const { sessionId, command } = call;
      const key = keyOf(call);
      const run = making.get(key);
      // One in the background may make its simulator yet: it stays among those running, for others to be told from.
      if (run !== undefined) Object.assign(run, goesOn ? { stage: 'left', since: options.clock.now() } : { stage: 'ended' });
      const done = () => {
        if (!goesOn && making.get(key) === run) making.delete(key);
      };
      const named = simulatorsDriven(command);
      if (named.length === 0 || closed || !options.on()) return done();
      // Its own are looked for before it stops counting as running: until then another agent's may still turn up.
      last = last
        .then(() => drove(sessionId, named, goesOn ? undefined : run))
        .catch((error: unknown) => options.log(`could not show the simulator ${sessionId} drove: ${(error as Error).message}`))
        .finally(done);
    },
    turnEnded(sessionId, subagent) {
      const mayGoOn = options.agent(sessionId)?.harness === 'codex';
      for (const [key, run] of making) {
        if (run.sessionId !== sessionId || run.subagent !== subagent || run.stage !== 'running') continue;
        if (mayGoOn) Object.assign(run, { stage: 'left', since: options.clock.now() });
        else making.delete(key);
      }
    },
    sessionEnded(sessionId) {
      for (const [key, run] of making) if (run.sessionId === sessionId && run.stage !== 'ended') making.delete(key);
    },
    shownBy: (id) => tiles().find((tile) => tile.id === id)?.data.udid,
    goneWith: (id) => tiles().find((tile) => tile.id === id && (tile.data.huddle == null || options.agent(tile.data.huddle.sessionId) === undefined))?.data.udid,
    removed(udid) {
      if (udid === '' || closed || !options.on()) return;
      hidden.add(udid);
      // One removed while its device is off comes back at the next boot: this list lets go of it.
      last = last.then(async () => void (await listDevices())).catch((error: unknown) => options.log(`could not list the simulators as ${udid}'s tile was removed: ${(error as Error).message}`));
    },
    close() {
      closed = true;
    },
  };
}

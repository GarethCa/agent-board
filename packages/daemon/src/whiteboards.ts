// Whiteboards for agents and the user (ADR-0035): who writes as whom, which one a ref names, and where each one is: a tab in
// a huddle, an object on the board, or both. What is on them, and their history, is `whiteboard-store.ts`.
//
// Any agent reads and writes any whiteboard by its ref. One with something on it is never dropped with its huddle: it
// goes on the board. One in no place is kept `WHITEBOARD_KEPT_DAYS`, readable and put back by its ref, and then goes.
import type { DatabaseSync } from 'node:sqlite';
import type { AgentHost } from './agents.ts';
import { agentNoteAuthor } from './agent-notes.ts';
import { type Point, type Size, zoneCorner } from './board-layout.ts';
import { boardCaller, isOwnLiveSession, type ActivityLogger, type BoardCallerSources, type BoardConnection } from './board.ts';
import type { ImageStore } from './image-store.ts';
import type { ImageSweeper } from './image-sweeper.ts';
import type { PlacementTurn } from './orchestrator-layout.ts';
import { finiteNumberParam, invalidParams, optionalBooleanParam, optionalStringParam, paramsObject, stringParam } from './params.ts';
import {
  MAX_WHITEBOARD_IMAGE_BYTES,
  WHITEBOARD_EXPORT_FORMATS,
  WHITEBOARD_KEPT_DAYS,
  WHITEBOARD_OBJECT_SIZE,
  type Agent,
  type BoardPlace,
  type DaemonCall,
  type DaemonEvent,
  type DaemonMethods,
  type Whiteboard,
  type WhiteboardExportFormat,
  type WhiteboardObjectData,
  type WhiteboardView,
  type WhiteboardWho,
} from './protocol.ts';
import type { RpcHandlers } from './rpc.ts';
import type { WhiteboardExportHost } from './whiteboard-exports.ts';
import { idsIn, sourcesIn, SOURCE_KINDS, type ExportScope, type SourceKind } from './whiteboard-scope.ts';
import { createWhiteboardStore, type Applied } from './whiteboard-store.ts';
import { USER } from './who.ts';

type WhiteboardMethods = Pick<
  DaemonMethods,
  Extract<keyof DaemonMethods, `board.${string}Whiteboard${string}` | 'board.whiteboardHistory' | 'board.whiteboardSource' | `whiteboard.${string}`>
>;

export interface WhiteboardHostOptions extends BoardCallerSources {
  agents: Pick<AgentHost, 'get' | 'fallbackOwner' | 'list'>;
  db: DatabaseSync;
  images: Pick<ImageStore, 'put' | 'has' | 'size'>;
  sweeper: Pick<ImageSweeper, 'sweep'>;
  call: DaemonCall;
  /** Where something of `size` goes beside the agent's tile. */
  place(sessionId: string, size: Size): Promise<BoardPlace | undefined>;
  /** A free spot in a zone. */
  freeSpot(zoneId: string, size: Size): Promise<Point | undefined>;
  placementTurn: PlacementTurn;
  broadcast(event: DaemonEvent): void;
  log(message: string): void;
  /** Has the app draw one for an agent (`whiteboard-exports.ts`). */
  draw: WhiteboardExportHost['draw'];
  logActivity: ActivityLogger;
}

/** What each kind of file is called in the activity log. */
const EXPORTED_AS = { png: 'a PNG', svg: 'an SVG', pdf: 'a PDF', mermaid: 'Mermaid source', markdown: 'Markdown source' } as const;

/** The fewest characters of a whiteboard's id that name it. */
const MIN_REF = 4;
/** How far apart the whiteboards of one huddle gone are put, so that each one's title shows. */
const RESCUE_STEP = 48;

export function createWhiteboardHost(options: WhiteboardHostOptions) {
  const { agents, broadcast, call, log } = options;
  const store = createWhiteboardStore(options.db, options.images.size);

  /** Who a board call is from: an agent's own live session as the agent, with its tile; any other for the user. */
  const callerOf = (params: Record<string, unknown>, connection: BoardConnection): { by: WhiteboardWho; me: Agent | undefined } => {
    const who = boardCaller(options, stringParam(params, 'token'), connection);
    const me = who.kind === 'agent' ? agents.get(who.tileId) : undefined;
    if (who.side === 'user') return { by: USER, me };
    if (me === undefined || !isOwnLiveSession(me, who.sessionId)) throw invalidParams('only a live agent uses whiteboards, from its own session');
    return { by: { kind: 'agent', ...agentNoteAuthor(me) }, me };
  };

  /** The whiteboard `ref` names: `whiteboard:<id>`, its id, either cut short while only it starts so, or its object's `item:<id>`. */
  const named = (ref: string): Whiteboard => {
    const all = store.list();
    const isObject = ref.startsWith('item:');
    const start = ref.replace(/^(whiteboard|item):/, '');
    const found = start.length < MIN_REF ? [] : all.filter((each) => (isObject ? each.itemId : each.id)?.startsWith(start));
    const exact = found.find((each) => (isObject ? each.itemId : each.id) === start);
    if (exact !== undefined) return exact;
    if (found.length > 1) throw invalidParams(`${ref} names ${found.length} whiteboards: give more of its id`);
    if (found.length === 0) throw invalidParams(`there is no whiteboard ${JSON.stringify(ref.slice(0, 80))}: list them for their refs`);
    return found[0]!;
  };

  const told = (whiteboard: Whiteboard): Whiteboard => {
    broadcast({ type: 'whiteboard.updated', whiteboard });
    return whiteboard;
  };

  const applied = ({ result, change }: Applied) => {
    if (change !== null) broadcast({ type: 'whiteboard.changed', whiteboard: result.whiteboard, change, items: result.items, removed: result.removed });
    if (result.dropped.changes !== null || result.dropped.pictures.length > 0) options.sweeper.sweep();
    return result;
  };

  const sources = {
    agent(ref: string) {
      const start = ref.replace(/^agent:/, '');
      const found = start.length < MIN_REF ? [] : agents.list().filter((each) => each.sessionId.startsWith(start));
      if (found.length !== 1) throw invalidParams(found.length === 0 ? `there is no agent ${JSON.stringify(ref.slice(0, 80))} on the board` : `${ref} names ${found.length} agents: give more of its id`);
      return { sessionId: found[0]!.sessionId, name: found[0]!.name };
    },
    hasImage: options.images.has,
  };

  // ---- where they are ----

  const putOnBoard = (whiteboard: Whiteboard, spot: BoardPlace) =>
    call('item.create', { kind: 'whiteboard', ...spot, ...WHITEBOARD_OBJECT_SIZE, data: { whiteboardId: whiteboard.id } satisfies WhiteboardObjectData });

  /** Puts it on the board beside `me`'s tile, or its huddle's: never on a huddle's own small board. */
  const putBeside = (whiteboard: Whiteboard, me: Agent) => {
    const tile = agents.get(huddleOf(me) ?? me.sessionId) ?? me;
    return options.placementTurn(tile.zoneId, async () => {
      const spot = await options.place(tile.sessionId, WHITEBOARD_OBJECT_SIZE);
      await putOnBoard(whiteboard, spot === undefined || spot.huddle ? zoneCorner(tile) : spot);
    });
  };

  const isHuddle = (sessionId: string) => agents.get(sessionId)?.huddleChat === true;
  /** The huddle an agent is in: its own as the chat, or the one it helps in. */
  const huddleOf = (agent: Agent): string | null => {
    if (agent.huddleChat) return agent.sessionId;
    return typeof agent.huddle === 'string' && isHuddle(agent.huddle) ? agent.huddle : null;
  };

  const make = async (title: unknown, huddle: string | null, by: WhiteboardWho, place?: (made: Whiteboard) => Promise<unknown>): Promise<Whiteboard> => {
    const { made, gone } = store.add(title, huddle, by);
    if (gone !== null) broadcast({ type: 'whiteboard.removed', id: gone });
    try {
      await place?.(made);
    } catch (error) {
      store.drop(made.id);
      throw error;
    }
    return told(store.get(made.id));
  };

  const takeOff = async ({ itemId }: Whiteboard) => {
    if (itemId !== null) await call('item.delete', { id: itemId });
  };

  /**
   * Puts the tab-only whiteboards of a huddle that has gone on the board, where its tile was, or else loose; an empty one
   * is left in no place. The tab is let go of only once the whiteboard has a place, so that a failure here leaves
   * it for the next start.
   */
  const rescue = async (huddle: string, at?: BoardPlace) => {
    let step = 0;
    for (const whiteboard of store.list().filter((each) => each.huddle === huddle)) {
      if (whiteboard.itemId === null && whiteboard.items > 0) {
        const offset = RESCUE_STEP * step++;
        const loose = { zoneId: null, x: offset, y: offset };
        const there = at === undefined ? loose : { ...at, x: at.x + offset, y: at.y + offset };
        await options.placementTurn(there.zoneId, () => putOnBoard(whiteboard, there).catch(() => putOnBoard(whiteboard, loose)));
      }
      told(store.setHuddle(whiteboard.id, null));
    }
  };

  const onlyTabOf = (whiteboard: Whiteboard, huddle: string) => whiteboard.huddle === huddle && whiteboard.itemId === null;
  /** The whiteboards to let go of with each agent being deleted, by its session id, and how many deletes of it are running. */
  const lettingGo = new Map<string, { ids: ReadonlySet<string>; running: number }>();
  /** The rescues under way. */
  const rescues = new Set<Promise<void>>();

  /** The object each whiteboard was last known to have. */
  let objects = new Map<string, string | null>();
  const objectsNow = () => new Map(store.list().map((each) => [each.id, each.itemId]));

  const seenParam = (params: Record<string, unknown>): number | undefined => {
    if (params.seen === undefined) return undefined;
    if (!Number.isSafeInteger(params.seen) || (params.seen as number) < 0) throw invalidParams('seen must be the number of the last change you read');
    return params.seen as number;
  };
  const changeParam = (params: Record<string, unknown>, name: string): number => {
    if (!Number.isSafeInteger(params[name]) || (params[name] as number) < 1) throw invalidParams(`${name} must be a change's number, as the history lists them`);
    return params[name] as number;
  };

  const read = (params: Record<string, unknown>): WhiteboardView => {
    const whiteboard = named(stringParam(params, 'id'));
    // A chip says its agent's name now; once that agent has gone, the one it was put there with.
    const items = store.items(whiteboard.id).map((item) => {
      const name = item.kind === 'agent' ? agents.get(item.data.sessionId as string)?.name : undefined;
      return name === undefined ? item : { ...item, data: { ...item.data, name } };
    });
    return { whiteboard, items };
  };
  const change = (params: Record<string, unknown>, by: WhiteboardWho) => applied(store.change(named(stringParam(params, 'id')).id, by, seenParam(params), params.ops, sources));
  const undo = (params: Record<string, unknown>, by: WhiteboardWho) => applied(store.undo(named(stringParam(params, 'id')).id, by, changeParam(params, 'change'), sources));
  const history = (params: Record<string, unknown>) => store.history(named(stringParam(params, 'id')).id, sources, params.before === undefined ? undefined : changeParam(params, 'before'));

  /** Who exports what: an agent, from any whiteboard it may read, and only a section that is on it. */
  const exportOf = (params: Record<string, unknown>, connection: BoardConnection) => {
    const { me } = callerOf(params, connection);
    if (me === undefined) throw invalidParams('only an agent exports a whiteboard this way: export it from its ⋯ menu');
    const { whiteboard, items } = read(params);
    const section = optionalStringParam(params, 'section');
    if (section !== undefined && !items.some((item) => item.id === section && item.kind === 'section')) throw invalidParams(`there is no section ${JSON.stringify(section.slice(0, 80))} on “${whiteboard.title}”`);
    const scope: ExportScope = section === undefined ? { kind: 'whole' } : { kind: 'section', id: section };
    return { me, whiteboard, items, scope, section: section ?? null };
  };
  /** Runs `work`, a file being made for `me`, and writes it to the activity log, or why it was refused. */
  const loggedExport = async <T>(me: Agent, whiteboard: Whiteboard, kind: keyof typeof EXPORTED_AS, work: () => T | Promise<T>): Promise<T> => {
    const entry = { on: { id: `whiteboard:${whiteboard.id}`, name: whiteboard.title }, detail: `as ${EXPORTED_AS[kind]}` };
    try {
      const done = await work();
      options.logActivity(me, 'export-whiteboard', entry);
      return done;
    } catch (error) {
      options.logActivity(me, 'export-whiteboard', entry, (error as Error).message);
      throw error;
    }
  };

  const placeParam = (value: unknown): BoardPlace => {
    const place = paramsObject(value);
    const boardId = optionalStringParam(place, 'boardId');
    return { zoneId: place.zoneId === null ? null : stringParam(place, 'zoneId'), x: finiteNumberParam(place, 'x'), y: finiteNumberParam(place, 'y'), ...(boardId === undefined ? {} : { boardId }) };
  };
  const huddleParam = (value: unknown): string => {
    if (typeof value !== 'string' || !isHuddle(value)) throw invalidParams('huddle must be the session id of a huddle on the board');
    return value;
  };

  return {
    handlers: <Context extends BoardConnection>(): RpcHandlers<WhiteboardMethods, Context> => ({
      'board.newWhiteboard': async (params, connection) => {
        const p = paramsObject(params);
        const { by, me } = callerOf(p, connection);
        if (me === undefined) throw invalidParams('a whiteboard is made from an agent’s tile: a shell has no huddle to put it in');
        const huddle = huddleOf(me);
        const onBoard = optionalBooleanParam(p, 'onBoard') === true || huddle === null;
        return make(p.title, huddle, by, onBoard ? (made) => putBeside(made, me) : undefined);
      },
      'board.listWhiteboards': (params, connection) => {
        callerOf(paramsObject(params), connection);
        return store.list();
      },
      'board.readWhiteboard': (params, connection) => {
        const p = paramsObject(params);
        callerOf(p, connection);
        return read(p);
      },
      'board.changeWhiteboard': (params, connection) => {
        const p = paramsObject(params);
        return change(p, callerOf(p, connection).by);
      },
      'board.addWhiteboardImage': (params, connection) => {
        const p = paramsObject(params);
        callerOf(p, connection);
        const data = stringParam(p, 'data');
        if (data.length > Math.ceil(MAX_WHITEBOARD_IMAGE_BYTES / 3) * 4) throw invalidParams(`an image for a whiteboard is at most ${MAX_WHITEBOARD_IMAGE_BYTES / 1024 / 1024} MB`);
        const ref = options.images.put(Buffer.from(data, 'base64'));
        // One never put on a whiteboard goes once its grace is over.
        options.sweeper.sweep();
        return ref;
      },
      'board.placeWhiteboard': async (params, connection) => {
        const p = paramsObject(params);
        const { me } = callerOf(p, connection);
        if (me === undefined) throw invalidParams('a whiteboard is placed from an agent’s tile: a shell has no huddle to put it in');
        const whiteboard = named(stringParam(p, 'id'));
        const tab = optionalBooleanParam(p, 'tab');
        const onBoard = optionalBooleanParam(p, 'onBoard') ?? whiteboard.itemId !== null;
        const huddle = tab === undefined ? whiteboard.huddle : tab ? huddleOf(me) : null;
        if (tab === true && huddle === null) throw invalidParams('you are in no huddle, so it can be no tab of yours: put it on the board');
        if (huddle === null && !onBoard) throw invalidParams(`that would leave “${whiteboard.title}” in no place: keep it in your huddle's tab or on the board`);
        if (onBoard && whiteboard.itemId === null) await putBeside(whiteboard, me);
        // Not said which: the one it is in now, as it may have moved while it was put on the board.
        store.setHuddle(whiteboard.id, tab === undefined ? store.get(whiteboard.id).huddle : huddle);
        if (!onBoard) await takeOff(whiteboard);
        return told(store.get(whiteboard.id));
      },
      'board.exportWhiteboard': async (params, connection) => {
        const p = paramsObject(params);
        const format = stringParam(p, 'format') as WhiteboardExportFormat;
        if (!WHITEBOARD_EXPORT_FORMATS.includes(format)) throw invalidParams(`format must be ${WHITEBOARD_EXPORT_FORMATS.join(', ')}`);
        const { me, whiteboard, items, scope, section } = exportOf(p, connection);
        const draw = async () => {
          if (idsIn(scope, items).size === 0) throw invalidParams('there is nothing in it to export');
          return options.draw({ agent: me.sessionId, whiteboardId: whiteboard.id, format, section }, connection);
        };
        // A look is read, as its text is, and not logged either.
        return format === 'look' ? draw() : loggedExport(me, whiteboard, format, draw);
      },
      'board.whiteboardSource': (params, connection) => {
        const p = paramsObject(params);
        const kind = stringParam(p, 'kind') as SourceKind;
        if (!Object.hasOwn(SOURCE_KINDS, kind)) throw invalidParams(`kind must be ${Object.keys(SOURCE_KINDS).join(' or ')}`);
        const { me, whiteboard, items, scope } = exportOf(p, connection);
        return loggedExport(me, whiteboard, kind, () => {
          const files = sourcesIn(scope, items, kind);
          if (files.length === 0) throw invalidParams(`there is no ${kind === 'mermaid' ? 'Mermaid' : 'Markdown'} block in it`);
          return files;
        });
      },
      'board.undoWhiteboard': (params, connection) => {
        const p = paramsObject(params);
        return undo(p, callerOf(p, connection).by);
      },
      'board.whiteboardHistory': (params, connection) => {
        const p = paramsObject(params);
        callerOf(p, connection);
        return history(p);
      },
      'whiteboard.new': (params) => {
        const p = paramsObject(params);
        const place = p.place === undefined ? undefined : placeParam(p.place);
        return make(p.title, p.huddle === undefined ? null : huddleParam(p.huddle), USER, place === undefined ? undefined : (made) => putOnBoard(made, place));
      },
      'whiteboard.list': () => store.list(),
      'whiteboard.read': (params) => read(paramsObject(params)),
      'whiteboard.change': (params) => change(paramsObject(params), USER),
      'whiteboard.place': async (params) => {
        const p = paramsObject(params);
        const whiteboard = named(stringParam(p, 'id'));
        const from = optionalStringParam(p, 'onlyTabOf');
        if (from !== undefined && !onlyTabOf(whiteboard, from)) return whiteboard;
        const huddle = p.huddle === undefined ? whiteboard.huddle : p.huddle === null ? null : huddleParam(p.huddle);
        const place = p.place === undefined || p.place === null || p.place === 'beside' ? p.place : placeParam(p.place);
        if (place === 'beside') {
          const chat = agents.get(huddle ?? whiteboard.huddle ?? '');
          if (chat === undefined) throw invalidParams(`“${whiteboard.title}” is in no huddle to put it beside`);
          if (whiteboard.itemId === null) await putBeside(whiteboard, chat);
        } else if (place) {
          if (whiteboard.itemId === null) await putOnBoard(whiteboard, place);
          else {
            const object = (await call('item.list', undefined)).find((item) => item.id === whiteboard.itemId);
            if (place.boardId !== undefined && object !== undefined && object.boardId !== place.boardId) {
              throw invalidParams(`“${whiteboard.title}” is on another board: move its object there with Move to board (boards.moveItems)`);
            }
            await call('item.update', { id: whiteboard.itemId, ...place });
          }
        }
        // As above: a move made while it was put on the board stands.
        store.setHuddle(whiteboard.id, p.huddle === undefined ? store.get(whiteboard.id).huddle : huddle);
        if (place === null) await takeOff(whiteboard);
        return told(store.get(whiteboard.id));
      },
      'whiteboard.undo': (params) => undo(paramsObject(params), USER),
      'whiteboard.history': (params) => history(paramsObject(params)),
    }),

    /** Refuses an `item.create` of a whiteboard's object that its whiteboard can't have. */
    checkCreate(params: unknown): void {
      const p = paramsObject(params);
      if (p.kind !== 'whiteboard') return;
      const whiteboard = store.list().find((each) => each.id === (p.data as Partial<WhiteboardObjectData> | undefined)?.whiteboardId);
      if (whiteboard === undefined) throw invalidParams("a whiteboard's object shows a whiteboard there is: make one first");
      if (whiteboard.itemId !== null) throw invalidParams(`“${whiteboard.title}” is on the board already`);
      if (p.huddle !== undefined && p.huddle !== null) throw invalidParams("a whiteboard goes in a huddle as its tab, not on the huddle's own board");
    },

    /** Refuses an `item.update` that would make a whiteboard's object another's, or put it on a huddle's own board. */
    checkUpdate(params: unknown): void {
      const p = paramsObject(params);
      const whiteboard = typeof p.id === 'string' && (p.data !== undefined || (p.huddle !== undefined && p.huddle !== null)) ? store.list().find((each) => each.itemId === p.id) : undefined;
      if (whiteboard === undefined) return;
      if (p.huddle !== undefined && p.huddle !== null) throw invalidParams("a whiteboard goes in a huddle as its tab, not on the huddle's own board");
      const data = p.data as Partial<WhiteboardObjectData> | null;
      if (data?.whiteboardId !== undefined && data.whiteboardId !== whiteboard.id) throw invalidParams("a whiteboard's object always shows the same whiteboard");
    },

    /** Tells every client of a whiteboard whose object was put on the board, or went from it, however that was. */
    onEvent(event: DaemonEvent): void {
      const about =
        (event.type === 'item.updated' && event.item.kind === 'whiteboard') ||
        (event.type === 'item.removed' && [...objects.values()].includes(event.id)) ||
        ((event.type === 'zone.removed' || event.type === 'boards.changed') && objects.size > 0);
      if (!about) return;
      const before = objects;
      objects = objectsNow();
      for (const [id, itemId] of objects) if ((before.get(id) ?? null) !== itemId) told(store.get(id));
    },

    /**
     * Runs `remove`, the delete of agent `sessionId`, with the whiteboards `ids` to be let go of as it goes, not put on
     * the board. A delete that is refused, fails or is cut short leaves them all. Of two at once, only those both name
     * are let go of.
     */
    async lettingGo(sessionId: string, ids: readonly string[], remove: () => Promise<unknown>): Promise<void> {
      const asked = lettingGo.get(sessionId) ?? { ids: new Set(ids), running: 0 };
      asked.ids = new Set(ids.filter((id) => asked.ids.has(id)));
      asked.running += 1;
      lettingGo.set(sessionId, asked);
      try {
        await remove();
      } finally {
        asked.running -= 1;
        if (asked.running === 0) lettingGo.delete(sessionId);
      }
    },

    /**
     * An agent is going from the board: once it has, what its huddle's tabs hold goes where its tile was, but for those
     * let go of with it. Its delete can still fail after this, and then no whiteboard of its moves.
     */
    onRemoving(sessionId: string): void {
      const asked = lettingGo.get(sessionId)?.ids;
      if (!store.list().some((each) => each.huddle === sessionId)) return;
      const agent = agents.get(sessionId);
      const at = agent === undefined ? undefined : { zoneId: agent.zoneId, boardId: agent.boardId, ...(agent.position ?? { x: 0, y: 0 }) };
      const spot = async (): Promise<BoardPlace | undefined> =>
        agent?.position === null && agent.zoneId !== null ? { ...at!, ...(await options.freeSpot(agent.zoneId, WHITEBOARD_OBJECT_SIZE)) } : at;
      const rescued = spot()
        .then((place) => {
          if (agents.get(sessionId) !== undefined) return;
          for (const each of store.list()) if (asked?.has(each.id) && onlyTabOf(each, sessionId)) told(store.setHuddle(each.id, null));
          return rescue(sessionId, place);
        })
        .catch((error: unknown) => log(`could not put ${sessionId}'s whiteboards on the board: ${(error as Error).message}`))
        .finally(() => rescues.delete(rescued));
      rescues.add(rescued);
    },

    /** Once the whiteboards of every huddle that has gone are where they go. */
    settled: async (): Promise<void> => void (await Promise.all(rescues)),

    /** As the daemon starts: the whiteboards of huddles gone while it was down get a place, and those long in none go. */
    async start(): Promise<void> {
      for (const huddle of new Set(store.list().flatMap((each) => (each.huddle !== null && agents.get(each.huddle) === undefined ? [each.huddle] : [])))) await rescue(huddle);
      const limit = new Date(Date.now() - WHITEBOARD_KEPT_DAYS * 24 * 60 * 60_000).toISOString();
      const old = store.list().filter((each) => each.unplacedAt !== null && each.unplacedAt < limit);
      for (const each of old) {
        store.drop(each.id);
        broadcast({ type: 'whiteboard.removed', id: each.id });
      }
      if (old.length > 0) {
        log(`${old.length} whiteboards went, ${WHITEBOARD_KEPT_DAYS} days after they were last in a huddle or on the board`);
        options.sweeper.sweep();
      }
      objects = objectsNow();
    },
  };
}

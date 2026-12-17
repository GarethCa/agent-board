// Undo against any order of work (ADR-0035): two agents and the user write and undo at random, from fixed seeds. What an
// undo may do is worked out here from how the whiteboard read after each change, never from the daemon's history: every
// value written is new, so a value says whose it is.
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { FILL_SLOT_COLORS, WHITEBOARD_BLOCK_KINDS, type WhiteboardChange, type WhiteboardChanged, type WhiteboardItem, type WhiteboardOp } from '../src/protocol.ts';
import { whiteboardDaemon } from './whiteboard-daemon.ts';

const SEEDS = 60;
const STEPS = 40;

/** Theme colours and the same ones fixed, which differ from each other in `fillSlot` alone. */
const THEME_FILLS = (['yellow', 'green'] as const).flatMap((slot) => [slot, FILL_SLOT_COLORS[slot]]);

/** The title, as an item of its own. */
const TITLE = 'title';
type Fields = Record<string, unknown>;
type State = Map<string, Fields>;

/** Numbers from 0 to 1 that are the same for the same seed (mulberry32). */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const isBlock = (item: WhiteboardItem) => (WHITEBOARD_BLOCK_KINDS as readonly string[]).includes(item.kind);
const endsOf = (item: WhiteboardItem) => [item.data.from, item.data.to].map((end) => (end as { id: string }).id);
/** What an item says, each field by name, without who wrote it and when. */
const fieldsOf = ({ x, y, width, height, z, rotation, parent, data }: WhiteboardItem): Fields => ({ x, y, width, height, z, rotation, parent, ...data });
const state = (title: string, items: WhiteboardItem[]): State => new Map([[TITLE, { title }], ...items.map((item) => [item.id, fieldsOf(item)] as const)]);
const differing = (a: Fields, b: Fields) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => !isDeepStrictEqual(a[key], b[key]));

describe('undo, in any order', () => {
  it(`never takes another writer's standing work, names what it leaves, and leaves every item valid (seeds 1 to ${SEEDS})`, async () => {
    const { client, start } = await whiteboardDaemon();
    const [ana, ben] = [await start('Ana', { huddleChat: true }), await start('Ben', { huddleChat: true })];
    const writers = [
      { name: 'Ana', write: ana.write, undo: ana.undo },
      { name: 'Ben', write: ben.write, undo: ben.undo },
      {
        name: 'the user',
        write: (id: string, ops: WhiteboardOp[], seen: number) => client.call('whiteboard.change', { id, ops, seen }),
        undo: (id: string, change: number) => client.call('whiteboard.undo', { id, change }),
      },
    ];
    /** The change each write was announced with. */
    let announced: WhiteboardChange | undefined;
    client.onEvent((event) => {
      if (event.type === 'whiteboard.changed') announced = event.change;
    });
    const tally = { undone: 0, partly: 0, refused: 0 };

    for (let seed = 1; seed <= SEEDS; seed++) {
      const random = randomFrom(seed);
      const below = (n: number) => Math.floor(random() * n);
      const one = <T>(list: readonly T[]): T | undefined => list[below(list.length)];
      const { id } = await client.call('whiteboard.new', { title: `Seed ${seed}` });
      const log: string[] = [];
      const read = async () => {
        const { whiteboard, items } = await client.call('whiteboard.read', { id });
        return { items, change: whiteboard.change, state: state(whiteboard.title, items) };
      };

      let now = await read();
      /** How it read after each change, the whiteboard as it was made first. */
      const after: State[] = [now.state];
      /** The change that wrote each value, and who made each item. */
      const wroteIn = new Map<string, number>();
      const madeBy = new Map<string, string>();
      const changeBy: string[] = [''];
      let last = 0;
      const fresh = () => ++last;
      /** The ends and parents each item has had, so that a write never gives one twice. */
      const had = new Set<string>();
      const unused = (itemId: string, field: string, items: WhiteboardItem[]) => one(items.filter((each) => !had.has(`${itemId} ${field} ${each.id}`)));

      const op = (items: WhiteboardItem[]): WhiteboardOp | undefined => {
        const things = items.filter((item) => item.kind !== 'connector');
        const blocks = items.filter(isBlock);
        const item = one(items);
        const n = fresh();
        const which = random();
        if (item === undefined || which < 0.2) return { op: 'add', kind: 'shape', x: n, y: n, parent: random() < 0.5 ? (one(blocks)?.id ?? null) : null, data: { shape: 'rectangle', text: `text ${n}` } };
        if (which < 0.25) return { op: 'add', kind: 'markdown', x: n, y: n, data: { source: `source ${n}` } };
        if (which < 0.4) {
          const [from, to] = [one(things)!, one(things)!];
          return from.id === to.id ? undefined : { op: 'add', kind: 'connector', data: { from: { id: from.id }, to: { id: to.id }, label: `label ${n}` } };
        }
        if (which < 0.5) return { op: 'remove', id: item.id };
        if (which < 0.53) return { op: 'rename', title: `Title ${n}` };
        if (item.kind === 'connector') {
          const end = random() < 0.5 ? 'from' : 'to';
          const target = unused(item.id, end, things);
          if (random() < 0.4 || target === undefined) return { op: 'edit', id: item.id, data: { label: `label ${n}` } };
          return { op: 'edit', id: item.id, data: { [end]: { id: target.id } } };
        }
        if (random() < 0.3) return { op: 'edit', id: item.id, x: n };
        if (isBlock(item)) return { op: 'edit', id: item.id, data: { source: `source ${n}` } };
        const parent = unused(item.id, 'parent', blocks);
        if (random() < 0.25 && parent !== undefined) return { op: 'edit', id: item.id, parent: parent.id };
        const fill = { fill: random() < 0.5 ? `#${n.toString(16).padStart(6, '0')}` : one(THEME_FILLS)! };
        return { op: 'edit', id: item.id, data: random() < 0.3 ? fill : random() < 0.5 ? { text: `text ${n}`, ...fill } : { text: `text ${n}` } };
      };

      /** A block with an item made from it, and a line from that to another, which one write adds together. */
      const family = (): WhiteboardOp[] => {
        const n = fresh();
        return [
          { op: 'add', kind: 'markdown', as: 'block', x: n, y: n, data: { source: `source ${n}` } },
          { op: 'add', kind: 'shape', as: 'made', parent: 'block', x: n, y: n, data: { shape: 'rectangle', text: `made ${n}` } },
          { op: 'add', kind: 'shape', as: 'other', x: n, y: n, data: { shape: 'rectangle', text: `other ${n}` } },
          { op: 'add', kind: 'connector', data: { from: { id: 'made' }, to: { id: 'other' }, label: `label ${n}` } },
        ];
      };

      const fail = (what: string): never => {
        throw new Error(`seed ${seed}: ${what}\n${log.join('\n')}`);
      };

      const checkValid = (was: Awaited<ReturnType<typeof read>>, undone: boolean) => {
        const here = new Map(now.items.map((item) => [item.id, item]));
        for (const item of now.items) {
          if (item.kind === 'connector') {
            const [from, to] = endsOf(item);
            if (from === to) fail(`line ${item.id} joins one item at both ends`);
            for (const end of [from!, to!]) if (here.get(end) === undefined || here.get(end)!.kind === 'connector') fail(`line ${item.id} joins ${end}, which is not there to be joined`);
          } else if (item.width < 1 || item.height < 1) fail(`item ${item.id} has no size`);
          if (item.parent === null) continue;
          const parent = here.get(item.parent);
          if (parent !== undefined && !isBlock(parent)) fail(`item ${item.id} is made from ${item.parent}, which is no block`);
          // An item outlives the block it was made from, but an undo never gives it one that has gone.
          const before = was.state.get(item.id);
          if (undone && parent === undefined && before !== undefined && before.parent !== item.parent) fail(`item ${item.id} was given a block that has gone`);
        }
      };

      const checkUndo = (number: number, was: State, left: WhiteboardChanged['left']) => {
        const [before, gave] = [after[number - 1]!, after[number]!];
        const by = changeBy[number]!;
        const named = new Set(left.map((each) => each.id ?? TITLE));
        const is = now.state;
        const goneWith = new Set([...was.keys()].filter((itemId) => !is.has(itemId)));
        for (const itemId of new Set([...was.keys(), ...is.keys()])) {
          const [old, next, found, given] = [was.get(itemId), is.get(itemId), before.get(itemId), gave.get(itemId)];
          if (old === undefined) {
            if (found === undefined || given !== undefined) fail(`undoing ${number} put back ${itemId}, which it had not removed`);
          } else if (next === undefined) {
            if (found === undefined && given !== undefined) {
              if (differing(old, given).length > 0) fail(`undoing ${number} removed ${itemId}, whose ${differing(old, given).join(', ')} changed since`);
              continue;
            }
            const line = old.from === undefined ? [] : [old.from, old.to].map((end) => (end as { id: string }).id);
            if (!line.some((end) => goneWith.has(end))) fail(`undoing ${number} removed ${itemId}, which it had not added`);
            const others = [madeBy.get(itemId)!, ...Object.keys(old).map((key) => changeBy[wroteIn.get(`${itemId} ${key} ${JSON.stringify(old[key])}`)!] ?? by)].filter((who) => who !== by);
            if (others.length > 0) fail(`undoing ${number}, by ${by}, removed line ${itemId} with work of ${others.join(', ')}`);
          } else {
            for (const key of differing(old, next)) {
              if (found === undefined || given === undefined || isDeepStrictEqual(found[key], given[key])) return fail(`undoing ${number} changed the ${key} of ${itemId}, which it had not`);
              if (!isDeepStrictEqual(old[key], given[key])) fail(`undoing ${number} changed the ${key} of ${itemId}, changed since`);
              if (!isDeepStrictEqual(next[key], found[key])) fail(`undoing ${number} gave the ${key} of ${itemId} a value it never had`);
            }
            // A fill and its theme colour say one thing: they go back together, or stay.
            const fills = [old, next, found ?? {}, given ?? {}].map(({ fill, fillSlot }) => [fill, fillSlot]);
            if (!isDeepStrictEqual(fills[0], fills[1]) && !(isDeepStrictEqual(fills[0], fills[3]) && isDeepStrictEqual(fills[1], fills[2]))) fail(`undoing ${number} gave ${itemId} half a fill: ${JSON.stringify(fills)}`);
          }
        }
        // What an undo says it left is there yet.
        for (const { id: itemId } of left) if (itemId !== null && goneWith.has(itemId)) fail(`undoing ${number} named ${itemId} as left, and took it away`);
        // A block someone else has made an item from since stays, as that is their work. So does one for an item left.
        for (const [itemId, { parent }] of is) {
          if (typeof parent !== 'string' || !goneWith.has(parent)) continue;
          const linked = wroteIn.get(`${itemId} parent ${JSON.stringify(parent)}`)!;
          if (linked === number) fail(`undoing ${number} left ${itemId}, and removed block ${parent}, which it was made from`);
          if (linked > number && changeBy[linked] !== by) fail(`undoing ${number}, by ${by}, removed block ${parent}, which ${changeBy[linked]} gave ${itemId} in change ${linked}`);
        }
        // All it did is taken back, or named.
        for (const itemId of new Set([...before.keys(), ...gave.keys()])) {
          const [found, given, next] = [before.get(itemId), gave.get(itemId), is.get(itemId)];
          const back =
            found === undefined || given === undefined
              ? (found === undefined) === (given === undefined) || (found === undefined) === (next === undefined)
              : differing(found, given).every((key) => next !== undefined && isDeepStrictEqual(next[key], found[key]));
          if (!back && !named.has(itemId)) fail(`undoing ${number} left ${itemId} and did not say so: ${JSON.stringify(left)}`);
        }
      };

      for (let step = 0; step < STEPS; step++) {
        const writer = one(writers)!;
        const was = now;
        const undoing = was.change > 0 && random() < 0.4 ? 1 + below(was.change) : undefined;
        if (undoing !== undefined) {
          const entry = (await client.call('whiteboard.history', { id })).find((each) => each.change === undoing)!;
          // What the last change gave a block that has gone by then can't be given it again; all else of it can go back.
          const old = after[undoing - 1]!;
          const orphans = new Set([...old].filter(([, { parent }]) => typeof parent === 'string' && !old.has(parent)).map(([itemId]) => itemId));
          if (!entry.undoable) {
            // The history offers a change just where undoing it is not refused.
            const why = await writer.undo(id, undoing).then(() => fail(`the history did not offer ${undoing}, and it was undone`), (error: Error) => error.message);
            if (!/undone already|nothing of change .* is left to undo/.test(why)) fail(why);
            const didAnything = entry.added + entry.edited + entry.removed > 0;
            if (undoing === was.change && didAnything && orphans.size === 0) fail(`the last change, ${undoing}, can't be undone: ${why}`);
            if (entry.undoneBy === null) tally.refused++;
            continue;
          }
          const result = await writer.undo(id, undoing).catch((error: Error) => fail(`the history offered ${undoing}, which was refused: ${error.message}`));
          now = await read();
          log.push(`${now.change}: ${writer.name} undoes ${undoing}: ${JSON.stringify(result.left)}`);
          if (new Set(result.left.map((each) => each.why)).size < result.left.length) fail(`undoing ${undoing} named the same thing twice`);
          checkUndo(undoing, was.state, result.left);
          if (undoing === was.change) {
            const whole = (state: typeof old) => new Map([...state].map(([itemId, fields]) => [itemId, orphans.has(itemId) ? { ...fields, parent: null } : fields]));
            if (result.left.some((each) => !orphans.has(each.id!) || !/can't have its parent back/.test(each.why))) fail(`the last change, ${undoing}, was not undone whole`);
            if (!isDeepStrictEqual(whole(now.state), whole(old))) fail(`undoing the last change, ${undoing}, did not give what was there before`);
          }
          tally[result.left.length > 0 ? 'partly' : 'undone']++;
        } else {
          const ops = random() < 0.15 ? family() : Array.from({ length: 1 + below(3) }, () => op(was.items)).filter((each) => each !== undefined);
          if (ops.length === 0) continue;
          // Now and then a writer has not read the last few changes: it is refused, or what it removes or edits is kept.
          const seen = random() < 0.2 ? Math.max(0, was.change - below(4)) : was.change;
          const refused = await writer.write(id, ops, seen).then(() => undefined, (error: Error) => error.message);
          now = await read();
          log.push(`${now.change}: ${writer.name}, seen ${seen}: ${JSON.stringify(ops)}${refused === undefined ? '' : `: ${refused}`}`);
          if (refused !== undefined && now.change !== was.change) fail('a refused change was applied');
        }
        checkValid(was, undoing !== undefined);
        if (now.change === was.change) continue;
        // A write works out its own change's line from its own edits, and the history from all there are: they agree.
        const [listed] = await client.call('whiteboard.history', { id });
        if (!isDeepStrictEqual(announced, listed)) fail(`change ${now.change} was announced as ${JSON.stringify(announced)}, and is listed as ${JSON.stringify(listed)}`);
        after[now.change] = now.state;
        changeBy[now.change] = writer.name;
        for (const [itemId, fields] of now.state) {
          const old = was.state.get(itemId);
          if (old === undefined && !madeBy.has(itemId)) madeBy.set(itemId, writer.name);
          for (const key of old === undefined ? Object.keys(fields) : differing(old, fields)) {
            const value = `${itemId} ${key} ${JSON.stringify(fields[key])}`;
            if (undoing === undefined && !wroteIn.has(value)) wroteIn.set(value, now.change);
            if (key === 'from' || key === 'to') had.add(`${itemId} ${key} ${(fields[key] as { id: string }).id}`);
            if (key === 'parent') had.add(`${itemId} ${key} ${String(fields[key])}`);
          }
        }
      }
    }
    // The seeds reach every answer an undo gives.
    expect(Math.min(tally.undone, tally.partly, tally.refused)).toBeGreaterThan(20);
  }, 120_000);
});

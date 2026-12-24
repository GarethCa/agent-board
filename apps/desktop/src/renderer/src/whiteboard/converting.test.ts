import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { migrate } from '@agent-board/daemon';
import type { WhiteboardItem, WhiteboardOp, WhiteboardWho } from '@agent-board/daemon/protocol';
import { createWhiteboardStore } from '../../../../../../packages/daemon/src/whiteboard-store.ts';
import { createConverting } from './converting';
import { shownItems } from './mermaid-shapes';
import { createSheetEditing, type SheetNews } from './sheet-editing';

const USER: WhiteboardWho = { kind: 'user' };
const ADA: WhiteboardWho = { kind: 'agent', sessionId: 'a1', name: 'Ada', harness: 'claude', role: null };
const BLOCK = 'block-1';
const FIRST = 'flowchart LR\n  A[One] --> B[Two]';
const MINE = 'flowchart LR\n  A[Mine] --> B[Two]';
const ADAS = 'flowchart LR\n  A[Adas] --> B[Two]';
const sourceEdit = (source: string): WhiteboardOp => ({ op: 'edit', id: BLOCK, data: { source } });
const adasShape = (text = 'New'): WhiteboardOp => ({ op: 'add', kind: 'shape', id: `ada-${text}`, parent: BLOCK, x: 0, y: 900, data: { shape: 'rectangle', text } });

/** The user's sheet and Ada, both on the daemon's own whiteboard; the sheet hears of a change only by `hear`. */
function shared(source = FIRST) {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  let seconds = 0;
  const store = createWhiteboardStore(db, () => 0, () => new Date(Date.UTC(2026, 0, 1) + ++seconds * 1000));
  const sources = { agent: () => ({}) as never, hasImage: () => true };
  const { id } = store.add('Plan', null, USER).made;
  const refusing = <T>(run: () => T): Promise<T> =>
    Promise.resolve().then(run).catch((error: Error) => Promise.reject(new Error(`Error invoking remote method 'whiteboard:change': Error: ${error.message}`)));
  const view = () => ({ whiteboard: store.get(id)!, items: store.items(id) });
  const news: SheetNews[] = [];
  const say = (each: SheetNews) => news.push(each);
  const editing = createSheetEditing({
    id,
    api: {
      change: (_id, ops, seen) => refusing(() => store.change(id, USER, seen, ops, sources).result),
      undo: (_id, number) => refusing(() => store.undo(id, USER, number, sources).result),
      read: () => refusing(view),
    },
    show: () => {},
    say,
    unsay: (about) => news.splice(0, news.length, ...news.filter((each) => each.about !== about)),
  });
  const hear = () => editing.take(view());
  const pick = vi.fn();
  const converting = createConverting({ editing, say, pick });
  const ada = (...ops: WhiteboardOp[]) => store.change(id, ADA, store.get(id)!.change, ops, sources).result;
  const adaUndoes = (number: number) => store.undo(id, ADA, number, sources);
  ada({ op: 'add', kind: 'mermaid', id: BLOCK, x: 0, y: 0, width: 400, height: 300, data: { source } });
  hear();
  /** What the daemon has: the words of its shapes, and the kind of anything else but a line. */
  const there = () => store.items(id).flatMap(({ kind, data }) => (kind === 'connector' ? [] : [kind === 'shape' ? String(data.text) : kind]));
  const drawn = () => shownItems(editing.items()).flatMap(({ kind, data }) => (kind === 'connector' ? [] : [kind === 'shape' ? String(data.text) : kind]));
  const sourceNow = () => store.items(id).find((each) => each.id === BLOCK)?.data.source;
  const shape = (text: string): WhiteboardItem => store.items(id).find((each) => each.data.text === text)!;
  const settled = async () => {
    await editing.settled();
    hear();
  };
  const convert = async () => {
    await converting.convert(BLOCK, String(sourceNow()));
    await settled();
    news.length = 0;
  };
  /** Presses Convert with `typed` in the card and not saved yet. */
  const convertTyped = async (typed: string) => {
    await converting.convert(BLOCK, typed, () => {
      editing.write([sourceEdit(typed)]);
      editing.stopTyping(BLOCK);
    });
    await editing.settled();
  };
  return { editing, converting, news, pick, hear, ada, adaUndoes, there, drawn, sourceNow, shape, settled, convert, convertTyped };
}
type Shared = ReturnType<typeof shared>;
const said = ({ news }: Shared) => news.map(({ message }) => message);

describe('turning a Mermaid block into shapes', () => {
  it('saves what is typed first, so the shapes are undone before the words', async () => {
    const world = shared();
    world.editing.startTyping(BLOCK);
    await world.convertTyped(MINE);
    expect(world.there()).toEqual(['mermaid', 'Mine', 'Two']);
    expect(world.pick).toHaveBeenLastCalledWith(expect.arrayContaining([world.shape('Mine').id, world.shape('Two').id]));
    world.editing.undo();
    await world.settled();
    expect([world.there(), world.sourceNow()]).toEqual([['mermaid'], MINE]);
    world.editing.undo();
    await world.settled();
    expect(world.sourceNow()).toBe(FIRST);
    expect(world.news).toEqual([]);
  });

  it.each([['has', true], ['has not', false]])('makes none from words refused over someone else’s, which the sheet %s heard of', async (_name, heard) => {
    const world = shared();
    world.editing.startTyping(BLOCK);
    world.ada(sourceEdit(ADAS));
    if (heard) world.hear();
    await world.convertTyped(MINE);
    expect([world.there(), world.sourceNow()]).toEqual([['mermaid'], ADAS]);
    expect(world.news).toMatchObject([{ tone: 'error', message: expect.stringMatching(/yours was not saved/), useMine: expect.any(Function) }]);
  });

  it('makes none from a source changed meanwhile, and says who changed it', async () => {
    const world = shared();
    world.ada(sourceEdit(ADAS));
    await world.converting.convert(BLOCK, FIRST);
    await world.settled();
    expect(world.drawn()).toEqual(['mermaid']);
    expect(said(world)).toEqual(['Ada changed this diagram meanwhile, so it was not turned into shapes.']);
    expect(world.news[0]!.useMine).toBeUndefined();
  });

  it.each([['has', true], ['has not', false]])('makes no second set beside someone else’s, which the sheet %s heard of', async (_name, heard) => {
    const world = shared();
    world.ada(adasShape());
    if (heard) world.hear();
    await world.converting.convert(BLOCK, FIRST);
    await world.settled();
    expect(world.drawn()).toEqual(['New']);
    expect(said(world)).toEqual(['Ada had already turned this diagram into shapes.']);
  });

  it('is done once for two presses', async () => {
    const world = shared();
    await Promise.all([world.converting.convert(BLOCK, FIRST), world.converting.convert(BLOCK, FIRST)]);
    await world.settled();
    expect(world.there()).toEqual(['mermaid', 'One', 'Two']);
    expect(world.news).toEqual([]);
  });

  it('leaves the typing be when there is nothing to make shapes of, and says why', async () => {
    const world = shared();
    const end = vi.fn();
    await world.converting.convert(BLOCK, 'sequenceDiagram\n  A->>B: Hello', end);
    await world.converting.convert(BLOCK, 'flowchart LR\n  ???', end);
    expect(end).not.toHaveBeenCalled();
    expect(said(world)).toEqual([
      'Only flowcharts and class diagrams can be turned into shapes, so this one stays a Mermaid block.',
      'This diagram could not be read as shapes, so it stays a Mermaid block.',
    ]);
  });
});

describe('deleting the last of the shapes', () => {
  const removeAll = async (world: Shared, ...texts: string[]) => {
    world.converting.remove(texts.map((text) => world.shape(text).id));
    await world.settled();
  };

  const BACK = 'The Mermaid diagram is back in place of its shapes. Press Delete to remove it too.';

  it('brings the diagram back, picked, and says so; one undo has the shape again, and a second delete takes the diagram', async () => {
    const world = shared();
    await world.convert();
    await removeAll(world, 'One');
    expect([world.there(), said(world)]).toEqual([['mermaid', 'Two'], []]);
    await removeAll(world, 'Two');
    expect([world.drawn(), world.sourceNow(), said(world)]).toEqual([['mermaid'], FIRST, [BACK]]);
    expect(world.pick).toHaveBeenLastCalledWith([BLOCK]);
    world.editing.undo();
    await world.settled();
    expect(world.drawn()).toEqual(['Two']);
    await removeAll(world, 'Two');
    world.converting.remove([BLOCK]);
    await world.settled();
    expect(world.there()).toEqual([]);
  });

  it.each([['has', true], ['has not', false]])('keeps what someone else wrote in the diagram since, which the sheet %s heard of', async (_name, heard) => {
    const world = shared();
    await world.convert();
    world.ada(sourceEdit(ADAS));
    if (heard) world.hear();
    await removeAll(world, 'One', 'Two');
    expect([world.drawn(), world.sourceNow(), said(world)]).toEqual([['mermaid'], ADAS, [BACK]]);
  });

  it('keeps the block of a shape someone else added meanwhile, unheard of', async () => {
    const world = shared();
    await world.convert();
    world.ada(adasShape());
    await removeAll(world, 'One', 'Two');
    expect(world.there()).toEqual(['mermaid', 'New']);
    expect(said(world)).toEqual([expect.stringMatching(/^Ada added or changed a shape made from this Mermaid diagram/)]);
  });
});

describe('going back to Mermaid', () => {
  it('removes the shapes and the lines to them, and nothing else said to be made from it', async () => {
    const world = shared();
    await world.convert();
    world.ada({ op: 'add', kind: 'sticky', id: 'ada-note', parent: BLOCK, data: { text: 'Keep' } });
    world.hear();
    world.converting.back(BLOCK);
    await world.settled();
    expect(world.drawn()).toEqual(['mermaid', 'sticky']);
    expect(world.editing.items().filter(({ kind }) => kind === 'connector')).toEqual([]);
    expect(world.pick).toHaveBeenLastCalledWith([BLOCK]);
  });

  it.each([
    ['added', () => adasShape()],
    ['changed', (world: Shared): WhiteboardOp => ({ op: 'edit', id: world.shape('One').id, data: { text: 'New' } })],
  ])('says why the diagram is still hidden when someone else %s a shape meanwhile', async (_name, op) => {
    const world = shared();
    await world.convert();
    world.ada(op(world));
    world.converting.back(BLOCK);
    await world.settled();
    expect(world.drawn()).toEqual(['New']);
    expect(said(world)).toEqual(['Ada added or changed a shape made from this Mermaid diagram, so it stays, in the diagram’s place. Pick it and press Back to Mermaid to remove it.']);
    world.converting.back(BLOCK);
    await world.settled();
    expect(world.drawn()).toEqual(['mermaid']);
  });
});

describe('undoing the shapes', () => {
  it('says why the diagram is still hidden behind what someone else added or changed', async () => {
    for (const op of [() => adasShape(), (world: Shared): WhiteboardOp => ({ op: 'edit', id: world.shape('One').id, data: { text: 'New' } })]) {
      const world = shared();
      await world.convert();
      world.ada(op(world));
      world.editing.undo();
      await world.settled();
      expect(world.drawn()).toEqual(['New']);
      expect(said(world)).toEqual([expect.stringMatching(/^Ada added or changed a shape .* press Back to Mermaid/)]);
    }
  });

  const CHANGED = 'Ada changed this Mermaid diagram since, so the shapes made from it before did not come back.';
  const CONVERTED = 'Ada has turned this Mermaid diagram into shapes since, so the ones made from it before did not come back.';

  it.each([
    ['changed', sourceEdit(ADAS), ['mermaid'], CHANGED],
    ['turned into shapes', adasShape(), ['New'], CONVERTED],
  ])('and doing it again leaves a diagram that someone else has %s since, and says who', async (_name, op, left, why) => {
    const world = shared();
    await world.convert();
    world.editing.undo();
    await world.settled();
    world.ada(op);
    world.hear();
    world.editing.redo();
    await world.settled();
    expect(world.drawn()).toEqual(left);
    expect(said(world)).toEqual([why]);
  });

  it('and doing it again brings them back once someone else’s change to the diagram is undone', async () => {
    const world = shared();
    await world.convert();
    world.editing.undo();
    await world.settled();
    world.adaUndoes(world.ada(sourceEdit(ADAS)).change!);
    world.hear();
    world.editing.redo();
    await world.settled();
    expect(world.drawn()).toEqual(['One', 'Two']);
    expect(said(world)).toEqual([]);
  });

  it.each([
    ['added a shape', adasShape(), ['One', 'Two', 'New']],
    ['changed its source', sourceEdit(ADAS), ['One', 'Two']],
  ])('brings back one deleted from those still there, though someone else has %s since', async (_name, op, drawn) => {
    const world = shared();
    await world.convert();
    world.converting.remove([world.shape('One').id]);
    await world.settled();
    world.ada(op);
    world.hear();
    world.editing.undo();
    await world.settled();
    expect(world.drawn().sort()).toEqual(drawn.sort());
    expect(said(world)).toEqual([]);
  });

  it('gone back to Mermaid, leaves a diagram that someone else has changed since where it is, and says who', async () => {
    const world = shared();
    await world.convert();
    world.editing.write([{ op: 'edit', id: world.shape('One').id, x: 2000 }]);
    await world.settled();
    world.converting.back(BLOCK);
    await world.settled();
    const block = () => world.editing.items().find(({ id }) => id === BLOCK)!;
    const { x } = block();
    world.ada(sourceEdit(ADAS));
    world.hear();
    world.editing.undo();
    await world.settled();
    expect([world.drawn(), world.sourceNow(), block().x]).toEqual([['mermaid'], ADAS, x]);
    expect(said(world)).toEqual([CHANGED]);
  });
});

describe('typing in a block that is turned into shapes', () => {
  it('says so of someone else’s once the typing ends, and nothing of the user’s own', async () => {
    const world = shared();
    world.ada(adasShape());
    world.hear();
    world.converting.typingEnded(BLOCK);
    expect(said(world)).toEqual(['Ada turned this diagram into shapes while you typed. Back to Mermaid shows its source again.']);
    const own = shared();
    await own.convert();
    own.converting.typingEnded(BLOCK);
    expect(own.news).toEqual([]);
  });
});

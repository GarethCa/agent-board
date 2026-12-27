import { execFileSync } from 'node:child_process';
import { readdirSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, migrate } from '../src/migrate.ts';
import { AGENT_ERROR, BOARD_ERROR, newShapeData, SHAPE_TYPES, type DaemonEvent, type WhiteboardItem, type WhiteboardOp } from '../src/protocol.ts';
import { tempDataDir, tempRepo } from './helpers.ts';
import { whiteboardDaemon } from './whiteboard-daemon.ts';

/** A sticky note's green. */
const GREEN = '#b2f2bb';
const sticky = (text: string, fields: Partial<WhiteboardOp> = {}): WhiteboardOp => ({ op: 'add', kind: 'sticky', data: { text }, ...fields }) as WhiteboardOp;
const named = (items: WhiteboardItem[], id: string) => items.find((item) => item.id === id);

describe('whiteboards', () => {
  it("makes an agent's new whiteboard a tab of its huddle, and says who wrote each thing on it", async () => {
    const { client, recorder, start } = await whiteboardDaemon();
    const chat = await start('Chat', { huddleChat: true });
    const made = await chat.make('Checkout flow');
    expect(made).toMatchObject({ title: 'Checkout flow', huddle: chat.agent.sessionId, itemId: null, change: 0, items: 0, unplacedAt: null });

    const helper = await start('Helper', { huddle: chat.agent.sessionId });
    const wrote = await helper.write(`whiteboard:${made.id.slice(0, 8)}`, [
      { op: 'add', kind: 'shape', as: 'cart', x: 0, y: 0, data: { shape: 'rectangle', text: 'Cart', fill: 'yellow' } },
      { op: 'add', kind: 'shape', as: 'pay', x: 0, y: 300, data: { shape: 'diamond', text: 'Paid?' } },
      { op: 'add', kind: 'connector', as: 'line', data: { from: { id: 'cart' }, to: { id: 'pay' }, label: 'checkout' } },
    ]);
    expect(wrote).toMatchObject({ change: 1, seen: 1, kept: [], putBack: [], others: [] });
    await client.call('whiteboard.change', { id: made.id, ops: [sticky('Ask finance')] });

    const { whiteboard, items } = await chat.read(made.id);
    expect(whiteboard).toMatchObject({ change: 2, items: 4 });
    const by = { kind: 'agent', sessionId: helper.agent.sessionId, name: 'Helper', harness: 'claude' };
    expect(named(items, wrote.names.cart!)).toMatchObject({ kind: 'shape', data: { text: 'Cart', fill: '#fff3bf', fillSlot: 'yellow' }, madeBy: by, changedBy: by, changed: 1, mark: null });
    // Its connector left the bottom of the one above for the top of the one below.
    expect(named(items, wrote.names.line!)!.data).toMatchObject({ from: { id: wrote.names.cart, side: 'bottom' }, to: { id: wrote.names.pay, side: 'top' }, label: 'checkout', endEnd: 'arrow' });
    expect(items.find((item) => item.kind === 'sticky')).toMatchObject({ data: { text: 'Ask finance' }, madeBy: { kind: 'user' }, changed: 2 });

    const heard = recorder.events.filter((event) => event.type === 'whiteboard.changed');
    expect(heard.map((event) => [event.change.change, event.change.by.kind, event.items.length])).toEqual([[1, 'agent', 3], [2, 'user', 1]]);
  });

  it('takes every kind of shape with its whole data, as the app draws one', async () => {
    const { client } = await whiteboardDaemon();
    const { id } = await client.call('whiteboard.new', { title: 'Shapes' });
    await client.call('whiteboard.change', { id, ops: SHAPE_TYPES.map((shape): WhiteboardOp => ({ op: 'add', kind: 'shape', data: { ...newShapeData(shape) } })) });
    const { items } = await client.call('whiteboard.read', { id });
    expect(items.map(({ data }) => data)).toEqual(SHAPE_TYPES.map((shape) => newShapeData(shape)));
  });

  describe('two writers at once', () => {
    /** A whiteboard with two notes joined by a line, all Ana's (change 1), which Ben has read too. */
    async function shared() {
      const world = await whiteboardDaemon();
      const [ana, ben] = [await world.start('Ana', { huddleChat: true }), await world.start('Ben', { huddleChat: true })];
      const { id } = await ana.make('Plan');
      const { names } = await ana.write(id, [
        sticky('One', { as: 'one', x: 0, y: 0 }),
        sticky('Two', { as: 'two', x: 400, y: 0 }),
        { op: 'add', kind: 'connector', as: 'line', data: { from: { id: 'one' }, to: { id: 'two' } } },
      ]);
      const [one, two, line] = [names.one!, names.two!, names.line!];
      const item = async (itemId: string) => named((await world.client.call('whiteboard.read', { id })).items, itemId);
      return { ...world, ana, ben, id, one, two, line, item };
    }

    it('keeps what each adds, and tells each what the other did', async () => {
      const { ana, ben, id } = await shared();
      const [mine, theirs] = await Promise.all([ana.write(id, [sticky('Ana’s')], 1), ben.write(id, [sticky('Ben’s')], 1)]);
      const { items, whiteboard } = await ana.read(id);
      expect(items.map((item) => item.data.text).filter(Boolean)).toEqual(expect.arrayContaining(['One', 'Two', 'Ana’s', 'Ben’s']));
      expect(whiteboard.change).toBe(3);
      const second = mine.change === 3 ? mine : theirs;
      expect(second.others).toEqual([expect.objectContaining({ change: 2, item: expect.objectContaining({ changed: 2 }) })]);
    });

    it('lets two change different things about one item, and refuses the second of two on the same thing', async () => {
      const { ana, ben, id, one, item } = await shared();
      await ana.write(id, [{ op: 'edit', id: one, data: { text: 'Ana says' } }], 1);
      await ben.write(id, [{ op: 'edit', id: one, x: 80, data: { color: 'green' } }], 1);
      expect(await item(one)).toMatchObject({ x: 80, data: { text: 'Ana says', color: GREEN }, changedBy: { name: 'Ben' } });

      const refused = ben.write(id, [sticky('Never made'), { op: 'edit', id: one, data: { text: 'Ben says' } }], 1);
      await expect(refused).rejects.toMatchObject({ code: BOARD_ERROR.conflict, message: expect.stringMatching(/^step 2: Ana changed the text of item .* in change 2/) });
      expect((await ana.read(id)).items).toHaveLength(3);
      // Having read it, it goes through.
      await ben.write(id, [{ op: 'edit', id: one, data: { text: 'Ben says' } }], 3);
      expect(await item(one)).toMatchObject({ data: { text: 'Ben says' } });
    });

    it('puts back an item one removed while the other edited it, marked, with its line, until someone who has seen that changes it', async () => {
      const { ana, ben, id, one, two, line, item } = await shared();
      expect((await ana.write(id, [{ op: 'remove', id: one }], 1)).removed.sort()).toEqual([one, line].sort());
      const wrote = await ben.write(id, [{ op: 'edit', id: one, data: { text: 'Still needed' } }], 1);
      expect(wrote.putBack.sort()).toEqual([one, line].sort());
      expect(await item(one)).toMatchObject({ x: 0, data: { text: 'Still needed' }, madeBy: { name: 'Ana' }, mark: { what: 'removed', by: { name: 'Ana' }, change: 3 } });
      expect(await item(line)).toMatchObject({ data: { from: { id: one }, to: { id: two } }, mark: { what: 'removed' } });

      await ana.write(id, [{ op: 'edit', id: one, data: { text: 'Agreed' } }], 3);
      expect(await item(one)).toMatchObject({ data: { text: 'Agreed' }, mark: null });
    });

    it('keeps an item one edited while the other removed it, marked, and says so', async () => {
      const { ana, ben, id, one, two, line, item } = await shared();
      await ben.write(id, [{ op: 'edit', id: one, x: 60 }], 1);
      const wrote = await ana.write(id, [{ op: 'remove', id: one }, { op: 'remove', id: two }], 1);
      expect(wrote.kept).toEqual([expect.objectContaining({ id: one, change: 2, by: expect.objectContaining({ name: 'Ben' }) })]);
      expect(wrote.removed.sort()).toEqual([two, line].sort());
      expect(await item(one)).toMatchObject({ x: 60, changedBy: { name: 'Ben' }, mark: { what: 'kept', by: { name: 'Ana' }, change: 3 } });
      // Once Ana has read that, it goes.
      await ana.write(id, [{ op: 'remove', id: one }], 3);
      expect(await item(one)).toBeUndefined();
    });

    it('keeps an item someone joined a line to since, and takes a remove of one already gone as done', async () => {
      const { ana, ben, id, one, two, line } = await shared();
      const third = await ben.write(id, [sticky('Three', { as: 'three' }), { op: 'add', kind: 'connector', data: { from: { id: two }, to: { id: 'three' } } }], 1);
      const wrote = await ana.write(id, [{ op: 'remove', id: two }, { op: 'remove', id: one }], 1);
      expect(wrote).toMatchObject({ kept: [{ id: two }], removed: expect.arrayContaining([one, line]) });
      expect(await ben.write(id, [{ op: 'remove', id: one }], third.seen!)).toMatchObject({ change: null, removed: [] });
    });

    it('needs to know what the writer has read before it edits, removes or renames', async () => {
      const { ana, id, one } = await shared();
      for (const op of [{ op: 'edit', id: one, x: 1 }, { op: 'remove', id: one }, { op: 'rename', title: 'New' }] as WhiteboardOp[]) {
        await expect(ana.write(id, [op])).rejects.toThrow(/needs seen/);
      }
      await expect(ana.write(id, [{ op: 'edit', id: one, x: 1 }], 9)).rejects.toThrow(/seen is 9/);
    });
  });

  describe('undo', () => {
    async function written() {
      const world = await whiteboardDaemon();
      const [ana, ben] = [await world.start('Ana', { huddleChat: true }), await world.start('Ben', { huddleChat: true })];
      const { id } = await ana.make('Plan');
      const { names } = await ana.write(id, [sticky('One', { as: 'one', x: 0, y: 0 }), sticky('Two', { as: 'two', x: 400, y: 0 })]);
      const texts = async () => (await world.client.call('whiteboard.read', { id })).items.map((item) => item.data.text ?? item.kind).sort();
      const item = async (itemId: string) => named((await world.client.call('whiteboard.read', { id })).items, itemId);
      return { ...world, ana, ben, id, one: names.one!, two: names.two!, texts, item };
    }

    it('takes back one change and leaves what others did before and since', async () => {
      const { client, ana, ben, id, one, two, item } = await written();
      await ana.write(id, [{ op: 'edit', id: one, data: { text: 'Uno' } }, { op: 'edit', id: two, x: 500, data: { text: 'Dos' } }, { op: 'rename', title: 'El plan' }], 1);
      await ben.write(id, [{ op: 'edit', id: one, data: { text: 'Eins' } }, { op: 'edit', id: one, data: { color: 'green' } }], 2);
      const undone = await client.call('whiteboard.undo', { id, change: 2 });
      expect(undone).toMatchObject({ change: 4, whiteboard: { title: 'Plan' }, left: [{ id: one, why: expect.stringMatching(/text changed by Ben in change 3/) }] });
      expect(await item(one)).toMatchObject({ data: { text: 'Eins', color: GREEN } });
      expect(await item(two)).toMatchObject({ x: 400, data: { text: 'Two' }, changedBy: { kind: 'user' } });

      const history = await client.call('whiteboard.history', { id });
      expect(history.map(({ change, undoes, undoneBy, undoable }) => ({ change, undoes, undoneBy, undoable }))).toEqual([
        { change: 4, undoes: 2, undoneBy: null, undoable: true },
        { change: 3, undoes: null, undoneBy: null, undoable: true },
        // Not undone as a whole: its text can be, but only once what Ben did to it is undone.
        { change: 2, undoes: null, undoneBy: null, undoable: false },
        { change: 1, undoes: null, undoneBy: null, undoable: true },
      ]);
      await expect(ana.undo(id, 2)).rejects.toThrow(/nothing of change 2 is left to undo.*text changed by Ben in change 3/);
      await ben.undo(id, 3);
      expect((await client.call('whiteboard.history', { id })).find((each) => each.change === 2)).toMatchObject({ undoneBy: null, undoable: true });
      expect(await item(one)).toMatchObject({ data: { text: 'Uno' } });
      expect(await ana.undo(id, 2)).toMatchObject({ left: [] });
      expect(await item(one)).toMatchObject({ data: { text: 'One' } });
      await expect(ana.undo(id, 2)).rejects.toThrow(/undone already, by change 6/);
      await expect(ana.undo(id, 40)).rejects.toThrow(/no change 40/);
    });

    it("leaves an item whose line another writer has changed, the line's maker being the undone change's", async () => {
      const { client, ana, ben, id, one, two, item, texts } = await written();
      const { names } = await ana.write(id, [{ op: 'add', kind: 'connector', as: 'line', data: { from: { id: one }, to: { id: two } } }], 1);
      await ben.write(id, [{ op: 'edit', id: names.line!, data: { label: 'Ben’s words' } }], 2);
      await expect(ana.undo(id, 1)).rejects.toMatchObject({ code: BOARD_ERROR.conflict, message: expect.stringMatching(new RegExp(`line ${names.line!.slice(0, 8)}.*changed by Ben in change 3`)) });
      expect(await item(names.line!)).toMatchObject({ data: { label: 'Ben’s words' } });
      // With Ben's change undone, whoever undid it, the line is Ana's alone again.
      await client.call('whiteboard.undo', { id, change: 3 });
      expect(await ana.undo(id, 1)).toMatchObject({ left: [] });
      expect(await texts()).toEqual([]);
    });

    it('leaves an item joined by a line whose older changes the history has let go, as they may be anyone’s', async () => {
      const { ana, ben, id, one, two, item } = await written();
      const { names } = await ana.write(id, [{ op: 'add', kind: 'connector', as: 'line', data: { from: { id: one }, to: { id: two } } }], 1);
      await ben.write(id, [{ op: 'edit', id: names.line!, data: { label: 'Ben’s words' } }], 2);
      const source = (letter: string) => ({ source: letter.repeat(60_000) });
      const { items } = await ana.write(id, Array.from({ length: 120 }, () => ({ op: 'add', kind: 'markdown', data: source('a') }) as WhiteboardOp));
      const edit = async (letter: string, seen: number) => (await ana.write(id, items.map(({ id: block }) => ({ op: 'edit', id: block, data: source(letter) }) as WhiteboardOp), seen)).dropped.changes;
      expect([await edit('b', 4), await edit('c', 5), await edit('d', 6)]).toEqual([null, null, 5]);
      const { names: added } = await ana.write(id, [sticky('Three', { as: 'three' })]);
      await ana.write(id, [{ op: 'edit', id: names.line!, data: { to: { id: added.three! } } }], 8);
      await expect(ana.undo(id, 8)).rejects.toThrow(/older changes are no longer kept/);
      expect(await item(names.line!)).toMatchObject({ data: { label: 'Ben’s words' } });
    });

    it('never takes back what an undo of part of a change left standing', async () => {
      const { client, ana, ben, id, two, item, texts } = await written();
      const { names } = await ana.write(id, [sticky('Three', { as: 'three' })], 1);
      const three = names.three!;
      await ben.write(id, [{ op: 'edit', id: three, data: { text: 'Ben’s words', color: 'green' } }], 2);
      await client.call('whiteboard.change', { id, seen: 3, ops: [{ op: 'edit', id: three, data: { text: 'The user’s' } }] });
      // The colour goes back; the text is the user's by now.
      expect(await client.call('whiteboard.undo', { id, change: 3 })).toMatchObject({ change: 5, left: [{ id: three }] });
      await client.call('whiteboard.undo', { id, change: 4 });
      expect(await item(three)).toMatchObject({ data: { text: 'Ben’s words' } });
      await expect(ana.undo(id, 2)).rejects.toThrow(/changed by Ben in change 3/);
      expect(await item(three)).toMatchObject({ data: { text: 'Ben’s words' } });

      // Ben's words can be undone by themselves, and then nothing is left of them.
      expect(await ben.undo(id, 3)).toMatchObject({ left: [] });
      await ana.undo(id, 2);
      expect(await texts()).toEqual(['One', 'Two']);
      expect(await item(two)).toBeDefined();
    });

    it('leaves a value another writer has set again since, though it is the same', async () => {
      const { ana, ben, id, one, item } = await written();
      await ana.write(id, [{ op: 'edit', id: one, data: { text: 'Uno' } }], 1);
      await ben.write(id, [{ op: 'edit', id: one, data: { text: 'Eins' } }], 2);
      await ben.write(id, [{ op: 'edit', id: one, data: { text: 'Uno' } }], 3);
      await expect(ana.undo(id, 2)).rejects.toThrow(/text changed by Ben in change 4/);
      expect(await item(one)).toMatchObject({ data: { text: 'Uno' } });
    });

    it('takes a colour and its theme colour back together, or neither, and names who changed the other', async () => {
      const { ana, ben, id, item } = await written();
      const { names } = await ana.write(id, [
        { op: 'add', kind: 'shape', as: 'box', x: 0, y: 300, data: { shape: 'rectangle', fill: 'none' } },
        { op: 'add', kind: 'text', as: 'words', x: 0, y: 600, data: { text: 'Why', color: '#123456' } },
      ], 1);
      const [box, words] = [names.box!, names.words!];
      const paint = (fill: string, color: string): WhiteboardOp[] => [{ op: 'edit', id: box, data: { fill } }, { op: 'edit', id: words, data: { color } }];
      await ana.write(id, paint('#fff3bf', '#c16400'), 2);
      // The same colours by their names: only the theme colour of each changes.
      await ben.write(id, paint('yellow', 'yellow'), 3);
      const refusal = await ana.undo(id, 3).then(() => '', (error: Error) => error.message);
      expect(refusal).toMatch(/had its fill changed by Ben in change 4/);
      expect(refusal).toMatch(/had its color changed by Ben in change 4/);
      expect(await item(box)).toMatchObject({ data: { fill: '#fff3bf', fillSlot: 'yellow' } });
      expect(await item(words)).toMatchObject({ data: { color: '#c16400', colorSlot: 'yellow' } });

      // With Ben's undone, Ana's are hers to undo.
      expect(await ben.undo(id, 4)).toMatchObject({ left: [] });
      expect(await ana.undo(id, 3)).toMatchObject({ left: [] });
      expect(await item(box)).toMatchObject({ data: { fill: null, fillSlot: null } });
      expect(await item(words)).toMatchObject({ data: { color: '#123456', colorSlot: null } });
    });

    it('leaves a theme colour whose colour another writer has changed since', async () => {
      const { ana, ben, id, item } = await written();
      const { names } = await ana.write(id, [{ op: 'add', kind: 'shape', as: 'box', x: 0, y: 300, data: { shape: 'rectangle', fill: 'green' } }], 1);
      const box = names.box!;
      await ana.write(id, [{ op: 'edit', id: box, data: { fill: '#fff3bf' } }], 2);
      // Both fields are Ana's, and Ben's fixed colour changes only one of them.
      await ben.write(id, [{ op: 'edit', id: box, data: { fill: '#abcdef' } }], 3);
      await expect(ana.undo(id, 3)).rejects.toThrow(/fill, fillSlot changed by Ben in change 4/);
      expect(await item(box)).toMatchObject({ data: { fill: '#abcdef', fillSlot: null } });
    });

    it('never joins a line to one item at both ends', async () => {
      const { ana, ben, id, one, two, item } = await written();
      const { names } = await ana.write(id, [sticky('Three', { as: 'three', x: 800, y: 0 }), { op: 'add', kind: 'connector', as: 'line', data: { from: { id: 'three' }, to: { id: one } } }], 1);
      const line = names.line!;
      await ana.write(id, [{ op: 'edit', id: line, data: { to: { id: two }, label: 'then' } }], 2);
      await ben.write(id, [{ op: 'edit', id: line, data: { from: { id: one } } }], 3);
      const undone = await ana.undo(id, 3);
      expect(undone.left).toEqual([{ id: line, why: expect.stringMatching(/can't have its to back: .*can't join an item to itself/) }]);
      expect(await item(line)).toMatchObject({ data: { from: { id: one }, to: { id: two } } });
      expect((await item(line))!.data.label ?? '').toBe('');
    });

    it('checks what it would give back as it checks a write: a size over the limit stays, and is named', async () => {
      const { ana, ben, id, item } = await written();
      const long = (length: number) => 'x'.repeat(length);
      const { names } = await ana.write(id, [{ op: 'add', kind: 'code', as: 'code', data: { source: long(65_000) } }], 1);
      const code = names.code!;
      await ana.write(id, [{ op: 'edit', id: code, x: 50, data: { source: 'short' } }], 2);
      await ben.write(id, [{ op: 'edit', id: code, data: { path: long(900) } }], 3);
      const undone = await ana.undo(id, 3);
      expect(undone.left).toEqual([{ id: code, why: expect.stringMatching(/source.*at most 65536 bytes/) }]);
      expect(await item(code)).toMatchObject({ data: { source: 'short', path: long(900) } });
      expect((await item(code))!.x).not.toBe(50);
      // With the path gone there is room for it.
      await ben.undo(id, 4);
      expect(await ana.undo(id, 3)).toMatchObject({ left: [] });
      expect((await item(code))!.data.source).toHaveLength(65_000);
    });

    it('never gives an item a block that has gone, and leaves it the one it has', async () => {
      const { ana, ben, id, one, item } = await written();
      const block = (as: string): WhiteboardOp => ({ op: 'add', kind: 'mermaid', as, data: { source: 'graph TD; A-->B' } });
      const { names } = await ana.write(id, [block('old'), block('new'), { op: 'edit', id: one, parent: 'old' }], 1);
      await ana.write(id, [{ op: 'edit', id: one, parent: names.new!, data: { text: 'Uno' } }], 2);
      await ben.write(id, [{ op: 'remove', id: names.old! }], 3);
      const undone = await ana.undo(id, 3);
      expect(undone.left).toEqual([{ id: one, why: expect.stringMatching(/parent.*was removed/) }]);
      expect(await item(one)).toMatchObject({ parent: names.new, data: { text: 'One' } });
    });

    it('leaves a block someone else has made an item from since, and only since', async () => {
      const { ana, ben, id, one, item } = await written();
      const { names } = await ana.write(id, [{ op: 'add', kind: 'mermaid', as: 'flow', data: { source: 'graph TD; A-->B' } }], 1);
      const flow = names.flow!;
      // Ana's own shape, but it is Ben who says it came from the block.
      await ben.write(id, [{ op: 'edit', id: one, parent: flow }], 2);
      await expect(ana.undo(id, 2)).rejects.toThrow(/used by item .*Ben in change 3/);
      // Its removal, undone and then done again: Ben's link is older than that.
      await ana.write(id, [{ op: 'remove', id: flow }], 3);
      await ana.undo(id, 4);
      expect(await ana.undo(id, 5)).toMatchObject({ left: [] });
      expect(await item(flow)).toBeUndefined();
      expect(await item(one)).toMatchObject({ parent: flow });
    });

    it('brings every kind back as it was', async () => {
      const { ana, ben, id, one, two, item } = await written();
      const kinds: WhiteboardOp[] = [
        { op: 'add', kind: 'shape', data: { shape: 'diamond', text: 'Paid?', fill: 'yellow' } },
        { op: 'add', kind: 'shape', data: { shape: 'ellipse', text: 'Own', fill: '#123456' } },
        sticky('Green', { data: { text: 'Green', color: 'green' } }),
        { op: 'add', kind: 'text', data: { text: 'Words' } },
        { op: 'add', kind: 'connector', data: { from: { id: one }, to: { id: two }, label: 'then', relation: 'inheritance' } },
        { op: 'add', kind: 'pen', data: { points: [[10, 10], [40, 80]], color: '#ff0000', thickness: 3 } },
        { op: 'add', kind: 'section', data: { title: 'Part', color: 'yellow' } },
        { op: 'add', kind: 'agent', data: { sessionId: ben.agent.sessionId } },
        { op: 'add', kind: 'mermaid', as: 'flow', data: { source: 'graph TD; A-->B' } },
        { op: 'add', kind: 'markdown', data: { source: '# Title' } },
        { op: 'add', kind: 'code', data: { source: 'let a = 1;', language: 'ts', path: 'a.ts', startLine: 4 } },
        { op: 'add', kind: 'shape', parent: 'flow', rotation: 45, data: { shape: 'rectangle', text: 'A' } },
      ];
      const { items } = await ana.write(id, kinds, 1);
      expect(items).toHaveLength(kinds.length);
      await ana.write(id, items.map((each) => ({ op: 'remove', id: each.id }) as WhiteboardOp), 2);
      expect(await ben.undo(id, 3)).toMatchObject({ left: [] });
      // All but who last changed it and when.
      const said = (each: object) => ({ ...each, changed: null, changedAt: null, changedBy: null });
      for (const each of items) expect(said((await item(each.id))!)).toEqual(said(each));
    });

    it('is a change that can be undone, and then done again', async () => {
      const { ana, id, one, item } = await written();
      await ana.write(id, [{ op: 'edit', id: one, data: { text: 'Uno' } }], 1);
      await ana.undo(id, 2);
      expect(await item(one)).toMatchObject({ data: { text: 'One' } });
      await ana.undo(id, 3);
      expect(await item(one)).toMatchObject({ data: { text: 'Uno' } });
      await ana.undo(id, 2);
      expect(await item(one)).toMatchObject({ data: { text: 'One' } });
    });

    it('says in the history what each change touched, by name, an item that has gone since too', async () => {
      const { client, recorder, ana, ben, id, one, two } = await written();
      const { names } = await ana.write(
        id,
        [
          { op: 'edit', id: one, data: { text: 'Pay once\nand only once' } },
          { op: 'add', kind: 'section', x: 2000, y: 0, width: 400, height: 300, data: { title: 'Later' }, as: 'later' },
          { op: 'add', kind: 'connector', data: { from: { id: one }, to: { id: two } }, as: 'line' },
        ],
        1,
      );
      await ben.write(id, [{ op: 'remove', id: one }], 2);
      await ben.write(id, [{ op: 'rename', title: 'El plan' }], 3);
      const touched = (await client.call('whiteboard.history', { id })).map((each) => each.touched);
      expect(touched[0]).toEqual([]);
      expect(touched[1]).toEqual(expect.arrayContaining([{ id: one, what: 'removed', kind: 'sticky', name: 'Pay once' }, { id: names.line, what: 'removed', kind: 'connector', name: '' }]));
      expect(touched[2]).toHaveLength(3);
      expect(touched[2]).toEqual(
        expect.arrayContaining([
          { id: one, what: 'edited', kind: 'sticky', name: 'Pay once' },
          { id: names.later, what: 'added', kind: 'section', name: 'Later' },
          { id: names.line, what: 'added', kind: 'connector', name: '' },
        ]),
      );
      // The same as it is made, for a sheet that is open.
      await ben.write(id, [{ op: 'edit', id: two, data: { text: 'x'.repeat(100) } }], 4);
      const heard = await recorder.waitFor((e: DaemonEvent): e is Extract<DaemonEvent, { type: 'whiteboard.changed' }> => e.type === 'whiteboard.changed' && e.change.change === 5);
      expect(heard.change.touched).toEqual([{ id: two, what: 'edited', kind: 'sticky', name: `${'x'.repeat(39)}…` }]);
    });

    it('names a document by its first line, and leaves a diagram unnamed', async () => {
      const { client, ana, id } = await written();
      await ana.write(
        id,
        [
          { op: 'add', kind: 'markdown', data: { source: '#\n\n## How it pays\nOnce.' } },
          { op: 'add', kind: 'markdown', data: { source: '#1 on the list' } },
          { op: 'add', kind: 'mermaid', data: { source: 'graph TD; A-->B' } },
        ],
        1,
      );
      const { touched } = (await client.call('whiteboard.history', { id }))[0]!;
      expect(touched.map(({ name }) => name).sort()).toEqual(['', '#1 on the list', 'How it pays']);
    });

    it('names no more of what a change touched than a client can show', async () => {
      const { client, ana, id } = await written();
      await ana.write(id, Array.from({ length: 120 }, (_, n) => sticky(`Note ${n}`, { x: n * 10, y: 900 })), 1);
      expect((await client.call('whiteboard.history', { id }))[0]).toMatchObject({ added: 120, touched: { length: 50 } });
    });

    it('is offered in the history only where there is something of the change left to undo', async () => {
      const { client, ana, ben, id, one, two, item } = await written();
      const offered = async () => (await client.call('whiteboard.history', { id })).map(({ change, undoneBy, undoable }) => [change, undoneBy, undoable]).reverse().slice(1);
      await ana.write(id, [{ op: 'edit', id: one, data: { text: 'Uno' } }, { op: 'edit', id: two, data: { text: 'Dos' } }], 1);
      await ana.undo(id, 2);
      await ana.undo(id, 3);
      expect(await offered()).toEqual([[2, null, true], [3, 4, false], [4, null, true]]);
      await ana.undo(id, 4);
      expect(await offered()).toEqual([[2, 5, false], [3, null, true], [4, 5, false], [5, null, true]]);
      await expect(ana.undo(id, 2)).rejects.toThrow(/undone already, by change 5/);
      await ana.undo(id, 5);
      expect(await offered()).toEqual([[2, null, true], [3, 6, false], [4, null, true], [5, 6, false], [6, null, true]]);

      // Undone by another way than the last time, which leaves nothing of the undo before it.
      await ana.undo(id, 2);
      expect(await offered()).toEqual([[2, 7, false], [3, null, true], [4, 7, false], [5, null, true], [6, 7, false], [7, null, true]]);
      await ana.undo(id, 7);

      // Undone again but for what Ben has written since, which is still there to undo once his change is undone.
      await ben.write(id, [{ op: 'edit', id: two, data: { text: 'Zwei' } }], 8);
      expect(await ana.undo(id, 8)).toMatchObject({ left: [{ id: two }] });
      expect((await offered())[0]).toEqual([2, null, false]);
      await ben.undo(id, 9);
      expect((await offered())[0]).toEqual([2, null, true]);
      expect(await ana.undo(id, 2)).toMatchObject({ left: [] });
      expect([(await item(one))!.data.text, (await item(two))!.data.text]).toEqual(['One', 'Two']);
    });

    it('is offered again for an item it added that another undo has brought back', async () => {
      const { client, ana, ben, id, one, item } = await written();
      const change = async (number: number) => (await client.call('whiteboard.history', { id })).find((each) => each.change === number);
      const { names } = await ana.write(id, [sticky('Three', { as: 'three' }), { op: 'edit', id: one, data: { text: 'Uno' } }], 1);
      await ben.write(id, [{ op: 'remove', id: names.three! }], 2);
      await ana.undo(id, 2);
      expect(await change(2)).toMatchObject({ undoneBy: 4, undoable: false });
      await ben.undo(id, 3);
      expect(await item(names.three!)).toBeDefined();
      expect(await change(2)).toMatchObject({ undoneBy: null, undoable: true });
      expect(await ana.undo(id, 2)).toMatchObject({ removed: [names.three], left: [] });
    });

    it('brings back what was removed, as it was, its lines too', async () => {
      const { ana, ben, id, one, two, item } = await written();
      const { names } = await ben.write(id, [{ op: 'add', kind: 'connector', as: 'line', data: { from: { id: one }, to: { id: two }, label: 'then' } }], 1);
      const before = [await item(one), await item(names.line!)];
      await ana.write(id, [{ op: 'remove', id: one }], 2);
      await ana.undo(id, 3);
      const after = [await item(one), await item(names.line!)];
      expect(after.map((each) => [each!.data, each!.x, each!.madeBy, each!.madeAt])).toEqual(before.map((each) => [each!.data, each!.x, each!.madeBy, each!.madeAt]));
    });

    it('takes away what was added, but for what others changed or joined to it', async () => {
      const { ana, ben, id, one, two, texts } = await written();
      await ana.write(id, [sticky('Three', { as: 'three' })], 1);
      await ben.write(id, [{ op: 'edit', id: one, data: { text: 'Ben’s one' } }, sticky('Four', { as: 'four' }), { op: 'add', kind: 'connector', data: { from: { id: two }, to: { id: 'four' } } }], 2);
      await expect(ana.undo(id, 1)).rejects.toMatchObject({ code: BOARD_ERROR.conflict });
      expect(await texts()).toEqual(['Ben’s one', 'Four', 'Three', 'Two', 'connector']);
      await ana.undo(id, 2);
      await ben.undo(id, 3);
      expect(await texts()).toEqual(['One', 'Two']);
      await ana.undo(id, 1);
      expect(await texts()).toEqual([]);
    });

    it('leaves a line it added that was changed since, and the items it joins with it', async () => {
      const { ana, id, one, texts } = await written();
      const { names } = await ana.write(id, [
        sticky('Three', { as: 'three' }),
        sticky('Four', { as: 'four' }),
        { op: 'add', kind: 'connector', as: 'line', data: { from: { id: 'three' }, to: { id: 'four' } } },
        { op: 'edit', id: one, data: { text: 'Uno' } },
      ], 1);
      await ana.write(id, [{ op: 'edit', id: names.line!, data: { label: 'then' } }], 2);
      const { left, removed } = await ana.undo(id, 2);
      expect(left.map((each) => each.id).sort()).toEqual([names.line!, names.three!, names.four!].sort());
      expect(removed).toEqual([]);
      expect(await texts()).toEqual(['Four', 'One', 'Three', 'Two', 'connector']);
    });

    it('leaves a block it added whose item was changed since, and that item, whichever it comes to first', async () => {
      const { client, ana, id } = await written();
      // Each item's id is random, and an undo goes by id: six pairs make both orders all but sure.
      const pairs = [0, 1, 2, 3, 4, 5];
      const { names } = await ana.write(id, pairs.flatMap((each): WhiteboardOp[] => [
        { op: 'add', kind: 'mermaid', as: `block${each}`, data: { source: 'graph TD; A-->B' } },
        { op: 'add', kind: 'shape', as: `shape${each}`, parent: `block${each}`, data: { shape: 'rectangle', text: 'A' } },
        sticky(`Plain ${each}`, { as: `plain${each}` }),
      ]), 1);
      await ana.write(id, pairs.map((each) => ({ op: 'edit', id: names[`shape${each}`]!, data: { text: 'B' } })), 2);
      const { left, removed } = await ana.undo(id, 2);
      expect([...removed].sort()).toEqual(pairs.map((each) => names[`plain${each}`]!).sort());
      expect(left.map((each) => each.id).sort()).toEqual(pairs.flatMap((each) => [names[`block${each}`]!, names[`shape${each}`]!]).sort());
      expect(left.find((each) => each.id === names.block0)!.why).toMatch(/is used by item .*Ana/);
      const [change] = (await client.call('whiteboard.history', { id })).filter((each) => each.change === 2);
      expect(change).toMatchObject({ undoneBy: null, undoable: false });
    });

    it('is not offered for an item it added that is gone, removed by hand or with another undo', async () => {
      const { client, ana, id } = await written();
      const offered = async (number: number) => (await client.call('whiteboard.history', { id })).find((each) => each.change === number)!.undoable;
      const { names } = await ana.write(id, [sticky('Three', { as: 'three' }), sticky('Four', { as: 'four' })], 1);
      await ana.write(id, [{ op: 'add', kind: 'connector', data: { from: { id: names.three! }, to: { id: names.four! } } }], 2);
      expect([await offered(2), await offered(3)]).toEqual([true, true]);
      await ana.undo(id, 2);
      expect(await offered(3)).toBe(false);
      await ana.write(id, [sticky('Five', { as: 'five' })], 4).then(({ names: added }) => ana.write(id, [{ op: 'remove', id: added.five! }], 5));
      expect(await offered(5)).toBe(false);
    });

    it('is not offered, as it is announced or in the history, for a change that can only give back a block that has gone', async () => {
      const { client, ana, id, one } = await written();
      const announced: boolean[] = [];
      client.onEvent((event) => {
        if (event.type === 'whiteboard.changed') announced.push(event.change.undoable);
      });
      const { names } = await ana.write(id, [{ op: 'add', kind: 'markdown', as: 'block', data: { source: 'A' } }, { op: 'edit', id: one, parent: 'block' }], 1);
      await ana.write(id, [{ op: 'remove', id: names.block! }], 2);
      await ana.write(id, [{ op: 'edit', id: one, parent: null }], 3);
      const [last] = await client.call('whiteboard.history', { id });
      expect(last).toMatchObject({ change: 4, edited: 1, undoable: false });
      expect(announced).toEqual([true, true, false]);
      await expect(ana.undo(id, 4)).rejects.toThrow(/can't have its parent back/);
    });
  });

  describe('where they are', () => {
    const objects = async (client: Awaited<ReturnType<typeof whiteboardDaemon>>['client']) => (await client.call('item.list', undefined)).filter((item) => item.kind === 'whiteboard');

    it("puts a plain agent's on the board beside its tile, and a huddle's there too only when asked", async () => {
      const { client, start } = await whiteboardDaemon();
      const plain = await start('Plain', { x: 40, y: 80 });
      const loose = await plain.make('Plain’s');
      const [item] = await objects(client);
      expect(loose).toMatchObject({ huddle: null, itemId: item!.id });
      expect(item).toMatchObject({ zoneId: plain.agent.zoneId, huddle: null, width: 640, height: 400, data: { whiteboardId: loose.id } });

      const chat = await start('Chat', { huddleChat: true });
      const helper = await start('Helper', { huddle: chat.agent.sessionId });
      expect(await helper.make('Tab only')).toMatchObject({ huddle: chat.agent.sessionId, itemId: null });
      const both = await helper.make('Both', true);
      expect(both).toMatchObject({ huddle: chat.agent.sessionId, itemId: expect.any(String) });
      // On the main board, never on the huddle's own.
      expect((await objects(client)).find((each) => each.id === both.itemId)).toMatchObject({ huddle: null });
      // Its object's ref names it too.
      expect((await plain.read(`item:${both.itemId}`)).whiteboard.id).toBe(both.id);
    });

    it('moves between the board and a tab, in one huddle at most, and an agent never leaves it in no place', async () => {
      const { client, recorder, start } = await whiteboardDaemon();
      const [one, two] = [await start('One', { huddleChat: true }), await start('Two', { huddleChat: true })];
      const place = (who: typeof one, id: string, where: { tab?: boolean; onBoard?: boolean }) => who.connection.call('board.placeWhiteboard', { token: who.token, id, ...where });
      const { id } = await one.make('Plan');
      await expect(place(one, id, { tab: false })).rejects.toThrow(/no place/);
      expect(await place(two, id, { tab: true })).toMatchObject({ huddle: two.agent.sessionId, itemId: null });
      const moved = await place(one, id, { tab: false, onBoard: true });
      expect(moved).toMatchObject({ huddle: null, itemId: expect.any(String), unplacedAt: null });
      expect(await place(one, id, { tab: true, onBoard: false })).toMatchObject({ huddle: one.agent.sessionId, itemId: null });
      expect(await objects(client)).toEqual([]);
      expect(recorder.events.filter((event) => event.type === 'whiteboard.updated').at(-1)).toMatchObject({ whiteboard: { id, huddle: one.agent.sessionId, itemId: null } });
    });

    it("puts a huddle's whiteboard on the board beside its tile for the user, as its tab too or instead, and leaves one there where it is", async () => {
      const { client, start } = await whiteboardDaemon();
      const chat = await start('Chat', { huddleChat: true, x: 40, y: 80 });
      const [both, moved] = [await chat.make('Both'), await chat.make('Moved')];
      expect(await client.call('whiteboard.place', { id: both.id, place: 'beside' })).toMatchObject({ huddle: chat.agent.sessionId, itemId: expect.any(String) });
      expect(await client.call('whiteboard.place', { id: moved.id, place: 'beside', huddle: null })).toMatchObject({ huddle: null, itemId: expect.any(String), unplacedAt: null });
      const [one, two] = await objects(client);
      expect(one).toMatchObject({ zoneId: chat.agent.zoneId, width: 640, height: 400 });
      expect([one!.x, one!.y]).not.toEqual([two!.x, two!.y]);

      await client.call('whiteboard.place', { id: both.id, place: 'beside' });
      expect((await objects(client)).find((item) => item.id === one!.id)).toMatchObject({ x: one!.x, y: one!.y });
      await expect(client.call('whiteboard.place', { id: moved.id, place: 'beside' })).rejects.toThrow(/in no huddle/);
    });

    it("puts a huddle's whiteboard on the board when an agent closes the huddle, and leaves one there already", async () => {
      const { client, recorder, start } = await whiteboardDaemon();
      const master = await start('Master');
      const chat = await master.connection.call('orchestrator.spawn', { token: master.token, zoneId: master.agent.zoneId!, harness: 'claude', prompt: 'Print your board identity', name: 'Chat', huddleChat: true });
      const [tab, both] = [await client.call('whiteboard.new', { title: 'Tab', huddle: chat.sessionId }), await client.call('whiteboard.new', { title: 'Both', huddle: chat.sessionId })];
      await client.call('whiteboard.change', { id: tab.id, ops: [sticky('Keep me')] });
      const { itemId } = await client.call('whiteboard.place', { id: both.id, place: 'beside' });
      await master.connection.call('orchestrator.close', { token: master.token, sessionId: chat.sessionId });
      for (const { id } of [tab, both])
        await recorder.waitFor((e: DaemonEvent): e is Extract<DaemonEvent, { type: 'whiteboard.updated' }> => e.type === 'whiteboard.updated' && e.whiteboard.id === id && e.whiteboard.huddle === null);
      const list = await client.call('whiteboard.list');
      expect(list.find((each) => each.id === tab.id)).toMatchObject({ huddle: null, itemId: expect.any(String) });
      expect(list.find((each) => each.id === both.id)).toMatchObject({ huddle: null, itemId });
    });

    it("puts a deleted huddle's whiteboards on the board where it was, and keeps those on no board for the user to put back", async () => {
      const { client, recorder, start } = await whiteboardDaemon();
      const chat = await start('Chat', { huddleChat: true, x: 40, y: 80 });
      const [full, empty] = [await chat.make('Full'), await chat.make('Empty')];
      await chat.write(full.id, [sticky('Keep me')]);
      await client.call('agent.delete', { sessionId: chat.agent.sessionId, force: true });
      await recorder.waitFor((e: DaemonEvent): e is Extract<DaemonEvent, { type: 'whiteboard.updated' }> => e.type === 'whiteboard.updated' && e.whiteboard.id === empty.id && e.whiteboard.huddle === null);
      const [item] = await objects(client);
      expect(item).toMatchObject({ zoneId: chat.agent.zoneId, data: { whiteboardId: full.id } });

      await client.call('item.delete', { id: item!.id });
      const { whiteboard, items } = await client.call('whiteboard.read', { id: `whiteboard:${full.id}` });
      expect(whiteboard).toMatchObject({ huddle: null, itemId: null, unplacedAt: expect.any(String) });
      expect(items).toHaveLength(1);
      const back = await start('Back', { huddleChat: true });
      expect(await back.connection.call('board.placeWhiteboard', { token: back.token, id: full.id, tab: true })).toMatchObject({ huddle: back.agent.sessionId, unplacedAt: null });
    });

    it('lets go of the whiteboards the user chose as the agent goes, but not of one that has moved since, and none if the delete is refused', async () => {
      const { client, recorder, start } = await whiteboardDaemon();
      const [chat, other] = [await start('Chat', { huddleChat: true }), await start('Other', { huddleChat: true })];
      const [drop, keep, moved] = [await chat.make('Drop'), await chat.make('Keep'), await chat.make('Moved')];
      for (const { id } of [drop, keep, moved]) await chat.write(id, [sticky('Something')]);
      const mine = chat.agent.sessionId;
      const list = async () => new Map((await client.call('whiteboard.list')).map((each) => [each.id, each]));
      const dropWhiteboards = [drop.id, moved.id];

      writeFileSync(join(chat.agent.worktree, 'unsaved.txt'), 'work');
      await expect(client.call('agent.delete', { sessionId: mine, dropWhiteboards })).rejects.toMatchObject({ code: AGENT_ERROR.unsavedWork });
      for (const { id } of [drop, keep, moved]) expect((await list()).get(id)).toMatchObject({ huddle: mine, itemId: null, unplacedAt: null });

      await client.call('whiteboard.place', { id: moved.id, huddle: other.agent.sessionId });
      await client.call('agent.delete', { sessionId: mine, force: true, dropWhiteboards });
      await recorder.waitFor((e: DaemonEvent): e is Extract<DaemonEvent, { type: 'whiteboard.updated' }> => e.type === 'whiteboard.updated' && e.whiteboard.id === keep.id && e.whiteboard.huddle === null);
      const now = await list();
      expect(now.get(drop.id)).toMatchObject({ huddle: null, itemId: null, unplacedAt: expect.any(String) });
      expect(now.get(keep.id)).toMatchObject({ huddle: null, itemId: expect.any(String) });
      expect(now.get(moved.id)).toMatchObject({ huddle: other.agent.sessionId, itemId: null });
    });

    it('moves no whiteboard for a delete that fails as the agent goes', async () => {
      const { client, daemon, dataDir, start } = await whiteboardDaemon();
      const chat = await start('Chat', { huddleChat: true });
      const [drop, keep] = [await chat.make('Drop'), await chat.make('Keep')];
      for (const { id } of [drop, keep]) await chat.write(id, [sticky('Something')]);
      const sessionId = chat.agent.sessionId;
      const db = new DatabaseSync(join(dataDir, 'agent-board.db'));
      db.exec("CREATE TRIGGER refuse BEFORE DELETE ON agents BEGIN SELECT RAISE(ABORT, 'refused'); END");
      db.close();

      await expect(client.call('agent.delete', { sessionId, force: true, dropWhiteboards: [drop.id] })).rejects.toThrow('Something went wrong in agent.delete');
      // Once whatever it would have moved has been.
      await daemon.stop();
      const after = new DatabaseSync(join(dataDir, 'agent-board.db'));
      const rows = after.prepare('SELECT id, huddle, unplaced_at FROM whiteboards').all();
      const agents = after.prepare('SELECT count(*) AS left FROM agents').get();
      after.close();
      expect(agents).toEqual({ left: 1 });
      expect(rows).toHaveLength(2);
      for (const { id } of [drop, keep]) expect(rows).toContainEqual({ id, huddle: sessionId, unplaced_at: null });
    });

    it.each([
      ['Delete, then on the board', true],
      ['on the board, then Delete', false],
    ])('puts one on the board when two deletes at once disagree about it: %s', async (_, deleteFirst) => {
      const { client, start } = await whiteboardDaemon();
      const chat = await start('Chat', { huddleChat: true });
      const { id } = await chat.make('Plan');
      await chat.write(id, [sticky('Something')]);
      const gone = (dropWhiteboards: string[]) => client.call('agent.delete', { sessionId: chat.agent.sessionId, force: true, dropWhiteboards });
      await Promise.allSettled(deleteFirst ? [gone([id]), gone([])] : [gone([]), gone([id])]);
      await expect.poll(async () => (await client.call('whiteboard.list')).find((each) => each.id === id)).toMatchObject({ huddle: null, itemId: expect.any(String) });
    });

    it('forgets what overlapping deletes disagreed about once both have been refused', async () => {
      const { client, start } = await whiteboardDaemon();
      const chat = await start('Chat', { huddleChat: true });
      const { id } = await chat.make('Plan');
      await chat.write(id, [sticky('Something')]);
      writeFileSync(join(chat.agent.worktree, 'unsaved.txt'), 'work');
      const gone = (dropWhiteboards: string[], force?: boolean) => client.call('agent.delete', { sessionId: chat.agent.sessionId, force, dropWhiteboards });
      const refused = await Promise.allSettled([gone([id]), gone([])]);
      expect(refused.map((each) => each.status)).toEqual(['rejected', 'rejected']);
      await gone([id], true);
      await expect.poll(async () => (await client.call('whiteboard.list')).find((each) => each.id === id)).toMatchObject({ huddle: null, itemId: null });
    });

    it('lets go of one for a huddle only while it is only a tab there', async () => {
      const { client, start } = await whiteboardDaemon();
      const [one, two] = [await start('One', { huddleChat: true }), await start('Two', { huddleChat: true })];
      const [tab, moved, shown] = [await one.make('Tab'), await one.make('Moved'), await one.make('Shown')];
      const huddles = { from: one.agent.sessionId, to: two.agent.sessionId };
      await client.call('whiteboard.place', { id: moved.id, huddle: huddles.to });
      await client.call('whiteboard.place', { id: shown.id, place: 'beside' });
      const letGo = ({ id }: { id: string }) => client.call('whiteboard.place', { id, huddle: null, onlyTabOf: huddles.from });
      expect(await letGo(tab)).toMatchObject({ huddle: null, itemId: null });
      expect(await letGo(moved)).toMatchObject({ huddle: huddles.to });
      expect(await letGo(shown)).toMatchObject({ huddle: huddles.from, itemId: expect.any(String) });
    });

    it('keeps a move to another huddle made while it was being put on the board', async () => {
      const { client, start } = await whiteboardDaemon();
      const [one, two] = [await start('One', { huddleChat: true }), await start('Two', { huddleChat: true })];
      const { id } = await one.make('Plan');
      await Promise.all([client.call('whiteboard.place', { id, place: 'beside' }), client.call('whiteboard.place', { id, huddle: two.agent.sessionId })]);
      expect((await client.call('whiteboard.list')).find((each) => each.id === id)).toMatchObject({ huddle: two.agent.sessionId, itemId: expect.any(String) });
    });

    it("puts the whiteboards of huddles closed with their board on the board used last, and takes the board's own with it", async () => {
      const { client, start } = await whiteboardDaemon();
      const [home] = await client.call('boards.list');
      const flows = await client.call('boards.create', { name: 'Flows', kind: 'flow' });
      const work = await client.call('boards.create', { name: 'Work' });
      const zone = await client.call('zone.add', { path: tempRepo(), x: 0, y: 0, boardId: work.id });
      const [one, two] = [await start('One', { zoneId: zone.id, huddleChat: true }), await start('Two', { zoneId: zone.id, huddleChat: true })];
      const [first, second, empty] = [await one.make('First'), await two.make('Second'), await two.make('Empty')];
      await one.write(first.id, [sticky('Keep me')]);
      await two.write(second.id, [sticky('And me')]);
      const own = await client.call('whiteboard.new', { title: 'Own', place: { zoneId: null, x: 3_000, y: 0, boardId: work.id } });
      await client.call('boards.open', { id: flows.id });

      await client.call('boards.delete', { id: work.id, close: true });

      const places = new Map((await objects(client)).map((item) => [item.data.whiteboardId, item]));
      expect([...places.keys()].sort()).toEqual([first.id, second.id].sort());
      const [at, beside] = [places.get(first.id)!, places.get(second.id)!];
      expect([at, beside]).toEqual([expect.objectContaining({ boardId: home!.id, zoneId: null }), expect.objectContaining({ boardId: home!.id, zoneId: null })]);
      expect([at.x, at.y]).not.toEqual([beside.x, beside.y]);
      const now = await client.call('whiteboard.list');
      expect(now.filter((each) => each.unplacedAt !== null).map((each) => each.id).sort()).toEqual([own.id, empty.id].sort());
      expect((await client.call('whiteboard.read', { id: first.id })).items).toHaveLength(1);
    });

    it('refuses to put one that is on a board on another, as Move to board does that', async () => {
      const { client } = await whiteboardDaemon();
      const [home] = await client.call('boards.list');
      const work = await client.call('boards.create', { name: 'Work' });
      const { id } = await client.call('whiteboard.new', { title: 'Plan', place: { zoneId: null, x: 0, y: 0 } });
      const place = (boardId: string) => client.call('whiteboard.place', { id, place: { zoneId: null, x: 50, y: 60, boardId } });
      await expect(place(work.id)).rejects.toThrow(/Move to board/);
      expect((await objects(client))[0]).toMatchObject({ x: 0, y: 0, boardId: home!.id });
      await place(home!.id);
      expect((await objects(client))[0]).toMatchObject({ x: 50, y: 60, boardId: home!.id });
    });

    it('makes room at 1,000 by letting go of empty ones in no place, and never of one that was written on', async () => {
      const dataDir = tempDataDir();
      const before = await whiteboardDaemon(dataDir);
      await before.daemon.stop();
      const db = new DatabaseSync(join(dataDir, 'agent-board.db'));
      const add = db.prepare(`INSERT INTO whiteboards (id, title, made_by, created_at, updated_at, change, unplaced_at) VALUES (?2, ?2, '{"kind":"user"}', ?1, ?1, ?3, ?1)`);
      const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
      for (let n = 0; n < 998; n++) add.run(ago(5), `written-${n}`, 1);
      add.run(ago(3), 'empty-older', 0);
      add.run(ago(2), 'empty-newer', 0);
      db.close();

      const { client, recorder } = await whiteboardDaemon(dataDir);
      const make = (title: string) => client.call('whiteboard.new', { title, place: { zoneId: null, x: 0, y: 0 } });
      await make('One');
      await recorder.waitFor((e: DaemonEvent): e is Extract<DaemonEvent, { type: 'whiteboard.removed' }> => e.type === 'whiteboard.removed');
      const empties = async () => (await client.call('whiteboard.list')).map((each) => each.id).filter((id) => id.startsWith('empty'));
      expect(await empties()).toEqual(['empty-newer']);
      await make('Two');
      expect(await empties()).toEqual([]);
      await expect(make('Three')).rejects.toThrow(/1000 whiteboards, the most.*30 days/);
      expect((await client.call('whiteboard.list')).filter((each) => each.id.startsWith('written'))).toHaveLength(998);
    });

    it('lets one in no place go as the daemon starts, 30 days on, and no sooner', async () => {
      const dataDir = tempDataDir();
      const first = await whiteboardDaemon(dataDir);
      const [old, recent, placed] = [await first.client.call('whiteboard.new', { title: 'Old' }), await first.client.call('whiteboard.new', { title: 'Recent' }), await first.client.call('whiteboard.new', { title: 'Placed', place: { zoneId: null, x: 0, y: 0 } })];
      await first.daemon.stop();
      const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
      const db = new DatabaseSync(join(dataDir, 'agent-board.db'));
      db.prepare('UPDATE whiteboards SET unplaced_at = ? WHERE id = ?').run(ago(31), old.id);
      db.prepare('UPDATE whiteboards SET unplaced_at = ? WHERE id = ?').run(ago(29), recent.id);
      db.close();
      const { client } = await whiteboardDaemon(dataDir);
      await expect.poll(async () => (await client.call('whiteboard.list')).map((each) => each.id).sort()).toEqual([recent.id, placed.id].sort());
    });

    it('shows one whiteboard on the board once, and no board object of none', async () => {
      const { client } = await whiteboardDaemon();
      const { id } = await client.call('whiteboard.new', { title: 'Plan', place: { zoneId: null, x: 0, y: 0 } });
      const other = await client.call('whiteboard.new', { title: 'Other' });
      const object = (data: Record<string, unknown>) => client.call('item.create', { kind: 'whiteboard', zoneId: null, x: 0, y: 0, width: 640, height: 400, data });
      await expect(object({ whiteboardId: id })).rejects.toThrow(/on the board already/);
      await expect(object({ whiteboardId: 'nothing' })).rejects.toThrow(/make one first/);
      const [item] = await objects(client);
      await expect(client.call('item.update', { id: item!.id, data: { whiteboardId: other.id } })).rejects.toThrow(/same whiteboard/);
      await expect(client.call('item.update', { id: item!.id, data: { title: 'A title of its own' } })).rejects.toThrow(/only its whiteboardId/);
    });
  });

  describe('what may go on them', () => {
    /** The smallest PNG there is, near enough. */
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

    it('holds every kind of item', async () => {
      const { start } = await whiteboardDaemon();
      const chat = await start('Chat', { huddleChat: true });
      const { id } = await chat.make('Everything');
      const image = await chat.connection.call('board.addWhiteboardImage', { token: chat.token, data: PNG.toString('base64') });
      const wrote = await chat.write(id, [
        { op: 'add', kind: 'section', data: { title: 'Now' }, x: 0, y: 0, width: 900, height: 900 },
        { op: 'add', kind: 'text', data: { text: 'Heading' } },
        { op: 'add', kind: 'pen', data: { points: [[10, 20], [60, 80], [110, 20]], color: 'blue' } },
        { op: 'add', kind: 'agent', data: { sessionId: `agent:${chat.agent.sessionId.slice(0, 8)}` } },
        { op: 'add', kind: 'image', data: { ...image } },
        { op: 'add', kind: 'mermaid', as: 'flow', data: { source: 'graph TD; A-->B' } },
        { op: 'add', kind: 'markdown', data: { source: '# Notes\n<b>kept as text</b>' } },
        { op: 'add', kind: 'code', data: { source: 'let x = 1;', language: 'ts' } },
        { op: 'add', kind: 'shape', parent: 'flow', data: { shape: 'rectangle', text: 'A' } },
      ]);
      expect(wrote.items.map((item) => item.kind)).toEqual(['section', 'text', 'pen', 'agent', 'image', 'mermaid', 'markdown', 'code', 'shape']);
      expect(wrote.items[2]).toMatchObject({ x: 10, y: 20, width: 100, height: 60 });
      expect(wrote.items[3]!.data).toEqual({ sessionId: chat.agent.sessionId, name: 'Chat' });
      expect(wrote.items[8]!.parent).toBe(wrote.names.flow);
    });

    it('counts what is drawn: not a Mermaid block that shapes stand in for, nor a line to it', async () => {
      const { client } = await whiteboardDaemon();
      const { id } = await client.call('whiteboard.new', { title: 'Plan' });
      const { names } = await client.call('whiteboard.change', {
        id,
        ops: [
          { op: 'add', kind: 'mermaid', as: 'flow', data: { source: 'graph TD; A-->B' } },
          sticky('Beside', { as: 'note' }),
          { op: 'add', kind: 'connector', data: { from: { id: 'note' }, to: { id: 'flow' } } },
        ],
      });
      const count = async () => (await client.call('whiteboard.read', { id })).whiteboard.items;
      expect(await count()).toBe(3);
      // A note in the block is no stand-in for it; a shape is.
      await client.call('whiteboard.change', { id, ops: [sticky('In it', { parent: names.flow! })] });
      expect(await count()).toBe(4);
      await client.call('whiteboard.change', { id, ops: [{ op: 'add', kind: 'shape', parent: names.flow!, data: { shape: 'rectangle', text: 'A' } }] });
      expect(await count()).toBe(3);
    });

    it('refuses what it does not know, what is too big, and places off its sheet, and then changes nothing', async () => {
      const { client } = await whiteboardDaemon();
      const { id } = await client.call('whiteboard.new', { title: 'Plan' });
      const write = (...ops: unknown[]) => client.call('whiteboard.change', { id, ops: ops as WhiteboardOp[] });
      const refused: [unknown, RegExp][] = [
        [{ op: 'add', kind: 'shell', data: {} }, /kind/],
        [{ op: 'add', kind: 'sticky', data: { text: 'x', html: '<script>' } }, /html/],
        [{ op: 'add', kind: 'sticky', data: { text: 'a\u001b[2Jb' } }, /control/],
        [{ op: 'add', kind: 'sticky', data: { text: 'x' }, x: 1e9, y: 0 }, /x/],
        [{ op: 'add', kind: 'markdown', data: { source: 'x'.repeat(70_000) } }, /Markdown block is at most/],
        [{ op: 'add', kind: 'image', data: { sha256: 'a'.repeat(64), ext: 'png' } }, /image/],
        [{ op: 'add', kind: 'image', data: { sha256: 'a'.repeat(64), ext: 'svg' } }, /image|ext/],
        [{ op: 'add', kind: 'agent', data: { sessionId: 'nobody-here' } }, /agent/],
        [{ op: 'add', kind: 'pen', data: { points: Array.from({ length: 2001 }, (_, i) => [i, 0]) } }, /points/],
        [{ op: 'add', kind: 'connector', data: { from: { id: 'nope' }, to: { id: 'nope' } } }, /nope/],
        [{ op: 'paint' }, /op must be/],
      ];
      for (const [op, why] of refused) await expect(write(sticky('First'), op), JSON.stringify(op).slice(0, 80)).rejects.toThrow(why);
      await expect(write(...Array.from({ length: 1001 }, () => sticky('x')))).rejects.toThrow(/1000/);
      expect(await client.call('whiteboard.read', { id })).toMatchObject({ whiteboard: { change: 0 }, items: [] });

      await write(...Array.from({ length: 1000 }, (_, i) => sticky('x', { x: i, y: 0 })));
      await write(...Array.from({ length: 1000 }, (_, i) => sticky('x', { x: i, y: 0 })));
      await expect(write(sticky('One more'))).rejects.toThrow(/at most 2000 items/);

      // Nor does its history offer to bring back what there is no room for now.
      const [first] = (await client.call('whiteboard.read', { id })).items;
      const offered = async () => (await client.call('whiteboard.history', { id })).find((each) => each.change === 3)!.undoable;
      await client.call('whiteboard.change', { id, seen: 2, ops: [{ op: 'remove', id: first!.id }] });
      expect(await offered()).toBe(true);
      await write(sticky('In its place'));
      expect(await offered()).toBe(false);
      await expect(client.call('whiteboard.undo', { id, change: 3 })).rejects.toThrow(/at most 2000 items/);
    });

    it('holds at most 8 MB, and lets the oldest of a long history go but not what is on it', async () => {
      const { client } = await whiteboardDaemon();
      const { id } = await client.call('whiteboard.new', { title: 'Big' });
      const block = (text: string) => ({ source: text.repeat(60_000) });
      const add = (letter: string, count: number) =>
        client.call('whiteboard.change', { id, ops: Array.from({ length: count }, () => ({ op: 'add', kind: 'markdown', data: block(letter) }) as WhiteboardOp) });
      const { items } = await add('a', 120);
      await expect(add('b', 30)).rejects.toThrow(/at most 8 MB/);
      const edit = (letter: string, seen: number) =>
        client.call('whiteboard.change', { id, seen, ops: items.map((item) => ({ op: 'edit', id: item.id, data: block(letter) }) as WhiteboardOp) });
      // Each keeps some 7 MB before and 7 MB after.
      const dropped = [];
      for (const [at, letter] of ['b', 'c', 'd'].entries()) dropped.push((await edit(letter, at + 1)).dropped.changes);
      expect(dropped).toEqual([null, null, 2]);
      const history = await client.call('whiteboard.history', { id });
      expect(history.map((each) => [each.change, each.undoable])).toEqual([[4, true], [3, false], [2, false], [1, false]]);
      await expect(client.call('whiteboard.undo', { id, change: 3 })).rejects.toThrow(/nothing of change 3 is left to undo/);
      await expect(client.call('whiteboard.undo', { id, change: 2 })).rejects.toThrow(/too old/);
      await expect(edit('e', 1)).rejects.toMatchObject({ code: BOARD_ERROR.conflict });
      await client.call('whiteboard.undo', { id, change: 4 });
      expect((await client.call('whiteboard.read', { id })).items[0]!.data.source).toMatch(/^c+$/);
    });

    it('keeps an image while the whiteboard holds it, or could bring it back', async () => {
      const first = await whiteboardDaemon();
      const chat = await first.start('Chat', { huddleChat: true });
      const { id } = await chat.make('Pictures');
      const put = (bytes: Buffer) => chat.connection.call('board.addWhiteboardImage', { token: chat.token, data: bytes.toString('base64') });
      const [shown, taken] = [await put(PNG), await put(Buffer.concat([PNG, Buffer.from('two')]))];
      await put(Buffer.concat([PNG, Buffer.from('never used')]));
      const { items } = await chat.write(id, [{ op: 'add', kind: 'image', data: { ...shown } }, { op: 'add', kind: 'image', data: { ...taken } }]);
      await chat.write(id, [{ op: 'remove', id: items[1]!.id }], 1);
      await first.daemon.stop();

      const { client } = await whiteboardDaemon(first.dataDir, { imageSweepGraceMs: 0 });
      const stored = readdirSync(join(first.dataDir, 'images')).filter((name) => name.endsWith('.png'));
      expect(stored.sort()).toEqual([`${shown.sha256}.png`, `${taken.sha256}.png`].sort());
      await client.call('whiteboard.undo', { id, change: 2 });
      expect((await client.call('whiteboard.read', { id })).items).toHaveLength(2);
    });

    describe('with images that come to 100 MB, the most it holds', () => {
      /** A whiteboard with ten images of 10 MB, put there in two changes, and `image`, which stores another. */
      const full = async () => {
        const started = await whiteboardDaemon();
        const chat = await started.start('Chat', { huddleChat: true });
        const { id } = await chat.make('Pictures');
        /** An image of 10 MB, as its file says: sparse, so that the test writes none of it. */
        const image = async (name: string): Promise<WhiteboardOp> => {
          const ref = await chat.connection.call('board.addWhiteboardImage', { token: chat.token, data: Buffer.concat([PNG, Buffer.from(name)]).toString('base64') });
          truncateSync(join(started.dataDir, 'images', `${ref.sha256}.${ref.ext}`), 10 * 1024 * 1024);
          return { op: 'add', kind: 'image', data: { ...ref } };
        };
        const ops = [];
        for (let n = 0; n < 10; n++) ops.push(await image(`image ${n}`));
        const first = await chat.write(id, ops.slice(0, 5));
        const second = await chat.write(id, ops.slice(5));
        return { ...started, chat, id, image, ops, items: [...first.items, ...second.items] };
      };

      it('counts the same image once, and refuses another, saying what to remove', async () => {
        const { chat, id, image, ops, items } = await full();
        const again = await chat.write(id, [ops[0]!, ops[9]!]);
        const refused = chat.write(id, [await image('one more')]);
        await expect(refused).rejects.toThrow(/at most 100 MB of images.*these would come to 110 MB.*remove/);
        // Both that show the first image, as taking one away would make no room.
        const [copy, second] = [again.items[0]!, items[1]!].map((item) => item.id.slice(0, 8));
        await expect(refused).rejects.toThrow(`${items[0]!.id.slice(0, 8)} and ${copy} (10 MB, the same image); ${second} (10 MB)`);
        const { whiteboard, items: now } = await chat.read(id);
        expect([whiteboard.change, now.length]).toEqual([3, 12]);
      });

      it('makes room for another by letting go of the pictures of the oldest changes, whose undo then says so', async () => {
        const { chat, id, image, ops, items, daemon, dataDir } = await full();
        await chat.write(id, [{ op: 'remove', id: items[0]!.id }], 2);
        const note = await chat.write(id, [{ op: 'add', kind: 'sticky', data: { text: 'why they went' } }]);
        await chat.write(id, [{ op: 'remove', id: items[1]!.id }, { op: 'remove', id: note.items[0]!.id }], 4);
        const another = await image('one more');
        expect((await chat.write(id, [another])).dropped).toEqual({ changes: null, pictures: [3] });

        // It stops there, as the first picture made room enough: the second, taken away later, still comes back.
        const back = await chat.undo(id, 5);
        expect([back.items.map((item) => item.kind).sort(), back.left]).toEqual([['image', 'sticky'], []]);
        await chat.undo(id, back.change!);
        await expect(chat.undo(id, 3)).rejects.toThrow(/nothing of change 3 is left to undo.*picture is gone/);
        const last = await image('the last');
        const { dropped } = await chat.write(id, [last]);
        // Change 8, the undo of the undo, took it away again.
        expect(dropped).toEqual({ changes: null, pictures: [5, 8] });
        const undone = await chat.undo(id, 5);
        expect([undone.items.map((item) => item.kind), undone.left]).toEqual([['sticky'], [{ id: items[1]!.id, why: expect.stringMatching(/picture is gone/) }]]);

        await daemon.stop();
        await whiteboardDaemon(dataDir, { imageSweepGraceMs: 0 });
        const stored = readdirSync(join(dataDir, 'images')).filter((name) => name.endsWith('.png'));
        const kept = [...ops.slice(2), another, last].map((op) => `${(op as { data: Record<string, unknown> }).data.sha256}.png`);
        expect(stored.sort()).toEqual(kept.sort());
      });

      it('takes one for another in one change, as only what is on it can be too much', async () => {
        const { chat, id, image, items } = await full();
        await chat.write(id, [{ op: 'remove', id: items[0]!.id }, await image('one more')], 2);
        expect((await chat.read(id)).items).toHaveLength(10);
        const undone = await chat.undo(id, 3);
        expect(undone.dropped).toEqual({ changes: null, pictures: [] });
        expect([undone.removed.length, undone.left]).toEqual([1, [{ id: items[0]!.id, why: expect.stringMatching(/picture is gone/) }]]);
      });

      it('says the picture is gone to a writer whose edit would put the image back', async () => {
        const { chat, id, image, items, start } = await full();
        const other = await start('Other');
        await other.write(id, [{ op: 'remove', id: items[0]!.id }], 2);
        await other.write(id, [await image('one more')]);
        await expect(chat.write(id, [{ op: 'edit', id: items[0]!.id, x: 500 }], 2)).rejects.toThrow(/was removed by Other in change 3.*picture is gone/);
        expect((await chat.read(id)).whiteboard.change).toBe(4);
      });
    });
  });

  it('are refused whole by an older daemon, which gets its own board back from the backup', async () => {
    const before = MIGRATIONS.slice(0, MIGRATIONS.findIndex((migration) => migration.name === 'whiteboards'));
    const dataDir = tempDataDir();
    const path = join(dataDir, 'agent-board.db');
    /** The database as an older daemon's start opens it. */
    const older = () => {
      const db = new DatabaseSync(path);
      try {
        db.exec('PRAGMA journal_mode = WAL');
        migrate(db, before);
        return '';
      } catch (error) {
        return (error as Error).message;
      } finally {
        db.close();
      }
    };
    expect(older()).toBe('');
    const first = await whiteboardDaemon(dataDir);
    const { id } = await first.client.call('whiteboard.new', { title: 'Plan', place: { zoneId: null, x: 0, y: 0 } });
    await first.client.call('whiteboard.change', { id, ops: [sticky('Still here')] });
    await first.daemon.stop();

    const refused = older();
    expect(refused).toMatch(new RegExp(`newer than this daemon knows \\(${before.length}\\)`));
    expect(refused).toContain('(whiteboards)');
    expect(refused).toContain(`${path}.v${before.length}.bak`);
    // It changed nothing: the newer daemon opens it as it was.
    const again = await whiteboardDaemon(dataDir);
    expect(await again.client.call('whiteboard.read', { id })).toMatchObject({ whiteboard: { itemId: expect.any(String) }, items: [{ data: { text: 'Still here' } }] });
    await again.daemon.stop();

    execFileSync('/bin/sh', ['-c', /run `([^`]+)`/.exec(refused)![1]!]);
    expect(older()).toBe('');
  });

  describe('shapes made from a Mermaid block', () => {
    const shape = (text: string, fields: Partial<WhiteboardOp> = {}) => ({ op: 'add', kind: 'shape', parent: 'flow', data: { shape: 'rectangle', text }, ...fields }) as WhiteboardOp;
    /** A block of Ana's (change 1), which Ben has read too. */
    async function block() {
      const world = await whiteboardDaemon();
      const [ana, ben] = [await world.start('Ana', { huddleChat: true }), await world.start('Ben', { huddleChat: true })];
      const { id } = await ana.make('Plan');
      const { names } = await ana.write(id, [{ op: 'add', kind: 'mermaid', as: 'flow', data: { source: 'graph TD; A-->B' } }]);
      const kinds = async () => (await ana.read(id)).items.map(({ kind, data }) => (kind === 'shape' ? String(data.text) : kind));
      return { ana, ben, id, flow: names.flow!, kinds };
    }

    it('are refused to a writer who has not read that someone else made some, or changed the source', async () => {
      const { ana, ben, id, flow, kinds } = await block();
      await ana.write(id, [shape('A', { parent: flow })], 1);
      await expect(ben.write(id, [shape('B', { parent: flow })], 1)).rejects.toThrow(/Ana made shapes from item \w+ in change 2, after the change you last read \(1\)/);
      await ana.write(id, [{ op: 'edit', id: flow, data: { source: 'graph TD; A-->C' } }], 2);
      await expect(ben.write(id, [shape('B', { parent: flow })], 2)).rejects.toThrow(/Ana changed the source of item \w+ in change 3, after the change you last read \(2\)/);
      expect(await kinds()).toEqual(['mermaid', 'A']);
      // Read, it is theirs to add to.
      await ben.write(id, [shape('B', { parent: flow })], 3);
      expect(await kinds()).toEqual(['mermaid', 'A', 'B']);
      // Ana puts the diagram back: one Ben adds, not having read that, would hide it again.
      await ana.write(id, (await ana.read(id)).items.flatMap((item): WhiteboardOp[] => (item.kind === 'shape' ? [{ op: 'remove', id: item.id }] : [])), 4);
      await expect(ben.write(id, [shape('C', { parent: flow })], 4)).rejects.toThrow(/Ana removed shapes made from item \w+ in change 5, after the change you last read \(4\)/);
    });

    it('do not come back over what someone else has made of the block since, unless that is undone', async () => {
      const { ana, ben, id, flow, kinds } = await block();
      await ben.write(id, [shape('B', { parent: flow }), { op: 'add', kind: 'shape', as: 'other', data: { shape: 'rectangle', text: 'Other' } }], 1);
      const { items } = await ana.read(id);
      const gone = items.filter(({ kind }) => kind === 'shape').map((item): WhiteboardOp => ({ op: 'remove', id: item.id }));
      await ben.write(id, [...gone, { op: 'edit', id: flow, x: 500 }], 2);
      await ana.write(id, [{ op: 'edit', id: flow, data: { source: 'graph TD; A-->C' } }], 3);
      // The rest of the change goes back; the block, whose shapes stay away, is left as it is with them.
      const undone = await ben.undo(id, 3);
      expect(undone.left.map(({ why }) => why)).toEqual([
        expect.stringMatching(/^item \w+ can't come back: Ana changed the source of item \w+ in change 4$/),
        expect.stringMatching(/^item \w+ stays as it is, as the shapes made from it do not come back$/),
      ]);
      expect((await kinds()).sort()).toEqual(['Other', 'mermaid']);
      expect((await ana.read(id)).items.find((item) => item.id === flow)!.x).toBe(500);
      // Ana may: the source is as she left it.
      await ana.undo(id, 3);
      expect((await kinds()).sort()).toEqual(['B', 'Other', 'mermaid']);
    });

    it('come back beside someone else’s where others have hidden the block all along, a second time too', async () => {
      const { ana, ben, id, flow, kinds } = await block();
      await ben.write(id, [shape('B', { parent: flow })], 1);
      const { names } = await ben.write(id, [shape('Extra', { parent: flow, as: 'extra' })], 2);
      await ben.undo(id, 3);
      await ana.write(id, [{ op: 'edit', id: flow, data: { source: 'graph TD; A-->C' } }, shape('A', { parent: flow })], 4);
      expect((await ben.undo(id, 4)).left).toEqual([]);
      expect((await kinds()).sort()).toEqual(['A', 'B', 'Extra', 'mermaid']);
      await ben.write(id, [{ op: 'remove', id: names.extra! }], 6);
      expect((await ben.undo(id, 7)).left).toEqual([]);
      expect((await kinds()).sort()).toEqual(['A', 'B', 'Extra', 'mermaid']);
    });

    it('do not come back beside someone else’s made from the block since', async () => {
      const { ana, ben, id, flow, kinds } = await block();
      const { names } = await ben.write(id, [shape('B', { parent: flow, as: 'b' })], 1);
      await ben.write(id, [{ op: 'remove', id: names.b! }], 2);
      await ana.write(id, [shape('A', { parent: flow })], 3);
      await expect(ben.undo(id, 3)).rejects.toThrow(/nothing of change 3 is left to undo\. item \w+ can't come back: Ana made shapes from item \w+ in change 4$/);
      await ana.undo(id, 4);
      await ben.undo(id, 3);
      expect(await kinds()).toEqual(['mermaid', 'B']);
    });
  });
});

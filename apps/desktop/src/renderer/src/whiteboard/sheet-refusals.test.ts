import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate } from '@agent-board/daemon';
import type { WhiteboardOp, WhiteboardWho } from '@agent-board/daemon/protocol';
import { createWhiteboardStore } from '../../../../../../packages/daemon/src/whiteboard-store.ts';
import { createSheetEditing, type SheetNews } from './sheet-editing';

const USER: WhiteboardWho = { kind: 'user' };
const agent = (name: string): WhiteboardWho => ({ kind: 'agent', sessionId: name, name, harness: 'claude', role: null });
const edit = (data: Record<string, unknown>, id = 'card'): WhiteboardOp => ({ op: 'edit', id, data });
const by = (who: string) => `${who} changed the same thing while you did, so yours was not saved.`;

/** The user's sheet, and agents beside them, on the daemon's own whiteboard. While `full`, it takes nothing of the user's. */
function shared() {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const store = createWhiteboardStore(db, () => 0);
  const sources = { agent: () => ({}) as never, hasImage: () => true };
  const { id } = store.add('Plan', null, USER).made;
  const daemon = { full: false };
  const refusing = <T>(run: () => T): Promise<T> =>
    Promise.resolve().then(run).catch((error: Error) => Promise.reject(new Error(`Error invoking remote method 'whiteboard:change': Error: ${error.message}`)));
  const view = () => ({ whiteboard: store.get(id)!, items: store.items(id) });
  const news: SheetNews[] = [];
  const editing = createSheetEditing({
    id,
    api: {
      change: (_id, ops, seen) =>
        refusing(() => {
          if (daemon.full) throw new Error('a whiteboard holds at most 8 MB');
          return store.change(id, USER, seen, ops, sources).result;
        }),
      undo: (_id, number) => refusing(() => store.undo(id, USER, number, sources).result),
      read: () => refusing(view),
    },
    show: () => {},
    say: (each) => news.push(each),
    unsay: (about) => news.splice(0, news.length, ...news.filter((each) => each.about !== about)),
  });
  const write = (who: string, ...ops: WhiteboardOp[]) => store.change(id, agent(who), store.get(id)!.change, ops, sources);
  write('Ada', { op: 'add', kind: 'code', id: 'card', x: 0, y: 0, width: 400, height: 300, data: { source: 'first', path: 'first.ts', language: 'ts' } });
  editing.take(view());
  /** Once every save is answered, and the sheet has heard of it all. */
  const settled = async () => {
    await new Promise((done) => setTimeout(done, 5));
    editing.take(view());
  };
  const data = (itemId = 'card') => store.items(id).find((item) => item.id === itemId)?.data;
  const press = async (offer: 'useMine' | 'tryAgain') => {
    news.at(-1)![offer]!();
    await settled();
  };
  return { editing, daemon, news, write, settled, data, press, items: () => store.items(id) };
}

describe('Use mine', () => {
  it('is only over what the user was told of, not what was refused before for another reason', async () => {
    const { editing, daemon, news, write, settled, data, press } = shared();
    editing.startTyping('card');
    daemon.full = true;
    editing.write([edit({ source: 'mine' })]);
    await settled();
    daemon.full = false;
    write('Ada', edit({ source: 'adas words' }));
    write('Bob', edit({ path: 'bobs.ts' }));
    await settled();
    editing.write([edit({ path: 'mine.ts' })]);
    editing.stopTyping('card');
    await settled();
    expect(news.map(({ message }) => message).at(-1)).toBe(by('Bob'));
    await press('useMine');
    expect(data()).toMatchObject({ source: 'adas words', path: 'mine.ts' });
    expect(news.map(({ message }) => message)).toEqual([by('Ada')]);
    await press('useMine');
    expect(data()).toMatchObject({ source: 'mine', path: 'mine.ts' });
    expect(news).toEqual([]);
  });

  it('asks about each writer in turn when one save clashed with two', async () => {
    const { editing, news, write, settled, data, press } = shared();
    editing.startTyping('card');
    write('Ada', edit({ source: 'adas words' }));
    write('Bob', edit({ path: 'bobs.ts' }));
    editing.write([edit({ source: 'mine', path: 'mine.ts' })]);
    await settled();
    expect(news.map(({ message }) => message)).toEqual([by('Bob')]);
    await press('useMine');
    expect(data()).toMatchObject({ source: 'adas words', path: 'mine.ts' });
    expect(news.map(({ message }) => message)).toEqual([by('Ada')]);
    await press('useMine');
    expect(data()).toMatchObject({ source: 'mine', path: 'mine.ts' });
    // Typed on, only what the user was told of is theirs to write over.
    editing.write([edit({ source: 'mine too' })]);
    await settled();
    expect([data()!.source, news]).toEqual(['mine too', []]);
    write('Cai', edit({ language: 'go' }));
    editing.write([edit({ language: 'rust' })]);
    await settled();
    expect(news.map(({ message }) => message)).toEqual([by('Cai')]);
  });

  it('names who changed one of several things saved at once', async () => {
    const { editing, news, write, settled, data, press } = shared();
    write('Ada', { op: 'add', kind: 'code', id: 'other', x: 500, y: 0, width: 400, height: 300, data: { source: 'second' } });
    await settled();
    write('Ada', edit({ source: 'adas words' }));
    editing.write([edit({ source: 'mine' }, 'other'), edit({ source: 'mine' })]);
    await settled();
    expect(news.map(({ message }) => message)).toEqual([by('Ada')]);
    await press('useMine');
    expect([data('other')!.source, data()!.source, news]).toEqual(['mine', 'mine', []]);
  });

  it('names everyone it would write over, when saves of the same thing were refused one after the other', async () => {
    const { editing, news, write, settled, data, press } = shared();
    editing.startTyping('card');
    write('Ada', edit({ source: 'adas words' }));
    write('Bob', edit({ path: 'bobs.ts' }));
    editing.write([edit({ source: 'mine' })]);
    editing.write([edit({ path: 'mine.ts' })]);
    await settled();
    expect(news.at(-1)!.message).toBe(by('Ada and Bob'));
    await press('useMine');
    expect(data()).toMatchObject({ source: 'mine', path: 'mine.ts' });
    expect(news).toEqual([]);
  });

  it('still names them once a later save was refused for another reason', async () => {
    const { editing, daemon, news, write, settled, data, press } = shared();
    editing.startTyping('card');
    write('Ada', edit({ source: 'adas words' }));
    editing.write([edit({ source: 'mine' })]);
    await settled();
    daemon.full = true;
    editing.write([edit({ path: 'mine.ts' })]);
    await settled();
    expect(news.at(-1)).toMatchObject({ message: `${by('Ada')} Could not save the rest: a whiteboard holds at most 8 MB`, useMine: expect.any(Function) });
    expect(news.at(-1)).not.toHaveProperty('tryAgain');
    daemon.full = false;
    await press('useMine');
    expect(data()).toMatchObject({ source: 'mine', path: 'mine.ts' });
    // What was typed again since is over what the user had seen, so nobody's change is written over by Try again.
    write('Ada', edit({ source: 'adas again' }));
    editing.write([edit({ source: 'mine again' })]);
    await settled();
    daemon.full = true;
    editing.write([edit({ source: 'mine at last' })]);
    await settled();
    daemon.full = false;
    expect(news.at(-1)!.message).toBe('Could not save what you drew: a whiteboard holds at most 8 MB');
    await press('tryAgain');
    expect(data()!.source).toBe('adas again');
    expect(news.map(({ message }) => message)).toEqual([by('Ada')]);
  });
});

describe('Try again on something new that was refused', () => {
  const card: WhiteboardOp = { op: 'add', kind: 'markdown', id: 'fresh', x: 0, y: 0, width: 300, height: 200, data: { source: '' } };

  it('brings back what was typed in it and joined to it before the answer came', async () => {
    const { editing, daemon, news, settled, data, press, items } = shared();
    daemon.full = true;
    editing.write([card]);
    editing.write([edit({ source: '# words' }, 'fresh')]);
    editing.write([edit({ source: '# words I typed' }, 'fresh'), edit({ path: 'x.ts' })]);
    editing.write([{ op: 'add', kind: 'connector', id: 'line', data: { from: { id: 'fresh' }, to: { id: 'card' } } }]);
    editing.write([edit({ label: 'see' }, 'line')]);
    await settled();
    expect(items()).toHaveLength(1);
    daemon.full = false;
    news.find(({ about }) => about === 'refused:fresh')!.tryAgain!();
    await settled();
    expect(data('fresh')).toMatchObject({ source: '# words I typed' });
    expect(data('line')).toMatchObject({ from: { id: 'fresh' }, label: 'see' });
    // The rest of a save that was about something else too is offered by itself.
    expect(news.map(({ about }) => about)).toEqual(['refused:card']);
    await press('tryAgain');
    expect(data()).toMatchObject({ path: 'x.ts' });
  });

  it('has nothing to bring back once it was deleted', async () => {
    const { editing, daemon, news, settled } = shared();
    daemon.full = true;
    editing.write([card]);
    editing.write([edit({ source: '# words' }, 'fresh')]);
    editing.write([{ op: 'remove', id: 'fresh' }]);
    await settled();
    expect(news).toEqual([]);
  });
});

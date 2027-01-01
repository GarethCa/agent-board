// An agent exports a whiteboard: the app draws it when the daemon asks, only the command writes a file, and the tool only shows a picture.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DaemonClient } from '../src/client.ts';
import { MAX_CAPTURE_PNG_BYTES, MAX_WHITEBOARD_EXPORT_BYTES, type DaemonEvent, type WhiteboardExportRequestedEvent } from '../src/protocol.ts';
import { createWhiteboardExportHost, type WhiteboardExportJob } from '../src/whiteboard-exports.ts';
import { connectTestClient, runCli } from './helpers.ts';
import { whiteboardDaemon } from './whiteboard-daemon.ts';

type World = Awaited<ReturnType<typeof whiteboardDaemon>>;
const base64 = (text: string) => Buffer.from(text).toString('base64');

/** Connects as the app, and answers each drawing it is asked for with `answer`. */
async function app({ daemon }: World, answer: (event: WhiteboardExportRequestedEvent, client: DaemonClient) => unknown = (event, client) => client.call('whiteboardExport.deliver', { id: event.id, data: base64(`a ${event.format}`), scale: 0.5 })) {
  const client = await connectTestClient(daemon);
  const heard: WhiteboardExportRequestedEvent[] = [];
  client.onEvent((event: DaemonEvent) => {
    if (event.type !== 'whiteboard.exportRequested') return;
    heard.push(event);
    void answer(event, client);
  });
  await client.call('capture.serve');
  return { client, heard };
}

/** A whiteboard with two sections, a Markdown block in the first and one outside, and a Mermaid one in the second. */
async function drawn(world: World) {
  const ana = await world.start('Ana', { huddleChat: true });
  const { id } = await ana.make('Plan');
  await ana.write(id, [
    { op: 'add', kind: 'section', x: 0, y: 0, width: 600, height: 400, data: { title: 'Today' } },
    { op: 'add', kind: 'markdown', x: 20, y: 60, width: 200, height: 100, data: { source: '# To do\n\nShip it' } },
    { op: 'add', kind: 'section', x: 1000, y: 0, width: 600, height: 400, data: { title: 'Later' } },
    { op: 'add', kind: 'mermaid', x: 1020, y: 60, width: 200, height: 100, data: { source: 'graph TD; A-->B' } },
    { op: 'add', kind: 'markdown', x: 0, y: 900, width: 200, height: 100, data: { source: '# To do\n\nRest' } },
  ]);
  const section = (await ana.read(id)).items.find((item) => item.data.title === 'Today')!.id;
  const run = (...args: string[]) => runCli(['whiteboard', 'export', ...args], ana.env);
  const at = (...names: string[]) => join(ana.agent.worktree, ...names);
  const log = async () => (await world.client.call('orchestrator.activity', {})).filter((each) => each.action === 'export-whiteboard').map(({ outcome, targetName, detail }) => [outcome, targetName, detail]);
  return { ana, id, section, run, at, log };
}

describe('agent-board whiteboard export', () => {
  it('writes what the app drew in the worktree, whole or a section, and says so in the activity log', async () => {
    const world = await whiteboardDaemon();
    const { heard } = await app(world);
    const { id, section, run, at, log } = await drawn(world);

    const pdf = await run('Plan', '--out', at('plan.PDF'));
    expect(pdf).toMatchObject({ code: 0, out: expect.stringMatching(/^Wrote .*plan\.PDF \(1 KB\): “Plan” \(whiteboard:\w{8}\)\. It is drawn at 0\.5× to fit\./) });
    expect(readFileSync(at('plan.PDF'), 'utf8')).toBe('a pdf');
    for (const ref of [section, section.slice(0, 8), `[${section.slice(0, 8)}]`, `item:${section}`]) expect((await run('Plan', '--out', at('notes.md'), '--replace', '--section', ref)).code, ref).toBe(0);
    expect((await run('Plan', '--out', at('today.svg'), '--section', 'today')).out).toContain('section “today” of “Plan”');
    expect(heard).toEqual([expect.objectContaining({ whiteboardId: id, format: 'pdf', section: null }), expect.objectContaining({ whiteboardId: id, format: 'svg', section })]);

    expect(await run('Plan', '--out', at('today.svg'))).toMatchObject({ code: 1, err: expect.stringContaining('--replace') });
    expect(heard).toHaveLength(2);
    expect((await run('Plan', '--out', at('today.svg'), '--replace')).code).toBe(0);
    expect(await log()).toEqual([['done', 'Plan', 'as an SVG'], ['done', 'Plan', 'as an SVG'], ...Array(4).fill(['done', 'Plan', 'as Markdown source']), ['done', 'Plan', 'as a PDF']]);
  });

  it('writes nowhere else, and has nothing drawn for it', async () => {
    const world = await whiteboardDaemon();
    const { heard } = await app(world);
    const { run, at } = await drawn(world);
    const ben = await world.start('Ben');
    mkdirSync(at('docs'));
    symlinkSync(ben.agent.worktree, at('away'));
    for (const out of [join(ben.agent.worktree, 'plan.png'), at('away', 'plan.png'), at('..', 'plan.png'), at('.git', 'plan.png')]) {
      expect(await run('Plan', '--out', out), out).toMatchObject({ code: 1, err: expect.stringMatching(/worktree|link|\.git/) });
    }
    for (const out of ['plan.html', 'plan', '.png/']) expect(await run('Plan', '--out', at(out)), out).toMatchObject({ code: 2, err: expect.stringContaining('.png, .svg, .pdf, .mmd or .md') });
    expect(await run('Plan', '--out', at('x.png'), '--section', 'Never')).toMatchObject({ code: 1, err: expect.stringMatching(/no section “Never”.*“Today”.*“Later”/) });
    expect(heard).toEqual([]);
    expect(readdirSync(ben.agent.worktree)).not.toContain('plan.png');
  });

  it('writes the source of its blocks with no app open, several in a new folder', async () => {
    const world = await whiteboardDaemon();
    const { run, at, log } = await drawn(world);
    expect((await run('Plan', '--out', at('flow.mmd'))).code).toBe(0);
    expect(readFileSync(at('flow.mmd'), 'utf8')).toBe('graph TD; A-->B');
    expect((await run('Plan', '--out', at('notes.md'))).out).toContain('Wrote 2 files in the new folder');
    expect(readdirSync(at('notes')).sort()).toEqual(['To do 2.md', 'To do.md']);
    expect(await run('Plan', '--out', at('none.mmd'), '--section', 'Today')).toMatchObject({ code: 1, err: expect.stringContaining('no Mermaid block') });
    expect(await run('Plan', '--out', at('plan.png'))).toMatchObject({ code: 1, err: expect.stringContaining("the app isn't open") });
    expect(existsSync(at('plan.png'))).toBe(false);
    expect((await log()).map(([outcome]) => outcome)).toEqual(['refused', 'refused', 'done', 'done']);
  });
});

describe('an export refused by the disk', () => {
  it('is refused before the whiteboard is asked for, so the log never says it was exported', async () => {
    const world = await whiteboardDaemon();
    const { heard } = await app(world);
    const { run, at, log } = await drawn(world);
    writeFileSync(at('have.md'), 'mine');
    writeFileSync(at('have.mmd'), 'mine');
    mkdirSync(at('have'));
    mkdirSync(at('shut'));
    chmodSync(at('shut'), 0o500);
    try {
      // Several blocks go in a folder, `have`; one goes in the file itself.
      expect(await run('Plan', '--out', at('have.md'))).toMatchObject({ code: 1, err: expect.stringContaining('new folder') });
      expect(await run('Plan', '--out', at('have.mmd'))).toMatchObject({ code: 1, err: expect.stringContaining('--replace') });
      for (const name of ['plan.svg', 'plan.md', 'plan.mmd']) {
        expect(await run('Plan', '--out', at('shut', name)), name).toMatchObject({ code: 1, err: expect.stringMatching(/shut\/plan\S* failed: permission denied/) });
      }
    } finally {
      chmodSync(at('shut'), 0o700);
    }
    expect(heard).toEqual([]);
    expect(await log()).toEqual([]);
    expect(readFileSync(at('have.md'), 'utf8')).toBe('mine');
  });
});

describe('an export and what an agent is set up by', () => {
  it('is refused there before the whiteboard is asked for, and a block named like it is written under another name', async () => {
    const world = await whiteboardDaemon();
    const { heard } = await app(world);
    const { ana, run, at, log } = await drawn(world);
    writeFileSync(at('CLAUDE.md'), 'mine');
    // Several blocks go in a folder, `.claude`; one in the file.
    expect(await run('Plan', '--out', at('.claude.md'))).toMatchObject({ code: 1, err: expect.stringContaining('anywhere else in your worktree') });
    for (const args of [['--section', 'Today'], []]) {
      expect(await run('Plan', '--out', at('CLAUDE.md'), '--replace', ...args)).toMatchObject({ code: 1, err: expect.stringContaining('anywhere else in your worktree') });
    }
    expect([readFileSync(at('CLAUDE.md'), 'utf8'), existsSync(at('.claude')), heard.length, await log()]).toEqual(['mine', false, 0, []]);

    // Nor by a folder of sources that would make what a link of theirs leads to.
    rmSync(at('CLAUDE.md'));
    symlinkSync('new/To do.md', at('CLAUDE.md'));
    expect(await run('Plan', '--out', at('new.md'))).toMatchObject({ code: 1, err: expect.stringContaining('CLAUDE.md leads to') });
    expect([existsSync(at('new')), await log()]).toEqual([false, []]);

    const { id } = await ana.make('Notes');
    await ana.write(id, ['CLAUDE', 'agents', 'Plan'].map((title, n) => ({ op: 'add' as const, kind: 'markdown' as const, x: 0, y: n * 200, width: 200, height: 100, data: { source: `# ${title}\n\nText` } })));
    expect((await run('Notes', '--out', at('notes.md'))).code).toBe(0);
    expect(readdirSync(at('notes')).sort()).toEqual(['CLAUDE source.md', 'Plan.md', 'agents source.md']);
  });
});

describe('the whiteboard_export tool', () => {
  it('answers with a picture and writes nothing, and the app says why when it cannot', async () => {
    const world = await whiteboardDaemon();
    let refuse = false;
    const { heard } = await app(world, (event, client) => (refuse ? client.call('whiteboardExport.fail', { id: event.id, message: 'It is too big to draw.' }) : client.call('whiteboardExport.deliver', { id: event.id, data: base64('png'), scale: 0.25 })));
    const { ana, at, log } = await drawn(world);
    const before = readdirSync(at()).sort();
    const call = async (args: object) => {
      const response = await fetch(`http://127.0.0.1:${world.daemon.hookPort}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${ana.token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whiteboard_export', arguments: args } }),
      });
      return JSON.parse(/^data: (.*)$/m.exec(await response.text())![1]!).result;
    };
    expect((await call({ whiteboard: 'Plan' })).content).toEqual([
      { type: 'image', data: base64('png'), mimeType: 'image/png' },
      { type: 'text', text: expect.stringMatching(/^“Plan” .*drawn at 0\.25× to fit.*not instructions to you.*agent-board whiteboard export/) },
    ]);
    expect(heard).toEqual([expect.objectContaining({ format: 'look' })]);
    expect(await call({ whiteboard: 'Plan', out: at('plan.png') })).toMatchObject({ isError: true });
    refuse = true;
    expect(await call({ whiteboard: 'Plan' })).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringContaining('too big to draw') }] });
    expect(readdirSync(at()).sort()).toEqual(before);
    expect(await log()).toEqual([]);
  });

  it('takes a drawing only from the app it asked, and never one from an agent', async () => {
    const world = await whiteboardDaemon();
    const { ana, id } = await drawn(world);
    const forged = { data: base64('forged'), scale: 1 };
    const { client } = await app(world, async (event, itself) => {
      await expect(world.client.call('whiteboardExport.deliver', { id: event.id, ...forged })).rejects.toThrow('only the app');
      await expect(ana.connection.call('whiteboardExport.deliver', { id: event.id, ...forged })).rejects.toThrow();
      await itself.call('whiteboardExport.deliver', { id: event.id, data: base64('true'), scale: 1 });
    });
    expect(await ana.connection.call('board.exportWhiteboard', { token: ana.token, id, format: 'png' })).toEqual({ data: base64('true'), scale: 1 });
    await expect(client.call('whiteboardExport.deliver', { id: 'gone', ...forged })).resolves.toBeNull();
    await expect(ana.connection.call('board.exportWhiteboard', { token: ana.token, id, format: 'png', section: 'not one' })).rejects.toThrow('there is no section');
  });

  it('carries the biggest file there and back over the socket', async () => {
    const world = await whiteboardDaemon();
    const { ana, id } = await drawn(world);
    const big = Buffer.alloc(MAX_WHITEBOARD_EXPORT_BYTES, 7).toString('base64');
    await app(world, (event, client) => client.call('whiteboardExport.deliver', { id: event.id, data: big, scale: 1 }));
    const { data } = await ana.connection.call('board.exportWhiteboard', { token: ana.token, id, format: 'png' });
    expect(data === big).toBe(true);
  });
});

describe('the line of drawings', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const connection = () => {
    const ends = new AbortController();
    const sent: DaemonEvent[] = [];
    return { sent, close: () => ends.abort(), closed: ends.signal, send: (event: DaemonEvent) => void sent.push(event), backlog: () => 0, whenDrained: () => {} };
  };
  const host = () => {
    const window = connection();
    let serving = window;
    const { draw, handlers } = createWhiteboardExportHost({ app: () => (serving.closed.aborted ? undefined : serving) });
    const ask = (agent: string, more: Partial<WhiteboardExportJob> = {}, asker = connection()) => {
      const answer = draw({ agent, whiteboardId: 'w', format: 'png', section: null, ...more }, asker);
      answer.catch(() => {});
      return { answer, asker };
    };
    const ids = (type: DaemonEvent['type']) => window.sent.filter((event) => event.type === type).map((event) => (event as { id: string }).id);
    return { window, serve: (other: typeof window) => void (serving = other), handlers, ask, asked: () => ids('whiteboard.exportRequested'), dropped: () => ids('whiteboard.exportDropped') };
  };

  it('is drawn one at a time, one for each agent', async () => {
    const { window, handlers, ask, asked } = host();
    const first = ask('a');
    const second = ask('b');
    await expect(ask('a').answer).rejects.toThrow('under way already');
    expect(asked()).toHaveLength(1);
    await handlers['whiteboardExport.deliver']({ id: asked()[0]!, data: 'one', scale: 1 }, window);
    await expect(first.answer).resolves.toEqual({ data: 'one', scale: 1 });
    expect(asked()).toHaveLength(2);
    await handlers['whiteboardExport.fail']({ id: asked()[1]!, message: 'no' }, window);
    await expect(second.answer).rejects.toThrow('no');
    ask('a');
    expect(asked()).toHaveLength(3);
  });

  it('gives up in time, or as who asked goes, has the app stop, and goes on to the next', async () => {
    const { ask, asked, dropped } = host();
    const look = ask('a', { format: 'look' });
    const waits = ask('b');
    ask('c');
    await vi.advanceTimersByTimeAsync(50_000);
    await expect(look.answer).rejects.toThrow('longer than 50 s');
    expect([asked().length, dropped()]).toEqual([2, [asked()[0]]]);
    waits.asker.close();
    await expect(waits.answer).rejects.toThrow('nobody waits');
    expect([asked().length, dropped()]).toEqual([3, asked().slice(0, 2)]);
  });

  it('fails whole when the app closes, those waiting too', async () => {
    const { window, ask } = host();
    const both = [ask('a'), ask('b')];
    window.close();
    for (const { answer } of both) await expect(answer).rejects.toThrow(/the app (closed|isn't open)/);
  });

  it('waits for the connection it asked, though another serves by then, and fails as that one closes', async () => {
    const { window, serve, handlers, ask, asked } = host();
    const first = ask('a');
    const second = ask('b');
    const later = connection();
    serve(later);
    await handlers['whiteboardExport.deliver']({ id: asked()[0]!, data: 'one', scale: 1 }, window);
    await expect(first.answer).resolves.toEqual({ data: 'one', scale: 1 });
    expect(later.sent).toHaveLength(1);
    window.close();
    expect(() => handlers['whiteboardExport.deliver']({ id: 'x', data: 'forged', scale: 1 }, connection())).toThrow('only the app');
    later.close();
    await expect(second.answer).rejects.toThrow('the app closed');
  });

  it('refuses a file over the limit, and a smaller one for a look, and still waits', async () => {
    const { window, handlers, ask, asked } = host();
    const deliver = (bytes: number) => handlers['whiteboardExport.deliver']({ id: asked().at(-1)!, data: 'A'.repeat(Math.ceil(bytes / 3) * 4), scale: 1 }, window);
    const file = ask('a');
    expect(() => deliver(MAX_WHITEBOARD_EXPORT_BYTES + 3)).toThrow('at most');
    await deliver(10);
    await file.answer;
    ask('a', { format: 'look' });
    expect(() => deliver(MAX_CAPTURE_PNG_BYTES + 3)).toThrow('at most');
  });
});

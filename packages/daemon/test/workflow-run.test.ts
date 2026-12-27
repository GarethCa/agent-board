import { execFileSync } from 'node:child_process';
import { appendFileSync, linkSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowRun } from '../src/protocol.ts';
import { readWorkflowRun } from '../src/workflow-run.ts';
import { tempDataDir } from './helpers.ts';

const SESSION = '5f0c2a51-7d3e-4b8a-9c11-2e6f0a9b4c7d';
const RUN = 'wf_1a2b3c4d-e5f';
const AT = '2026-01-02T03:04:05.000Z';
const UNREADABLE: WorkflowRun = { status: 'unreadable' };

let project: string;
let folder: string;
let journal: string;
beforeEach(() => {
  project = join(realpathSync(tempDataDir()), '-Users-me-code');
  folder = join(project, SESSION, 'subagents', 'workflows', RUN);
  mkdirSync(folder, { recursive: true });
  journal = join(folder, 'journal.jsonl');
});
afterEach(() => vi.restoreAllMocks());

const read = (planned: string[] = [], runId = RUN, goesOn = true) => readWorkflowRun(join(project, `${SESSION}.jsonl`), { runId, planned }, goesOn);
const lines = (...entries: unknown[]) => entries.map((entry) => `${JSON.stringify(entry)}\n`).join('');
const started = (agentId: string, phase: unknown = 'Read', label: unknown = `read:${agentId}`) => ({ type: 'started', key: `v2:${agentId}`, agentId, label, phase });
const result = (agentId: string) => ({ type: 'result', key: `v2:${agentId}`, agentId, result: { text: 'secret' } });
const first = { type: 'user', timestamp: AT, message: { role: 'user', content: 'Work.' } };
const call = (name: string, input: unknown) => ({ type: 'assistant', message: { content: [{ type: 'text', text: 'Now' }, { type: 'tool_use', id: 't', name, input }] } });
const record = (agentId: string, ...entries: unknown[]) => writeFileSync(join(folder, `agent-${agentId}.jsonl`), lines(...entries));
const ok = async (planned?: string[]) => {
  const run = await read(planned);
  if (run.status !== 'ok') throw new Error('unreadable');
  return run;
};

describe('what a running workflow is at', () => {
  it('has the phases its script plans, how many agents each has running and done, and those it did not plan after', async () => {
    writeFileSync(journal, lines({ type: 'launched' }, started('a1'), started('a2'), started('a3', 'Extra'), result('a1')));
    expect((await ok(['Read', 'Check'])).phases).toEqual([
      { title: 'Read', running: 1, done: 1, unfinished: 0 },
      { title: 'Check', running: 0, done: 0, unfinished: 0 },
      { title: 'Extra', running: 1, done: 0, unfinished: 0 },
    ]);
  });

  it('has each agent as it started, a running one with when and its latest tool call', async () => {
    writeFileSync(journal, lines(started('a1'), started('a2'), result('a1')));
    record('a1', first, call('Bash', { command: 'ls' }));
    record('a2', first, call('Bash', { command: 'ls' }), call('Read', { file_path: '/code/cart.ts', limit: 5 }));
    expect((await ok()).agents).toEqual([
      { label: 'read:a1', done: true, startedAt: null, call: null },
      { label: 'read:a2', done: false, startedAt: AT, call: { name: 'Read', input: { file_path: '/code/cart.ts' } } },
    ]);
  });

  it('has an agent with no conversation yet, or an odd one, by its label alone', async () => {
    writeFileSync(journal, lines(started('a1'), started('a2')));
    writeFileSync(join(folder, 'agent-a2.jsonl'), 'not json\n{"message":{"content":[{"type":"tool_use","name":7}]}}\n[1]\n');
    const bare = { done: false, startedAt: null, call: null };
    expect((await ok()).agents).toEqual([{ label: 'read:a1', ...bare }, { label: 'read:a2', ...bare }]);
  });

  it('finds the latest call at the end of a very long conversation', async () => {
    writeFileSync(journal, lines(started('a1')));
    record('a1', first, ...Array.from({ length: 3_000 }, (_, i) => call('Bash', { command: `${i} ${'x'.repeat(200)}` })), call('Grep', { pattern: 'refund' }));
    expect((await ok()).agents[0]).toMatchObject({ startedAt: AT, call: { name: 'Grep', input: { pattern: 'refund' } } });
  });

  it('leaves out a line half written, and lines of another shape', async () => {
    writeFileSync(journal, `${lines(null, 4, [], { type: 'started' }, { type: 'started', agentId: '../a' }, result('a9'), started('a1'), started('a1'))}{"type":"resu`);
    expect((await ok()).agents).toHaveLength(1);
  });

  it('keeps every text one short plain line, and the counts bounded', async () => {
    const odd = `a\n\u001b[31mb\u202e${'x'.repeat(5_000)}`;
    writeFileSync(journal, lines(started('b1', odd, odd), ...Array.from({ length: 900 }, (_, i) => started(`a${i}`, `Phase ${i}`)), started('b2', 7, null), ...Array.from({ length: 900 }, (_, i) => result(`a${i}`))));
    record('b1', first, call(odd, Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, odd]))));
    const { phases, agents } = await ok();
    expect(phases).toHaveLength(30);
    expect(agents).toHaveLength(500);
    for (const text of [agents[0]!.label, phases[0]!.title]) {
      expect(text).toMatch(/^a bx+$/);
      expect(text.length).toBeLessThanOrEqual(200);
    }
  });

  it('counts every agent in its phases, and lists the running ones first of all when it has more than it lists', async () => {
    const ids = Array.from({ length: 600 }, (_, i) => `a${i}`);
    writeFileSync(journal, lines(started('b1'), ...ids.map((id) => started(id)), ...ids.map(result), started('b2', 'Check'), started('b3', 'Check')));
    record('b3', first, call('Bash', { command: 'ls' }));
    const { phases, agents } = await ok(['Read', 'Check']);
    expect(phases).toEqual([{ title: 'Read', running: 1, done: 600, unfinished: 0 }, { title: 'Check', running: 2, done: 0, unfinished: 0 }]);
    expect(agents).toHaveLength(500);
    expect(agents.filter(({ done }) => !done).map(({ label }) => label)).toEqual(['read:b1', 'read:b2', 'read:b3']);
    // Still in the order they started, the latest of those that are done among them.
    expect([agents[0]!.label, agents[1]!.label, agents.at(-1)!.label]).toEqual(['read:b1', 'read:a103', 'read:b3']);
    expect(agents.at(-1)!.call).toEqual({ name: 'Bash', input: { command: 'ls' } });
  });

  it('keeps few arguments of a call, each cut short', async () => {
    writeFileSync(journal, lines(started('a1')));
    record('a1', first, call('Bash', Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, 'x\n'.repeat(500)]))));
    const { input } = (await ok()).agents[0]!.call!;
    expect(Object.keys(input)).toHaveLength(8);
    for (const text of Object.values(input)) expect(text.length).toBeLessThanOrEqual(500);
  });
});

describe('a workflow that has ended', () => {
  it('has no agent running: one with no result never finished, whatever its own record says', async () => {
    writeFileSync(journal, lines(started('a1'), result('a1'), started('a2'), started('a3', 'Check')));
    record('a2', first, call('Bash', { command: 'ls' }));
    expect(await read(['Read', 'Check', 'Write up'], RUN, false)).toEqual({
      status: 'ok',
      phases: [
        { title: 'Read', running: 0, done: 1, unfinished: 1 },
        { title: 'Check', running: 0, done: 0, unfinished: 1 },
        { title: 'Write up', running: 0, done: 0, unfinished: 0 },
      ],
      agents: [
        { label: 'read:a1', done: true, startedAt: null, call: null },
        { label: 'read:a2', done: false, startedAt: null, call: null },
        { label: 'read:a3', done: false, startedAt: null, call: null },
      ],
    });
  });

  it('is not answered with a read under way from while it ran', async () => {
    writeFileSync(journal, lines(started('a1')));
    const [before, after] = await Promise.all([read(), read([], RUN, false)]);
    expect(before).toMatchObject({ phases: [{ running: 1, unfinished: 0 }] });
    expect(after).toMatchObject({ phases: [{ running: 0, unfinished: 1 }] });
  });
});

describe('its journal', () => {
  /** How many of the journal's lines have been read as JSON since the last count. */
  const parses = () => {
    const spy = vi.spyOn(JSON, 'parse');
    return () => {
      const count = spy.mock.calls.filter(([text]) => text.includes('"started"')).length;
      spy.mockClear();
      return count;
    };
  };

  it('is read once for calls that come together', async () => {
    writeFileSync(journal, lines(started('a1')));
    const count = parses();
    const runs = await Promise.all(Array.from({ length: 20 }, () => read()));
    expect(count()).toBe(1);
    for (const run of runs) expect(run).toEqual(runs[0]);
  });

  it('is read again only once it has changed, though what each agent does now is', async () => {
    writeFileSync(journal, lines(started('a1')));
    record('a1', first, call('Bash', { command: 'ls' }));
    const count = parses();
    await ok();
    record('a1', first, call('Grep', { pattern: 'refund' }));
    expect((await ok()).agents[0]!.call).toMatchObject({ name: 'Grep' });
    expect(count()).toBe(1);
    appendFileSync(journal, lines(started('a2')));
    expect((await ok()).agents).toHaveLength(2);
    expect(count()).toBe(2);
  });

  it('is opened under the same rules when what was read of it is kept', async () => {
    writeFileSync(journal, lines(started('a1')));
    await ok();
    linkSync(journal, join(tempDataDir(), 'second-name.jsonl'));
    expect(await read()).toEqual(UNREADABLE);
  });
});

describe('a run is unreadable', () => {
  beforeEach(() => writeFileSync(journal, lines(started('a1'))));

  it('with no folder, no journal, or a journal too big to read whole', async () => {
    expect(await read([], 'wf_other')).toEqual(UNREADABLE);
    truncateSync(journal, 9 * 1024 * 1024);
    expect(await read()).toEqual(UNREADABLE);
    rmSync(journal);
    expect(await read()).toEqual(UNREADABLE);
  });

  it('when its id could name another folder', async () => {
    for (const runId of ['../wf_1', '..', '', 'a/b']) expect(await read([], runId)).toEqual(UNREADABLE);
  });

  it('with a link in place of its folder, or of one on the way to it', async () => {
    const elsewhere = realpathSync(tempDataDir());
    renameSync(folder, join(elsewhere, RUN));
    symlinkSync(join(elsewhere, RUN), folder);
    expect(await read()).toEqual(UNREADABLE);
    rmSync(join(project, SESSION, 'subagents', 'workflows'), { recursive: true });
    symlinkSync(elsewhere, join(project, SESSION, 'subagents', 'workflows'));
    expect(await read()).toEqual(UNREADABLE);
  });

  it('with a link, a second name of another file, a folder or a named pipe as its journal', async () => {
    const other = join(tempDataDir(), 'other.jsonl');
    writeFileSync(other, lines(started('a1')));
    const put = [() => symlinkSync(other, journal), () => linkSync(other, journal), () => mkdirSync(journal), () => execFileSync('mkfifo', [journal])];
    for (const make of put) {
      rmSync(journal, { recursive: true });
      make();
      expect(await read()).toEqual(UNREADABLE);
    }
  });

  it('on Windows', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    expect(await read()).toEqual(UNREADABLE);
  });
});

it("reads nothing of an agent's conversation through a link", async () => {
  const other = join(tempDataDir(), 'other.jsonl');
  writeFileSync(other, '');
  appendFileSync(other, lines(first, call('Bash', { command: 'secret' })));
  writeFileSync(journal, lines(started('a1')));
  symlinkSync(other, join(folder, 'agent-a1.jsonl'));
  expect((await ok()).agents).toEqual([{ label: 'read:a1', done: false, startedAt: null, call: null }]);
});

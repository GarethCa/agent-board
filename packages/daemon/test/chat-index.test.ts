import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { createChatIndex, ftsQuery, messageOf, snippetOf, type ChatIndex } from '../src/chat-index.ts';

const VERSION = '2.1.296';
let at = 0;
const stamp = () => new Date(Date.UTC(2026, 9, 10, 21, 0, at++)).toISOString();
const user = (content: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'user', version: VERSION, timestamp: stamp(), message: { role: 'user', content }, ...extra });
const reply = (...content: unknown[]) =>
  JSON.stringify({ type: 'assistant', version: VERSION, timestamp: stamp(), message: { role: 'assistant', content } });
const text = (value: string) => ({ type: 'text', text: value });
const thinking = (value: string) => ({ type: 'thinking', thinking: value });
const call = (name: string, input: unknown) => ({ type: 'tool_use', id: `toolu_${at++}`, name, input });
const result = (id: string, output: string) =>
  JSON.stringify({ type: 'user', version: VERSION, timestamp: stamp(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output }] } });
const lines = (...all: string[]) => `${all.join('\n')}\n`;

let dir: string;
let index: ChatIndex;
const logged: string[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'chat-index-'));
  index = createChatIndex({ path: join(dir, 'search.db'), log: (line) => logged.push(line) });
});
afterEach(() => {
  index.close();
  rmSync(dir, { recursive: true, force: true });
});

const found = (query: string) => index.search(query).sessions.map((session) => session.sessionId);
const texts = (query: string) => index.search(query).sessions.flatMap((session) => session.hits.map((hit) => hit.text));

describe('what it reads of a conversation', () => {
  test('the messages and replies, and what tools were asked to do; not their output or the thinking', async () => {
    const path = join(dir, 'a.jsonl');
    writeFileSync(
      path,
      lines(
        user('Why is the gate flaky on retries?'),
        reply(thinking('pondering the hippopotamus'), text('The retry loop never resets its counter.'), call('Bash', { command: 'pnpm vitest run gates.test.ts', description: 'Run the gate tests' })),
        result('toolu_x', 'FAIL gates.test.ts: expected zebra to equal giraffe'),
        reply(call('Write', { file_path: 'src/gates.ts', content: 'const walrus = 1;' }), call('Edit', { file_path: 'src/gates.ts', old_string: 'aardvark', new_string: 'pelican' })),
      ),
    );
    await index.catchUp('a', 'claude', path);

    expect(found('flaky')).toEqual(['a']);
    expect(found('counter')).toEqual(['a']);
    expect(found('vitest')).toEqual(['a']);
    expect(found('gates.ts')).toEqual(['a']);
    for (const unseen of ['hippopotamus', 'zebra', 'giraffe', 'walrus', 'aardvark', 'pelican']) expect(found(unseen)).toEqual([]);
  });

  test('each hit says who wrote it and when: the user, the agent, or who typed it at the agent', async () => {
    const path = join(dir, 'a.jsonl');
    writeFileSync(path, lines(user('Rebase the branch please'), reply(text('Rebased the branch onto main.'))));
    await index.catchUp('a', 'claude', path);
    const [session] = index.search('rebase').sessions;
    expect(session!.sessionId).toBe('a');
    expect(session!.hits.map((hit) => hit.who).sort()).toEqual(['agent', 'you']);
    expect(session!.hits.every((hit) => typeof hit.at === 'string')).toBe(true);

    expect(messageOf({ kind: 'user', text: 'nightly build', from: { ref: 'clock:1', name: 'Nightly', kind: 'clock' } })).toMatchObject({ who: 'Nightly', kind: 'user' });
    expect(messageOf({ kind: 'thinking', text: 'secret' })).toBeUndefined();
    expect(messageOf({ kind: 'tool-result', id: 'x', output: 'secret', isError: false })).toBeUndefined();
  });
});

describe('keeping up with a transcript', () => {
  test('reads only what was added since the last read, a turn at a time', async () => {
    const path = join(dir, 'a.jsonl');
    writeFileSync(path, lines(user('first about pelicans')));
    await index.catchUp('a', 'claude', path);
    appendFileSync(path, lines(reply(text('second about pelicans'))));
    await index.catchUp('a', 'claude', path);
    await index.catchUp('a', 'claude', path);
    expect(index.search('pelicans').sessions[0]?.hits.length).toBe(2);
  });

  test('a line still being written waits for its line break', async () => {
    const path = join(dir, 'a.jsonl');
    const line = user('half written kangaroo');
    writeFileSync(path, line.slice(0, 30));
    await index.catchUp('a', 'claude', path);
    expect(found('kangaroo')).toEqual([]);
    appendFileSync(path, `${line.slice(30)}\n`);
    await index.catchUp('a', 'claude', path);
    expect(found('kangaroo')).toEqual(['a']);
  });

  test('a line it cannot read loses only that line, then and on a later read', async () => {
    const path = join(dir, 'a.jsonl');
    writeFileSync(path, lines(user('alpha before the break'), '{"type":"user","trunc', user('bravoword after it')));
    await index.catchUp('a', 'claude', path);
    expect(found('bravoword')).toEqual(['a']);
    appendFileSync(path, lines('not json either', user('charlieword later on')));
    await index.catchUp('a', 'claude', path);
    expect(found('charlieword')).toEqual(['a']);
    expect(found('alpha')).toEqual(['a']);
    expect(logged.filter((line) => line.includes(path) && line.includes('could not read'))).toHaveLength(2);
  });

  test('a line too long to keep is skipped to its end, though a read stops inside it', async () => {
    const path = join(dir, 'a.jsonl');
    const huge = user('x'.repeat(17 * 1024 * 1024));
    writeFileSync(path, `${lines(user('deltaword first'))}${huge.slice(0, 17 * 1024 * 1024)}`);
    await index.catchUp('a', 'claude', path);
    appendFileSync(path, `${huge.slice(17 * 1024 * 1024)}\n${lines(user('echoword after it'))}`);
    await index.catchUp('a', 'claude', path);
    expect(found('echoword')).toEqual(['a']);
    expect(index.search('deltaword').sessions[0]?.hits.length).toBe(1);
  });

  test('a file written over is read again from its start, without what the old one held', async () => {
    const path = join(dir, 'a.jsonl');
    writeFileSync(path, lines(user('old words about lemurs'), user('more old words to make it longer than the next')));
    await index.catchUp('a', 'claude', path);
    rmSync(path);
    writeFileSync(path, lines(user('new words about otters')));
    await index.catchUp('a', 'claude', path);
    expect(found('lemurs')).toEqual([]);
    expect(found('otters')).toEqual(['a']);
  });

  test('a conversation in a new file keeps the earlier one: /clear and resume start new transcripts', async () => {
    writeFileSync(join(dir, 'one.jsonl'), lines(user('earlier conversation about badgers')));
    writeFileSync(join(dir, 'two.jsonl'), lines(user('later conversation about ferrets')));
    await index.catchUp('a', 'claude', join(dir, 'one.jsonl'));
    await index.catchUp('a', 'claude', join(dir, 'two.jsonl'));
    expect(found('badgers')).toEqual(['a']);
    expect(found('ferrets')).toEqual(['a']);
  });

  test('a Codex transcript read from its middle still knows its version from its first line', async () => {
    const path = join(dir, 'rollout.jsonl');
    const meta = JSON.stringify({ timestamp: stamp(), type: 'session_meta', payload: { id: 'c', cli_version: '0.130.0', cwd: '/tmp' } });
    const codexUser = (words: string) =>
      JSON.stringify({ timestamp: stamp(), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: words }] } });
    writeFileSync(path, lines(meta, codexUser('codex talks of narwhals')));
    await index.catchUp('c', 'codex', path);
    appendFileSync(path, lines(codexUser('and then of walruses')));
    await index.catchUp('c', 'codex', path);
    expect(found('narwhals')).toEqual(['c']);
    expect(found('walruses')).toEqual(['c']);
  });

  test('a missing transcript is nothing to read', async () => {
    await index.catchUp('a', 'claude', join(dir, 'nowhere.jsonl'));
    expect(found('anything')).toEqual([]);
  });

  test('what it read lasts past a restart, and is not read twice', async () => {
    const path = join(dir, 'a.jsonl');
    writeFileSync(path, lines(user('durable mongoose')));
    await index.catchUp('a', 'claude', path);
    index.close();
    index = createChatIndex({ path: join(dir, 'search.db'), log: () => {} });
    await index.catchUp('a', 'claude', path);
    expect(index.search('mongoose').sessions[0]?.hits.length).toBe(1);
  });

  test('a database it cannot read is made again, empty', async () => {
    index.close();
    writeFileSync(join(dir, 'search.db'), 'not a database at all, just some words long enough to look like a file');
    index = createChatIndex({ path: join(dir, 'search.db'), log: (line) => logged.push(line) });
    const path = join(dir, 'a.jsonl');
    writeFileSync(path, lines(user('fresh start with a wombat')));
    await index.catchUp('a', 'claude', path);
    expect(found('wombat')).toEqual(['a']);
  });
});

describe('how much it keeps', () => {
  test("a session over its size loses its oldest messages, but never its first", async () => {
    index.close();
    index = createChatIndex({ path: join(dir, 'search.db'), log: () => {}, maxSessionBytes: 2000 });
    const path = join(dir, 'a.jsonl');
    const filler = 'lorem ipsum dolor sit amet '.repeat(10);
    writeFileSync(path, lines(user('the very first prompt about quokkas'), user(`an old message about tapirs ${filler}`), ...Array.from({ length: 12 }, (_, n) => user(`message ${n} ${filler}`)), user('the latest about okapis')));
    await index.catchUp('a', 'claude', path);
    expect(found('quokkas')).toEqual(['a']);
    expect(found('okapis')).toEqual(['a']);
    expect(found('tapirs')).toEqual([]);
  });

  test('a read under way when its session is forgotten adds nothing after', async () => {
    writeFileSync(join(dir, 'a.jsonl'), lines(user('racing mole')));
    const reading = index.catchUp('a', 'claude', join(dir, 'a.jsonl'));
    const forgetting = index.forget('a');
    await Promise.all([reading, forgetting]);
    expect(found('mole')).toEqual([]);
  });

  test('a read under way when the index is emptied adds nothing after', async () => {
    writeFileSync(join(dir, 'a.jsonl'), lines(user('racing vole')));
    const reading = index.catchUp('a', 'claude', join(dir, 'a.jsonl'));
    index.clear();
    await reading;
    expect(found('vole')).toEqual([]);
    expect(index.sessions()).toEqual([]);
  });

  test('forget drops a session, clear drops every one', async () => {
    writeFileSync(join(dir, 'a.jsonl'), lines(user('shared word marmot')));
    writeFileSync(join(dir, 'b.jsonl'), lines(user('shared word marmot')));
    await index.catchUp('a', 'claude', join(dir, 'a.jsonl'));
    await index.catchUp('b', 'claude', join(dir, 'b.jsonl'));
    await index.forget('a');
    expect(found('marmot')).toEqual(['b']);
    // Forgotten, its transcript is read again in full if it comes back.
    await index.catchUp('a', 'claude', join(dir, 'a.jsonl'));
    expect(found('marmot').sort()).toEqual(['a', 'b']);
    index.clear();
    expect(found('marmot')).toEqual([]);
  });
});

describe('searching', () => {
  test('every word must match, the last as a prefix while it is being typed; stems match', async () => {
    const path = join(dir, 'a.jsonl');
    writeFileSync(path, lines(user('the gate retries flaky tests'), user('the gate passed')));
    await index.catchUp('a', 'claude', path);
    expect(index.search('gate retr').sessions[0]?.hits.length).toBe(1);
    expect(index.search('retry').sessions[0]?.hits.length).toBe(1);
    expect(index.search('gate').sessions[0]?.hits.length).toBe(2);
    expect(found('gate missing')).toEqual([]);
  });

  test('a query of one or two letters, or only punctuation, finds nothing', async () => {
    const path = join(dir, 'a.jsonl');
    writeFileSync(path, lines(user('a an at it is')));
    await index.catchUp('a', 'claude', path);
    expect(found('a')).toEqual([]);
    expect(found('at')).toEqual([]);
    expect(found('"*()')).toEqual([]);
    expect(found('a b c')).toEqual([]);
    expect(found('an at it')).toEqual([]);
    expect(ftsQuery('a b c')).toBeUndefined();
    // A word of a letter is left out; one of two is kept beside a longer one.
    expect(ftsQuery('a gate')).toBe('"gate"*');
    expect(ftsQuery('ci gate')).toBe('"ci" "gate"*');
    expect(ftsQuery('fix gate')).toBe('"fix" "gate"*');
    expect(ftsQuery('fix gate ')).toBe('"fix" "gate"');
    expect(ftsQuery("it's done")).toBe('"it" "done"*');
  });

  test('one entry for each session, the latest match first, with at most a few hits, the latest first', async () => {
    writeFileSync(join(dir, 'many.jsonl'), lines(...Array.from({ length: 30 }, (_, n) => user(`otter number ${n} and more words to make the message longer than the other one is`))));
    writeFileSync(join(dir, 'one.jsonl'), lines(user('otter')));
    await index.catchUp('many', 'claude', join(dir, 'many.jsonl'));
    await index.catchUp('one', 'claude', join(dir, 'one.jsonl'));
    const { sessions } = index.search('otter');
    expect(sessions.map((session) => session.sessionId)).toEqual(['one', 'many']);
    const many = sessions.find((session) => session.sessionId === 'many')!;
    expect(many.hits.length).toBe(10);
    expect(many.hits[0]!.text).toContain('otter number 29');
  });

  test('a hit is the words around its match, with the match marked', async () => {
    const path = join(dir, 'a.jsonl');
    const long = `${'words before it '.repeat(20)}the gate's flaky retry loop ${'words after it '.repeat(30)}`;
    writeFileSync(path, lines(user(long)));
    await index.catchUp('a', 'claude', path);
    const [hit] = index.search('flaky').sessions[0]!.hits;
    expect(hit!.text.startsWith('…')).toBe(true);
    expect(hit!.text.endsWith('…')).toBe(true);
    expect(hit!.text.length).toBeLessThan(long.length);
    expect(hit!.marks.map((at) => hit!.text[at]).join('')).toBe('flaky');
    expect(texts('flaky')[0]).toContain("the gate's flaky retry");
  });

  test('a snippet keeps a short message whole', () => {
    expect(snippetOf('fix the \u0001gate\u0002 now')).toEqual({ text: 'fix the gate now', marks: [8, 9, 10, 11] });
  });
});

describe('speed', () => {
  // Typing waits on a search. What it asks of the database is counted, not timed: a time says how busy the computer is.
  test('a search goes through its matches once, and reads the words of only the messages it shows', async () => {
    const asked: { sql: string; plan: string[]; idsOnly: boolean; rows: number }[] = [];
    const prepare = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql) {
      const statement = prepare.call(this, sql);
      const ask = () => {
        const plan = (prepare.call(this, `EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((step) => step.detail);
        const entry = { sql, plan, idsOnly: statement.columns().every(({ column }) => column === 'rowid'), rows: 0 };
        asked.push(entry);
        return entry;
      };
      const methods = statement as unknown as Record<'all' | 'get' | 'run' | 'iterate', (...values: SQLInputValue[]) => unknown>;
      for (const name of ['all', 'get', 'run'] as const) {
        const real = methods[name].bind(statement);
        methods[name] = (...values) => {
          const entry = ask();
          const result = real(...values);
          entry.rows = Array.isArray(result) ? result.length : 1;
          return result;
        };
      }
      const iterate = methods.iterate.bind(statement);
      methods.iterate = function* (...values) {
        const entry = ask();
        for (const row of iterate(...values) as Iterable<unknown>) {
          entry.rows++;
          yield row;
        }
      };
      return statement;
    });
    onTestFinished(() => spy.mockRestore());
    const busy = createChatIndex({ path: join(dir, 'busy.db'), log: (line) => logged.push(line) });
    onTestFinished(() => busy.close());

    // Words as prose has them: a few very common, most rare (Zipf). 40 sessions of 100 messages.
    const vocabulary = ['the', 'gate', 'retry', 'spotlight', ...Array.from({ length: 4000 }, (_, n) => `w${n.toString(36)}x`)];
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const word = () => vocabulary[Math.min(vocabulary.length - 1, Math.floor(1 / (random() + 0.0003)) - 1)]!;
    const sentence = () => Array.from({ length: 45 }, word).join(' ');
    for (let session = 0; session < 40; session++) {
      const path = join(dir, `s${session}.jsonl`);
      writeFileSync(path, lines(...Array.from({ length: 100 }, () => user(sentence()))));
      await busy.catchUp(`s${session}`, 'claude', path);
    }
    const shown = 40 * 10;
    for (const query of ['the', 'gat', 'gate', 'gate r', 'gate ret', 'spotl', 'w1x', 'w1x w2x']) {
      asked.length = 0;
      const { sessions } = busy.search(query);
      expect(sessions.length, query).toBeGreaterThan(0);
      // As many statements for 40 sessions as for one: none for each session or each hit.
      expect(asked.length, query).toBeLessThanOrEqual(5);
      // A match held to some rows as well ("=" or "><" beside the "M" of MATCH) finds the query's place again for each.
      expect(asked.flatMap(({ plan }) => plan).filter((step) => /VIRTUAL TABLE INDEX \d+:(?=.*M)(?=.*[=<>])/.test(step)), query).toEqual([]);
      // Every match is gone through for its id alone.
      for (const { sql, rows } of asked.filter(({ idsOnly }) => !idsOnly)) expect(rows, `${query}: ${sql}`).toBeLessThanOrEqual(shown);
      // One statement looks for the words, and its plan reads as the check above takes it to.
      const matching = asked.filter(({ sql }) => /\bchat_text MATCH/.test(sql));
      expect(matching.map(({ sql, idsOnly }) => idsOnly && sql.startsWith('SELECT')), query).toEqual([true]);
      expect(matching[0]!.plan.join(), query).toMatch(/VIRTUAL TABLE INDEX \d+:.*M/);
      // With far more matches than it shows, so reading the words of them all would be seen.
      if (query === 'the') expect(Math.max(...asked.map(({ rows }) => rows))).toBeGreaterThan(shown * 5);
    }
  });
});

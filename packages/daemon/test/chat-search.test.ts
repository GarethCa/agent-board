import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createChatIndex, type ChatIndex } from '../src/chat-index.ts';
import { createChatSearch, type ChatSearch } from '../src/chat-search.ts';

const said = (words: string) => `${JSON.stringify({ type: 'user', version: '2.1.296', message: { role: 'user', content: words } })}\n`;

let dir: string;
let index: ChatIndex;
let on: boolean;
let agents: Map<string, { activeAt: string; paths: string[] }>;
let search: ChatSearch;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'chat-search-'));
  index = createChatIndex({ path: ':memory:', log: () => {} });
  on = true;
  agents = new Map();
  search = createChatSearch({
    index,
    enabled: () => on,
    sessions: () => [...agents].map(([sessionId, { activeAt }]) => ({ sessionId, activeAt })),
    files: (sessionId) => {
      const agent = agents.get(sessionId);
      return agent === undefined ? undefined : { harness: 'claude', paths: agent.paths };
    },
  });
});
afterEach(() => {
  index.close();
  rmSync(dir, { recursive: true, force: true });
});

/** An agent on the board whose transcript says `words`. */
const agent = (sessionId: string, words: string, activeAt = '2026-12-01T00:00:00Z') => {
  const path = join(dir, `${sessionId}.jsonl`);
  writeFileSync(path, said(words));
  agents.set(sessionId, { activeAt, paths: [path] });
  return path;
};
const found = (query: string) => search.search(query).sessions.map((session) => session.sessionId);
const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

describe('keeping the index in step with the board', () => {
  test('catches up every agent, the earlier conversations too; then each turn as it ends', async () => {
    const path = agent('a', 'about the heron');
    const earlier = join(dir, 'a-earlier.jsonl');
    writeFileSync(earlier, said('before the restart, a crane'));
    agents.get('a')!.paths.unshift(earlier);
    agent('b', 'about the stork');
    await search.catchUpAll();
    expect(found('heron')).toEqual(['a']);
    expect(found('crane')).toEqual(['a']);
    expect(found('stork')).toEqual(['b']);

    appendFileSync(path, said('then the egret'));
    search.turnEnded('a');
    await settled();
    expect(found('egret')).toEqual(['a']);
  });

  test('an agent removed is dropped; one gone while the daemon was down is dropped as it starts', async () => {
    agent('a', 'puffin');
    agent('b', 'puffin');
    await search.catchUpAll();
    agents.delete('a');
    search.removed('a');
    await settled();
    expect(index.sessions()).toEqual(['b']);
    agents.delete('b');
    await search.catchUpAll();
    expect(index.sessions()).toEqual([]);
  });

  test('a match in an agent no longer on the board is not shown', async () => {
    agent('a', 'gannet');
    await search.catchUpAll();
    agents.delete('a');
    expect(found('gannet')).toEqual([]);
  });

  test('off, nothing is read or found and the index is emptied; on again, it is read again', async () => {
    const path = agent('a', 'cormorant');
    await search.catchUpAll();
    on = false;
    search.setEnabled(false);
    expect(index.sessions()).toEqual([]);
    appendFileSync(path, said('and a shag'));
    search.turnEnded('a');
    await settled();
    expect(index.sessions()).toEqual([]);
    expect(found('cormorant')).toEqual([]);
    on = true;
    search.setEnabled(true);
    await settled();
    expect(found('shag')).toEqual(['a']);
    expect(found('cormorant')).toEqual(['a']);
  });

  test('clearing the index reads it again', async () => {
    agent('a', 'kittiwake');
    await search.catchUpAll();
    await search.clearIndex();
    await settled();
    expect(found('kittiwake')).toEqual(['a']);
  });

  test('the latest active agents are read first', async () => {
    agent('old', 'guillemot', '2026-01-01T00:00:00Z');
    agent('new', 'guillemot', '2026-12-01T00:00:00Z');
    const order: string[] = [];
    const catchUp = index.catchUp.bind(index);
    index.catchUp = (sessionId, harness, path) => {
      order.push(sessionId);
      return catchUp(sessionId, harness, path);
    };
    search = createChatSearch({ index, enabled: () => true, sessions: () => [...agents].map(([sessionId, { activeAt }]) => ({ sessionId, activeAt })), files: (id) => ({ harness: 'claude', paths: agents.get(id)!.paths }), concurrency: 1 });
    await search.catchUpAll();
    expect(order).toEqual(['new', 'old']);
  });
});

import { describe, expect, test } from 'vitest';
import type { ChatItem, SubagentMessage, ToolCall } from './chat';
import { chipLabel, chipParts, openChip, openingChip, opens, workRuns } from './chat-chips';
import type { WorkItem } from './chat-turns';

const you = (key: string): ChatItem => ({ kind: 'user', key, text: key });
const said = (key: string): ChatItem => ({ kind: 'assistant', key, text: key });
const thought = (key: string): Extract<ChatItem, { kind: 'thinking' }> => ({ kind: 'thinking', key, text: key });
const call = (id: string, name = 'Read', input: unknown = {}): ToolCall => ({ kind: 'call', id, name, input });
const ran = (key: string, ...rows: (ToolCall | SubagentMessage)[]): Extract<ChatItem, { kind: 'tools' }> => ({ kind: 'tools', key, rows });

describe('workRuns', () => {
  test('thinking and runs of calls in a row are one run, and words end it', () => {
    const runs = workRuns([you('u1'), thought('k1'), ran('r1'), said('a1'), ran('r2'), you('u2')]);
    expect(runs.map((item) => (item.kind === 'work' ? item.items.map((work) => work.key) : item.key))).toEqual(['u1', ['k1', 'r1'], 'a1', ['r2'], 'u2']);
  });
});

describe('chipParts', () => {
  const shape = (items: WorkItem[], except?: string) => chipParts(items, except).map((part) => (part.kind === 'chips' ? part.chips.map((chip) => chip.key) : `alone ${part.key}`));

  test('each thought, call and message between agents is a chip in one row', () => {
    const message: SubagentMessage = { kind: 'subagent-message', key: 'm1', from: 'worker', to: 'main', text: 'done' };
    expect(shape([thought('k1'), ran('r1', call('c1'), message, call('c2'))])).toEqual([['k1', 'c1', 'm1', 'c2']]);
  });

  test('a plan or a question keeps its own line, between rows', () => {
    expect(shape([ran('r1', call('c1'), call('p1', 'ExitPlanMode'), call('c2')), thought('k1'), ran('r2', call('q1', 'AskUserQuestion'))])).toEqual([['c1'], 'alone p1', ['c2', 'k1'], 'alone q1']);
  });

  test('the call the live state draws is left to it', () => {
    expect(shape([ran('r1', call('c1'), call('c2'))], 'c2')).toEqual([['c1']]);
  });
});

describe('chipLabel', () => {
  test('a file goes by its name alone', () => {
    expect(chipLabel(call('c1', 'Edit', { file_path: '/repo/src/session/ChatComposer.tsx' }))).toBe('ChatComposer.tsx');
  });

  test('a command by what it ran', () => {
    expect(chipLabel(call('c1', 'Bash', { command: 'git push -u origin main' }))).toBe('git push -u origin main');
  });

  test('a subagent by its type and its task', () => {
    expect(chipLabel(call('c1', 'Agent', { subagent_type: 'Explore', description: 'Find drafts' }))).toBe('Explore: Find drafts');
  });

  test('a call with nothing to show beside it by its name', () => {
    expect(chipLabel(call('c1', 'TodoWrite', {}))).toBe('TodoWrite');
  });
});

describe('one chip of a row open', () => {
  const keys = ['a', 'b', 'c'];
  const clicks = (entries: Record<string, boolean>) => (key: string) => entries[key];

  test('the one clicked open, or none', () => {
    expect(openChip(keys, 'auto', clicks({ b: true }))).toBe('b');
    expect(openChip(keys, 'auto', clicks({}))).toBeUndefined();
  });

  test('under Expand all the first not clicked shut, and a click open still wins', () => {
    expect(openChip(keys, 'expanded', clicks({}))).toBe('a');
    expect(openChip(keys, 'expanded', clicks({ a: false }))).toBe('b');
    expect(openChip(keys, 'expanded', clicks({ c: true }))).toBe('c');
  });

  test('opening one shuts every other that would show open', () => {
    expect(openingChip(keys, 'auto', clicks({ a: true }), 'b')).toEqual([['a', false], ['b', true]]);
    expect(openingChip(keys, 'expanded', clicks({ c: false }), 'b')).toEqual([['a', false], ['b', true]]);
  });

  test('a thought with no words opens to nothing', () => {
    expect(opens({ kind: 'thinking', key: 'k', item: { kind: 'thinking', key: 'k', text: '' } })).toBe(false);
    expect(opens({ kind: 'thinking', key: 'k', item: thought('k') })).toBe(true);
  });
});

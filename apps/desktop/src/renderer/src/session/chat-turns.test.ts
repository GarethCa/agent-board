import { describe, expect, test } from 'vitest';
import type { ChatItem, ToolCall } from './chat';
import { chatTurns, turnWork } from './chat-turns';

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 9, 0, second)).toISOString();
const you = (key: string): ChatItem => ({ kind: 'user', key, text: key });
const fromAgent = (key: string): ChatItem => ({ kind: 'user', key, text: key, from: { kind: 'send', name: 'Reviewer', ref: 'agent:1' } as never });
const said = (key: string): ChatItem => ({ kind: 'assistant', key, text: key });
const thought = (key: string, ms?: number): ChatItem => ({ kind: 'thinking', key, text: key, ...(ms === undefined ? {} : { ms }) });
const call = (id: string, over: Partial<ToolCall> = {}): ToolCall => ({ kind: 'call', id, name: 'Read', input: {}, ...over });
const ran = (key: string, ...calls: ToolCall[]): ChatItem => ({ kind: 'tools', key, rows: calls });

/** The turns as keys: what opened each, then each beat's work and words. */
const shape = (items: ChatItem[]) => chatTurns(items).map((turn) => [turn.opener?.key, ...turn.beats.map((beat) => [beat.work.map((item) => item.key), beat.said.map((item) => item.key)])]);

describe('chatTurns', () => {
  test('a message opens a turn, and each reply is with the work it came from', () => {
    expect(shape([you('u1'), thought('k1'), ran('r1'), said('a1'), ran('r2'), said('a2'), you('u2'), said('a3')])).toEqual([
      ['u1', [['k1', 'r1'], ['a1']], [['r2'], ['a2']]],
      ['u2', [[], ['a3']]],
    ]);
  });

  test('two replies with no work between them are one beat', () => {
    expect(shape([you('u1'), ran('r1'), said('a1'), said('a2')])).toEqual([['u1', [['r1'], ['a1', 'a2']]]]);
  });

  test('work with no reply yet is a beat of its own', () => {
    expect(shape([you('u1'), said('a1'), ran('r1')])).toEqual([['u1', [[], ['a1']], [['r1'], []]]]);
  });

  test("another agent's message opens a turn too, and so does the line for those hidden", () => {
    expect(shape([you('u1'), said('a1'), fromAgent('m1'), said('a2'), { kind: 'agents-hidden', key: 'h1', count: 2 }, said('a3')])).toEqual([
      ['u1', [[], ['a1']]],
      ['m1', [[], ['a2']]],
      ['h1', [[], ['a3']]],
    ]);
  });

  test('a conversation that starts partway has a turn nothing opened', () => {
    expect(shape([said('a1'), you('u1')])).toEqual([[undefined, [[], ['a1']]], ['u1']]);
  });

  test('a compaction and an interruption read in turn with the words', () => {
    expect(shape([you('u1'), ran('r1'), { kind: 'interrupted', key: 'i1' }, { kind: 'compacted', key: 'c1' }])).toEqual([['u1', [['r1'], ['i1', 'c1']]]]);
  });

  test('a turn keeps its key as it grows', () => {
    const items = [you('u1'), said('a1')];
    expect(chatTurns([...items, ran('r1')])[0]!.key).toBe(chatTurns(items)[0]!.key);
  });
});

describe('turnWork', () => {
  const work = (...items: ChatItem[]) => turnWork(chatTurns([you('u1'), ...items])[0]!);

  test('counts each thought and each call as a step', () => {
    expect(work(thought('k1'), ran('r1', call('c1'), call('c2')), said('a1'), ran('r2', call('c3')), said('a2')).steps).toBe(4);
  });

  test('its time is what the thinking and the runs took, not the gaps between them', () => {
    const run = (key: string, from: number, to: number) => ran(key, call(key, { at: at(from), result: { at: at(to) } as ToolCall['result'] }));
    expect(work(thought('k1', 2000), run('r1', 0, 5), said('a1'), run('r2', 50, 53), said('a2')).ms).toBe(10_000);
  });

  test('a turn with no timed work has no time, and one with no work no steps', () => {
    expect(work(thought('k1'), said('a1')).ms).toBeUndefined();
    expect(work(said('a1')).steps).toBe(0);
  });

  test('the call the live state stands for is not a step yet', () => {
    expect(turnWork(chatTurns([you('u1'), ran('r1', call('c1'), call('c2'))])[0]!, 'c2').steps).toBe(1);
  });
});

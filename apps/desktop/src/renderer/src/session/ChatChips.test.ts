import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { ChatItem, ToolCall } from './chat';
import { ChatSettingContext, type ChatSetting } from './chat-parts';
import { ChipsStream } from './ChatChips';

const at = (seconds: number) => new Date(Date.UTC(2026, 9, 10, 10, 0, seconds)).toISOString();
const call = (id: string, command: string, over: Partial<ToolCall> = {}): ToolCall => ({ kind: 'call', id, name: 'Bash', input: { command }, at: at(0), result: { output: `out of ${id}`, isError: false, at: at(4) }, ...over }) as ToolCall;
const failed = { result: { output: 'Exit code 1', isError: true, at: at(5) } } as Partial<ToolCall>;
const pending = { result: undefined } as Partial<ToolCall>;

const asked: ChatItem = { kind: 'user', key: 'u1', text: 'What is open?' };
const ran = (key: string, ...rows: ToolCall[]): ChatItem => ({ kind: 'tools', key, rows });
const said = (key: string, text: string): ChatItem => ({ kind: 'assistant', key, text });
const thought = (key: string, text: string): ChatItem => ({ kind: 'thinking', key, text, ms: 2000 });

const render = (items: ChatItem[], over: Partial<ChatSetting> = {}) => {
  const setting: ChatSetting = { style: 'chips', harness: 'claude', sessionId: 's', onOpenLink: () => {}, atWork: false, onToggle: () => {}, ...over };
  return renderToStaticMarkup(createElement(ChatSettingContext.Provider, { value: setting }, createElement(ChipsStream, { items })));
};
/** Each chip's call and status, in order. */
const chips = (html: string) => [...html.matchAll(/data-status="(\w+)" data-call="(\w+)"/g)].map(([, status, id]) => `${id} ${status}`);

describe('the Chips look', () => {
  test('a stretch of work is one row of chips between the words, each closed', () => {
    const html = render([asked, thought('k1', 'Hm'), ran('r1', call('a', 'git status'), call('b', 'git log')), said('a1', 'Two are open.')]);
    expect(html.match(/data-testid="chat-chips"/g)).toHaveLength(1);
    expect(chips(html)).toEqual(['a done', 'b done']);
    expect(html).toContain('Thought for 2s');
    expect(html).not.toContain('aria-expanded="true"');
    expect(html.indexOf('chat-chips')).toBeLessThan(html.indexOf('Two are open.'));
  });

  test('one chip of a row shows open: under Expand all the first of each row, unless one is opened by hand', () => {
    const plan = call('p', '', { name: 'ExitPlanMode', input: { plan: 'Fix the gate first.' } });
    const items = [asked, ran('r1', call('a', 'git status'), call('b', 'git log'), plan, call('c', 'ls'), call('d', 'pwd'))];
    const opened = (html: string) => [...html.matchAll(/data-opened="(\w+)"/g)].map(([, id]) => id);
    expect(opened(render(items, { runs: 'expanded' }))).toEqual(['a', 'c']);
    expect(opened(render(items, { runs: 'expanded', toggled: new Map([['d', true]]) }))).toEqual(['a', 'd']);
    expect(opened(render(items, { runs: 'expanded', toggled: new Map([['a', false]]) }))).toEqual(['b', 'c']);
    expect(opened(render(items, { toggled: new Map([['a', true], ['b', true]]) }))).toEqual(['a']);
  });

  test('a failed chip says so', () => {
    const html = render([asked, ran('r1', call('a', 'pnpm test', failed))]);
    expect(chips(html)).toEqual(['a failed']);
    expect(html).toContain('data-tone="bad"');
  });

  test('a chip opened shows what it did, and only that chip', () => {
    const html = render([asked, ran('r1', call('a', 'git status'), call('b', 'git log'))], { toggled: new Map([['a', true]]) });
    expect(html).toContain('data-opened="a"');
    expect(html).toContain('out of a');
    expect(html).not.toContain('data-opened="b"');
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(1);
  });

  test('a plan keeps its own line, in full, and breaks the row', () => {
    const plan = call('p', '', { name: 'ExitPlanMode', input: { plan: 'Fix the gate first.' } });
    const html = render([asked, ran('r1', call('a', 'git status'), plan, call('b', 'git log'))]);
    expect(html.match(/data-testid="chat-chips"/g)).toHaveLength(2);
    expect(html).toContain('Fix the gate first.');
    expect(chips(html)).toEqual(['a done', 'b done']);
  });

  test('a thought with nothing in it is no button', () => {
    const html = render([asked, thought('k1', ''), said('a1', 'Done.')]);
    expect(html).toContain('Thought for 2s');
    expect(html).not.toMatch(/<button[^>]*>[^]*Thought for/);
  });

  test('while the agent works, only its newest calls are running, and the live call is left to the live state', () => {
    const items = [asked, ran('r1', call('a', 'sleep 1', pending)), thought('k1', 'Hm'), ran('r2', call('b', 'ls', pending), call('c', 'sleep 9', pending))];
    expect(chips(render(items, { atWork: true, liveCallId: 'c' }))).toEqual(['a stopped', 'b running']);
    expect(chips(render(items))).toEqual(['a stopped', 'b stopped', 'c stopped']);
  });
});

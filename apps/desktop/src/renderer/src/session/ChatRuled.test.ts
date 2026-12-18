import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { ChatItem, ToolCall } from './chat';
import { ChatSettingContext, type ChatSetting } from './chat-parts';
import { RuledStream } from './ChatRuled';

const at = (seconds: number) => new Date(Date.UTC(2026, 9, 10, 10, 0, seconds)).toISOString();
const call = (id: string, name: string, input: Record<string, unknown>, over: Partial<ToolCall> = {}): ToolCall =>
  ({ kind: 'call', id, name, input, at: at(0), result: { output: `out of ${id}`, isError: false, at: at(4) }, ...over }) as ToolCall;

const asked: ChatItem = { kind: 'user', key: 'u1', text: 'Fix the test' };
const thought: ChatItem = { kind: 'thinking', key: 'k1', text: 'Hm', ms: 1000 };
const ran = (key: string, ...rows: ToolCall[]): ChatItem => ({ kind: 'tools', key, rows });
const said = (key: string, text: string): ChatItem => ({ kind: 'assistant', key, text });

const longPath = '/Users/me/code/app/packages/a-long-package-name/src/a/deeply/nested/folder/the-file.ts';
const edit = call('e', 'Edit', { file_path: longPath, old_string: 'a\nb', new_string: 'a\nc\nd' });
const failing = call('f', 'Bash', { command: 'pnpm test' }, { result: { output: 'Exit code 1', isError: true, at: at(6) } });

const render = (items: ChatItem[], over: Partial<ChatSetting> = {}) => {
  const setting: ChatSetting = { style: 'thread', harness: 'claude', sessionId: 's', onOpenLink: () => {}, atWork: false, ...over };
  return renderToStaticMarkup(createElement(ChatSettingContext.Provider, { value: setting }, createElement(RuledStream, { items })));
};
const runs = (html: string) => html.match(/data-testid="chat-ruled"/g)?.length ?? 0;

describe('the ruled looks, Thread and Hover', () => {
  const items = [asked, thought, ran('r1', edit, failing), said('a1', 'Fixed.'), ran('r2', call('g', 'Read', { file_path: '/a.ts' }))];

  test('hang each stretch of work between the words off one rule, its thought and calls a line each', () => {
    const html = render(items);
    expect(runs(html)).toBe(2);
    expect(html.match(/data-testid="chat-tool"/g)).toHaveLength(3);
    expect(html).toContain('Thought for 1s');
    expect(html.indexOf('Thought for 1s')).toBeLessThan(html.indexOf('pnpm test'));
    expect(html.indexOf('pnpm test')).toBeLessThan(html.indexOf('Fixed.'));
  });

  test('give every line its whole command or path, its result, its time and an edit its counts', () => {
    const html = render(items);
    expect(html).toContain(`title="${longPath}"`);
    expect(html).toContain(`<span class="chat-call-whole">${longPath}</span>`);
    expect(html).toContain('pnpm test');
    expect(html).toContain('<span class="chat-call-time">4.0s</span>');
    expect(html).toMatch(/data-count="added"[^>]*>\+3/);
    expect(html).toMatch(/data-count="removed"[^>]*> −2/);
  });

  test('only a ruled look carries the whole of a shortened path beside its line', () => {
    expect(render(items, { style: 'column' })).not.toContain('chat-call-whole');
    expect(render([asked, ran('r1', call('g', 'Read', { file_path: 'src/a.ts' }))])).not.toContain('chat-call-whole');
  });

  test('mark a failed call, so the rule beside it shows where', () => {
    const html = render(items);
    expect(html.match(/data-status="failed"/g)).toHaveLength(1);
  });

  test('stand a run for every call in it for a search hit', () => {
    expect(render(items)).toContain(`data-at="${at(0)} ${at(0)}"`);
  });

  test('leave the call the live state draws to it, and a run of only that call out', () => {
    const going = call('s', 'Bash', { command: 'sleep 5' }, { result: undefined });
    const html = render([asked, ran('r1', going)], { atWork: true, liveCallId: 's' });
    expect(html).not.toContain('sleep 5');
    expect(runs(html)).toBe(0);
  });

  test('say a call with no result is running while the agent works', () => {
    const going = call('s', 'Bash', { command: 'sleep 5' }, { result: undefined });
    expect(render([asked, ran('r1', going)], { atWork: true })).toContain('data-status="running"');
  });

  test('open a line to what went in and came out', () => {
    expect(render(items, { toggled: new Map([['f', true]]), onToggle: () => {} })).toContain('Exit code 1');
  });
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { ChatItem, ToolCall } from './chat';
import { ChatSettingContext, type ChatSetting } from './chat-parts';
import { ChatTurns } from './ChatTurns';

const at = (seconds: number) => new Date(Date.UTC(2026, 9, 10, 10, 0, seconds)).toISOString();
const call = (id: string, command: string, over: Partial<ToolCall> = {}): ToolCall => ({ kind: 'call', id, name: 'Bash', input: { command }, at: at(0), result: { output: `out of ${id}`, isError: false, at: at(4) }, ...over }) as ToolCall;
const failed = { result: { output: 'Exit code 1', isError: true, at: at(5) } } as Partial<ToolCall>;

const asked: ChatItem = { kind: 'user', key: 'u1', text: 'What is open?' };
const ran = (key: string, ...rows: ToolCall[]): ChatItem => ({ kind: 'tools', key, rows });
const said = (key: string, text: string): ChatItem => ({ kind: 'assistant', key, text });

const render = (items: ChatItem[], over: Partial<ChatSetting> = {}) => {
  const setting: ChatSetting = { style: 'folded', harness: 'claude', sessionId: 's', onOpenLink: () => {}, atWork: false, onToggle: () => {}, ...over };
  return renderToStaticMarkup(createElement(ChatSettingContext.Provider, { value: setting }, createElement(ChatTurns, { items })));
};
/** Where each of `parts` is in `html`, in order. */
const inOrder = (html: string, ...parts: string[]) => {
  const found = parts.map((part) => html.indexOf(part));
  expect(found, parts.join(' < ')).not.toContain(-1);
  expect(found).toEqual(found.toSorted((a, b) => a - b));
};

describe("a turn's work folded to one summary over the reply", () => {
  const items = [asked, { kind: 'thinking', key: 'k1', text: 'Hm', ms: 1000 } as ChatItem, ran('r1', call('a', 'git status')), said('a1', 'Looking.'), ran('r2', call('b', 'git log', failed)), said('a2', 'Two are open.')];

  test('is one closed line between your message and the answer, naming its steps, failure and time', () => {
    const html = render(items);
    inOrder(html, 'What is open?', '3 steps', '1 failed', '10s', 'Looking.', 'Two are open.');
    expect(html).not.toContain('git status');
  });

  test('never names you over your own message', () => {
    const long: ChatItem = { kind: 'user', key: 'u1', text: 'Two things:\n- the release\n- the notes' };
    expect(render([long, said('a1', 'Both are done.')])).not.toContain('chat-who');
  });

  test('stands for every call in it for a search hit', () => {
    expect(render(items)).toContain(`data-at="${at(0)} ${at(0)}"`);
  });

  test('opens to the work in turn', () => {
    inOrder(render(items, { toggled: new Map([['work u1', true]]) }), '3 steps', 'Thought for 1s', 'git status', 'git log');
  });

  test('says what is running while the agent is at it, and nothing for a turn with no work', () => {
    const going = { kind: 'tools', key: 'r3', rows: [call('c', 'sleep 5', { result: undefined })] } as ChatItem;
    const html = render([asked, ran('r1', call('a', 'git status')), said('a1', 'Looking.'), going], { atWork: true });
    expect(html).toContain('2 steps');
    expect(html).toContain('1 running');
    expect(render([asked, said('a1', 'None.')])).not.toContain('chat-work');
  });
});

describe('work folded at the top of the turn', () => {
  const items = [asked, { kind: 'thinking', key: 'k1', text: 'Hm', ms: 1000 } as ChatItem, ran('r1', call('a', 'git status')), said('a1', 'Looking.'), ran('r2', call('b', 'git log', failed)), said('a2', 'Two are open.')];
  const plan = call('p', '', { name: 'ExitPlanMode', input: { plan: 'Fix the gate first.' } });

  test('is one summary over the answer, closed, that counts its steps and names its failure', () => {
    const html = render(items);
    inOrder(html, 'What is open?', 'aria-expanded="false"', '3 steps', '2 runs', '1 failed', 'Looking.', 'Two are open.');
    expect(html).not.toContain('git status');
  });

  test('opens to its steps in turn', () => {
    inOrder(render(items, { toggled: new Map([['work u1', true]]) }), 'aria-expanded="true"', 'chat-folded-steps', 'Thought for 1s', 'git status', 'git log', 'Looking.');
  });

  test('keeps a plan in full under it, out of its steps', () => {
    const html = render([asked, ran('r1', call('a', 'git status'), plan), said('a1', 'Here is the plan.')], { toggled: new Map([['work u1', true]]) });
    inOrder(html, '1 step', 'git status', 'Fix the gate first.', 'Here is the plan.');
    expect(html.split('chat-folded-steps')[1]!.split('</ol>')[0]).not.toContain('Fix the gate first.');
  });

  test('a turn of nothing but a plan has no summary, only the plan', () => {
    const html = render([asked, ran('r1', plan)]);
    expect(html).not.toContain('chat-folded');
    expect(html).toContain('Fix the gate first.');
  });

  test('leaves the live call to the live state, and counts only the newest calls as running', () => {
    const stopped = call('s', 'sleep 1', { result: undefined });
    const live = call('l', 'sleep 9', { result: undefined });
    const html = render([asked, ran('r1', stopped), { kind: 'thinking', key: 'k1', text: 'Hm' } as ChatItem, ran('r2', call('c', 'ls', { result: undefined }), live)], { atWork: true, liveCallId: 'l', toggled: new Map([['work u1', true]]) });
    expect(html).toContain('1 stopped');
    expect(html).toContain('1 running');
    expect(html).not.toContain('sleep 9');
  });
});

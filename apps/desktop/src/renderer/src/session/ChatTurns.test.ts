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

const render = (work: 'margin' | 'foot', items: ChatItem[], over: Partial<ChatSetting> = {}) => {
  const setting: ChatSetting = { style: work === 'margin' ? 'notes' : 'document', harness: 'claude', sessionId: 's', onOpenLink: () => {}, atWork: false, onToggle: () => {}, ...over };
  return renderToStaticMarkup(createElement(ChatSettingContext.Provider, { value: setting }, createElement(ChatTurns, { items, work })));
};
/** Where each of `parts` is in `html`, in order. */
const inOrder = (html: string, ...parts: string[]) => {
  const found = parts.map((part) => html.indexOf(part));
  expect(found, parts.join(' < ')).not.toContain(-1);
  expect(found).toEqual(found.toSorted((a, b) => a - b));
};

describe('work in a margin', () => {
  const items = [asked, ran('r1', call('a', 'git status'), call('b', 'git log')), said('a1', 'Two are open.')];

  test('each reply is after its work, and the turn names who speaks', () => {
    inOrder(render('margin', items, { lanes: true }), 'You', 'What is open?', 'chat-aside', 'Ran 2 commands', 'chat-main', 'Claude', 'Two are open.');
  });

  test('in one column the name is over the work too, and said once', () => {
    const html = render('margin', items);
    inOrder(html, 'What is open?', 'Claude', 'chat-aside', 'Ran 2 commands', 'chat-main', 'Two are open.');
    expect(html.match(/Claude/g)).toHaveLength(1);
  });

  test('a call the margin cuts short has the whole of it as a tooltip', () => {
    expect(render('margin', items, { toggled: new Map([['run a', true]]), lanes: true })).toContain('title="git status"');
  });

  test('a call opened with room for the margin shows over the reply, headed by its name', () => {
    const open = { toggled: new Map([['a', true]]) };
    const html = render('margin', items, { ...open, lanes: true });
    inOrder(html, 'chat-main', 'data-opened="a"', 'class="chat-call-body"', 'aria-label="Input"', 'Two are open.');
    expect(html.match(/aria-label="Input"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Close Bash"');
    expect(html).not.toContain('data-opened="b"');
  });

  test('says its command once, and keeps in its heading a file that what it opens to does not name', () => {
    const text = (html: string) => html.replace(/ [\w-]+="[^"]*"/g, '').replace(/<[^>]+>/g, '');
    const opened = (rows: ToolCall[]) => text(render('margin', [asked, ran('r1', ...rows)], { toggled: new Map([['a', true]]), lanes: true }).split('chat-main')[1]!);
    expect(opened([call('a', 'git status')]).match(/git status/g)).toHaveLength(1);
    const edit = { name: 'Edit', input: { file_path: 'src/a.ts', old_string: 'one', new_string: 'two' } };
    expect(opened([call('a', '', edit)])).toContain('a.ts');
  });

  test('a call with no result is running only while the agent works', () => {
    const open = { toggled: new Map([['a', true]]), lanes: true };
    const status = (atWork: boolean) => /data-status="(\w+)" data-opened="a"/.exec(render('margin', [asked, ran('r1', call('a', 'git status', { result: undefined }))], { ...open, atWork }))?.[1];
    expect(status(true)).toBe('running');
    expect(status(false)).toBe('stopped');
  });

  test('and in its own line without', () => {
    const html = render('margin', items, { toggled: new Map([['a', true]]) });
    expect(html).not.toContain('data-opened');
    inOrder(html, 'aria-label="Input"', 'chat-main');
  });

  test('closing the run closes what was opened in it', () => {
    const toggled = new Map([['a', true], ['run a', false]]);
    expect(render('margin', items, { toggled, lanes: true })).not.toContain('data-opened');
  });
});

describe('work at the foot of the turn', () => {
  test('a long message of yours is named as yours, and one that heads its answer is not', () => {
    const long: ChatItem = { kind: 'user', key: 'u1', text: 'Two things:\n- the release\n- the notes' };
    expect(render('foot', [long, said('a1', 'Both are done.')])).toContain('<p class="chat-who">You</p>');
    expect(render('foot', [asked, said('a1', 'Two.')])).not.toContain('chat-who');
  });

  const items = [asked, { kind: 'thinking', key: 'k1', text: 'Hm', ms: 1000 } as ChatItem, ran('r1', call('a', 'git status')), said('a1', 'Looking.'), ran('r2', call('b', 'git log', failed)), said('a2', 'Two are open.')];

  test('is one line under the whole answer, closed, that names its failure and its time', () => {
    const html = render('foot', items);
    inOrder(html, 'What is open?', 'Looking.', 'Two are open.', 'How it got there: 3 steps', '1 failed', '10s');
    expect(html).not.toContain('git status');
  });

  test('stands for every call in it for a search hit', () => {
    expect(render('foot', items)).toContain(`data-at="${at(0)} ${at(0)}"`);
  });

  test('opens to the work in turn', () => {
    inOrder(render('foot', items, { toggled: new Map([['work u1', true]]) }), '3 steps', 'Thought for 1s', 'git status', 'git log');
  });

  test('says how far it is while the agent is at it, and nothing for a turn with no work', () => {
    const going = { kind: 'tools', key: 'r3', rows: [call('c', 'sleep 5', { result: undefined })] } as ChatItem;
    const html = render('foot', [asked, ran('r1', call('a', 'git status')), said('a1', 'Looking.'), going], { atWork: true });
    expect(html).toContain('So far: 2 steps');
    expect(html).toContain('1 running');
    expect(render('foot', [asked, said('a1', 'None.')])).not.toContain('chat-work');
  });
});

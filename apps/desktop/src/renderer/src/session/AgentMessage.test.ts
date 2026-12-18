import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { MessageSender } from '@agent-board/daemon/protocol';
import { AgentMessage, HiddenAgents } from './AgentMessage';
import { CLAMP_LINES } from './agent-message';
import { ChatSettingContext, type ChatSetting } from './chat-parts';
import { ChatStream } from './ChatStream';
import { chatItems } from './chat';
import { CHAT_STYLES } from './chat-style';

const captain: MessageSender = { ref: 'agent:944e1234', name: 'Captain', kind: 'send' };
const TRAILER = "\n\n[agent-board] From Captain (agent:944e1234), who you may answer with `agent-board send agent:944e1234 -- '…'`.";
const LONG = 'Review is back on PR 381. Two things to fix before merge: the draft-clear path skips the unsent check, and the e2e waits on a fixed timeout. Everything else looks good. Please rebase on main first, then push and tell me when the gate is green. '.repeat(2).trim();

const setting = (over: Partial<ChatSetting> = {}): ChatSetting => ({ style: 'column', harness: 'claude', sessionId: 's', onOpenLink: () => {}, atWork: false, ...over });
const render = (node: ReturnType<typeof createElement>, over: Partial<ChatSetting> = {}) =>
  renderToStaticMarkup(createElement(ChatSettingContext.Provider, { value: setting(over) }, node));

describe("an agent's message in the chat", () => {
  test('is its own bubble with "From …" and the kind, never the user\'s block', () => {
    const html = render(createElement(AgentMessage, { text: 'Fix the login test', from: captain }));
    expect(html).toContain('data-testid="chat-agent-message"');
    expect(html).toContain('From Captain');
    expect(html).toContain('Message');
    expect(html).not.toContain('chat-user');
  });

  test("names a hand-off's payload and a reply as what they are", () => {
    expect(render(createElement(AgentMessage, { text: 'x', from: { ref: 'agent:1', name: 'impl', kind: 'hand-off', payload: 'plan.md' } }))).toContain('Hand-off · plan.md');
    expect(render(createElement(AgentMessage, { text: 'x', from: { ...captain, kind: 'reply' } }))).toContain('Reply');
  });

  test('keeps the trailer under its badge, out of the text', () => {
    const html = render(createElement(AgentMessage, { text: `Fix the login test${TRAILER}`, from: captain }));
    expect(html).toContain('data-testid="chat-agent-info"');
    expect(html).not.toContain('who you may answer with');
    expect(html).toContain('Fix the login test');
  });

  test('has no badge when the board added nothing', () => {
    expect(render(createElement(AgentMessage, { text: 'Fix it', from: captain }))).not.toContain('chat-agent-info');
  });

  test('folds past six lines, with Show all; six or fewer does not', () => {
    const lines = (count: number) => Array.from({ length: count }, (_, line) => `line ${line}`).join('\n');
    expect(render(createElement(AgentMessage, { text: lines(CLAMP_LINES), from: captain }))).not.toContain('Show all');
    expect(render(createElement(AgentMessage, { text: lines(CLAMP_LINES + 1), from: captain }))).toContain('Show all');
    expect(render(createElement(AgentMessage, { text: LONG, from: captain }))).toContain('Show all');
  });

  test("draws the Captain in its tricorn only where the chat dresses it, and a Codex agent as a block", () => {
    const look = (master: boolean, harness: 'claude' | 'codex') => () => ({ harness, master });
    const hat = render(createElement(AgentMessage, { text: 'x', from: captain }), { senderLook: look(true, 'claude'), captainHat: true });
    expect(hat).toContain('data-testid="captain"');
    expect(hat).toContain('data-sender="captain"');
    const plain = render(createElement(AgentMessage, { text: 'x', from: captain }), { senderLook: look(true, 'claude'), captainHat: false });
    expect(plain).not.toContain('data-testid="captain"');
    expect(plain).toContain('data-testid="sender-figure"');
    expect(plain).toContain('data-body="bean"');
    const codex = render(createElement(AgentMessage, { text: 'x', from: { ...captain, name: 'rev' } }), { senderLook: look(false, 'codex') });
    expect(codex).toContain('data-body="block"');
    expect(codex).toContain('data-sender="codex"');
  });
});

describe('a message no agent sent, in the chat', () => {
  const clock: MessageSender = { ref: 'item:c0ffee12', name: 'Master check-in', kind: 'clock' };
  const board: MessageSender = { ref: 'board', name: 'agent-board', kind: 'board' };

  test("is a clock's run under its icon and name, in the board's grey, never the user's block", () => {
    const html = render(createElement(AgentMessage, { text: 'Check the crew', from: clock }), { senderLook: () => ({ harness: 'claude', master: true }) });
    expect(html).toContain('Clock · Master check-in');
    expect(html).toContain('Scheduled run');
    expect(html).toContain('data-sender="board"');
    expect(html).toContain('data-testid="sender-badge"');
    expect(html).not.toContain('data-testid="sender-figure"');
    expect(html).not.toContain('chat-user');
  });

  test("is the board's own notice, under its name", () => {
    const html = render(createElement(AgentMessage, { text: 'Step 2 is done', from: board }));
    expect(html).toContain('<b>agent-board</b>');
    expect(html).toContain('Notice');
    expect(html).toContain('data-sender="board"');
  });

  for (const style of CHAT_STYLES) {
    test(`as ${style}: a clock's run and a notice are each a bubble apart from the user's`, () => {
      const items = chatItems([
        { kind: 'user', text: 'Mine' },
        { kind: 'user', text: 'Check the crew', from: clock },
        { kind: 'user', text: 'Step 2 is done', from: board },
      ]);
      const html = render(createElement(ChatStream, { items }), { style });
      expect(html.match(/data-testid="chat-agent-message"/g)).toHaveLength(2);
      expect(html.match(/data-testid="chat-user"/g)).toHaveLength(1);
    });
  }
});

describe('every look draws the same bubble', () => {
  const items = chatItems([
    { kind: 'user', text: 'Mine' },
    { kind: 'user', text: `Theirs${TRAILER}`, from: captain },
  ]);
  for (const style of CHAT_STYLES) {
    test(`as ${style}: one agent bubble beside the user's own block`, () => {
      const html = render(createElement(ChatStream, { items }), { style });
      expect(html.match(/data-testid="chat-agent-message"/g)).toHaveLength(1);
      expect(html.match(/data-testid="chat-user"/g)).toHaveLength(1);
    });
  }

  test('a hidden run is one line that can show them again', () => {
    expect(render(createElement(HiddenAgents, { count: 3 }))).toContain('3 agent messages hidden');
    expect(render(createElement(HiddenAgents, { count: 1 }))).toContain('1 agent message hidden');
    expect(render(createElement(HiddenAgents, { count: 2, notAgents: true }))).toContain('2 messages hidden');
  });
});

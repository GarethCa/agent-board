import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { PressMessage, ReviewPage } from '@agent-board/daemon/protocol';
import { ChatSettingContext, type ChatSetting } from './chat-parts';
import { chatItems } from './chat';
import { CHAT_STYLES } from './chat-style';
import { ChatStream } from './ChatStream';
import { pressedOn } from './PressMessage';

const press: PressMessage = { id: '3fa9c2d1', pr: 'northwind/checkout#2184', buttonId: 'ask-maya', findingId: 'f1', label: 'Ask Maya' };
const TEXT =
  '[agent-board] The user pressed "Ask Maya" on finding f1 of your review of northwind/checkout#2184 (button ask-maya, press:3fa9c2d1).\n' +
  'Do what the button asks, then answer with review_reply press:3fa9c2d1.';

const page: ReviewPage = {
  sessionId: 's',
  pr: 'northwind/checkout#2184',
  verdict: 'changes',
  round: 1,
  tabs: [
    {
      name: 'Findings',
      icon: 'bug',
      blocks: [
        {
          kind: 'findings',
          title: null,
          icon: null,
          items: [{ id: 'f1', severity: 'blocker', title: 'Retry can bill twice', file: 'src/pay.ts', line: 12, why: 'No key.', code: null, buttons: [] }],
        },
      ],
    },
  ],
  buttons: [],
  writtenAt: '2026-12-01T10:00:00.000Z',
  commit: null,
  presses: [],
};

const setting = (over: Partial<ChatSetting> = {}): ChatSetting => ({ style: 'column', harness: 'claude', sessionId: 's', onOpenLink: () => {}, atWork: false, ...over });
const render = (over: Partial<ChatSetting> = {}) =>
  renderToStaticMarkup(createElement(ChatSettingContext.Provider, { value: setting(over) }, createElement(ChatStream, { items: chatItems([{ kind: 'user', text: TEXT, press }]) })));

describe('what a press was on', () => {
  test("is the finding's title from the agent's review page, quoted", () => {
    expect(pressedOn(press, [page])).toBe('“Retry can bill twice”');
  });

  test("is the finding's id while the page is unread or no longer has it, and the pull request for a tab foot button", () => {
    expect(pressedOn(press, undefined)).toBe('finding f1');
    expect(pressedOn({ ...press, findingId: 'f9' }, [page])).toBe('finding f9');
    expect(pressedOn({ ...press, pr: 'northwind/web#7' }, [page])).toBe('finding f1');
    expect(pressedOn({ ...press, findingId: null, label: 'Approve' }, [page])).toBe('northwind/checkout#2184');
  });
});

describe('a message the user sent from a paired device, in the chat', () => {
  for (const style of CHAT_STYLES) {
    test(`as ${style}: is the user's own bubble, saying which device`, () => {
      const items = chatItems([{ kind: 'user', text: 'Fix the login test', device: 'Work phone' }]);
      const html = renderToStaticMarkup(createElement(ChatSettingContext.Provider, { value: setting({ style }) }, createElement(ChatStream, { items })));
      expect(html.match(/data-testid="chat-user"/g)).toHaveLength(1);
      expect(html).toContain('You, from Work phone');
      expect(html).toContain('Fix the login test');
      expect(html).not.toContain('chat-agent-message');
    });
  }
});

describe('a press in the chat', () => {
  test('is carried on the user’s chat item', () => {
    expect(chatItems([{ kind: 'user', text: TEXT, press }])).toEqual([{ kind: 'user', key: 'user-0', text: TEXT, press }]);
  });

  for (const style of CHAT_STYLES) {
    test(`as ${style}: is the user's own bubble saying what they pressed, never the message's words or a board notice`, () => {
      const html = render({ style, reviewPages: [page] });
      expect(html.match(/data-testid="chat-user"/g)).toHaveLength(1);
      expect(html).toContain('You · from its review');
      expect(html).toContain('Pressed <strong>Ask Maya</strong> on “Retry can bill twice”');
      expect(html).not.toContain('review_reply');
      expect(html).not.toContain('chat-agent-message');
    });
  }
});

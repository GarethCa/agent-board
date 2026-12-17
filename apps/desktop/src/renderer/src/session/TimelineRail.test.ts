import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import type { ChatItem } from './chat';
import type { LiveState } from './chat-live';
import { ChatSettingContext, type ChatSetting } from './chat-parts';
import { CHAT_STYLES } from './chat-style';
import { TimelineLive, TimelineRail } from './TimelineRail';
import { galleryAgent } from '../board/TileGallery';

const AT = '2026-10-10T10:00:00.000Z';
const render = (node: ReturnType<typeof createElement>, over: Partial<ChatSetting> = {}) => {
  const setting: ChatSetting = { style: 'column', rail: true, harness: 'claude', sessionId: 's', onOpenLink: () => {}, atWork: false, ...over };
  return renderToStaticMarkup(createElement(ChatSettingContext.Provider, { value: setting }, node));
};

describe('the Timeline', () => {
  const long = 'Two things:\n- the release\n- the notes';
  const items: ChatItem[] = [
    { kind: 'user', key: 'u1', text: 'What is open?' },
    { kind: 'user', key: 'u2', text: long },
  ];

  test.each(CHAT_STYLES)('puts no name over a message of yours with %s picked for the chat', (style) => {
    const html = render(createElement(TimelineRail, { items, after: [] }), { style });
    expect(html).toContain('What is open?');
    expect(html).not.toContain('chat-who');
  });

  const agent = galleryAgent('needs-permission');
  const asking = {
    kind: 'permission',
    prompt: { id: 'p', toolName: 'Bash', toolInput: { command: 'npm publish' }, subagent: null, requestedAt: AT, heldUntil: '2126-10-11T10:00:00.000Z', asksInTerminal: false, sessionGrant: null, dialog: null, plan: null, questions: null },
  } as unknown as LiveState;
  const live = (asksBelow: boolean) => render(createElement(TimelineLive, { agent, live: asking, asksBelow, onShowTerminal: () => {} }));

  test('a prompt answered under it is one line, with no second set of answers', () => {
    const html = live(true);
    expect(html).toContain('data-live="permission"');
    expect(html).toContain('<b>Waiting for you</b> to answer below');
    expect(html).not.toContain('npm publish');
    expect(html).not.toContain('<button');
  });

  test('a prompt answered nowhere else keeps its answers', () => {
    const html = live(false);
    expect(html).toContain('npm publish');
    for (const text of ['Deny', 'Allow']) expect(html).toContain(text);
  });
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TooltipProvider } from '../ui';
import { holdAgentMessages } from './chat-filter';
import { ChatControls, type ChatControlsProps } from './ChatControls';
import { ChatViewMenu } from './ChatViewButton';
import { CHAT_STYLES } from './chat-style';
import type { WidthPlace } from './chat-width';

const render = (props: Partial<ChatControlsProps> = {}) =>
  renderToStaticMarkup(createElement(TooltipProvider, null, createElement(ChatControls, { sessionId: 'a', widthPlace: 'fullScreen', runs: 'auto', runsShow: 'always', onRuns: () => {}, ...props })));

describe('ChatControls', () => {
  it('has one button for every call, which closes them once it has opened them', () => {
    expect(render()).toContain('aria-label="Expand all"');
    expect(render()).not.toContain('Collapse all');
    expect(render({ runs: 'expanded' })).toContain('aria-label="Collapse all"');
    expect(render({ runs: 'expanded' })).not.toContain('Expand all');
    expect(render({ runs: 'collapsed' })).toContain('aria-label="Expand all"');
  });

  it('names its View button in words, and in the Captain’s panel as an icon', () => {
    expect(render()).toMatch(/View<\/button>|>View</);
    expect(render({ captain: true })).toContain('aria-label="View"');
  });

  it('marks Expand all to always show, or to wait for hover, as the setting says', () => {
    expect(render()).toContain('<span class="chat-runs-actions" data-shows="always">');
    expect(render({ runsShow: 'hover' })).toContain('<span class="chat-runs-actions" data-shows="hover">');
  });
});

const menu = (captain = false, rail = false, widthPlace: WidthPlace = 'fullScreen') => renderToStaticMarkup(createElement(ChatViewMenu, { sessionId: 'a', widthPlace, captain, rail }));

describe('the View menu', () => {
  it('offers every look, the one in use picked, and the chat’s colours', () => {
    const html = menu();
    expect(html.match(/type="radio"/g)).toHaveLength(CHAT_STYLES.length);
    expect(html).toMatch(/checked=""[^>]*\/><svg.*?<\/svg><svg[^>]*chat-view-look-mark.*?<\/svg>Column/);
    expect(html.match(/chat-view-look-mark/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Chat colours"');
  });

  it('has one width slider, named for where its chat is', () => {
    expect(menu(false, false, 'board')).toContain('Width on the board');
    expect(menu(false, false, 'board')).not.toContain('Width in full screen');
    expect(menu()).toContain('Width in full screen');
    expect(menu()).not.toContain('Width on the board');
  });

  it('has colours but no looks over the Timeline rail, which is drawn one way', () => {
    const html = menu(false, true);
    expect(html).not.toContain('type="radio"');
    expect(html).toContain('aria-label="Chat colours"');
  });

  it('has no colours in the Captain’s panel, and says why', () => {
    const html = menu(true);
    expect(html).not.toContain('Chat colours');
    expect(html).toContain('Colours follow the app here.');
  });

  it('offers to leave out other agents’ messages only once there are any', () => {
    expect(menu()).not.toContain('role="switch"');
    const drop = holdAgentMessages('a');
    expect(menu()).toContain('role="switch"');
    drop();
    expect(menu()).not.toContain('role="switch"');
  });
});

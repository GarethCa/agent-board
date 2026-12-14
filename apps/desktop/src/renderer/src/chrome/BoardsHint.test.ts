import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BoardsHint } from './BoardsHint';

const none = () => undefined;

describe('the one-time hint that there can be more than one board', () => {
  it('says so, offers Rename this one and Show me, and is announced', () => {
    const html = renderToStaticMarkup(createElement(BoardsHint, { onRename: none, onShowMe: none, onDismiss: none }));
    expect(html).toContain('role="status"');
    expect(html).toContain('New: you can have more than one board.');
    expect(html).toContain('Rename this one');
    expect(html).toContain('Show me');
  });
});

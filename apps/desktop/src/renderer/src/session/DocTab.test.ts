import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Agent } from '@agent-board/daemon/protocol';
import { DocTab } from './DocTab';

describe('DocTab', () => {
  it("is drawn in the app's theme, not the dark window's", () => {
    const agent = { sessionId: 's1', name: 'Fern' } as Agent;
    const out = renderToStaticMarkup(createElement(DocTab, { doc: { kind: 'doc', sessionId: 's1', path: '/repo/notes.md' }, agent, visible: true, onFocus: () => {}, onPaneKey: () => false }));
    expect(out).toMatch(/^<div[^>]*data-page-theme="match"[^>]*data-testid="doc-view"/);
  });
});

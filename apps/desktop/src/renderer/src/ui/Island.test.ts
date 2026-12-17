import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
// The tooltip opens on hover and focus, in the client only: drawn here beside what it is for.
vi.mock('./Tooltip', () => ({
  Tooltip: ({ content, children }: { content: ReactNode; children: ReactNode }) => createElement('div', {}, children, createElement('div', { role: 'tooltip' }, content)),
}));

import { ToolButton } from './Island';

const drawn = (props: { hint?: string; shortcut?: string }) => {
  const html = renderToStaticMarkup(createElement(ToolButton, { label: 'Select', icon: null, ...props }));
  const [, button = '', tip = ''] = /^<div>(<button.*<\/button>)<div role="tooltip">(.*)<\/div><\/div>$/.exec(html) ?? [];
  return { button, tip };
};

describe('a tool’s key', () => {
  it('is in its tooltip after its name, not on the button', () => {
    const { button, tip } = drawn({ shortcut: 'V' });
    expect(tip).toMatch(/^Select<kbd[^>]*>V<\/kbd>$/);
    expect(button).not.toMatch(/>V</);
  });

  it('still reaches a screen reader on the button', () => {
    expect(drawn({ shortcut: 'V' }).button).toContain('aria-keyshortcuts="V"');
  });

  it('comes with the tool’s name where the tooltip also says how to use it', () => {
    const { tip } = drawn({ shortcut: 'V', hint: 'Select and move' });
    expect(tip).toMatch(/Select<kbd[^>]*>V<\/kbd>.*Select and move/);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { keyText } from '../keys/registry';
import { CloseButton, PopOutButton } from './Button';

// A real tooltip mounts only on hover; this one draws its content beside the button, so a test can read it.
vi.mock('./Tooltip', () => ({
  Tooltip: ({ content, children }: { content: ReactNode; children: ReactNode }) => createElement('span', null, createElement('span', { 'data-tooltip': '' }, content), children),
}));

/** The tooltip's text as markup, or undefined when there is none. */
const tooltipOf = (out: string) => /<span data-tooltip="">(.*?)<\/span><button/.exec(out)?.[1];

const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);

describe('CloseButton', () => {
  it('is a small ✕ icon button called Close, its label its native tooltip', () => {
    const out = html(createElement(CloseButton));
    expect(out).toContain('ui-icon-button');
    expect(out).toContain('aria-label="Close"');
    expect(out).toContain('data-size="sm"');
    expect(out).toContain('title="Close"');
    expect(out).toContain('lucide-x');
  });

  it('takes a label of its own and a size', () => {
    const out = html(createElement(CloseButton, { 'aria-label': 'Close find', size: 'xs' }));
    expect(out).toContain('aria-label="Close find"');
    expect(out).toContain('data-size="xs"');
  });

  it('with no tooltip asked for, shows none but the native one', () => {
    expect(tooltipOf(html(createElement(CloseButton)))).toBeUndefined();
  });

  it('closed by Esc too, it trades the native tooltip for its label and the Esc key cap', () => {
    const out = html(createElement(CloseButton, { esc: true }));
    expect(out).toContain('aria-label="Close"');
    expect(out).not.toContain('title=');
    expect(keyText('dialog.close')).toBe('esc');
    expect(tooltipOf(out)).toBe(`Close<kbd class="ui-kbd">${keyText('dialog.close')}</kbd>`);
  });

  it('names its own label in the Esc tooltip', () => {
    expect(tooltipOf(html(createElement(CloseButton, { esc: true, 'aria-label': 'Close find' })))).toBe('Close find<kbd class="ui-kbd">esc</kbd>');
  });

  it('takes a tooltip of its own in place of the native one', () => {
    const out = html(createElement(CloseButton, { 'aria-label': 'Close auth', tooltip: 'Close; the session keeps running' }));
    expect(out).toContain('aria-label="Close auth"');
    expect(out).not.toContain('title=');
    expect(tooltipOf(out)).toBe('Close; the session keeps running');
  });
});

describe('PopOutButton', () => {
  it('is an icon button called Pop out by default', () => {
    const out = html(createElement(PopOutButton));
    expect(out).toContain('ui-icon-button');
    expect(out).toContain('aria-label="Pop out"');
    expect(out).toContain('lucide-square-arrow-out-up-right');
    expect(tooltipOf(out)).toBe('Pop out to its own window');
  });

  it('takes a tooltip of its own', () => {
    expect(tooltipOf(html(createElement(PopOutButton, { tooltip: 'Pop out auth to its own window' })))).toBe('Pop out auth to its own window');
  });

  it('with children, is a ghost button that shows them as its label', () => {
    const out = html(createElement(PopOutButton, { 'aria-label': 'Pop out session window' }, 'Pop out'));
    expect(out).not.toContain('ui-icon-button');
    expect(out).toContain('data-variant="ghost"');
    expect(out).toContain('aria-label="Pop out session window"');
    expect(out).toContain('>Pop out</button>');
    expect(tooltipOf(out)).toBe('Pop out to its own window');
  });
});

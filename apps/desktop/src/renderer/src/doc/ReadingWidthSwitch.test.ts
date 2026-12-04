import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReadingWidthSwitch } from './ReadingWidthSwitch';

const render = (props: { fits?: boolean; off?: string }) => renderToStaticMarkup(createElement(ReadingWidthSwitch, props));
const disabledCount = (html: string) => (html.match(/<button[^>]*disabled/g) ?? []).length;

describe('the width control', () => {
  it('can be used while the pane is wider than the column', () => {
    const html = render({ fits: false });
    expect(html).toContain('aria-label="Text width"');
    expect(disabledCount(html)).toBe(0);
  });

  it('is disabled, not hidden, once the column fills the pane', () => {
    const html = render({ fits: true });
    expect(html).toContain('Column');
    expect(html).toContain('Full width');
    expect(disabledCount(html)).toBe(2);
  });

  it('is disabled while the text is not being read, whatever the pane', () => {
    expect(disabledCount(render({ fits: false, off: 'The text width is for reading: Read to change it' }))).toBe(2);
  });
});

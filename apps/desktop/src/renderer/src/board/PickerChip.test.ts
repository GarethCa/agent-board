import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { branchText } from './new-agent-text';
import { PickerChip } from './PickerChip';

describe('PickerChip', () => {
  it('keeps its whole text as its name and tooltip, whichever words its row has room for', () => {
    const html = renderToStaticMarkup(createElement(PickerChip, branchText('main', '')));
    expect(html).toContain('title="New branch from main"');
    expect(html).toContain('aria-label="New branch from main"');
    expect(html).toContain('<span class="new-agent-short-words">From main</span>');
  });

  it('is named by its text alone when it has no shorter one', () => {
    const html = renderToStaticMarkup(createElement(PickerChip, branchText('main', 'fix-login')));
    expect(html).not.toContain('aria-label');
    expect(html).toContain('<span class="agent-setup-text">main → fix-login</span>');
  });
});

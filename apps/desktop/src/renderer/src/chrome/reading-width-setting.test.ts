import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { restoreViewSettings } from '../board/view-settings';
import { ReadingWidthSetting } from './BoardViewSettings';
import { SETTINGS_CONTROLS } from './settings-ia';

/** The option the setting shows as picked. */
function picked(): string | undefined {
  const html = renderToStaticMarkup(createElement(ReadingWidthSetting));
  return /<button[^>]*aria-pressed="true"[^>]*>(.*?)<\/button>/.exec(html)?.[1]?.replace(/<[^>]*>/g, '');
}

describe('the document text width setting', () => {
  afterEach(() => restoreViewSettings({ readingWidth: 'column' }));

  it('picks Column by default', () => {
    expect(picked()).toBe('Column');
  });

  it('picks Full width once a document’s own control saved it', () => {
    restoreViewSettings({ readingWidth: 'full' });
    expect(picked()).toBe('Full width');
  });

  it('is found in Settings by the name it is drawn with', () => {
    const control = SETTINGS_CONTROLS.find((each) => each.id === 'readingWidth');
    expect(control?.home).toBe('board.tiles');
    expect(renderToStaticMarkup(createElement(ReadingWidthSetting))).toContain(`>${control?.label}</`);
  });
});

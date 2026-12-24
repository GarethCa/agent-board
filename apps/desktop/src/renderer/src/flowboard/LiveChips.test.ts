import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { followChoices, RestingItems } from './LiveChips';

const step = { x: 100, y: 50, width: 200, height: 90 };
const drawn = (title: string, more: string[]) =>
  renderToStaticMarkup(createElement(RestingItems, { items: { nodeId: 'sort', itemId: 'i', title, more: more.map((each) => ({ itemId: each, title: each })) }, step, color: 'red' }));

describe('the items a step works on', () => {
  it('show the first title and count the rest, with every title told to the keyboard and a screen reader', () => {
    const html = drawn('Slow login', ['Dark mode', 'Typo']);
    expect(html).toContain('>Slow login</span>');
    expect(html).toContain('>+2</span>');
    expect(html).toContain('aria-label="Being worked on: Slow login, Dark mode, Typo"');
    expect(html.match(/<button/g)).toHaveLength(1);
  });

  it('open a menu when there are several, and only then', () => {
    expect(drawn('Slow login', ['Typo'])).toContain('aria-haspopup="menu"');
    expect(drawn('Slow login', [])).not.toContain('aria-haspopup');
  });

  it('follow whichever is picked from the menu', () => {
    const picked: string[] = [];
    const choices = followChoices([{ itemId: 'a', title: 'Typo' }, { itemId: 'b', title: 'Typo' }], (id) => picked.push(id));
    expect(choices.map(({ id }) => id)).toEqual(['a', 'b']);
    choices[1]!.onSelect();
    expect(picked).toEqual(['b']);
  });

  it('count nothing when there is only one', () => {
    expect(drawn('Slow login', [])).not.toContain('+');
  });
});

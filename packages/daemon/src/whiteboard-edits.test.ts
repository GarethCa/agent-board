import { describe, expect, it } from 'vitest';
import { plainMarkdownLine } from './markdown-line.ts';
import { itemName } from './whiteboard-edits.ts';

const note = (text: string) => itemName({ kind: 'sticky', data: { text } });
const block = (source: string) => itemName({ kind: 'markdown', data: { source } });

describe('what a whiteboard item is called in the history', () => {
  it('names a note by the text it shows, without its Markdown', () => {
    expect(note('**Rules**\nBe kind')).toBe('Rules');
    expect(note('*To* _settle_')).toBe('To settle');
    expect(note('- **Pay** once')).toBe('Pay once');
    expect(note('2. Then ship')).toBe('Then ship');
    expect(note('## Open questions')).toBe('Open questions');
    expect(note('See [the plan](https://example.com/plan) first')).toBe('See the plan first');
    expect(note('Check `discount_codes`')).toBe('Check discount_codes');
  });

  it("keeps a code span's own marks, and the underscores inside a word", () => {
    expect(note('Edit `__init__.py` and `a ** b ** c`')).toBe('Edit __init__.py and a ** b ** c');
    expect(note('**Rename `_id_`**')).toBe('Rename _id_');
    expect(note('snake_case_name and 2 * 3 * 4')).toBe('snake_case_name and 2 * 3 * 4');
  });

  it('keeps the marks a note draws as written', () => {
    expect(note('> 5 orders')).toBe('> 5 orders');
    expect(note('~~Old~~')).toBe('~~Old~~');
    expect(note('a ` b')).toBe('a ` b');
    expect(note('- [x] done')).toBe('[x] done');
    expect(note('[a](http://example.com)')).toBe('[a](http://example.com)');
  });

  it('names one that is nothing but marks by what is written', () => {
    for (const marks of ['---', '*', '+', '#', '1.', '2026.', '```']) expect(note(marks)).toBe(marks);
    expect(block('\n---\n')).toBe('---');
    expect(block('2026.')).toBe('2026.');
  });

  it('passes over a line that shows no words', () => {
    expect(note('- \n**Rules**')).toBe('Rules');
    expect(block('#\n- \n**Rules**')).toBe('Rules');
    expect(block('```ts\nconst a = 1;\n```')).toBe('const a = 1;');
    expect(block('---\n\n# Plan')).toBe('Plan');
  });

  it('names a Markdown block the same way, a task by its words', () => {
    expect(block('# **Rules**')).toBe('Rules');
    expect(block('- [x] Ship it')).toBe('Ship it');
    expect(block('~~Old~~ [new](./new.md)')).toBe('Old new');
  });

  it('cuts the name short by the words shown, not by the marks', () => {
    expect(note(`**${'a'.repeat(40)}**`)).toBe('a'.repeat(40));
    expect(note(`**${'a'.repeat(41)}**`)).toBe(`${'a'.repeat(39)}…`);
  });

  it('reads only the start of a very long line, and takes no NUL for a code span', () => {
    expect(plainMarkdownLine('['.repeat(100_000))).toHaveLength(1_000);
    expect(plainMarkdownLine(`${'~'.repeat(100_000)}\``).length).toBeLessThanOrEqual(1_000);
    expect(plainMarkdownLine('`code` \u00000\u0000')).toBe('code 0');
  });

  it('looks for a name only so far into a long source', () => {
    expect(block(`${'\n'.repeat(20_000)}# Late`)).toBe('');
    expect(block(`${'\n'.repeat(19_000)}# Soon`)).toBe('Soon');
  });

  it('leaves what is drawn as it is written', () => {
    expect(itemName({ kind: 'shape', data: { text: '**kwargs**' } })).toBe('**kwargs**');
    expect(itemName({ kind: 'text', data: { text: '- 1 -' } })).toBe('- 1 -');
    expect(itemName({ kind: 'section', data: { title: '# of orders' } })).toBe('# of orders');
    expect(itemName({ kind: 'code', data: { path: 'src/__init__.py' } })).toBe('src/__init__.py');
  });
});

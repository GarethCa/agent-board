// The editor as the sheet mounts it: what its fields, its keys and its losing the focus come to. There is no DOM here, so
// it is drawn once and its handlers are read from what it drew.
import { Children, createElement, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WhiteboardBlockData, WhiteboardItem } from '@agent-board/daemon/protocol';
import { ItemActionsContext, type ItemActions } from '../board/items/items';

const updateNodeData = vi.hoisted(() => vi.fn());
vi.mock('@xyflow/react', async (original) => ({ ...(await original<object>()), useReactFlow: () => ({ updateNodeData }) }));
class Input {}
vi.stubGlobal('HTMLInputElement', Input);

const { CardEditor } = await import('./CardEditor');
type CardTypingEnds = import('./CardEditor').CardTypingEnds;

let hasFocus = true;
beforeEach(() => {
  hasFocus = true;
  updateNodeData.mockClear();
  vi.useFakeTimers();
  vi.stubGlobal('document', { hasFocus: () => hasFocus });
});
afterEach(() => vi.useRealTimers());

type Props = Record<string, unknown> & { children?: ReactNode };
const within = (node: ReactNode): ReactElement<Props>[] =>
  Children.toArray(node).flatMap((each) => (isValidElement<Props>(each) ? [each, ...within(each.props.children)] : []));

/** A card mounted to be typed in, with all it asks of the sheet, in order. */
function mount(kind: 'code' | 'markdown' | 'mermaid', data: WhiteboardBlockData) {
  const asked: unknown[] = [];
  updateNodeData.mockImplementation((_id: string, change: unknown) => asked.push(change));
  const actions = { update: ({ data: edit }) => asked.push(edit), remove: (_id, how) => asked.push(how) } as Partial<ItemActions> as ItemActions;
  const item = { id: 'c', kind, data } as unknown as WhiteboardItem;
  let drawn: ReactElement<Props>[] = [];
  let typing: CardTypingEnds | undefined;
  const header = (ends: CardTypingEnds) => void (typing = ends);
  const Mounted = (props: ComponentProps<typeof CardEditor>) => {
    const editor = CardEditor(props);
    drawn = within(editor);
    return editor;
  };
  const html = renderToStaticMarkup(createElement(ItemActionsContext.Provider, { value: actions }, createElement(Mounted, { nodeId: 'item:c', item, author: undefined, header })));
  const call = (props: Props, handler: string, event: object) => (props[handler] as (event: object) => void)(event);
  const root = drawn[0]!.props;
  return {
    html,
    asked,
    /** What the header of a Mermaid block's Diagram button does. */
    end: () => typing!.end(),
    type: (label: string, value: string) => call(drawn.find((each) => each.props['aria-label'] === label)!.props, 'onChange', { target: { value } }),
    /** The focus goes: to another of its fields with `inside`. */
    blur: (inside = false) => call(root, 'onBlur', { currentTarget: { contains: () => inside }, relatedTarget: null }),
    /** Presses `key` in its source, or in one of the header's fields; true when that ends the typing. */
    press: (key: string, { field = false, composing = false } = {}) => {
      const target = Object.assign(field ? new Input() : {}, { blur: vi.fn() });
      call(root, 'onKeyDown', { key, target, nativeEvent: { isComposing: composing }, preventDefault: () => {} });
      return target.blur.mock.calls.length > 0;
    },
  };
}
const CODE: WhiteboardBlockData = { source: 'const a = 1;', path: 'old.ts', language: 'ts', startLine: 4 };
const ENDED = { editing: false };

describe('a card typed in', () => {
  it('has the fields of its kind, with what the card holds', () => {
    const code = mount('code', CODE).html;
    for (const part of ['value="old.ts"', 'value="ts"', 'value="4"', '>const a = 1;</textarea>']) expect(code).toContain(part);
    const markdown = mount('markdown', { source: '# Why' }).html;
    expect(markdown).toContain('># Why</textarea>');
    expect(markdown).not.toContain('<input');
  });

  it.each([
    ['File path', 'new.ts', { path: 'new.ts' }],
    ['First line', '41', { startLine: 41 }],
    ['Language', 'js', { language: 'js' }],
    ['Code', 'let b;', { source: 'let b;' }],
  ])('saves only its %s when that is all that was typed, before the typing ends', (label, value, edit) => {
    const { asked, type, blur } = mount('code', CODE);
    type(label, value);
    expect(asked).toEqual([]);
    blur();
    expect(asked).toEqual([edit, ENDED]);
    vi.runAllTimers();
    expect(asked).toHaveLength(2);
  });

  it('sends nothing when nothing was typed', () => {
    const { asked, blur } = mount('code', CODE);
    blur();
    expect(asked).toEqual([ENDED]);
  });

  it('goes when it was emptied, with nothing saved after', () => {
    const { asked, type, blur } = mount('markdown', { source: '# Why' });
    type('Markdown', '');
    blur();
    vi.runAllTimers();
    expect(asked).toEqual([{ abandoned: true }]);
  });

  it('leaves out a paste of more than a card holds, and keeps what was there', () => {
    const { asked, type, blur } = mount('markdown', { source: '# Why' });
    type('Markdown', '# Why not');
    type('Markdown', 'a'.repeat(70_000));
    blur();
    expect(asked).toEqual([{ source: '# Why not' }, ENDED]);
  });

  it('is still typed in when the focus goes to another of its fields, or to another app, which saves it', () => {
    const { asked, type, blur } = mount('code', CODE);
    type('File path', 'new.ts');
    blur(true);
    expect(asked).toEqual([]);
    hasFocus = false;
    blur();
    expect(asked).toEqual([{ path: 'new.ts' }]);
    const empty = mount('markdown', { source: '' });
    empty.blur();
    expect(empty.asked).toEqual([]);
  });

  it('ends from its header as it does with Esc: saved, or gone when nothing is in it', () => {
    const written = mount('mermaid', { source: 'pie' });
    written.type('Mermaid source', 'gantt');
    written.end();
    expect(written.asked).toEqual([{ source: 'gantt' }, ENDED]);
    const empty = mount('mermaid', { source: '' });
    empty.end();
    expect(empty.asked).toEqual([{ abandoned: true }]);
  });

  it("keeps the sheet's keys off its buttons, where Backspace would delete it", () => expect(mount('mermaid', { source: 'pie' }).html).toMatch(/^<div[^>]* data-keys-own/));

  it('ends with Esc, and with Enter in a field but not in its source, nor while an accent is composed', () => {
    const { press } = mount('code', CODE);
    expect([press('Escape'), press('Enter', { field: true }), press('Enter'), press('a'), press('Escape', { composing: true })]).toEqual([true, true, false, false, false]);
  });
});

import type { KeyboardEvent } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { submitOnKey } from './Dialog';

/** An element of a dialog, in its header, its body or its footer. */
class FakeElement {
  private readonly part: 'head' | 'body' | 'foot';
  constructor(part: 'head' | 'body' | 'foot') {
    this.part = part;
  }
  matches = () => false;
  closest = (selector: string) => (selector.includes(`.ui-dialog-${this.part}`) ? this : null);
}

beforeEach(() => {
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('HTMLElement', FakeElement);
});
afterEach(() => vi.unstubAllGlobals());

/** Whether ⌘↵ in `part` of the dialog submits it, and is kept from the control it was pressed on. */
function pressIn(part: 'head' | 'body' | 'foot', bodyOnly: boolean, key: { key?: string; metaKey?: boolean } = {}) {
  const requestSubmit = vi.fn();
  const preventDefault = vi.fn();
  const event = { key: 'Enter', metaKey: true, ctrlKey: false, ...key, target: new FakeElement(part), currentTarget: { requestSubmit }, preventDefault, stopPropagation: vi.fn() };
  submitOnKey(event as unknown as KeyboardEvent<HTMLFormElement>, bodyOnly);
  return { submits: requestSubmit.mock.calls.length === 1, taken: preventDefault.mock.calls.length === 1 };
}

test('⌘↵ submits a dialog from anywhere in it', () => {
  for (const part of ['head', 'body', 'foot'] as const) expect(pressIn(part, false)).toEqual({ submits: true, taken: true });
});

test('⌘↵ heard in the body only starts nothing with the focus on Cancel or Close', () => {
  expect(pressIn('body', true)).toEqual({ submits: true, taken: true });
  expect(pressIn('foot', true)).toEqual({ submits: false, taken: false });
  expect(pressIn('head', true)).toEqual({ submits: false, taken: false });
});

test('↵ alone is left to the control it is pressed on', () => {
  expect(pressIn('body', false, { metaKey: false })).toEqual({ submits: false, taken: false });
});

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { findKeyIsFor } from './use-find';

/** Just what `findKeyIsFor` asks of an element: what is inside it, its class, and whether the pointer is over it. */
class FakeElement {
  hovered = false;
  private readonly parent: FakeElement | null;
  private readonly name: string;
  constructor(parent: FakeElement | null, name = '') {
    this.parent = parent;
    this.name = name;
  }
  contains(other: FakeElement | null): boolean {
    return other !== null && (other === this || this.contains(other.parent));
  }
  closest(selector: string): FakeElement | null {
    return selector === `.${this.name}` ? this : (this.parent?.closest(selector) ?? null);
  }
  matches(selector: string): boolean {
    return selector === ':hover' && this.hovered;
  }
}

const html = new FakeElement(null);
const body = new FakeElement(html);
const dialog = new FakeElement(body);
/** A split: two panes' views, each around its tab's root. */
const view = new FakeElement(dialog);
const root = new FakeElement(view);
const text = new FakeElement(root);
const otherView = new FakeElement(dialog);
const otherRoot = new FakeElement(otherView);
const terminal = new FakeElement(view, 'xterm');
const terminalInput = new FakeElement(terminal);

const takes = (tab: FakeElement, target: FakeElement | null) => findKeyIsFor(tab as unknown as Element, target as unknown as EventTarget | null);
/** Where the pointer is: over these and nothing else. */
const pointerOver = (...over: FakeElement[]) => {
  for (const node of [root, otherRoot]) node.hovered = over.includes(node);
};

beforeAll(() => {
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('document', { body, documentElement: html });
});
afterAll(() => {
  vi.unstubAllGlobals();
});

describe('whose key ⌘F is', () => {
  it('is the tab it was pressed inside, wherever the pointer is', () => {
    pointerOver();
    expect(takes(root, root)).toBe(true);
    expect(takes(root, text)).toBe(true);
    expect(takes(otherRoot, text)).toBe(false);
  });

  it('is the tab under the pointer when pressed on the page', () => {
    pointerOver(root);
    expect([takes(root, body), takes(root, html)]).toEqual([true, true]);
    expect(takes(otherRoot, body)).toBe(false);
    pointerOver();
    expect(takes(root, body)).toBe(false);
  });

  it('is the tab under the pointer when pressed on what is around it, as a click on a blank part leaves it', () => {
    pointerOver(root);
    expect(takes(root, view)).toBe(true);
    expect(takes(root, dialog)).toBe(true);
    pointerOver();
    expect(takes(root, view)).toBe(false);
  });

  it('is only the pane under the pointer in a split', () => {
    pointerOver(otherRoot);
    // The focus is left on one pane's view: neither pane takes the key while the pointer is over the other one.
    expect([takes(root, view), takes(otherRoot, view)]).toEqual([false, false]);
    expect([takes(root, dialog), takes(otherRoot, dialog)]).toEqual([false, true]);
  });

  it('is never a terminal’s, nor nothing’s', () => {
    pointerOver(root);
    expect(takes(root, terminal)).toBe(false);
    expect(takes(root, terminalInput)).toBe(false);
    expect(takes(root, null)).toBe(false);
  });
});

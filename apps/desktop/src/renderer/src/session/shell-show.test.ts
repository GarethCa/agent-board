import { describe, expect, test } from 'vitest';
import { findCall } from './shell-show';

/** As much of an element as finding a call reads: its attributes, and the ones under it. */
interface Fake {
  attributes: Record<string, string>;
  children: Fake[];
}
const el = (attributes: Record<string, string>, ...children: Fake[]): Fake => ({ attributes, children });

/** A log over `root`, its attribute selectors answered in document order. */
function logOf(root: Fake): Element {
  const all: { node: Fake; above: Fake[] }[] = [];
  const walk = (node: Fake, above: Fake[]) => {
    all.push({ node, above });
    for (const child of node.children) walk(child, [node, ...above]);
  };
  walk(root, []);
  const name = (selector: string) => /^\[([\w-]+)\]$/.exec(selector)![1]!;
  const wrap = ({ node, above }: (typeof all)[number]): unknown => ({
    getAttribute: (attribute: string) => node.attributes[attribute] ?? null,
    closest: (selector: string) => [node, ...above].filter((each) => name(selector) in each.attributes).map((each) => wrap({ node: each, above: [] }))[0] ?? null,
  });
  return { querySelectorAll: (selector: string) => all.filter(({ node }) => name(selector) in node.attributes).map(wrap) } as unknown as Element;
}

describe('findCall', () => {
  test("finds a command's own line", () => {
    const found = findCall(logOf(el({}, el({ 'data-call': 'a' }), el({ 'data-call': 'b' }))), 'b');
    expect(found && 'line' in found && found.line.getAttribute('data-call')).toBe('b');
  });

  test('finds the fold it is out of sight in, by its chip', () => {
    expect(findCall(logOf(el({}, el({ 'data-call': 'a' }), el({ 'data-folded-in': 'run 1' }, el({ 'data-shell': 'b' })))), 'b')).toEqual({ foldedIn: 'run 1' });
  });

  test('finds nothing for a command the chat does not draw', () => {
    expect(findCall(logOf(el({}, el({ 'data-call': 'a' }))), 'b')).toBeUndefined();
  });
});

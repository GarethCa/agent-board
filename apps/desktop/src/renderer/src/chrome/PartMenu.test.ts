import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hiddenMessage, islandPartAt, KEEPS_FOOTER, tilePartAt } from './PartMenu';

/** `text` cut at each `at` that is outside brackets. */
const cut = (text: string, at: ',' | ' '): string[] => {
  const pieces = [''];
  let depth = 0;
  for (const char of text) {
    if ('(['.includes(char)) depth += 1;
    if (')]'.includes(char)) depth -= 1;
    if (char === at && depth === 0) pieces.push('');
    else pieces[pieces.length - 1] += char;
  }
  return pieces.map((piece) => piece.trim()).filter(Boolean);
};
/** Whether an element written as its classes and attributes ('.a[b]') matches one step of a selector. */
const matches = (element: string, step: string): boolean => {
  const own: readonly string[] = element.match(/\.[\w-]+|\[[^\]]+\]/g) ?? [];
  const plain = step.replace(/:(is|not|has)\(((?:[^()]|\([^()]*\))*)\)/g, '');
  const tests = [...step.matchAll(/:(is|not|has)\(((?:[^()]|\([^()]*\))*)\)/g)];
  return (
    (plain.match(/\.[\w-]+|\[[^\]]+\]/g) ?? []).every((mark) => own.includes(mark.replaceAll('"', "'"))) &&
    tests.every(([, kind, list]) => cut(list!, ',').some((one) => matches(element, one)) !== (kind === 'not'))
  );
};
/** What a pointer is on: the last of `path`, inside the ones before it. */
const inside = (...path: string[]): Pick<Element, 'closest'> => ({
  closest: (selector: string) => {
    const steps = cut(selector, ' ');
    const found = path.some((element, at) => {
      if (!matches(element, steps.at(-1)!)) return false;
      let left = steps.length - 1;
      for (let above = at - 1; above >= 0 && left > 0; above -= 1) if (matches(path[above]!, steps[left - 1]!)) left -= 1;
      return left === 0;
    });
    return found ? ({} as Element) : null;
  },
});

describe('the part a right-click is on', () => {
  it.each([
    ['tools', ["[aria-label='Create'].create-toolbar", '.ui-tool']],
    ['zones', ['.zone-jump', '.zone-jump-track', '.ui-tool']],
    ['help', ['.zone-jump', '.ui-tool']],
    ['dock', ['.session-dock', '.dock-tab']],
    ['usage', ['.usage-pill']],
    ['zoom', ['.zoom-controls', '.zoom-level']],
    ['minimap', ['.board-minimap']],
    ['tethers', ['.react-flow__edge.clock-tether']],
  ])('is %s on the islands and the board', (part, path) => {
    expect(islandPartAt(inside(...path))).toBe(part);
    expect(tilePartAt(inside(...path))).toBeUndefined();
  });

  it('is none on what always stays', () => {
    expect(islandPartAt(inside("[aria-label='Create'].create-toolbar", '.new-agent'))).toBeUndefined();
    expect(islandPartAt(inside('.zoom-controls', '.ui-tool.view-button'))).toBeUndefined();
    expect(islandPartAt(inside('.needs-you', '.ui-tool'))).toBeUndefined();
  });

  it('is the buttons of a zone, the footer of a tile, or a whiteboard’s mark', () => {
    expect(tilePartAt(inside('.zone-tab', '.zone-tab-tools'))).toBe('zoneButtons');
    expect(tilePartAt(inside('.react-flow__node', '.hybrid-tile', '.hybrid-tile-footer', '.ui-chip'))).toBe('footers');
    expect(tilePartAt(inside('.react-flow__node', '.whiteboard-mark'))).toBe('marks');
    expect(tilePartAt(inside('.react-flow__node', '.hybrid-tile'))).toBeUndefined();
  });

  it.each(cut(KEEPS_FOOTER, ','))('is not the footer of a tile that keeps it: %s', (mark) => {
    expect(tilePartAt(inside(`.hybrid-tile${mark}`, '.hybrid-tile-footer'))).toBeUndefined();
  });

  it('spares the same tiles as the rule that hides footers', () => {
    const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
    expect(css).toContain(`:root[data-no-footers] .hybrid-tile:not(${KEEPS_FOOTER})`);
  });
});

describe('hiding a part from the part itself', () => {
  it('says what went, and what brings it back', () => {
    expect(hiddenMessage('minimap')).toBe('Minimap hidden. The eye menu brings it back.');
    expect(hiddenMessage('footers')).toBe('Tile footers hidden. The eye menu brings them back.');
    expect(hiddenMessage('captain')).toBe('The Captain is off. The eye menu turns it on again.');
  });
});

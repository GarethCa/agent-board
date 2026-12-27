import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(import.meta.dirname, '..', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The first rule for exactly `selector`, its declarations. */
function rule(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThan(-1);
  return css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
}

/** The selectors of the rule that shows the tools. */
const showing = /\n([^{}]*\.zone-tab-tools)\s*\{[^}]*opacity: 1;/.exec(css)?.[1] ?? '';

describe("a zone's tab tools", () => {
  it('are see-through at rest, not gone, so the keyboard reaches them', () => {
    const tools = rule('.zone-tab-tools');
    expect(tools).toMatch(/opacity: 0;/);
    expect(tools).not.toMatch(/display: none|visibility|pointer-events/);
  });

  it('take no room at rest, and show where they already are, so nothing on the tab moves', () => {
    const tools = rule('.zone-tab-tools');
    expect(tools).toMatch(/width: 0;/);
    // The gap before them is given back, and they still sit a gap past New agent.
    expect(tools).toMatch(/margin-left: calc\(-1 \* var\(--space-1-75\)\);/);
    expect(tools).toMatch(/left: var\(--space-1-75\);/);
    expect(rule('.zone-tab')).toMatch(/gap: var\(--space-1-75\);/);
    expect(rule('.react-flow__node.selected .zone-tab-tools')).toMatch(/left: 0;\s*width: auto;\s*margin-left: 0;/);
  });

  it("are drawn on the tab's own fill and edge, with none of their own to leave a line between", () => {
    expect(rule('.zone-tab-tools')).not.toMatch(/background|border|box-shadow/);
  });

  it.each([
    ['under the pointer', ':hover'],
    ['on keyboard focus', ':has(:focus-visible)'],
    ['while a menu of the tab is open', ":has([data-state='open'])"],
    ['while the zone is selected', '.react-flow__node.selected .zone-tab-tools'],
  ])('show %s', (_when, part) => {
    expect(showing).toContain(part);
  });

  it('always show where there is no pointer to hover with', () => {
    expect(css).toMatch(/@media \(hover: none\) \{\s*\.zone-tab-tools \{\s*left: 0;\s*width: auto;\s*margin-left: 0;\s*clip-path: none;\s*opacity: 1;/);
  });
});

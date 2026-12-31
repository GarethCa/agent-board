import { readFileSync } from 'node:fs';
import postcss, { type Container } from 'postcss';
import { describe, expect, it } from 'vitest';

const css = postcss.parse(readFileSync(new URL('../app.css', import.meta.url), 'utf8'));

const PENCIL = '.ui-icon-button.rename-button';
const HEAD = '.session-window-head';
const SHOWN = `${HEAD}:is(:hover, :focus-visible, :has(:focus-visible))`;
const NAME = '.session-window-name:has(+ .rename-button)';

/** What the rules directly in `parent` with one of these selectors declare, a later one over an earlier. */
const declared = (parent: Container, ...selectors: string[]) => {
  const decls: Record<string, string> = {};
  parent.each((node) => {
    if (node.type === 'rule' && node.selectors.some((selector) => selectors.includes(selector))) node.walkDecls((decl) => void (decls[decl.prop] = decl.value));
  });
  return decls;
};

const hidden = [PENCIL, `${HEAD} ${PENCIL}`, `:is(.hybrid-tile, ${HEAD}) ${PENCIL}`];
const shown = [...hidden, `${SHOWN} ${PENCIL}`, `${PENCIL}:focus-visible`];

describe("the Rename pencil in a window's header", () => {
  it('shows on hover and to the keyboard only', () => {
    expect(declared(css, ...hidden)).toMatchObject({ opacity: '0', 'pointer-events': 'none' });
    expect(declared(css, ...shown)).toMatchObject({ opacity: '1', 'pointer-events': 'auto' });
  });

  it('takes no room hidden or shown: its margin takes back its own width and the gap before it', () => {
    for (const state of [hidden, shown]) {
      expect(declared(css, ...state)).toMatchObject({ width: 'var(--control-xs)', 'margin-inline-start': 'calc(-1 * (var(--rename-gap) + var(--control-xs)))' });
    }
  });

  it('stands over the name, which fades out under it only while it shows', () => {
    expect(declared(css, ...shown).position).toBe('relative');
    expect(declared(css, `${SHOWN} ${NAME}`)['mask-image']).toMatch(/^linear-gradient\(to left, transparent calc\(var\(--control-xs\) \+ /);
    expect(declared(css, '.session-window-name')['mask-image']).toBeUndefined();
  });

  it('leaves the name whole in a header too narrow for the pencil', () => {
    const narrow: Record<string, string>[] = [];
    css.walkAtRules('container', (at) => {
      if (at.params === '(max-width: 800px)') narrow.push(declared(at, `.agent-popup-head ${PENCIL}`), declared(at, `.agent-popup-head${SHOWN} ${NAME}`));
    });
    expect(Object.assign({}, ...narrow)).toEqual({ display: 'none', 'mask-image': 'none' });
  });
});

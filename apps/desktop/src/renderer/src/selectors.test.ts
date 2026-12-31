import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss from 'postcss';
import { expect, it } from 'vitest';

const here = import.meta.dirname;

/** Whether `selector` closes a bracket it never opened, leaving out those in quotes or escaped. One left open, postcss refuses itself. */
function closesTooMany(selector: string): boolean {
  let open = 0;
  for (const bracket of selector.replace(/\\.|"[^"]*"|'[^']*'/g, '').match(/[()[\]]/g) ?? []) {
    open += bracket === '(' || bracket === '[' ? 1 : -1;
    if (open < 0) return true;
  }
  return false;
}

/** The rules in `css` whose selector closes a bracket it never opened, or has an empty part: a browser drops the whole rule without a word. */
function broken(css: string, file: string): string[] {
  const found: string[] = [];
  postcss.parse(css).walkRules((rule) => {
    if (closesTooMany(rule.selector) || rule.selectors.includes('')) found.push(`${file}:${rule.source?.start?.line} ${rule.selector}`);
  });
  return found;
}

it('finds half a selector, and leaves whole ones alone', () => {
  expect(broken('h3,\nh4) {}', 'a.css')).toEqual(['a.css:1 h3,\nh4)']);
  expect(() => broken('a:is(b {}', 'a.css')).toThrow('Unclosed bracket');
  expect(broken('a, , b {}', 'a.css')).toHaveLength(1);
  expect(broken(`a:is(b, c)[d=')'], .e\\( {}`, 'a.css')).toEqual([]);
});

it('has no broken selector in any stylesheet', () => {
  const files = readdirSync(here, { recursive: true, encoding: 'utf8' }).filter((path) => path.endsWith('.css'));
  expect(files).toContain('app.css');
  expect(files.flatMap((file) => broken(readFileSync(join(here, file), 'utf8'), file))).toEqual([]);
});

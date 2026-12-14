import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Every style sheet in the renderer, as its rules: each selector of a rule with the rule's body.
const root = join(import.meta.dirname, '..');
const sheets = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((path) => path.endsWith('.css'));
const rules = sheets.flatMap((path) =>
  [...readFileSync(join(root, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selectors, body]) =>
    selectors!.split(',').map((selector) => ({ path, selector: selector.trim(), body: body! })),
  ),
);
/** Classes, attributes and pseudo-classes: all a cluster's selectors use. */
const weight = (selector: string) => (selector.match(/\.[\w-]+|\[[^\]]+\]|:[\w-]+/g) ?? []).length + 100 * (selector.match(/#[\w-]+/g) ?? []).length;
// A rule that boxes the cluster itself (not a part of it) when it needs you: its last compound is the cluster.
const boxesNeedsYou = (selector: string) => /\.zone-cluster(\[[^\]]+\])*\[data-needs-you\](\[[^\]]+\])*$/.test(selector) && !selector.includes('[data-solo]');
const paints = (body: string) => /(^|;|\s)(border[\w-]*|background[\w-]*)\s*:/.test(body);

describe("a lone tile's cluster, the tile its own group", () => {
  const solo = rules.find((rule) => rule.selector === '.zone-cluster[data-solo][data-needs-you]');

  it('draws no box or fill round a lone tile that needs you: its own tile shows the orange', () => {
    expect(solo, 'a rule for a lone tile that needs you').toBeDefined();
    expect(solo!.body).toMatch(/border:\s*none/);
    expect(solo!.body).toMatch(/background:\s*none/);
  });

  it('outweighs every rule that boxes a cluster needing you, whatever order the sheets are in', () => {
    const boxing = rules.filter((rule) => boxesNeedsYou(rule.selector) && paints(rule.body));
    expect(boxing.length).toBeGreaterThan(0);
    for (const rule of boxing) expect(weight(rule.selector), `${rule.path}: ${rule.selector}`).toBeLessThan(weight(solo!.selector));
  });
});

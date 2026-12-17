import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DRAGGED_TILE_Z_INDEX, type BoardNode } from './tiles';
import { withZoneTabsOver } from './zone-tab-layer';

const css = readFileSync(join(import.meta.dirname, '..', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const tokens = readFileSync(join(import.meta.dirname, '..', 'tokens.css'), 'utf8');

/** The first rule for exactly `selector`, its declarations. */
function rule(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThan(-1);
  return css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
}

const zone = { id: 'zone', type: 'zone', position: { x: 40, y: -20 }, zIndex: 0, data: {} } as unknown as BoardNode;
const tile = { id: 'shell:one', type: 'tile', parentId: 'zone', position: { x: 0, y: 0 }, zIndex: 1, data: {} } as unknown as BoardNode;

describe('withZoneTabsOver', () => {
  it('places a zone with nothing that makes it a stacking context, where it was', () => {
    const [drawn] = withZoneTabsOver([zone]);
    expect(drawn).toMatchObject({ position: zone.position, style: { left: 40, top: -20, transform: 'none', zIndex: 'auto' } });
  });

  it('follows a zone as it moves, and leaves the tiles alone', () => {
    const moved = { ...zone, position: { x: 50, y: 0 } } as BoardNode;
    const drawn = withZoneTabsOver([moved, tile]);
    expect(drawn[0]!.style).toMatchObject({ left: 50, top: 0 });
    expect(drawn[1]).toBe(tile);
  });

  it('hands over the same node while the zone is unchanged', () => {
    expect(withZoneTabsOver([zone, tile])[0]).toBe(withZoneTabsOver([zone])[0]);
  });
});

describe("the layer of a zone's tab", () => {
  it('is over a tile at rest and under a dragged one', () => {
    expect(rule('.zone-tab-strip')).toMatch(/z-index: var\(--layer-raised\);/);
    const layer = Number(/--layer-raised: (\d+);/.exec(tokens)![1]);
    expect(layer).toBeGreaterThan(tile.zIndex!);
    expect(layer).toBeLessThan(DRAGGED_TILE_Z_INDEX);
  });

  it.each(['.selection-box-head', '.suggestion-chip'])('is under %s, whose buttons are pressed where they meet', (selector) => {
    expect(rule(selector)).toMatch(/z-index: var\(--layer-board-label\);/);
    const layerOf = (name: string) => Number(new RegExp(`--layer-${name}: (\\d+);`).exec(tokens)![1]);
    expect(layerOf('board-label')).toBeGreaterThan(layerOf('raised'));
  });

  it("keeps the layers of a zone's shelves and clusters to themselves, under its tiles", () => {
    expect(rule('.shelves')).toMatch(/isolation: isolate;/);
  });

  it("leaves a tile's header the presses on it: at rest the tools take them only over the zone's edge", () => {
    expect(rule('.zone-tab-tools')).toMatch(/clip-path: inset\(/);
    expect(rule('.react-flow__node.selected .zone-tab-tools')).toMatch(/clip-path: none;/);
    expect(css).toMatch(/@media \(hover: none\) \{\s*\.zone-tab-tools \{[^}]*clip-path: none;/);
  });
});

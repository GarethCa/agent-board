import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TileHead, type TileHeadLook } from './tile-parts';

const head = (look: TileHeadLook | undefined, controls?: string) =>
  renderToStaticMarkup(
    createElement(
      TileHead,
      { look, mark: createElement('i', null, 'mark'), name: createElement('b', null, 'Name'), controls: controls === undefined ? undefined : createElement('button', null, controls) } as Parameters<typeof TileHead>[0],
      createElement('em', null, 'frost'),
    ),
  );

describe("a tile's head row", () => {
  it('is Classic’s head by default: its mark, its name, the marks after it, then its buttons in the corner laid over its end', () => {
    expect(head(undefined, 'More')).toBe(
      '<div class="hybrid-tile-head"><i>mark</i><b>Name</b><em>frost</em><span class="hybrid-tile-corner"><span class="hybrid-tile-actions"><button>More</button></span></span></div>',
    );
  });

  it('holds the calm tile’s buttons in its controls, which a test and the hover rules find', () => {
    expect(head('calm', 'More')).toBe(
      '<div class="hybrid-tile-head calm-tile-head"><i>mark</i><b>Name</b><em>frost</em><span class="calm-tile-controls" data-testid="tile-controls"><button>More</button></span></div>',
    );
  });

  it('holds a glance design’s buttons in a tray at the end of the name’s row, after the marks', () => {
    expect(head('porthole', 'More')).toBe(
      '<div class="porthole-name"><i>mark</i><b>Name</b><em>frost</em><span class="glance-tools porthole-tools" data-testid="tile-controls"><button>More</button></span></div>',
    );
    expect(head('shelf', 'More')).toBe(
      '<div class="shelf-tile-head"><i>mark</i><b>Name</b><em>frost</em><span class="glance-tools shelf-tile-tools" data-testid="tile-controls"><button>More</button></span></div>',
    );
  });

  it('draws no empty corner for a head with no buttons', () => {
    expect(head('classic')).not.toContain('hybrid-tile-corner');
    expect(head('calm')).not.toContain('calm-tile-controls');
    expect(head('porthole')).not.toContain('glance-tools');
    expect(head('shelf')).not.toContain('glance-tools');
  });
});

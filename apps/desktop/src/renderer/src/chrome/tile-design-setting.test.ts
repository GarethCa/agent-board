import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TileDesignSetting } from './TileDesignSetting';

it("names each of the Tile design setting's choices, Porthole as the default", () => {
  const html = renderToStaticMarkup(createElement(TileDesignSetting));
  for (const name of ['Porthole (default)', 'Classic', 'Shelf']) expect(html).toContain(`>${name}<`);
});

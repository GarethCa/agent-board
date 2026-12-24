// The Mermaid block's drawing as it is shown. Its source may be any agent's, so it is only ever a picture or text.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { MermaidShown } from './mermaid-follower';
import { ConvertButton, Diagram } from './MermaidCard';

const HOSTILE = 'flowchart TD\n  A["<img src=x onerror=alert(1)>"] --> B';
const picture = { url: 'agent-board-image://mermaid-a.svg', width: 160, height: 90 };
const html = (source: string, shown: Partial<MermaidShown>) => renderToStaticMarkup(createElement(Diagram, { source, shown: { load: 0, ...shown } }));

it('shows the drawing as a picture, and none of its source as markup', () => {
  const drawn = html(HOSTILE, { picture });
  expect(drawn).toContain('<img src="agent-board-image://mermaid-a.svg"');
  expect(drawn).not.toMatch(/onerror|<svg[^>]*mermaid/);
  expect(drawn).not.toContain('role="status"');
});

it('says plainly that the source has a mistake and the drawing is from before it, then what Mermaid says', () => {
  const drawn = html('flowchart TD\n  A -->', { picture, error: 'Parse error on line 2', mistake: true });
  expect(drawn).toContain('data-stale="true"');
  expect(drawn).toMatch(/role="status".*There’s a mistake in the source. This is the last drawing that worked\..*Parse error on line 2/);
  expect(html('flowchart TD\n  A -->', { error: 'Parse error on line 2', mistake: true })).not.toContain('last drawing');
});

it('says anything else that is wrong in its own words only', () => {
  const drawn = html('flowchart TD', { picture, error: 'This took too long to draw, so it was stopped.', stopped: true });
  expect(drawn).toMatch(/role="status".*This took too long to draw, so it was stopped. This is the last drawing that worked\./);
  expect(drawn).not.toContain('mistake');
});

it('offers to try again only for a drawing that was stopped', () => {
  expect(html('flowchart TD', { picture, error: 'This took too long to draw', stopped: true })).toMatch(/role="status".*This took too long to draw.*<button[^>]*>.*Try again/);
  expect(html('flowchart TD', { picture, error: 'Parse error on line 2' })).not.toContain('<button');
});

it('shows the source as text when none of it was ever drawn', () => {
  const drawn = html(HOSTILE, { error: 'Parse error on line 1' });
  expect(drawn).toContain('&lt;img src=x onerror=alert(1)&gt;');
  expect(drawn).not.toContain('<img');
});

it('says it waits to be drawn, with its last good drawing or else its source', () => {
  expect(html('flowchart TD', { picture, waiting: true })).toMatch(/<img.*role="status".*Waiting to be drawn/);
  expect(html(HOSTILE, { waiting: true })).toMatch(/&lt;img src=x.*role="status".*Waiting to be drawn/);
});

it('says so while it has nothing in it', () => {
  expect(html(' ', {})).toContain('Nothing in it yet');
});

it('offers to turn only a flowchart or class diagram into shapes', () => {
  const button = (source: string) => renderToStaticMarkup(createElement(ConvertButton, { source, onConvert: () => {} }));
  for (const source of ['flowchart TD\n  A --> B', 'classDiagram\n  A <|-- B']) expect(button(source)).not.toContain('disabled');
  expect(button('sequenceDiagram\n  A->>B: hi')).toContain('aria-disabled="true"');
  expect(button(' ')).toContain('disabled=""');
});
